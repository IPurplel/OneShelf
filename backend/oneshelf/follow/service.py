"""Follow and new-release detection (Master §20; INV-09).

Follow binds Work + Language + Preferred Source + Source Track. Detection compares the last Trusted
Catalog with the follow baseline: never max numbers, never numeric gaps. Metadata changes, reordering
and a unit disappearing and returning are not new releases. Nothing is downloaded automatically unless the
person turns that on for a Follow (ADR 0005); the runner then queues exactly the new releases it reported.

A Follow is one person's (ADR 0006): its baseline, its releases and what they have seen are theirs. What the
source's catalog says is the household's, so the runner asks for it once and compares the answer with each Follow on it.
"""
from __future__ import annotations

import random
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from collections import OrderedDict

from oneshelf.catalog.trust import CatalogTrust
from oneshelf.db.connection import transaction
from oneshelf.domain.clock import utcnow_iso
from oneshelf.domain.ids import new_id
from oneshelf.settings.defaults import DEFAULTS

JITTER_SECONDS = 3600
FIRST_CHECK_DELAY = timedelta(minutes=1)
# A Follow made before its track has a trusted catalog has no baseline yet. The first check that finds one
# sets it silently, so the catalog's existing units are never reported as new (§20 First Follow, I-100).
PENDING = "pending"


@dataclass(frozen=True)
class FollowRecord:
    id: str
    work_id: str
    language: str
    source_id: str
    track_id: str
    baseline_units: int
    baseline_kind: str


@dataclass(frozen=True)
class FollowStatus:
    work_id: str
    track_id: str
    source_id: str
    language: str
    state: str  # up_to_date | new_releases | degraded | catalog_suspicious | checking
    last_attempted_at: str | None
    last_successful_at: str | None
    unseen_releases: int
    baseline_pending: bool = False
    auto_download: bool = False


@dataclass(frozen=True)
class CheckOutcome:
    work_id: str
    state: str
    new_units: list[dict]


@dataclass(frozen=True)
class FreshWork:
    work_id: str
    title: str
    content_type: str | None
    count: int
    newest_at: str


# A release is new to the person who follows it until they have seen it or opened the chapter.
FRESH_RELEASES = ("follows f JOIN release_events r ON r.follow_id = f.id AND r.seen = 0"
                  " LEFT JOIN reading_state rs ON rs.reading_unit_id = r.reading_unit_id AND rs.profile_id = f.profile_id")
STILL_FRESH = "coalesce(rs.read_state, 'unread') = 'unread'"


def fresh_works(conn: sqlite3.Connection, *, profile_id: str, limit: int = -1) -> list[FreshWork]:
    """The Works this person follows that have new chapters, the newest first."""
    return [FreshWork(**row) for row in conn.execute(
        "SELECT w.id AS work_id, w.display_title AS title, w.content_type, count(*) AS count,"
        f" max(r.detected_at) AS newest_at FROM {FRESH_RELEASES} JOIN works w ON w.id = f.work_id"
        f" WHERE f.profile_id = ? AND {STILL_FRESH} GROUP BY w.id ORDER BY newest_at DESC, w.id LIMIT ?",
        (profile_id, limit))]


