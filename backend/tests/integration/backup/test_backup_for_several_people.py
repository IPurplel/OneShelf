"""ADR 0006: a backup carries everybody's rows and nobody's way in; a restore never opens an account."""
import sqlite3
import zipfile
from contextlib import closing
from pathlib import Path

import pytest

from oneshelf.backup.service import BackupService
from oneshelf.db.connection import open_database
from oneshelf.db.migrate import migrate
from oneshelf.db.schema import MIGRATIONS
from oneshelf.domain.clock import utcnow_iso
from oneshelf.restore.service import RestoreService

from ...fixtures.people import FIRST, add_person

NOW = utcnow_iso()
SARA = "sara"
BOTH_WAYS = pytest.mark.parametrize("mode", ["merge", "replace"])


def backups(library, clock):
    return BackupService(library.conn, library.path / "data" / "oneshelf.db", backup_dir=library.path / "backups",
                         clock=lambda: clock["now"])


def restore(library, clock, path, mode):
    return RestoreService(library.conn, library.path / "data" / "oneshelf.db",
                          backups=backups(library, clock)).restore(path, mode=mode)


def q(conn, sql, *values):
    return [tuple(row) for row in conn.execute(sql, values)]


def protect(conn, profile_id, phc="$argon2id$the-hash"):
    conn.execute("UPDATE profiles SET is_protected = 1 WHERE id = ?", (profile_id,))
    conn.execute("INSERT INTO profile_secrets (profile_id, phc, updated_at) VALUES (?,?,?)", (profile_id, phc, NOW))


def signed_in(conn, profile_id):
    conn.execute("INSERT INTO profile_sessions (id, token_hash, profile_id, label, remembered, created_at,"
                 " last_active_at, expires_at) VALUES (?,?,?, 'Phone', 1, ?, ?, '2099-01-01T00:00:00+00:00')",
                 (f"s-{profile_id}", f"token-of-{profile_id}", profile_id, NOW, NOW))


def fill(conn, who, work, unit):
    """One row of every kind a person can have."""
    conn.execute("INSERT INTO shelf_entries (profile_id, work_id, added_at, is_favorite) VALUES (?,?,?,?)",
                 (who, work, NOW, int(who == SARA)))
    conn.execute("INSERT INTO reading_state (profile_id, reading_unit_id, read_state, fraction, updated_at)"
                 " VALUES (?,?, 'partial', ?, ?)", (who, unit, 0.7 if who == SARA else 0.2, NOW))
    conn.execute("INSERT INTO reading_highlights (id, profile_id, reading_unit_id, locator_json, text, created_at)"
                 " VALUES (?,?,?, '{}', ?, ?)", (f"h-{who}", who, unit, f"{who} marked this", NOW))
    conn.execute("INSERT INTO reading_activity (profile_id, hour) VALUES (?, '2027-01-01T10')", (who,))
    conn.execute("INSERT INTO work_notes (profile_id, work_id, rating, note, created_at, updated_at)"
                 " VALUES (?,?,?,?,?,?)", (who, work, 5, f"{who} wrote this", NOW, NOW))
    conn.execute("INSERT INTO tags (id, profile_id, name, created_at) VALUES (?,?, 'Loved', ?)", (f"t-{who}", who, NOW))
    conn.execute("INSERT INTO work_tags (work_id, tag_id, created_at) VALUES (?,?,?)", (work, f"t-{who}", NOW))
    conn.execute("INSERT INTO collections (id, profile_id, name, created_at, updated_at) VALUES (?,?, 'Mine', ?, ?)",
                 (f"c-{who}", who, NOW, NOW))
    conn.execute("INSERT INTO collection_works (collection_id, work_id, added_at) VALUES (?,?,?)",
                 (f"c-{who}", work, NOW))
    conn.execute("INSERT INTO follows (id, profile_id, work_id, language, preferred_source_id, track_id, created_at)"
                 " SELECT ?, ?, work_id, language, source_id, id, ? FROM source_tracks WHERE work_id = ?",
                 (f"f-{who}", who, NOW, work))
    conn.execute("INSERT INTO profile_settings (profile_id, key, value_json, updated_at)"
                 " VALUES (?, 'goals.books_per_year', ?, ?)", (who, "24" if who == SARA else "12", NOW))


