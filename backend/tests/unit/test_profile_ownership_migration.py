"""Migration 0029 (ADR 0006): a library from before accounts keeps every row, and its first account owns them."""
import json
import sqlite3
from contextlib import closing

import pytest

from oneshelf.db.connection import open_database
from oneshelf.db.migrate import migrate
from oneshelf.db.schema import MIGRATIONS

BEFORE = tuple(m for m in MIGRATIONS if m.version < 29)
T = "2026-05-01T08:00:00+00:00"
REBUILT = ("shelf_entries", "reading_state", "reading_bookmarks", "reading_highlights", "reading_activity",
           "work_notes", "tags", "collections", "follows")
THROUGH_A_PARENT = ("work_tags", "collection_works", "follow_baselines", "follow_baseline_units", "release_events")


def _rows(conn, table, columns=None):
    columns = columns or [c["name"] for c in conn.execute(f"PRAGMA table_info({table})")]
    return sorted((tuple(row) for row in conn.execute(f"SELECT {', '.join(columns)} FROM {table}")), key=repr), columns


@pytest.fixture
def old_library(tmp_path):
    """A database at version 28 with something in every table the migration touches, odd values included."""
    path = tmp_path / "oneshelf.db"
    migrate(path, BEFORE, snapshot_dir=tmp_path / "snapshots")
    conn = open_database(path)
    run = conn.execute
    for n in (1, 2, 3):
        run("INSERT INTO works (id, display_title, content_type, created_at, updated_at) VALUES (?,?,?,?,?)",
            (f"w{n}", f"Work {n}", "manga", T, T))
        run("INSERT INTO source_tracks (id, work_id, source_id, language, kind, created_at) VALUES (?,?,?,?,?,?)",
            (f"t{n}", f"w{n}", "src", "en", "source", T))
        run("INSERT INTO reading_units (id, track_id, source_order, source_unit_key, first_seen_at)"
            " VALUES (?,?,?,?,?)",
            (f"u{n}", f"t{n}", n, f"key-{n}", T))
    run("INSERT INTO shelf_entries VALUES ('w1', ?, 1, 0, NULL)", (T,))
    run("INSERT INTO shelf_entries VALUES ('w2', ?, 0, 1, ?)", (T, T))
    run("INSERT INTO reading_state VALUES ('u1', 'partial', '{\"page\": 4}', 0.25, 7, ?)", (T,))
    run("INSERT INTO reading_state VALUES ('u2', 'unread', NULL, NULL, 0, ?)", (T,))
    run("INSERT INTO reading_bookmarks (id, reading_unit_id, locator_json, locator_key, label, created_at, operation_id)"
        " VALUES ('b1', 'u1', '{}', 'k', NULL, ?, 'op1'), ('b2', 'u1', '{}', 'k2', 'here', ?, NULL)", (T, T))
    run("INSERT INTO reading_highlights (id, reading_unit_id, locator_json, text, colour, created_at, operation_id)"
        " VALUES ('h1', 'u1', '{}', 'نص عربي', 'blue', ?, 'op2')", (T,))
    run("INSERT INTO reading_activity VALUES ('2026-05-01T08'), ('2026-05-02T21')")
    run("INSERT INTO work_notes VALUES ('w1', 9, 'mine', ?, ?), ('w3', NULL, 'only a note', ?, ?)", (T, T, T, T))
    run("INSERT INTO tags VALUES ('g1', 'Cosy', '#fff', ?), ('g2', 'later', NULL, ?)", (T, T))
    run("INSERT INTO work_tags VALUES ('w1', 'g1', ?), ('w2', 'g1', ?)", (T, T))
    run("INSERT INTO collections VALUES ('c1', 'Shelf A', 0, NULL, ?, ?), ('c2', 'Smart', 1, '{\"q\": 1}', ?, ?)",
        (T, T, T, T))
    run("INSERT INTO collection_works VALUES ('c1', 'w1', ?)", (T,))
    run("INSERT INTO follows (id, work_id, language, preferred_source_id, track_id, last_attempted_at, created_at,"
        " next_check_at, last_error_category, auto_download) VALUES ('f1','w1','en','src','t1',?,?,?,'transport',1)",
        (T, T, T))
    run("INSERT INTO follow_baselines VALUES ('fb1', 'f1', 'first_follow', 't1', ?)", (T,))
    run("INSERT INTO follow_baseline_units VALUES ('fb1', 'key-1')")
    run("INSERT INTO release_events VALUES ('r1','f1','w1','t1','key-2','u1','NEW_RELEASE',?,0)", (T,))
    for ident, key, seen in (("n1", "new-release:w1", 1), ("n2", "download-failed:u1", 0),
                             ("n3", "storage-low:root", 1), ("n4", "source-auth:src", 0)):
        run("INSERT INTO notifications (id, dedupe_key, class, state, seen, count, payload_json, created_at, updated_at)"
            " VALUES (?,?, 'important', 'active', ?, 3, '{}', ?, ?)", (ident, key, seen, T, T))
    for scope, scope_id, key, value in (
            ("global", "", "goals.books_per_year", 24), ("global", "", "reader.preload_next", 3),
            ("global", "", "reader.auto_download.mode", "following"), ("global", "", "notifications.source_recovered", True),
            ("global", "", "extraction.mode", "ask"), ("global", "", "downloads.keep_partial_on_cancel", True),
            ("global", "", "access.lan_trusted", True), ("source", "src", "extraction.method", "api")):
        run("INSERT INTO settings VALUES (?,?,?,?,?)", (scope, scope_id, key, json.dumps(value), T))
    run("INSERT INTO download_batches (id, created_at, updated_at) VALUES ('d1', ?, ?)", (T, T))
    yield path, conn
    conn.close()