class FollowService:
    def __init__(self, conn: sqlite3.Connection, catalog: CatalogTrust, *, events=None,
                 rng: random.Random | None = None) -> None:
        self.conn = conn
        self.catalog = catalog
        self.events = events
        self.rng = rng or random.Random()
        self._undo: OrderedDict[str, dict] = OrderedDict()

    # -- helpers ----------------------------------------------------------------------------------

    def row(self, work_id: str, language: str | None = None, *, profile_id: str) -> sqlite3.Row | None:
        # Legacy work-only callers consistently select the earliest follow.
        return self.conn.execute(
            "SELECT * FROM follows WHERE profile_id = ? AND work_id = ? AND (? IS NULL OR language = ?)"
            " ORDER BY created_at, language, id LIMIT 1", (profile_id, work_id, language, language)).fetchone()

    def _followed(self, work_id: str, language: str | None, profile_id: str) -> sqlite3.Row:
        row = self.row(work_id, language, profile_id=profile_id)
        if row is None:
            raise ValueError("this work is not followed")
        return row

    def _validate_track(self, work_id: str, language: str, source_id: str, track_id: str) -> None:
        if self.conn.execute(
            "SELECT 1 FROM source_tracks WHERE id = ? AND work_id = ? AND language = ?"
            " AND source_id = ? AND availability != 'unavailable'",
            (track_id, work_id, language, source_id)).fetchone() is None:
            raise ValueError("the selected track does not match this work, language and source")

    def _emit(self, event: str, payload: dict, *, profile_id: str) -> None:
        if self.events is not None:
            self.events.publish(event, payload, profile_id=profile_id)

    def next_check_delay(self) -> timedelta:
        """~12 hours with jitter so followed sources are not checked in bursts (§20, §42)."""
        return DEFAULTS.follow.check_interval + timedelta(seconds=self.rng.uniform(0, JITTER_SECONDS))

    def _schedule(self, follow_id: str, *, first: bool = False) -> None:
        # A new or re-pointed Follow is checked within minutes, not half a day later: until then it can only say
        # "checking". It is never immediate, so a manual check made right away is the one that reports.
        delay = FIRST_CHECK_DELAY if first else self.next_check_delay()
        due = (datetime.now(UTC) + delay).isoformat()
        self.conn.execute("UPDATE follows SET next_check_at = ? WHERE id = ?", (due, follow_id))

    def _baseline(self, follow_id: str, track_id: str, kind: str) -> tuple[int, str]:
        """Set the baseline from the trusted catalog; without one the baseline stays pending (I-100)."""
        trusted = self.catalog.trusted_catalog(track_id)
        self.conn.execute("DELETE FROM follow_baseline_units WHERE baseline_id IN"
                          " (SELECT id FROM follow_baselines WHERE follow_id = ?)", (follow_id,))
        self.conn.execute("DELETE FROM follow_baselines WHERE follow_id = ?", (follow_id,))
        if trusted is None:
            return 0, PENDING
        keys = trusted.unit_keys
        baseline_id, now = new_id(), utcnow_iso()
        self.conn.execute("INSERT INTO follow_baselines (id, follow_id, kind, track_id, created_at) VALUES (?,?,?,?,?)",
                          (baseline_id, follow_id, kind, track_id, now))
        self.conn.executemany("INSERT OR IGNORE INTO follow_baseline_units (baseline_id, unit_key) VALUES (?, ?)",
                              [(baseline_id, key) for key in keys])
        return len(keys), kind

    def _baseline_keys(self, follow_id: str) -> set[str]:
        return {r[0] for r in self.conn.execute(
            "SELECT u.unit_key FROM follow_baseline_units u JOIN follow_baselines b ON b.id = u.baseline_id"
            " WHERE b.follow_id = ?", (follow_id,))}

    def _baseline_kind(self, follow_id: str) -> str:
        row = self.conn.execute("SELECT kind FROM follow_baselines WHERE follow_id = ?", (follow_id,)).fetchone()
        return row[0] if row else PENDING

    # -- lifecycle --------------------------------------------------------------------------------

    def follow(self, work_id: str, *, language: str, source_id: str, track_id: str, profile_id: str) -> FollowRecord:
        self._validate_track(work_id, language, source_id, track_id)
        follow_id, now = new_id(), utcnow_iso()
        with transaction(self.conn):
            existing = self.row(work_id, language, profile_id=profile_id)
            if existing and existing["preferred_source_id"] == source_id and existing["track_id"] == track_id:
                return FollowRecord(existing["id"], work_id, language, source_id, track_id,
                                    len(self._baseline_keys(existing["id"])), self._baseline_kind(existing["id"]))
            self.conn.execute(
                "INSERT INTO follows (id, profile_id, work_id, language, preferred_source_id, track_id, created_at)"
                " VALUES (?,?,?,?,?,?,?) ON CONFLICT (profile_id, work_id, language) DO UPDATE SET"
                " preferred_source_id=excluded.preferred_source_id, track_id=excluded.track_id",
                (follow_id, profile_id, work_id, language, source_id, track_id, now))
            row = self.row(work_id, language, profile_id=profile_id)
            count, kind = self._baseline(row["id"], track_id, "first_follow")
            self._schedule(row["id"], first=True)
        self._emit("follow.changed", {"work_id": work_id, "action": "followed"}, profile_id=profile_id)
        return FollowRecord(row["id"], work_id, language, source_id, track_id, count, kind)

    def unfollow(self, work_id: str, *, profile_id: str, language: str | None = None) -> str:
        row = self._followed(work_id, language, profile_id)
        token = new_id()
        self._undo[token] = {"row": dict(row), "baseline": sorted(self._baseline_keys(row["id"])),
                             "kind": self._baseline_kind(row["id"])}
        while len(self._undo) > 100:
            self._undo.popitem(last=False)
        with transaction(self.conn):
            self.conn.execute("DELETE FROM release_events WHERE follow_id = ?", (row["id"],))
            self.conn.execute("DELETE FROM follow_baseline_units WHERE baseline_id IN"
                              " (SELECT id FROM follow_baselines WHERE follow_id = ?)", (row["id"],))
            self.conn.execute("DELETE FROM follow_baselines WHERE follow_id = ?", (row["id"],))
            self.conn.execute("DELETE FROM follows WHERE id = ?", (row["id"],))
        self._emit("follow.changed", {"work_id": work_id, "action": "unfollowed", "undo_token": token},
                   profile_id=profile_id)
        return token

    def undo_unfollow(self, token: str, *, profile_id: str) -> FollowRecord:
        saved = self._undo.get(token)
        if saved is None or saved["row"]["profile_id"] != profile_id:
            raise ValueError("this undo is no longer available")
        del self._undo[token]
        row, keys = saved["row"], saved["baseline"]
        with transaction(self.conn):
            self.conn.execute(
                "INSERT INTO follows (id, profile_id, work_id, language, preferred_source_id, track_id,"
                " last_attempted_at, last_successful_at, next_check_at, created_at, auto_download)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (row["id"], profile_id, row["work_id"], row["language"], row["preferred_source_id"], row["track_id"],
                 row["last_attempted_at"], row["last_successful_at"], row["next_check_at"], row["created_at"],
                 row.get("auto_download", 0)))
            if saved["kind"] != PENDING:          # a pending baseline is restored as pending: no row
                baseline_id = new_id()
                self.conn.execute("INSERT INTO follow_baselines (id, follow_id, kind, track_id, created_at)"
                                  " VALUES (?,?,?,?,?)", (baseline_id, row["id"], saved["kind"], row["track_id"],
                                                         utcnow_iso()))
                self.conn.executemany("INSERT OR IGNORE INTO follow_baseline_units (baseline_id, unit_key)"
                                      " VALUES (?, ?)", [(baseline_id, key) for key in keys])
        self._emit("follow.changed", {"work_id": row["work_id"], "action": "restored"}, profile_id=profile_id)
        return FollowRecord(row["id"], row["work_id"], row["language"], row["preferred_source_id"], row["track_id"],
                            len(keys), saved["kind"])

    def change_preferred_source(self, work_id: str, *, source_id: str, track_id: str, profile_id: str,
                                language: str | None = None) -> FollowRecord:
        """A Source Change Baseline prevents reporting the new source's whole catalog as new (§20)."""
        row = self._followed(work_id, language, profile_id)
        self._validate_track(work_id, row["language"], source_id, track_id)
        with transaction(self.conn):
            self.conn.execute("UPDATE follows SET preferred_source_id = ?, track_id = ? WHERE id = ?",
                              (source_id, track_id, row["id"]))
            self.conn.execute("DELETE FROM release_events WHERE follow_id = ?", (row["id"],))
            count, kind = self._baseline(row["id"], track_id, "source_change")
            self._schedule(row["id"], first=True)
        self._emit("follow.changed", {"work_id": work_id, "action": "source_changed", "source_id": source_id},
                   profile_id=profile_id)
        return FollowRecord(row["id"], work_id, row["language"], source_id, track_id, count, kind)

    # -- checking ---------------------------------------------------------------------------------

    def record_attempt(self, follow_id: str, *, successful: bool, category: str | None = None) -> None:
        now = utcnow_iso()
        with transaction(self.conn):
            if successful:
                self.conn.execute("UPDATE follows SET last_attempted_at = ?, last_successful_at = ?,"
                                  " last_error_category = NULL WHERE id = ?", (now, now, follow_id))
            else:
                self.conn.execute("UPDATE follows SET last_attempted_at = ?, last_error_category = ? WHERE id = ?",
                                  (now, category, follow_id))
            self._schedule(follow_id)

    def check(self, work_id: str, *, profile_id: str, language: str | None = None) -> CheckOutcome:
        """Compare the last Trusted Catalog with the baseline; suspicious or incomplete states report nothing."""
        row = self._followed(work_id, language, profile_id)
        track_id = row["track_id"]
        if self.catalog.suspicious_candidate(track_id) is not None:
            self.record_attempt(row["id"], successful=False, category="catalog_suspicious")
            return CheckOutcome(work_id, "catalog_suspicious", [])
        trusted = self.catalog.trusted_catalog(track_id)
        if trusted is None:
            self.record_attempt(row["id"], successful=False, category="no_trusted_catalog")
            return CheckOutcome(work_id, "degraded", [])
        if self._baseline_kind(row["id"]) == PENDING:
            # The first trusted catalog since the Follow: it becomes the baseline, and nothing in it is new.
            with transaction(self.conn):
                self._baseline(row["id"], track_id, "first_follow")
            self.record_attempt(row["id"], successful=True)
            return CheckOutcome(work_id, "up_to_date", [])
        known = self._baseline_keys(row["id"]) | {
            r[0] for r in self.conn.execute("SELECT unit_key FROM release_events WHERE follow_id = ?", (row["id"],))}
        new_keys = [key for key in trusted.unit_keys if key not in known]
        now = utcnow_iso()
        events = []
        with transaction(self.conn):
            for key in new_keys:
                unit = self.conn.execute("SELECT id, raw_title, source_number FROM reading_units"
                                         " WHERE track_id = ? AND source_unit_key = ?", (track_id, key)).fetchone()
                event_id = new_id()
                self.conn.execute(
                    "INSERT INTO release_events (id, follow_id, work_id, track_id, unit_key, reading_unit_id,"
                    " kind, detected_at) VALUES (?,?,?,?,?,?, 'NEW_RELEASE', ?)"
                    " ON CONFLICT (follow_id, unit_key) DO NOTHING",
                    (event_id, row["id"], work_id, track_id, key, unit["id"] if unit else None, now))
                events.append({"unit_key": key, "reading_unit_id": unit["id"] if unit else None,
                               "title": unit["raw_title"] if unit else None,
                               "number": unit["source_number"] if unit else None})
        self.record_attempt(row["id"], successful=True)
        if events:
            self._emit("follow.releases", {"work_id": work_id, "count": len(events)}, profile_id=profile_id)
        return CheckOutcome(work_id, "new_releases" if events else "up_to_date", events)

    def status(self, work_id: str, *, profile_id: str, language: str | None = None) -> FollowStatus | None:
        row = self.row(work_id, language, profile_id=profile_id)
        if row is None:
            return None
        unseen = self.conn.execute(f"SELECT count(*) FROM {FRESH_RELEASES} WHERE f.id = ? AND f.profile_id = ?"
                                   f" AND {STILL_FRESH}", (row["id"], profile_id)).fetchone()[0]
        if self.catalog.suspicious_candidate(row["track_id"]) is not None:
            state = "catalog_suspicious"
        elif unseen:
            state = "new_releases"
        elif row["last_attempted_at"] is None:
            state = "checking"          # never asked yet: not a source that stopped answering
        elif row["last_error_category"] or row["last_successful_at"] is None:
            state = "degraded"
        else:
            state = "up_to_date"
        return FollowStatus(work_id, row["track_id"], row["preferred_source_id"], row["language"], state,
                            row["last_attempted_at"], row["last_successful_at"], unseen,
                            baseline_pending=self._baseline_kind(row["id"]) == PENDING,
                            auto_download=bool(row["auto_download"]))

    def set_auto_download(self, work_id: str, *, profile_id: str, language: str | None = None,
                          enabled: bool) -> FollowStatus:
        """Whether this Follow downloads its new releases by itself (ADR 0005). Only what it reports from now
        on is downloaded: turning it on never downloads the catalogue that is already there."""
        row = self._followed(work_id, language, profile_id)
        with transaction(self.conn):
            self.conn.execute("UPDATE follows SET auto_download = ? WHERE id = ?", (int(enabled), row["id"]))
        self._emit("follow.changed", {"work_id": work_id, "action": "auto_download"}, profile_id=profile_id)
        return self.status(work_id, profile_id=profile_id, language=row["language"])

    def due_tracks(self, *, now: str | None = None) -> list[str]:
        """The tracks somebody's check is due for, the longest waiting first. Each once, however many follow it."""
        return [r[0] for r in self.conn.execute(
            "SELECT track_id FROM follows WHERE next_check_at IS NULL OR next_check_at <= ?"
            " GROUP BY track_id ORDER BY min(next_check_at), min(created_at), track_id", (now or utcnow_iso(),))]

    def tracks_of(self, *, profile_id: str) -> list[str]:
        return [r[0] for r in self.conn.execute(
            "SELECT track_id FROM follows WHERE profile_id = ? GROUP BY track_id ORDER BY min(created_at), track_id",
            (profile_id,))]

    def on_track(self, track_id: str) -> list[sqlite3.Row]:
        """Every person's Follow of this track, for the background check that serves them all."""
        return self.conn.execute(
            "SELECT * FROM follows WHERE track_id = ? ORDER BY created_at, profile_id, id", (track_id,)).fetchall()

    def mark_releases_seen(self, work_id: str, *, profile_id: str, language: str | None = None) -> int:
        row = self.row(work_id, language, profile_id=profile_id)
        if row is None:
            return 0
        with transaction(self.conn):
            cursor = self.conn.execute("UPDATE release_events SET seen = 1 WHERE follow_id = ? AND seen = 0",
                                       (row["id"],))
        return cursor.rowcount