PERSONAL = {table: f"SELECT * FROM {table} ORDER BY 1, 2" for table in (
    "shelf_entries", "reading_state", "reading_highlights", "reading_activity", "work_notes", "tags", "work_tags",
    "collections", "collection_works", "follows", "profile_settings")}


def personal_rows(conn):
    return {table: q(conn, sql) for table, sql in PERSONAL.items()}


def forget(conn):
    for table in ("work_tags", "collection_works", *(t for t in PERSONAL if t not in ("work_tags", "collection_works"))):
        conn.execute(f"DELETE FROM {table}")


@pytest.fixture
def household(library):
    work = library.add_work("Shared Book", shelf=False)
    add_person(library.conn, SARA)
    for who in (FIRST, SARA):
        fill(library.conn, who, work["work_id"], work["unit_id"])
    library.conn.execute("UPDATE profiles SET name = 'Omar' WHERE id = ?", (FIRST,))
    return library


def archived(path, tmp_path):
    with zipfile.ZipFile(path) as archive:
        archive.extract("library.db", tmp_path / "opened")
    return closing(sqlite3.connect(tmp_path / "opened" / "library.db"))


# -- what an archive holds ------------------------------------------------------------------------------------------

def test_an_archive_holds_everybody_but_no_password_and_no_sign_in(household, clock, tmp_path):
    protect(household.conn, SARA, phc="$argon2id$a-very-secret-hash")
    signed_in(household.conn, SARA)
    record = backups(household, clock).create("library")
    with archived(record.path, tmp_path) as conn:
        assert q(conn, "SELECT id, name FROM profiles ORDER BY id") == [(FIRST, "Omar"), (SARA, "Sara")]
        assert q(conn, "SELECT count(*) FROM profile_secrets") == [(0,)]
        assert q(conn, "SELECT count(*) FROM profile_sessions") == [(0,)]
        assert personal_rows(conn) == personal_rows(household.conn)
    raw = (tmp_path / "opened" / "library.db").read_bytes()
    assert b"a-very-secret-hash" not in raw and b"token-of-sara" not in raw


def test_an_archive_remembers_that_an_account_had_a_password_even_if_its_flag_was_lost(household, clock, tmp_path):
    protect(household.conn, SARA)
    household.conn.execute("UPDATE profiles SET is_protected = 0")
    record = backups(household, clock).create("library")
    with archived(record.path, tmp_path) as conn:
        assert q(conn, "SELECT id FROM profiles WHERE is_protected = 1") == [(SARA,)]


# -- everybody's rows come back to them -----------------------------------------------------------------------------

@BOTH_WAYS
def test_each_persons_rows_come_back_to_them(household, clock, mode):
    before = personal_rows(household.conn)
    record = backups(household, clock).create("library")
    forget(household.conn)
    restore(household, clock, record.path, mode)
    assert personal_rows(household.conn) == before
    assert q(household.conn, "PRAGMA foreign_key_check") == []


def test_a_merge_compares_each_person_only_with_themselves(household, clock):
    conn = household.conn
    record = backups(household, clock).create("library")
    conn.execute("UPDATE reading_state SET fraction = 0.5")                 # further for Omar, back for Sara
    conn.execute("UPDATE work_notes SET note = 'newer' WHERE profile_id = ?", (FIRST,))
    conn.execute("DELETE FROM work_notes WHERE profile_id = ?", (SARA,))
    conn.execute("DELETE FROM tags WHERE profile_id = ?", (SARA,))
    conn.execute("DELETE FROM follows WHERE profile_id = ?", (SARA,))
    restore(household, clock, record.path, "merge")
    assert q(conn, "SELECT profile_id, fraction FROM reading_state ORDER BY 1") == [(FIRST, 0.5), (SARA, 0.7)]
    assert q(conn, "SELECT profile_id, note FROM work_notes ORDER BY 1") == [(FIRST, "newer"), (SARA, "sara wrote this")]
    # Both have a tag of this name. Hers comes back as hers, and is not taken for his.
    assert q(conn, "SELECT id, profile_id FROM tags ORDER BY 1") == [(f"t-{FIRST}", FIRST), (f"t-{SARA}", SARA)]
    assert q(conn, "SELECT tag_id FROM work_tags ORDER BY 1") == [(f"t-{FIRST}",), (f"t-{SARA}",)]
    assert q(conn, "SELECT id, profile_id FROM follows ORDER BY 1") == [(f"f-{FIRST}", FIRST), (f"f-{SARA}", SARA)]


