"""The accounts of this OneShelf: who exists, who may change what, and their passwords (ADR 0006).

An account with a password is closed to everyone who does not know it, managers included: a manager can set a new
password or delete the account, and its owner finds out. That is only worth something while nobody else can enter a
manager's account, so a manager has a password as soon as there is a second account. Nothing here touches files or
the shared library.
"""
from __future__ import annotations

import json
import re
import sqlite3
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from oneshelf.db.connection import transaction
from oneshelf.domain.clock import utcnow_iso
from oneshelf.domain.ids import new_id
from oneshelf.profiles import FIRST_PROFILE_ID
from oneshelf.profiles.current import CurrentProfile
from oneshelf.profiles.passwords import PasswordRejected, Passwords
from oneshelf.services.worker import in_worker

ICONS = ("book", "leaf", "cat", "rocket", "moon", "star", "coffee", "crown")
COLORS = ("pine", "sea", "violet", "rose", "amber", "clay", "slate", "sky")
LIMIT = 12
NAME_LENGTH = 40
OPEN_SIGN_UP_SETTING = "profiles.open_sign_up"

FREE_ATTEMPTS = 5
FIRST_WAIT = timedelta(seconds=30)
LONGEST_WAIT = timedelta(minutes=15)

_JOINERS = "\u200c\u200d"          # Persian and Urdu words, and some emoji, are written with these
_BLANK = "\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0"   # letters and marks that draw nothing
_VARIATIONS = {chr(c) for c in (*range(0xFE00, 0xFE10), *range(0xE0100, 0xE01F0))}

# A stored password counts even when the flag was lost, for example by restoring an older backup.
_PROFILE = ("SELECT id, name, icon, color, is_manager, (is_protected OR EXISTS (SELECT 1 FROM profile_secrets s"
            " WHERE s.profile_id = profiles.id)) AS is_protected FROM profiles")
# For a row `p` of profiles: a manager whose account anybody at home can enter, in a house of several.
NEEDS_PASSWORD = ("(p.is_manager AND NOT p.is_protected AND NOT EXISTS (SELECT 1 FROM profile_secrets k"
                  " WHERE k.profile_id = p.id) AND EXISTS (SELECT 1 FROM profiles o WHERE o.id != p.id))")


class ProfileError(Exception):
    def __init__(self, status: int, code: str, message: str, **details) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details


def not_found() -> ProfileError:
    return ProfileError(404, "PROFILE_NOT_FOUND", "This account does not exist.")


def manager_required(message: str = "Only a manager of this OneShelf can do this.") -> ProfileError:
    return ProfileError(403, "MANAGER_REQUIRED", message)


def manager_password_required(message: str = "Set a password for your account first.") -> ProfileError:
    return ProfileError(409, "MANAGER_PASSWORD_REQUIRED", message)


def sign_in_first() -> ProfileError:
    return ProfileError(401, "PROFILE_REQUIRED", "Sign in to your account first.")


def require_manager(actor: CurrentProfile) -> None:
    if actor.needs_password:
        raise manager_password_required()
    if not actor.is_manager:
        raise manager_required()


