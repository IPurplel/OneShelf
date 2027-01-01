"""Which browser is signed in to which account (ADR 0006).

A session is a random token in an HttpOnly cookie; only its SHA-256 is stored, as for remote sessions
(`auth/sessions.py`). Every request to the API looks its session up, so that is one indexed read and never a
write: when a browser was last active is noted every few minutes only.
"""
from __future__ import annotations

import logging
import secrets
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from oneshelf.auth.sessions import TOKEN_BYTES, token_hash
from oneshelf.db.connection import transaction
from oneshelf.domain.ids import new_id
from oneshelf.profiles.service import NEEDS_PASSWORD

COOKIE_NAME = "oneshelf_profile"
REMEMBERED_FOR = timedelta(days=90)
# A cookie without an age ends with the browser. Browsers that restore their tabs keep it, so the server ends it.
UNTIL_BROWSER_CLOSES = timedelta(hours=24)
ACTIVITY_EVERY = timedelta(minutes=10)
PROLONG_AFTER = timedelta(days=1)
MAX_PER_PROFILE = 50

logger = logging.getLogger(__name__)

_BROWSERS = (("Edg", "Edge"), ("OPR/", "Opera"), ("SamsungBrowser/", "Samsung Internet"), ("Firefox/", "Firefox"),
             ("FxiOS/", "Firefox"), ("CriOS/", "Chrome"), ("Chrome/", "Chrome"), ("Safari/", "Safari"))
_SYSTEMS = (("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Windows", "Windows"),
            ("Macintosh", "Mac"), ("CrOS", "ChromeOS"), ("Linux", "Linux"))


def browser_label(user_agent: str) -> str:
    """Enough for a person to recognise their own device in a list, and nothing finer."""
    names = [next((label for mark, label in marks if mark in user_agent), None) for marks in (_BROWSERS, _SYSTEMS)]
    return " · ".join(name for name in names if name) or "Browser"


@dataclass(frozen=True)
class IssuedSession:
    token: str
    remembered: bool

    @property
    def max_age(self) -> int | None:
        return int(REMEMBERED_FOR.total_seconds()) if self.remembered else None


_SESSION = (f"SELECT s.*, p.is_manager, {NEEDS_PASSWORD} AS needs_password FROM profile_sessions s"
            " JOIN profiles p ON p.id = s.profile_id")


@dataclass(frozen=True)
class ProfileSession:
    id: str
    profile_id: str
    is_manager: bool
    needs_password: bool
    label: str
    remembered: bool
    created_at: str
    last_active_at: str
    expires_at: str


class ProfileSessions:
    def __init__(self, conn: sqlite3.Connection, *, clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self.conn = conn
        self.clock = clock

    def create(self, profile_id: str, *, label: str, remembered: bool, replaces: str | None = None) -> IssuedSession | None:
        """Sign a browser in with a new token, ending the session it had. None when the account is gone."""
        now = self.clock()
        token = secrets.token_urlsafe(TOKEN_BYTES)
        expires = now + (REMEMBERED_FOR if remembered else UNTIL_BROWSER_CLOSES)
        with transaction(self.conn):
            self.conn.execute("DELETE FROM profile_sessions WHERE expires_at <= ?", (now.isoformat(),))
            if replaces:
                self.conn.execute("DELETE FROM profile_sessions WHERE token_hash = ?", (token_hash(replaces),))
            created = self.conn.execute(
                "INSERT INTO profile_sessions (id, token_hash, profile_id, label, remembered, created_at,"
                " last_active_at, expires_at) SELECT ?, ?, id, ?, ?, ?, ?, ? FROM profiles WHERE id = ?",
                (new_id(), token_hash(token), label, int(remembered), now.isoformat(), now.isoformat(),
                 expires.isoformat(), profile_id)).rowcount
            # Opening an account without a password costs nothing, so a loop must not fill the table.
            self.conn.execute(
                "DELETE FROM profile_sessions WHERE profile_id = ? AND id NOT IN (SELECT id FROM profile_sessions"
                " WHERE profile_id = ? ORDER BY last_active_at DESC, rowid DESC LIMIT ?)",
                (profile_id, profile_id, MAX_PER_PROFILE))
        return IssuedSession(token, remembered) if created else None

    def find(self, token: str | None) -> ProfileSession | None:
        """Who this cookie is signed in as, with what that account may do at this moment. Never writes."""
        if not token:
            return None
        row = self.conn.execute(
            f"{_SESSION} WHERE s.token_hash = ?", (token_hash(token),)).fetchone()
        if row is None or row["expires_at"] <= self.clock().isoformat():
            return None
        return self._session(row)

    @staticmethod
    def _session(row: sqlite3.Row) -> ProfileSession:
        needs_password = bool(row["needs_password"])
        return ProfileSession(row["id"], row["profile_id"], bool(row["is_manager"]) and not needs_password,
                              needs_password, row["label"], bool(row["remembered"]), row["created_at"], row["last_active_at"], row["expires_at"])

    def note_activity(self, session: ProfileSession) -> None:
        now = self.clock()
        if datetime.fromisoformat(session.last_active_at) > now - ACTIVITY_EVERY:
            return
        try:
            with transaction(self.conn):
                self.conn.execute("UPDATE profile_sessions SET last_active_at = ? WHERE id = ?",
                                  (now.isoformat(), session.id))
        except sqlite3.OperationalError as exc:
            # The database is busy with something that matters. A page must not fail over this note.
            logger.info("could not note session activity: %s", exc)

    def prolong(self, session: ProfileSession) -> bool:
        """Slide a remembered session. True when its cookie must be sent again so both end on the same day."""
        now = self.clock()
        if not session.remembered or datetime.fromisoformat(session.expires_at) > now + REMEMBERED_FOR - PROLONG_AFTER:
            return False
        with transaction(self.conn):
            updated = self.conn.execute("UPDATE profile_sessions SET expires_at = ? WHERE id = ?",
                                        ((now + REMEMBERED_FOR).isoformat(), session.id)).rowcount
        return updated > 0

    def of_profile(self, profile_id: str) -> list[ProfileSession]:
        rows = self.conn.execute(
            f"{_SESSION} WHERE s.profile_id = ? AND s.expires_at > ? ORDER BY s.created_at",
            (profile_id, self.clock().isoformat())).fetchall()
        return [self._session(row) for row in rows]

    def end(self, token: str | None) -> None:
        if not token:
            return
        with transaction(self.conn):
            self.conn.execute("DELETE FROM profile_sessions WHERE token_hash = ?", (token_hash(token),))

    def end_one(self, session_id: str, *, profile_id: str) -> bool:
        with transaction(self.conn):
            return self.conn.execute("DELETE FROM profile_sessions WHERE id = ? AND profile_id = ?",
                                     (session_id, profile_id)).rowcount > 0