# -- who may come in is decided here, not by the archive --------------------------------------------------------------

@BOTH_WAYS
def test_an_account_that_is_here_keeps_its_password_sessions_and_role(household, clock, mode):
    conn = household.conn
    record = backups(household, clock).create("library")                    # neither had a password then
    for who in (FIRST, SARA):
        protect(conn, who)
        signed_in(conn, who)
    access = ("SELECT p.id, p.name, p.is_manager, p.is_protected, s.phc, n.token_hash FROM profiles p"
              " JOIN profile_secrets s ON s.profile_id = p.id JOIN profile_sessions n ON n.profile_id = p.id ORDER BY 1")
    before = q(conn, access)
    assert len(before) == 2
    restore(household, clock, record.path, mode)
    assert q(conn, access) == before


@BOTH_WAYS
@pytest.mark.parametrize("had_password", [True, False])
def test_an_account_only_the_archive_has_comes_back_locked(household, clock, mode, had_password):
    """Also when it had no password then: she may have set one before she deleted the account."""
    conn = household.conn
    if had_password:
        protect(conn, SARA)
    record = backups(household, clock).create("library")
    conn.execute("DELETE FROM profiles WHERE id = ?", (SARA,))
    report = restore(household, clock, record.path, mode)
    assert report.accounts["locked"] == [{"id": SARA, "name": "Sara"}] and "Sara" in report.accounts["message"]
    assert q(conn, "SELECT name, is_protected, is_manager FROM profiles WHERE id = ?", SARA) == [("Sara", 1, 0)]
    assert q(conn, "SELECT count(*) FROM profile_secrets") == [(0,)]         # locked: nothing it can be opened with
    assert q(conn, "SELECT note FROM work_notes WHERE profile_id = ?", SARA) == [("sara wrote this",)]


@BOTH_WAYS
def test_a_restore_makes_nobody_a_manager_and_leaves_one(household, clock, mode):
    conn = household.conn
    conn.execute("UPDATE profiles SET is_manager = 1 WHERE id = ?", (SARA,))
    record = backups(household, clock).create("library")
    conn.execute("UPDATE profiles SET is_manager = 0 WHERE id = ?", (SARA,))
    restore(household, clock, record.path, mode)
    assert q(conn, "SELECT id FROM profiles WHERE is_manager = 1") == [(FIRST,)]


@BOTH_WAYS
@pytest.mark.parametrize("had_password", [True, False])
def test_an_archived_manager_returns_as_one_only_behind_a_password(household, clock, mode, had_password):
    """Without one, anybody at home could open the account, and manage OneShelf with it."""
    conn = household.conn
    conn.execute("UPDATE profiles SET is_manager = 1 WHERE id = ?", (SARA,))
    if had_password:
        protect(conn, SARA)
    record = backups(household, clock).create("library")
    conn.execute("DELETE FROM profiles WHERE id = ?", (SARA,))
    restore(household, clock, record.path, mode)
    assert q(conn, "SELECT is_manager, is_protected FROM profiles WHERE id = ?", SARA) == [
        (int(had_password), 1)]


def test_replacing_empties_an_account_the_archive_does_not_know_but_leaves_its_door(household, clock):
    conn = household.conn
    record = backups(household, clock).create("library")
    add_person(conn, "noor")
    protect(conn, "noor")
    conn.execute("INSERT INTO reading_activity (profile_id, hour) VALUES ('noor', '2027-01-02T10')")
    restore(household, clock, record.path, "replace")
    assert q(conn, "SELECT is_protected FROM profiles WHERE id = 'noor'") == [(1,)]
    assert q(conn, "SELECT count(*) FROM profile_secrets WHERE profile_id = 'noor'") == [(1,)]
    assert q(conn, "SELECT count(*) FROM reading_activity WHERE profile_id = 'noor'") == [(0,)]