def _upgrade(path, conn):
    conn.close()
    assert 29 in migrate(path, MIGRATIONS, snapshot_dir=path.parent / "snapshots")
    return open_database(path)


def test_every_row_survives_as_it_was_and_belongs_to_the_first_account(old_library):
    path, conn = old_library
    before = {table: _rows(conn, table) for table in (*REBUILT, *THROUGH_A_PARENT)}
    assert all(rows for rows, _ in before.values()), "an empty table would prove nothing"
    with closing(_upgrade(path, conn)) as new:
        for table, (rows, columns) in before.items():
            assert _rows(new, table, columns)[0] == rows, table
        for table in REBUILT:
            assert {r[0] for r in new.execute(f"SELECT DISTINCT profile_id FROM {table}")} == {"first"}, table
        assert new.execute("SELECT profile_id FROM download_batches").fetchone()[0] == "first"
        assert new.execute("PRAGMA foreign_key_check").fetchall() == []
        assert new.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert new.execute("PRAGMA foreign_keys").fetchone()[0] == 1


def test_an_owner_is_never_assumed(old_library):
    """No default: a statement that forgets the owner fails, where a default would hand the row to somebody."""
    path, conn = old_library
    with closing(_upgrade(path, conn)) as new:
        for table in (*REBUILT, "profile_settings", "notification_seen"):
            column = next(c for c in new.execute(f"PRAGMA table_info({table})") if c["name"] == "profile_id")
            assert (column["notnull"], column["dflt_value"]) == (1, None), table
        with pytest.raises(sqlite3.IntegrityError):
            new.execute("INSERT INTO shelf_entries (work_id, added_at) VALUES ('w3', ?)", (T,))


def test_two_people_can_hold_the_same_work_tag_and_mark(old_library):
    path, conn = old_library
    with closing(_upgrade(path, conn)) as new:
        new.execute("INSERT INTO profiles (id, name, created_at, updated_at) VALUES ('p2', 'Sara', ?, ?)", (T, T))
        new.execute("INSERT INTO shelf_entries (profile_id, work_id, added_at) VALUES ('p2', 'w1', ?)", (T,))
        new.execute("INSERT INTO tags (id, profile_id, name, created_at) VALUES ('g9', 'p2', 'cosy', ?)", (T,))
        new.execute("INSERT INTO reading_bookmarks (id, profile_id, reading_unit_id, locator_json, locator_key,"
                    " created_at, operation_id) VALUES ('b9', 'p2', 'u1', '{}', 'k', ?, 'op1')", (T,))
        new.execute("INSERT INTO follows (id, profile_id, work_id, language, preferred_source_id, track_id, created_at)"
                    " VALUES ('f9', 'p2', 'w1', 'en', 'src', 't1', ?)", (T,))
        for statement in ("INSERT INTO tags (id, profile_id, name, created_at) VALUES ('gx', 'p2', 'COSY', 'x')",
                          "INSERT INTO shelf_entries (profile_id, work_id, added_at) VALUES ('p2', 'w1', 'x')"):
            with pytest.raises(sqlite3.IntegrityError):
                new.execute(statement)


