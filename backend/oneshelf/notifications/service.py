"""In-app notifications and Needs Attention (Master §30, §35, §44; INV-22).

A notice is one person's or the household's (ADR 0006); whether it was seen or cleared is always personal.
One notification per logical problem (mandatory dedupe keys), Seen/Unseen kept separate from reading
state, resolved items linger about an hour, history is bounded, and background noise never notifies.
There are no browser notifications in v1 (§30, §49).
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from oneshelf.db.connection import transaction
from oneshelf.domain.ids import new_id
from oneshelf.settings.defaults import DEFAULTS

IMPORTANT = "important"
INFORMATIONAL = "informational"
ATTENTION_PREFIXES = ("source-auth:", "storage-low:", "download-failed:", "catalog-suspicious:",
                      "source-bootstrap:")
NEVER_NOTIFY = {"retry_succeeded", "health_probe", "cache_cleanup", "page_repaired", "temporary_timeout",
                "download_progress", "backup_success"}
ACCOUNT_PASSWORD = "account-password"
# A notice its reader cannot put away: whoever could is not yet known to be the person it is for.
HELD = "coalesce(json_extract(payload_json, '$.data.held'), 0)"
OPENINGS_KEPT = 20
# For a row `n` of notifications that is the household's, and two times the id of who asks. What only a manager can put
# right is told to managers. Who follows something a source keeps until somebody signs in there is told that much.
MANAGES = "EXISTS (SELECT 1 FROM profiles m WHERE m.id = ? AND m.is_manager)"
CONCERNS = (f"({MANAGES} OR EXISTS (SELECT 1 FROM follows f JOIN source_tracks t ON t.id = f.track_id"
            " WHERE f.profile_id = ? AND n.dedupe_key = 'source-auth:' || t.source_id))")


@dataclass(frozen=True)
class Notification:
    id: str
    dedupe_key: str
    notification_class: str
    state: str
    seen: bool
    count: int
    title: str
    summary: str
    actions: list[str] = field(default_factory=list)
    payload: dict = field(default_factory=dict)
    created_at: str = ""
    updated_at: str = ""


# What a download failure means for the person, by the engine's category. The category itself stays in the
# payload for the interface; it never appears in the sentence.
DOWNLOAD_FAILURE_DEFAULT = "It could not be downloaded. Nothing was saved, and you can try again."
DOWNLOAD_FAILURE_SUMMARIES = {
    "auth_failure": "The source needs you to sign in again before it can be downloaded.",
    "rate_limit": "The source asked OneShelf to slow down. Try again in a little while.",
    "transport": "The source could not be reached. Nothing was saved; try again later.",
    "access_refused": "The source refused to give it. It may now be for members only, or closed to apps.",
    "media_invalid": "The source sent pages that could not be verified, so nothing was saved.",
    "storage_full": "There is not enough free space where downloads are kept.",
    "storage_unavailable": "The storage location cannot be reached right now.",
    "storage_error": "The file could not be written to the storage location.",
    "source_unlinked": "This source no longer lists this work.",
    "format_unavailable": "The source does not offer it in the format you chose.",
    "too_large": "The file is larger than OneShelf accepts.",
    "blocked": "The source sent it from an address OneShelf will not reach.",
}


def _format_releases(units: list[dict]) -> str:
    numbers = [u.get("number") for u in units]
    if all(n is not None and str(n).isdigit() for n in numbers) and len(numbers) > 1:
        values = sorted(int(n) for n in numbers)
        if values[-1] - values[0] == len(values) - 1:
            return f"{len(units)} new releases · Ch. {values[0]}–{values[-1]}"
    labels = [f"Chapter {u['number']}" if u.get("number") else (u.get("title") or "New unit") for u in units]
    return f"{len(units)} new release{'s' if len(units) != 1 else ''} · " + ", ".join(labels)


class NotificationService:
    def __init__(self, conn: sqlite3.Connection, *, events=None,
                 clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self.conn = conn
        self.events = events
        self.clock = clock

    # -- core -------------------------------------------------------------------------------------

    def _now(self) -> str:
        return self.clock().isoformat()

    def _row(self, row: sqlite3.Row) -> None:
        payload = json.loads(row["payload_json"] or "{}")
        return Notification(row["id"], row["dedupe_key"], row["class"], row["state"], bool(row["seen"]), row["count"],
                            payload.get("title", ""), payload.get("summary", ""), payload.get("actions", []),
                            payload.get("data", {}), row["created_at"], row["updated_at"])

    def _mine(self, profile_id: str, condition: str = "1", values: tuple = ()) -> list[Notification]:
        """What this person's list holds, newest first: their own notices and those of the household that concern them,
        without what they cleared. Only whether they saw it is asked, never whether somebody else did."""
        rows = self.conn.execute(
            "SELECT n.*, s.seen_at IS NOT NULL AS seen FROM notifications n LEFT JOIN notification_seen s"
            " ON s.notification_id = n.id AND s.profile_id = ?"
            f" WHERE (n.profile_id = ? OR (n.profile_id IS NULL AND {CONCERNS})) AND s.cleared_at IS NULL AND ({condition})"
            " ORDER BY n.updated_at DESC", (profile_id, profile_id, profile_id, profile_id, *values)).fetchall()
        return [self._row(r) for r in rows]

    @staticmethod
    def should_notify(event_kind: str) -> bool:
        """Background and success noise never becomes a notification (§30.1, §30.4)."""
        return event_kind not in NEVER_NOTIFY

    def notify(self, notification_class: str, *, profile_id: str | None, dedupe_key: str, title: str, summary: str,
               actions: list[str] | None = None, data: dict | None = None, accumulate: bool = True) -> None:
        """Tell one person, or with `profile_id=None` the household, which means its managers (see CONCERNS): what
        concerns the machine, its storage and its sources. What somebody reads is said to that person alone."""
        now = self._now()
        payload = json.dumps({"title": title, "summary": summary, "actions": (actions or [])[:2], "data": data or {}})
        with transaction(self.conn):
            existing = self.conn.execute("SELECT id FROM notifications WHERE profile_id IS ? AND dedupe_key = ?",
                                         (profile_id, dedupe_key)).fetchone()
            if existing is None:
                self.conn.execute(
                    "INSERT INTO notifications (id, profile_id, dedupe_key, class, state, count, payload_json,"
                    " created_at, updated_at) VALUES (?,?,?,?, 'active', 1, ?, ?, ?)",
                    (new_id(), profile_id, dedupe_key, notification_class, payload, now, now))
            else:
                self.conn.execute(
                    "UPDATE notifications SET class = ?, state = 'active', count = count + ?, payload_json = ?,"
                    " updated_at = ?, resolved_at = NULL WHERE id = ?",
                    (notification_class, 1 if accumulate else 0, payload, now, existing["id"]))
                # Who had cleared it from their list hears of it again, as if it were new.
                self.conn.execute("DELETE FROM notification_seen WHERE notification_id = ? AND cleared_at IS NOT NULL",
                                  (existing["id"],))
        self._changed({"dedupe_key": dedupe_key, "class": notification_class}, profile_id)

    def resolve(self, dedupe_key: str) -> None:
        """The problem is over, for everybody who was told of it."""
        now = self._now()
        with transaction(self.conn):
            told = self.conn.execute(
                "UPDATE notifications SET state = 'resolved', resolved_at = ?, updated_at = ?"
                " WHERE dedupe_key = ? AND state = 'active' RETURNING profile_id", (now, now, dedupe_key)).fetchall()
        for row in told:
            self._changed({"dedupe_key": dedupe_key, "state": "resolved"}, row["profile_id"])

    def _changed(self, payload: dict, profile_id: str | None) -> None:
        if self.events is not None:
            # Everybody hears that a list may have changed, and only their own list says whether and how.
            self.events.publish("notifications.changed", payload if profile_id is not None else {}, profile_id=profile_id)

    # -- reads ------------------------------------------------------------------------------------

    def active(self, *, profile_id: str) -> list[Notification]:
        cutoff = (self.clock() - DEFAULTS.notifications.resolved_visible_for).isoformat()
        return self._mine(profile_id, "n.state = 'active' OR (n.state = 'resolved' AND n.resolved_at > ?)", (cutoff,))

    def all(self, *, profile_id: str) -> list[Notification]:
        return self._mine(profile_id)

    def needs_attention(self, *, profile_id: str) -> list[Notification]:
        """A filtered shortcut over unresolved problems this person can act on (§32.2, §44)."""
        open_here = self._mine(profile_id, f"n.state = 'active' AND (n.profile_id IS NOT NULL OR {MANAGES})", (profile_id,))
        return [n for n in open_here if n.dedupe_key.startswith(ATTENTION_PREFIXES)]

    # -- seen / cleanup ----------------------------------------------------------------------------

    def mark_all_seen(self, *, profile_id: str) -> int:
        with transaction(self.conn):
            cursor = self.conn.execute(
                "INSERT INTO notification_seen (profile_id, notification_id, seen_at)"
                " SELECT ?, n.id, ? FROM notifications n"
                f" WHERE (n.profile_id = ? OR (n.profile_id IS NULL AND {CONCERNS})) AND NOT {HELD}"
                " ON CONFLICT (profile_id, notification_id) DO NOTHING",
                (profile_id, self._now(), profile_id, profile_id, profile_id))
        return cursor.rowcount

    def clear_seen(self, *, profile_id: str) -> int:
        """Empty this person's list of what they have seen. The household's notice goes once no manager's list has it."""
        with transaction(self.conn):
            removed = self.conn.execute(
                f"DELETE FROM notifications WHERE profile_id = ? AND NOT {HELD} AND id IN"
                " (SELECT notification_id FROM notification_seen WHERE profile_id = ?)",
                (profile_id, profile_id)).rowcount
            removed += self.conn.execute(
                "UPDATE notification_seen SET cleared_at = ? WHERE profile_id = ? AND cleared_at IS NULL",
                (self._now(), profile_id)).rowcount
            self.conn.execute(
                "DELETE FROM notifications WHERE profile_id IS NULL AND NOT EXISTS (SELECT 1 FROM profiles p"
                " WHERE p.is_manager AND NOT EXISTS (SELECT 1 FROM notification_seen s WHERE s.notification_id = notifications.id"
                " AND s.profile_id = p.id AND s.cleared_at IS NOT NULL))")
        return removed

    def cleanup(self, *, profile_id: str) -> int:
        """Bounded history: 30 days or 500 entries, whichever comes first (§30.15, §42), for this person's notices
        and for the household's. Nobody else's are touched, and a notice that is held stays."""
        cutoff = (self.clock() - DEFAULTS.notifications.history_max_age).isoformat()
        removed = 0
        with transaction(self.conn):
            for owner in (profile_id, None):
                removed += self.conn.execute(f"DELETE FROM notifications WHERE profile_id IS ? AND NOT {HELD} AND updated_at < ?",
                                             (owner, cutoff)).rowcount
                removed += self.conn.execute(
                    f"DELETE FROM notifications WHERE profile_id IS ? AND NOT {HELD} AND id NOT IN (SELECT id FROM notifications"
                    " WHERE profile_id IS ? ORDER BY updated_at DESC LIMIT ?)",
                    (owner, owner, DEFAULTS.notifications.history_max_entries)).rowcount
        return removed

    # -- a password somebody else set --------------------------------------------------------------

    def _password_notice(self, profile_id: str) -> tuple[str, dict] | None:
        """The notice about a manager's password and what it says, while the account has none of its own."""
        row = self.conn.execute("SELECT id, payload_json FROM notifications WHERE profile_id = ? AND dedupe_key = ?"
                                f" AND {HELD}", (profile_id, ACCOUNT_PASSWORD)).fetchone()
        return None if row is None else (row["id"], json.loads(row["payload_json"]))

    def _rewrite_password_notice(self, profile_id: str, **changes) -> None:
        found = self._password_notice(profile_id)
        if found is None:
            return
        notice_id, payload = found
        payload["data"].update(changes)
        with transaction(self.conn):
            self.conn.execute("UPDATE notifications SET payload_json = ?, updated_at = ? WHERE profile_id = ? AND id = ?",
                              (json.dumps(payload), self._now(), profile_id, notice_id))
        self._changed({"dedupe_key": ACCOUNT_PASSWORD, "class": IMPORTANT}, profile_id)

    def password_set_by(self, manager: str, *, profile_id: str) -> None:
        """A password the owner of the account did not choose is something they must be able to see. Whoever set it
        can also enter with it, so the notice is held until the account has a password of its own, and keeps saying
        when the account was opened, also when a manager sets yet another password."""
        found = self._password_notice(profile_id)
        opened = found[1]["data"]["opened_at"] if found else []
        with transaction(self.conn):
            self.conn.execute("DELETE FROM notification_seen WHERE profile_id = ? AND notification_id IN"
                              " (SELECT id FROM notifications WHERE profile_id = ? AND dedupe_key = ?)",
                              (profile_id, profile_id, ACCOUNT_PASSWORD))
        self.notify(IMPORTANT, profile_id=profile_id, dedupe_key=ACCOUNT_PASSWORD,
                    title="A new password was set for you", summary=f"{manager} set a new password for your account.",
                    data={"by": manager, "held": True, "opened_at": opened})

    def account_opened(self, profile_id: str) -> None:
        found = self._password_notice(profile_id)
        if found is not None:
            opened = [*found[1]["data"]["opened_at"], self._now()][-OPENINGS_KEPT:]
            self._rewrite_password_notice(profile_id, opened_at=opened)

    def own_password_set(self, profile_id: str) -> None:
        """The notice stays, and can now be put away like any other."""
        self._rewrite_password_notice(profile_id, held=False)

    # -- typed helpers -----------------------------------------------------------------------------

    def new_releases(self, work_id: str, work_title: str, units: list[dict], *, profile_id: str) -> None:
        self.notify(IMPORTANT, profile_id=profile_id, dedupe_key=f"new-release:{work_id}", title=work_title,
                    summary=_format_releases(units), actions=["view_releases"],
                    data={"work_id": work_id, "units": units}, accumulate=False)

    def download_failed(self, unit_id: str, unit_title: str, *, profile_id: str | None, category: str,
                        work_id: str | None = None, work_title: str | None = None, track_id: str | None = None,
                        source_id: str | None = None) -> None:
        """Which chapter of which work, what went wrong in words, and the ids Open and Retry need (§30.4)."""
        title = f"{unit_title} · {work_title}" if work_title else unit_title
        self.notify(IMPORTANT, profile_id=profile_id, dedupe_key=f"download-failed:{unit_id}", title=title,
                    summary=DOWNLOAD_FAILURE_SUMMARIES.get(category, DOWNLOAD_FAILURE_DEFAULT),
                    actions=["retry", "view"],
                    data={"reading_unit_id": unit_id, "unit_id": unit_id, "work_id": work_id,
                          "track_id": track_id, "source_id": source_id, "category": category})

    def download_succeeded(self, unit_id: str) -> None:
        """A chapter that downloads after all no longer needs attention for having failed before."""
        self.resolve(f"download-failed:{unit_id}")

    def reconnect_required(self, source_id: str, *, detail: str | None = None) -> None:
        self.notify(IMPORTANT, profile_id=None, dedupe_key=f"source-auth:{source_id}", title="Reconnect required",
                    summary=f"{source_id} needs you to sign in again.", actions=["reconnect"],
                    data={"source_id": source_id, "detail": detail})

    def low_storage(self, root_id: str, *, free_bytes: int) -> None:
        self.notify(IMPORTANT, profile_id=None, dedupe_key=f"storage-low:{root_id}", title="Storage is running low",
                    summary=f"{free_bytes} bytes remain. Automatic downloads are paused.",
                    actions=["manage_storage"], data={"storage_root_id": root_id, "free_bytes": free_bytes})

    def storage_unavailable(self, root_id: str, *, name: str | None = None) -> None:
        """§24.6: a location that cannot be reached is not a full one (I-106)."""
        where = f"“{name}”" if name else "The storage location"
        self.notify(IMPORTANT, profile_id=None, dedupe_key=f"storage-unavailable:{root_id}",
                    title="Storage location unavailable",
                    summary=f"{where} cannot be reached, so downloads to it are waiting. Nothing was deleted.",
                    actions=["manage_storage"], data={"storage_root_id": root_id})

    def catalog_suspicious(self, source_id: str, work_title: str, *, profile_id: str) -> None:
        self.notify(IMPORTANT, profile_id=profile_id, dedupe_key=f"catalog-suspicious:{source_id}",
                    title="Source catalog looks unusual",
                    summary=f"OneShelf kept the last trusted catalog for {work_title}.",
                    actions=["view_source"], data={"source_id": source_id})

    def bundled_source_failed(self, source_id: str, detail: str) -> None:
        """An official adapter that ships with OneShelf could not be installed (release requirement).

        Actionable and unresolved, so it belongs in Needs Attention (§44) — and it never blocks the library
        from starting, because local content must not depend on any source (§3.3).
        """
        self.notify(IMPORTANT, profile_id=None, dedupe_key=f"source-bootstrap:{source_id}",
                    title="An official source could not be installed",
                    summary=f"{source_id} is not available. The rest of OneShelf works normally.",
                    actions=["view_source"], data={"source_id": source_id, "detail": detail[:500]},
                    accumulate=False)

    def plugin_update_available(self, source_id: str, version: str) -> None:
        self.notify(INFORMATIONAL, profile_id=None, dedupe_key=f"plugin-update:{source_id}", title="Source update available",
                    summary=f"{source_id} {version} is available.", actions=["review_update"],
                    data={"source_id": source_id, "version": version})

    def source_recovered(self, source_id: str) -> None:
        """§30.10: a source coming back is good news, not an interruption. Silent for who did not ask for it."""
        for (profile_id,) in self.conn.execute(
                "SELECT profile_id FROM profile_settings WHERE key = 'notifications.source_recovered'"
                " AND value_json = 'true'").fetchall():
            self.notify(INFORMATIONAL, profile_id=profile_id, dedupe_key=f"source-recovered:{source_id}",
                        title="Source recovered", summary=f"{source_id} is working again.",
                        data={"source_id": source_id})