def test_a_new_oneshelf_takes_the_first_accounts_name_from_the_archive(household, clock):
    conn = household.conn
    conn.execute("UPDATE profiles SET icon = 'moon', color = 'sea' WHERE id = ?", (FIRST,))
    record = backups(household, clock).create("library")
    conn.execute("UPDATE profiles SET name = '', icon = 'book', color = 'pine' WHERE id = ?", (FIRST,))
    restore(household, clock, record.path, "merge")
    assert q(conn, "SELECT name, icon, color, is_manager FROM profiles WHERE id = ?", FIRST) == [
        ("Omar", "moon", "sea", 1)]


@BOTH_WAYS
def test_a_returning_account_does_not_take_a_name_somebody_has_now(household, clock, mode):
    conn = household.conn
    record = backups(household, clock).create("library")
    conn.execute("DELETE FROM profiles WHERE id = ?", (SARA,))
    add_person(conn, "other-sara")
    conn.execute("UPDATE profiles SET name = 'SARA' WHERE id = 'other-sara'")
    restore(household, clock, record.path, mode)
    assert q(conn, "SELECT id, name FROM profiles WHERE id != ? ORDER BY id", FIRST) == [
        ("other-sara", "SARA"), (SARA, "Sara (2)")]


@pytest.mark.parametrize("closed_now", [True, False])
def test_replacing_settings_does_not_open_sign_up(household, clock, closed_now):
    conn = household.conn
    setting = ("INSERT INTO settings (scope, scope_id, key, value_json, updated_at)"
               " VALUES ('global', '', 'profiles.open_sign_up', ?, ?)")
    if not closed_now:
        conn.execute(setting, ("false", NOW))
    record = backups(household, clock).create("library")
    if closed_now:
        conn.execute(setting, ("false", NOW))
    restore(household, clock, record.path, "replace")
    assert q(conn, "SELECT value_json FROM settings WHERE key = 'profiles.open_sign_up'") == [("false",)]


# -- moving to a new machine ----------------------------------------------------------------------------------------

@pytest.fixture
def new_machine(tmp_path, clock):
    """A OneShelf nobody has used yet: the first account exists, has no name and no password."""
    path = tmp_path / "new-machine" / "oneshelf.db"
    path.parent.mkdir()
    migrate(path, MIGRATIONS, snapshot_dir=path.parent / "snapshots")
    conn = open_database(path)
    kept = BackupService(conn, path, backup_dir=path.parent / "backups", clock=lambda: clock["now"])
    yield conn, RestoreService(conn, path, backups=kept)
    conn.close()


WHO_IS_WHO = "SELECT id, name, is_manager, is_protected FROM profiles ORDER BY id"


@BOTH_WAYS
def test_one_person_without_a_password_moves_and_goes_on(household, clock, new_machine, mode):
    household.conn.execute("DELETE FROM profiles WHERE id = ?", (SARA,))
    record = backups(household, clock).create("library")
    conn, service = new_machine
    report = service.restore(record.path, mode=mode)
    assert q(conn, WHO_IS_WHO) == [(FIRST, "Omar", 1, 0)]                    # alone and open: nobody signs in
    assert q(conn, "SELECT profile_id, note FROM work_notes") == [(FIRST, f"{FIRST} wrote this")]
    assert report.accounts == {"locked": [], "manager_password_required": False, "message": None}


@BOTH_WAYS
def test_a_household_moves_and_its_manager_is_told_what_to_do(household, clock, new_machine, mode):
    add_person(household.conn, "noor")                                      # never had a password
    protect(household.conn, FIRST)
    protect(household.conn, SARA)
    record = backups(household, clock).create("library")
    conn, service = new_machine
    report = service.restore(record.path, mode=mode)
    assert q(conn, WHO_IS_WHO) == [(FIRST, "Omar", 1, 0), ("noor", "Noor", 0, 1), (SARA, "Sara", 0, 1)]
    assert report.accounts["manager_password_required"] is True
    assert report.accounts["locked"] == [{"id": "noor", "name": "Noor"}, {"id": SARA, "name": "Sara"}]
    message = report.accounts["message"]
    assert message.index("your own account first") < message.index("Noor") < message.index("Sara")