def test_notices_are_sorted_into_mine_and_the_households_and_keep_what_was_seen(old_library):
    path, conn = old_library
    with closing(_upgrade(path, conn)) as new:
        assert {r["id"]: r["profile_id"] for r in new.execute("SELECT id, profile_id FROM notifications")} == {
            "n1": "first", "n2": "first", "n3": None, "n4": None}
        assert [tuple(r) for r in new.execute("SELECT profile_id, notification_id, seen_at, cleared_at"
                                              " FROM notification_seen ORDER BY notification_id")] == [
            ("first", "n1", T, None), ("first", "n3", T, None)]
        assert {r[0] for r in new.execute("SELECT count FROM notifications")} == {3}
        insert = ("INSERT INTO notifications (id, profile_id, dedupe_key, class, created_at, updated_at)"
                  " VALUES (?, ?, ?, 'important', 'x', 'x')")
        for ident, owner, key in (("x1", "first", "new-release:w1"), ("x2", None, "storage-low:root")):
            with pytest.raises(sqlite3.IntegrityError):       # still one notice per problem, for a NULL owner too
                new.execute(insert, (ident, owner, key))


def test_only_personal_settings_move_to_the_first_account(old_library):
    path, conn = old_library
    with closing(_upgrade(path, conn)) as new:
        assert {r["key"]: json.loads(r["value_json"]) for r in new.execute("SELECT * FROM profile_settings")} == {
            "goals.books_per_year": 24, "reader.preload_next": 3, "reader.auto_download.mode": "following",
            "notifications.source_recovered": True}
        assert {(r["scope"], r["key"]) for r in new.execute("SELECT * FROM settings")} == {
            ("global", "extraction.mode"), ("global", "downloads.keep_partial_on_cancel"),
            ("global", "access.lan_trusted"), ("source", "extraction.method")}


def test_removing_an_account_removes_what_was_theirs_and_nothing_else(old_library):
    path, conn = old_library
    with closing(_upgrade(path, conn)) as new:
        new.execute("INSERT INTO profiles (id, name, created_at, updated_at) VALUES ('p2', 'Sara', ?, ?)", (T, T))
        new.execute("INSERT INTO shelf_entries (profile_id, work_id, added_at) VALUES ('p2', 'w1', ?)", (T,))
        shared = {t: new.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
                  for t in ("works", "source_tracks", "reading_units", "download_batches")}
        new.execute("DELETE FROM profiles WHERE id = 'first'")
        for table in (*REBUILT, *THROUGH_A_PARENT, "profile_settings", "notification_seen"):
            expected = 1 if table == "shelf_entries" else 0
            assert new.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == expected, table
        assert {t: new.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in shared} == shared
        assert new.execute("SELECT profile_id FROM download_batches").fetchone()[0] is None
        assert {r["id"] for r in new.execute("SELECT id FROM notifications")} == {"n3", "n4"}
        assert new.execute("PRAGMA foreign_key_check").fetchall() == []


def test_the_indexes_of_the_rebuilt_tables_are_there_again(old_library):
    path, conn = old_library
    names = f"SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND tbl_name IN ({','.join('?' * 10)})"
    before = {r[0] for r in conn.execute(names, (*REBUILT, "notifications"))}
    with closing(_upgrade(path, conn)) as new:
        after = {r[0] for r in new.execute(names, (*REBUILT, "notifications"))}
    assert before and before <= after