def too_many_attempts(seconds: float) -> ProfileError:
    return ProfileError(429, "TOO_MANY_ATTEMPTS", "Too many attempts. Wait a little, then try again.",
                        retry_after=max(1, int(-(-seconds // 1))))


def _wrong_password(message: str = "The password is not right.", **details) -> ProfileError:
    return ProfileError(401, "WRONG_PASSWORD", message, **details)


def _last_manager() -> ProfileError:
    return ProfileError(409, "LAST_MANAGER", "OneShelf needs at least one manager.")


def _name_taken() -> ProfileError:
    return ProfileError(409, "NAME_TAKEN", "Another account already has this name.")


def _already_set_up() -> ProfileError:
    return ProfileError(409, "ALREADY_SET_UP", "The first account already has a name.")


@dataclass(frozen=True)
class Profile:
    id: str
    name: str
    icon: str
    color: str
    is_manager: bool
    is_protected: bool


def clean_name(value: object) -> str:
    """The name as shown: composed, one space between words, nothing invisible that could reorder the line."""
    if not isinstance(value, str):
        raise ProfileError(422, "INVALID_PROFILE", "An account needs a name.")
    visible = "".join(" " if c.isspace() else c for c in unicodedata.normalize("NFC", value)
                      if c.isspace() or c in _JOINERS
                      or (c not in _BLANK and unicodedata.category(c) not in ("Cc", "Cf", "Cs", "Co")))
    name = re.sub(" +", " ", visible).strip()
    # "Cn" is a character newer than this Python knows, most likely an emoji.
    if not any(unicodedata.category(c)[0] in "LNPS" or unicodedata.category(c) == "Cn" for c in name):
        raise ProfileError(422, "INVALID_PROFILE", "An account needs a name.")
    if len(name) > NAME_LENGTH:
        raise ProfileError(422, "INVALID_PROFILE", f"A name can have up to {NAME_LENGTH} characters.")
    return name


def same_name_key(name: str) -> str:
    """Two names that look alike on the sign-in screen are one name, however they were typed."""
    folded = unicodedata.normalize("NFKC", unicodedata.normalize("NFKC", name).casefold())
    return " ".join("".join(c for c in folded if unicodedata.category(c) != "Cf" and c not in _VARIATIONS).split())


def _choice(value: object, allowed: tuple[str, ...], what: str) -> str:
    if not isinstance(value, str) or value not in allowed:
        raise ProfileError(422, "INVALID_PROFILE", f"Choose one of the {what} OneShelf offers.")
    return value


def wait_after(failures: int) -> timedelta:
    """Nothing for the first few mistakes, then 30 seconds doubling to a quarter of an hour. Never for good:
    a child guessing must not be able to lock a parent out."""
    if failures < FREE_ATTEMPTS:
        return timedelta()
    return min(FIRST_WAIT * 2 ** min(failures - FREE_ATTEMPTS, 10), LONGEST_WAIT)


class ProfileService:
    def __init__(self, conn: sqlite3.Connection, *, clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self.conn = conn
        self.clock = clock
        self.passwords = Passwords()

    # -- reading ------------------------------------------------------------------------------------

    @staticmethod
    def _profile(row: sqlite3.Row) -> Profile:
        return Profile(row["id"], row["name"], row["icon"], row["color"], bool(row["is_manager"]),
                       bool(row["is_protected"]))

    def all(self) -> list[Profile]:
        """First created first. The migration and Python write the same moment differently, so times are compared."""
        return [self._profile(row) for row in self.conn.execute(f"{_PROFILE} ORDER BY julianday(created_at), rowid")]

    def find(self, profile_id: str) -> Profile | None:
        row = self.conn.execute(f"{_PROFILE} WHERE id = ?", (profile_id,)).fetchone()
        return self._profile(row) if row is not None else None

    def get(self, profile_id: str) -> Profile:
        profile = self.find(profile_id)
        if profile is None:
            raise not_found()
        return profile

    def without_choosing(self) -> CurrentProfile | None:
        """The only account, while it has no password: OneShelf for one person asks nobody to sign in."""
        rows = self.conn.execute(f"{_PROFILE} LIMIT 2").fetchall()
        if len(rows) != 1 or rows[0]["is_protected"]:
            return None
        return CurrentProfile(rows[0]["id"], bool(rows[0]["is_manager"]))

    def rights(self, profile_id: str, conn: sqlite3.Connection | None = None) -> CurrentProfile:
        """What this account may do at this moment. A request can wait, for its body or for a password to be hashed,
        while somebody else changes that, so every change asks again inside its own transaction."""
        row = (conn or self.conn).execute(f"SELECT p.id, p.is_manager, {NEEDS_PASSWORD} AS needs_password"
                                          " FROM profiles p WHERE p.id = ?", (profile_id,)).fetchone()
        if row is None:
            raise sign_in_first()
        return CurrentProfile(row["id"], bool(row["is_manager"]) and not row["needs_password"],
                              bool(row["needs_password"]))

    def open_manager(self) -> bool:
        """Whether a manager has no password, so that nobody may join yet."""
        return self.conn.execute(f"SELECT 1 FROM ({_PROFILE}) WHERE is_manager AND NOT is_protected").fetchone() is not None

    def setup_required(self) -> bool:
        return self.conn.execute("SELECT 1 FROM profiles WHERE id = ? AND name = ''",
                                 (FIRST_PROFILE_ID,)).fetchone() is not None

    def open_sign_up(self) -> bool:
        row = self.conn.execute("SELECT value_json FROM settings WHERE scope = 'global' AND scope_id = ''"
                                " AND key = ?", (OPEN_SIGN_UP_SETTING,)).fetchone()
        return True if row is None else json.loads(row[0]) is True

    def set_open_sign_up(self, value: object) -> bool:
        if not isinstance(value, bool):
            raise ProfileError(422, "INVALID_PROFILE", "Say whether people at home can make an account.")
        with transaction(self.conn):
            self.conn.execute(
                "INSERT INTO settings (scope, scope_id, key, value_json, updated_at) VALUES ('global','',?,?,?)"
                " ON CONFLICT(scope, scope_id, key) DO UPDATE SET value_json = excluded.value_json,"
                " updated_at = excluded.updated_at", (OPEN_SIGN_UP_SETTING, json.dumps(value), utcnow_iso()))
        return value

    def room_left(self) -> bool:
        return self.conn.execute("SELECT count(*) FROM profiles").fetchone()[0] < LIMIT

    # -- naming, creating, editing --------------------------------------------------------------------

    def _require_free_name(self, name: str, *, except_id: str | None = None) -> None:
        key = same_name_key(name)
        for row in self.conn.execute("SELECT id, name FROM profiles"):
            if row["id"] != except_id and same_name_key(row["name"]) == key:
                raise _name_taken()

    def _require_room(self) -> None:
        if not self.room_left():
            raise ProfileError(409, "PROFILE_LIMIT", f"OneShelf keeps up to {LIMIT} accounts.")

    def _require_closed_managers(self) -> None:
        if self.setup_required():
            raise ProfileError(409, "SETUP_FIRST", "Give the first account a name before someone else joins.")
        if self.open_manager():
            raise manager_password_required("Before someone else joins, the manager's account needs a password.")

    def _store_secret(self, profile_id: str, phc: str) -> None:
        self.conn.execute(
            "INSERT INTO profile_secrets (profile_id, phc, updated_at) VALUES (?,?,?) ON CONFLICT(profile_id)"
            " DO UPDATE SET phc = excluded.phc, failed_attempts = 0, next_attempt_at = NULL,"
            " updated_at = excluded.updated_at", (profile_id, phc, utcnow_iso()))
        self.conn.execute("UPDATE profiles SET is_protected = 1, updated_at = ? WHERE id = ?",
                          (utcnow_iso(), profile_id))

    async def _hash_new(self, password: object) -> str | None:
        if password is None:
            return None
        self.require_acceptable(password)
        async with self.passwords.turn:
            return await self.passwords.hash(password)

    def require_acceptable(self, password: object) -> None:
        try:
            self.passwords.check_rules(password)
        except PasswordRejected as exc:
            raise ProfileError(422, "INVALID_PASSWORD", str(exc)) from None

    def _require_entry_to_first(self, actor: CurrentProfile | None, password: object) -> None:
        """Setup answers before anybody signed in. An account that got its password before its name is not open."""
        if self.get(FIRST_PROFILE_ID).is_protected:
            if actor is None or actor.id != FIRST_PROFILE_ID:
                raise sign_in_first()
            if password is not None:
                raise _wrong_password("This account already has a password.")

    async def set_up_first(self, actor: CurrentProfile | None, *, name: object, icon: object, color: object,
                           password: object = None) -> Profile:
        name, icon, color = clean_name(name), _choice(icon, ICONS, "icons"), _choice(color, COLORS, "colours")
        if not self.setup_required():
            raise _already_set_up()
        self._require_entry_to_first(actor, password)
        phc = await self._hash_new(password)
        with transaction(self.conn):
            self._require_free_name(name, except_id=FIRST_PROFILE_ID)
            # Two people can be on this screen at once. The condition decides who was first, not the check above.
            named = self.conn.execute(
                "UPDATE profiles SET name = ?, icon = ?, color = ?, updated_at = ? WHERE id = ? AND name = ''",
                (name, icon, color, utcnow_iso(), FIRST_PROFILE_ID)).rowcount
            if not named:
                raise _already_set_up()
            self._require_entry_to_first(actor, password)
            if phc is not None:
                self._store_secret(FIRST_PROFILE_ID, phc)
        return self.get(FIRST_PROFILE_ID)

    async def create(self, *, name: object, icon: object, color: object, password: object = None) -> Profile:
        name, icon, color = clean_name(name), _choice(icon, ICONS, "icons"), _choice(color, COLORS, "colours")
        self._require_closed_managers()
        self._require_room()
        self._require_free_name(name)
        phc = await self._hash_new(password)
        profile_id, now = new_id(), utcnow_iso()
        with transaction(self.conn):
            self._require_closed_managers()
            self._require_room()
            self._require_free_name(name)
            self.conn.execute("INSERT INTO profiles (id, name, icon, color, created_at, updated_at)"
                              " VALUES (?,?,?,?,?,?)", (profile_id, name, icon, color, now, now))
            if phc is not None:
                self._store_secret(profile_id, phc)
        return self.get(profile_id)

    def edit(self, actor: CurrentProfile, profile_id: str, changes: dict) -> Profile:
        self._require_may_edit(actor, profile_id, changes)
        fields: dict[str, object] = {}
        if "name" in changes:
            fields["name"] = clean_name(changes["name"])
        if "icon" in changes:
            fields["icon"] = _choice(changes["icon"], ICONS, "icons")
        if "color" in changes:
            fields["color"] = _choice(changes["color"], COLORS, "colours")
        if "is_manager" in changes:
            if not isinstance(changes["is_manager"], bool):
                raise ProfileError(422, "INVALID_PROFILE", "Say whether this account is a manager.")
            fields["is_manager"] = int(changes["is_manager"])
        if fields:
            assignments = ", ".join(f"{field} = ?" for field in fields)
            with transaction(self.conn):
                target = self._require_may_edit(actor, profile_id, changes)
                if fields.get("is_manager") and not (target.is_manager or target.is_protected):
                    raise manager_password_required("This account needs a password before it can be a manager.")
                if "name" in fields:
                    self._require_free_name(fields["name"], except_id=profile_id)
                if fields.get("is_manager") == 0:
                    self._require_another_manager(self.conn, profile_id)
                self.conn.execute(f"UPDATE profiles SET {assignments}, updated_at = ? WHERE id = ?",
                                  (*fields.values(), utcnow_iso(), profile_id))
        return self.get(profile_id)

    def _require_own_or_manager(self, actor: CurrentProfile, profile_id: str) -> Profile:
        if actor.id != profile_id:
            require_manager(self.rights(actor.id))
        return self.get(profile_id)

    def _require_may_edit(self, actor: CurrentProfile, profile_id: str, changes: dict) -> Profile:
        if "is_manager" in changes:
            require_manager(self.rights(actor.id))
        return self._require_own_or_manager(actor, profile_id)

    @staticmethod
    def _require_another_manager(conn: sqlite3.Connection, profile_id: str) -> None:
        if conn.execute("SELECT 1 FROM profiles WHERE is_manager = 1 AND id != ?", (profile_id,)).fetchone() is None:
            raise _last_manager()

    # -- passwords ------------------------------------------------------------------------------------

    def _secret(self, profile_id: str) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM profile_secrets WHERE profile_id = ?", (profile_id,)).fetchone()

    async def check_password(self, profile_id: str, password: object) -> str:
        """Raise unless this is the account's password, and return its stored form. Only for an account that has one."""
        if password is None or password == "":
            raise _wrong_password("This account has a password.")
        async with self.passwords.turn:
            secret = self._secret(profile_id)
            if secret is None:
                raise _wrong_password("This account came back from a backup, and backups never carry passwords."
                                      " A manager has to set a new one.", locked=True)
            now = self.clock()
            if secret["next_attempt_at"] is not None:
                wait = datetime.fromisoformat(secret["next_attempt_at"]) - now
                if wait > timedelta():
                    raise too_many_attempts(wait.total_seconds())
            # Counted before the answer is known, so hanging up early or restarting OneShelf saves no attempt.
            failures = secret["failed_attempts"] + 1
            pause = wait_after(failures)
            with transaction(self.conn):
                self.conn.execute("UPDATE profile_secrets SET failed_attempts = ?, next_attempt_at = ?"
                                  " WHERE profile_id = ?",
                                  (failures, (now + pause).isoformat() if pause else None, profile_id))
            if not await self.passwords.matches(password, secret["phc"]):
                raise _wrong_password()
            with transaction(self.conn):
                # The stored hash is compared again: the host command may have changed it meanwhile.
                unchanged = self.conn.execute(
                    "UPDATE profile_secrets SET failed_attempts = 0, next_attempt_at = NULL"
                    " WHERE profile_id = ? AND phc = ?", (profile_id, secret["phc"])).rowcount
            if not unchanged:
                raise _wrong_password()
            return secret["phc"]

    async def open(self, profile_id: str, password: object) -> Profile:
        """The account, once whoever asks may enter it."""
        profile = self.find(profile_id)
        if profile is None:
            if password:
                await self.passwords.spend(password)
            raise not_found()
        if profile.is_protected:
            await self.check_password(profile_id, password)
        return profile

    async def _authorise(self, actor: CurrentProfile, current_password: object) -> str | None:
        """Password changes and deletion ask for one's own password, whoever's account they are about. Returns what
        it was checked against, for `_require_same_password`; None while the account has none."""
        if not self.get(actor.id).is_protected:
            return None
        return await self.check_password(actor.id, current_password)

    @staticmethod
    def _require_same_password(conn: sqlite3.Connection, actor: CurrentProfile, checked: str | None) -> None:
        """Somebody else may have given this account another password, or its first one, since it was checked."""
        row = conn.execute("SELECT p.is_protected, s.phc FROM profiles p LEFT JOIN profile_secrets s"
                           " ON s.profile_id = p.id WHERE p.id = ?", (actor.id,)).fetchone()
        if row is None:
            raise sign_in_first()
        if row["phc"] != checked or (checked is None and row["is_protected"]):
            raise _wrong_password("This account has a password.")

    async def set_password(self, actor: CurrentProfile, profile_id: str, *, current_password: object,
                           new_password: object) -> Profile:
        """Store a new password and sign the account out everywhere. The caller signs this browser in again."""
        self._require_own_or_manager(actor, profile_id)
        self.require_acceptable(new_password)
        checked = await self._authorise(actor, current_password)
        async with self.passwords.turn:
            phc = await self.passwords.hash(new_password)
            with transaction(self.conn):
                self._require_own_or_manager(actor, profile_id)
                self._require_same_password(self.conn, actor, checked)
                self._store_secret(profile_id, phc)
                self.conn.execute("DELETE FROM profile_sessions WHERE profile_id = ?", (profile_id,))
        return self.get(profile_id)

    async def clear_password(self, actor: CurrentProfile, profile_id: str, *, current_password: object) -> Profile:
        if actor.id != profile_id:
            raise manager_required("Only the person who uses this account can remove its password.")
        checked = await self._authorise(actor, current_password)
        if checked is not None:
            with transaction(self.conn):
                self._require_same_password(self.conn, actor, checked)
                forget_password(self.conn, profile_id)
                if self.rights(profile_id).needs_password:
                    raise manager_password_required("A manager keeps a password while others have an account here.")
        return self.get(profile_id)

    # -- deleting -------------------------------------------------------------------------------------

    def deletion_summary(self, actor: CurrentProfile, profile_id: str) -> dict:
        self._require_own_or_manager(actor, profile_id)
        tables = {"works": "shelf_entries", "quotes": "reading_highlights", "notes": "work_notes",
                  "shelves": "collections"}
        return {what: self.conn.execute(f"SELECT count(*) FROM {table} WHERE profile_id = ?",
                                        (profile_id,)).fetchone()[0] for what, table in tables.items()}

    def _require_may_delete(self, conn: sqlite3.Connection, actor: CurrentProfile, profile_id: str) -> None:
        rights = self.rights(actor.id, conn)
        if actor.id != profile_id or rights.needs_password:      # whoever is inside an open manager's account, even that
            require_manager(rights)

    async def delete(self, actor: CurrentProfile, profile_id: str, *, current_password: object) -> None:
        """Everything that belongs to the person goes with the row (ON DELETE CASCADE). Files never do."""
        self._require_may_delete(self.conn, actor, profile_id)
        self.get(profile_id)
        self._require_another_manager(self.conn, profile_id)
        checked = await self._authorise(actor, current_password)

        def remove(conn: sqlite3.Connection) -> None:
            with transaction(conn):
                self._require_may_delete(conn, actor, profile_id)
                self._require_same_password(conn, actor, checked)
                self._require_another_manager(conn, profile_id)
                conn.execute("DELETE FROM profiles WHERE id = ?", (profile_id,))

        await in_worker(self.conn, remove)      # years of reading history can take a moment


def forget_password(conn: sqlite3.Connection, profile_id: str) -> None:
    """Inside a transaction of the caller."""
    conn.execute("DELETE FROM profile_secrets WHERE profile_id = ?", (profile_id,))
    conn.execute("UPDATE profiles SET is_protected = 0, updated_at = ? WHERE id = ?", (utcnow_iso(), profile_id))