@BOTH_WAYS
def test_one_person_whose_account_is_not_the_first_also_moves_and_goes_on(household, clock, new_machine, mode):
    """The account the new machine came with has no name: nobody lives in it, so she is still alone."""
    household.conn.execute("DELETE FROM profiles WHERE id = ?", (FIRST,))
    record = backups(household, clock).create("library")
    conn, service = new_machine
    report = service.restore(record.path, mode=mode)
    assert q(conn, WHO_IS_WHO) == [(FIRST, "", 1, 0), (SARA, "Sara", 0, 0)]
    assert report.accounts["locked"] == []


@BOTH_WAYS
def test_whoever_sets_up_the_new_machine_manages_it_when_the_old_first_account_was_gone(
        household, clock, new_machine, mode):
    """The old manager comes back locked, so the one who restores stays a manager and can let them in."""
    household.conn.execute("UPDATE profiles SET is_manager = 1 WHERE id = ?", (SARA,))
    protect(household.conn, SARA)
    household.conn.execute("DELETE FROM profiles WHERE id = ?", (FIRST,))
    record = backups(household, clock).create("library")
    conn, service = new_machine
    report = service.restore(record.path, mode=mode)
    assert q(conn, WHO_IS_WHO) == [(FIRST, "", 1, 0), (SARA, "Sara", 1, 1)]
    assert report.accounts["manager_password_required"] is True
    assert report.accounts["locked"] == [{"id": SARA, "name": "Sara"}]


# -- archives from before accounts ------------------------------------------------------------------------------------

@pytest.fixture
def old_archive(tmp_path, clock):
    """What a OneShelf before accounts wrote: its schema ends at 0027 and its rows name nobody."""
    path = tmp_path / "before-accounts" / "oneshelf.db"
    path.parent.mkdir()
    migrate(path, MIGRATIONS[:27], snapshot_dir=path.parent / "snapshots")
    conn = open_database(path)
    conn.execute("INSERT INTO works (id, display_title, created_at, updated_at) VALUES ('old', 'Old Book', ?, ?)", (NOW, NOW))
    conn.execute("INSERT INTO shelf_entries (work_id, added_at, is_pinned) VALUES ('old', ?, 1)", (NOW,))
    conn.execute("INSERT INTO work_notes (work_id, rating, note, created_at, updated_at)"
                 " VALUES ('old', 9, 'from before', ?, ?)", (NOW, NOW))
    record = BackupService(conn, path, backup_dir=path.parent, clock=lambda: clock["now"]).create("library")
    conn.close()
    return record.path


@BOTH_WAYS
def test_an_archive_from_before_accounts_restores_into_the_first_one_without_opening_it(
        household, clock, old_archive, mode):
    conn = household.conn
    protect(conn, FIRST)
    signed_in(conn, FIRST)
    restore(household, clock, old_archive, mode)
    assert q(conn, "SELECT profile_id, is_pinned FROM shelf_entries WHERE work_id = 'old'") == [(FIRST, 1)]
    assert q(conn, "SELECT profile_id, note FROM work_notes WHERE work_id = 'old'") == [(FIRST, "from before")]
    assert q(conn, "SELECT p.name, p.is_manager, p.is_protected, s.phc FROM profiles p"
                   " JOIN profile_secrets s ON s.profile_id = p.id WHERE p.id = ?", FIRST) == [
        ("Omar", 1, 1, "$argon2id$the-hash")]
    assert q(conn, "SELECT count(*) FROM profile_sessions") == [(1,)]


@BOTH_WAYS
def test_an_archive_from_before_accounts_returns_locked_when_the_first_one_is_gone(
        household, clock, old_archive, mode):
    """Its rows still belong to `first`. Nobody here proved to be that person, so a manager has to open it."""
    conn = household.conn
    conn.execute("UPDATE profiles SET is_manager = 1 WHERE id = ?", (SARA,))
    conn.execute("DELETE FROM profiles WHERE id = ?", (FIRST,))
    restore(household, clock, old_archive, mode)
    assert q(conn, "SELECT name != '', is_manager, is_protected FROM profiles WHERE id = ?", FIRST) == [(1, 0, 1)]
    assert q(conn, "SELECT note FROM work_notes WHERE profile_id = ?", FIRST)[-1:] == [("from before",)]
    assert Path(old_archive).is_file()
