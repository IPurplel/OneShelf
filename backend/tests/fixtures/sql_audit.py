"""Every statement the product runs during the suite says whose rows it means (ADR 0006).

SQLite itself reports which tables and columns a statement touches, so nothing depends on how the SQL is written.
A statement that touches a personal table has to read its `profile_id` and compare it (or write it, for an insert);
one that touches a table owned through another has to do so with the owner. What is meant otherwise is listed below,
by function, with the reason.

Statements are judged on a private, empty copy of the schema, each text once per function: SQLite reports from
inside its connection lock, and some tests share the application's connection between threads.
"""
from __future__ import annotations

import re
import sqlite3
import sys
import tempfile
import threading
from collections import defaultdict
from contextlib import closing
from functools import lru_cache
from pathlib import Path

import oneshelf
from oneshelf.db import connection
from oneshelf.db.migrate import migrate
from oneshelf.db.schema import MIGRATIONS
from oneshelf.profiles.registry import TABLE_OWNERSHIP

PRODUCT = str(Path(oneshelf.__file__).parent)
NAMES_AN_OWNER = re.compile(r"\bprofile_id\b\s*(!?=|IS\b|IN\b)|\bINSERT\s+INTO\s+\w+\s*\([^)]*\bprofile_id\b", re.IGNORECASE)

# These work for the whole household: one source is asked once for everybody, one cover is fetched once.
FOR_EVERYBODY: dict[str, str] = {
    "oneshelf.follow.service.FollowService.due_tracks": "which tracks a source is asked for, once for all who follow",
    "oneshelf.follow.service.FollowService.on_track": "everyone one answer of a source serves; each row has its owner",
    "oneshelf.covers.service.CoverWarmer._on_shelf": "covers of every shelf are kept on the device, once; names nobody",
    "oneshelf.notifications.service.NotificationService.resolve": "a problem that is over is over for all who were told",
    "oneshelf.notifications.service.NotificationService.source_recovered": "asks who turned this notice on, tells each",
    **dict.fromkeys(("oneshelf.downloads.engine.DownloadEngine._runnable_jobs",
                     "oneshelf.downloads.engine.DownloadEngine._waiting_until"), "one queue fetches for everybody"),
    "oneshelf.downloads.engine.DownloadEngine.clear_history": "a manager clears what is finished for everybody",
    **dict.fromkeys(("oneshelf.search.mapping.MappingService._merge_people",
                     "oneshelf.search.mapping.MappingService._split_people", "oneshelf.library.reclassify._merge",
                     "oneshelf.library.reclassify._merge_unit", "oneshelf.library.reclassify._repoint"),
                    "corrects the library for everybody: test_corrections_keep_what_people_made.py"),
}

# These act on one row, or on what belongs to one row, that their caller found by its owner. The expression is the
# condition that has to be there: anything wider in the same function is still found.
_ONE_FOLLOW = (r"\b(follow_id|id) = \?|^INSERT (OR IGNORE )?INTO \w+ \((id, follow_id|baseline_id)\b",
               "the Follow was looked up by its owner, or is one the background check serves")
BY_ID: dict[str, tuple[str, str]] = {
    **{f"oneshelf.follow.service.FollowService.{name}": _ONE_FOLLOW for name in (
        "_schedule", "_baseline", "_baseline_keys", "_baseline_kind", "unfollow", "undo_unfollow", "record_attempt",
        "change_preferred_source", "set_auto_download", "check", "status", "mark_releases_seen")},
    "oneshelf.notifications.service.NotificationService.notify": (
        r"\b(notification_id|id) = \?", "the notice was looked up by its owner and key just before"),
    **{f"oneshelf.downloads.engine.DownloadEngine.{name}": (
        r"\bid = \?", "a batch the handler found with `_may_see`, or one being made for its owner")
       for name in ("asked_by", "batch", "enqueue", "pause", "resume")},
    "oneshelf.downloads.engine.register_download": (r"\bj\.id = \?", "asks who the finished job was for"),
    "oneshelf.api.library.batch_detail": (r"\bid = \?", "the handler refuses a batch that is not theirs first"),
    "oneshelf.api.tags.tag_work": (r"^INSERT INTO work_tags", "the handler refuses a tag that is not theirs first"),
    "oneshelf.api.tags.add_to_collection": (r"^INSERT INTO collection_works",
                                            "the handler refuses a collection that is not theirs first"),
}

