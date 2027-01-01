"""The audit that runs over the whole suite (tests/fixtures/sql_audit.py) has to be able to see what it looks for."""
import importlib
from functools import reduce

import pytest

from ...fixtures import sql_audit
from ...fixtures.sql_audit import AuditedConnection


def verdict(sql, where="oneshelf.somewhere.a_function"):
    """What the audit says about `sql` if the product ran it."""
    sql_audit.judge(where, sql)
    sql_audit._seen.discard((where, sql))
    return sql_audit.take_findings()


@pytest.mark.parametrize("sql", [
    "SELECT count(*) FROM shelf_entries",
    "SELECT * FROM shelf_entries WHERE work_id = 'w'",                        # reads the owner, compares nothing
    "SELECT u.id, rs.read_state FROM reading_units u LEFT JOIN reading_state rs ON rs.reading_unit_id = u.id",
    "SELECT s.work_id, rs.fraction FROM shelf_entries s JOIN source_tracks t ON t.work_id = s.work_id"
    " JOIN reading_units u ON u.track_id = t.id JOIN reading_state rs ON rs.reading_unit_id = u.id"
    " WHERE s.profile_id = 'first'",                                          # the shelf is one person's, the places not
    "SELECT tag_id FROM work_tags WHERE work_id = 'w'",                       # owned through its tag
    "SELECT * FROM release_events WHERE seen = 0",
    "INSERT OR IGNORE INTO shelf_entries (work_id, added_at) VALUES ('w', 'now')",   # dropped in silence by SQLite
    "UPDATE follows SET last_attempted_at = 'now' WHERE work_id = 'w'",
    "DELETE FROM reading_bookmarks WHERE id = 'b'",
    "SELECT count(*) FROM notifications",
])
def test_a_statement_that_names_no_owner_is_found(sql):
    assert len(verdict(sql)) == 1


@pytest.mark.parametrize("sql", [
    "SELECT count(*) FROM shelf_entries WHERE profile_id = 'first'",
    "SELECT u.id, rs.read_state FROM reading_units u LEFT JOIN reading_state rs ON rs.reading_unit_id = u.id"
    " AND rs.profile_id = 'first'",
    "SELECT wt.tag_id FROM work_tags wt JOIN tags t ON t.id = wt.tag_id WHERE t.profile_id = 'first'",
    "DELETE FROM reading_bookmarks WHERE id = 'b' AND profile_id = 'first'",
    "SELECT count(*) FROM works",
    "SELECT count(*) FROM notifications WHERE profile_id IS NULL OR profile_id = 'first'",
    "INSERT INTO reading_activity (profile_id, hour) VALUES ('first', '2027-01-01T10')",
])
def test_a_statement_that_names_its_owner_passes(sql):
    assert verdict(sql) == []


def test_the_connections_of_the_product_are_the_audited_ones(tmp_path):
    from oneshelf.db.connection import open_database
    with open_database(tmp_path / "a.db") as conn:
        assert isinstance(conn, AuditedConnection)


def test_a_function_that_acts_by_id_is_still_found_when_it_reaches_further():
    where = "oneshelf.follow.service.FollowService.unfollow"
    assert verdict("DELETE FROM release_events WHERE follow_id = ?", where) == []
    assert len(verdict("DELETE FROM release_events WHERE work_id = ?", where)) == 1


def test_a_finding_fails_the_test_that_ran_it(db):
    """Through a product function, as the suite sees it."""
    from oneshelf.follow.service import FollowService
    from oneshelf.catalog.trust import CatalogTrust
    where = "oneshelf.follow.service.FollowService.due_tracks"
    reason = sql_audit.FOR_EVERYBODY.pop(where)
    sql_audit._seen.clear()
    try:
        FollowService(db, CatalogTrust(db)).due_tracks()
    finally:
        sql_audit.FOR_EVERYBODY[where] = reason
    assert [f.split(" does not")[0] for f in sql_audit.take_findings()] == [where]


@pytest.mark.parametrize("where", sql_audit.FOR_EVERYBODY | sql_audit.BY_ID)
def test_every_exception_is_a_function_that_exists_and_has_a_reason(where):
    assert len(sql_audit.FOR_EVERYBODY.get(where) or sql_audit.BY_ID[where][1]) > 20
    parts = where.split(".")
    for split in range(len(parts) - 1, 1, -1):
        try:
            module = importlib.import_module(".".join(parts[:split]))
        except ModuleNotFoundError:
            continue
        assert callable(reduce(getattr, parts[split:], module))
        return
    pytest.fail(f"{where} is in no module")