# Migrations rebuild whole tables, and a backup or a restore is of the whole household: they have their own proofs
# (test_profile_ownership_migration.py, test_backup_for_several_people.py).
WHOLE_DATABASE = ("oneshelf.db.migrate", "oneshelf.backup.service", "oneshelf.restore.service")


def _owner(table: str) -> str | None:
    """The table whose `profile_id` says whose a row of `table` is; None if nobody's."""
    rule = TABLE_OWNERSHIP.get(table)
    while rule is not None and rule.kind == "through":
        table, rule = rule.parent, TABLE_OWNERSHIP.get(rule.parent)
    return table if rule is not None and rule.kind in ("personal", "mixed") else None


class _Schema:
    """An empty library that only ever explains statements."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(":memory:", check_same_thread=False, cached_statements=0)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schema.db"
            migrate(path, MIGRATIONS, snapshot_dir=Path(directory) / "snapshots")
            with closing(sqlite3.connect(path)) as source:
                source.backup(self._conn)
        self._touched: dict[str, set[str]] = defaultdict(set)
        self._inserted: set[str] = set()
        self._conn.set_authorizer(self._note)

    def _note(self, action, first, second, _database, _trigger) -> int:
        if action in (sqlite3.SQLITE_READ, sqlite3.SQLITE_UPDATE):
            self._touched[first].add(second)
        elif action in (sqlite3.SQLITE_INSERT, sqlite3.SQLITE_DELETE):
            self._touched[first]
            if action == sqlite3.SQLITE_INSERT:
                self._inserted.add(first)
        return sqlite3.SQLITE_OK

    @lru_cache(maxsize=None)  # noqa: B019 - there is one, for as long as the suite runs
    def unscoped(self, sql: str) -> tuple[str, ...]:
        """The personal tables `sql` uses without saying whose rows it means."""
        with self._lock:
            self._touched.clear()
            self._inserted.clear()
            try:
                self._conn.execute(f"EXPLAIN {sql}")
            except sqlite3.ProgrammingError:
                pass                                    # its values are missing: it was understood, and is not run
            named = NAMES_AN_OWNER.search(sql) is not None
            return tuple(sorted(
                table for table in self._touched if (owner := _owner(table)) is not None
                and not (named and (table in self._inserted or "profile_id" in self._touched.get(owner, ())))))


_schema = lru_cache(maxsize=None)(_Schema)
_PERSONAL = re.compile(r"\b(" + "|".join(table for table in TABLE_OWNERSHIP if _owner(table)) + r")\b", re.IGNORECASE)
_seen: set[tuple[str, str]] = set()
_findings: list[str] = []


def judge(where: str, sql: str) -> None:
    """Record what is wrong with `sql`, run by the function `where`."""
    where = where.split(".<locals>")[0]
    if (where, sql) in _seen or where.startswith(WHOLE_DATABASE) or not _PERSONAL.search(sql):
        return
    _seen.add((where, sql))
    tables = _schema().unscoped(sql)
    if not tables or where in FOR_EVERYBODY or (where in BY_ID and re.search(BY_ID[where][0], sql)):
        return
    _findings.append(f"{where} does not say whose {', '.join(tables)}: {' '.join(sql.split())[:300]}")


def take_findings() -> list[str]:
    found = list(_findings)
    _findings.clear()
    return found


class AuditedConnection(connection.Connection):
    """What `open_database` returns while the suite runs."""

    def _judge(self, sql: str) -> None:
        caller = sys._getframe(2)
        if caller.f_code.co_filename.startswith(PRODUCT):
            judge(f"{caller.f_globals['__name__']}.{caller.f_code.co_qualname}", sql)

    def execute(self, sql, *args):
        self._judge(sql)
        return super().execute(sql, *args)

    def executemany(self, sql, *args):
        self._judge(sql)
        return super().executemany(sql, *args)


def install() -> None:
    connection.Connection = AuditedConnection
