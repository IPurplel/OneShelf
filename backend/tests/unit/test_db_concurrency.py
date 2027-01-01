"""One connection used from several threads: transactions take turns and never mix (Master §18)."""
import sqlite3
import threading

import pytest

from oneshelf.db.connection import transaction
from oneshelf.notifications.service import NotificationService
from oneshelf.profiles import FIRST_PROFILE_ID


class Rival:
    """Runs `work` in a second thread while the test is inside its own transaction."""

    def __init__(self, work):
        self.error = None
        self._work = work
        self._attempting = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        self._attempting.set()
        try:
            self._work()
        except Exception as exc:  # noqa: BLE001 — the test reports whatever happened in the thread
            self.error = exc

    def collide(self) -> bool:
        """Start, give it every chance to run, and say whether it is still waiting its turn."""
        self._thread.start()
        assert self._attempting.wait(5)
        self._thread.join(0.3)
        return self._thread.is_alive()

    def finish(self):
        self._thread.join(5)
        assert not self._thread.is_alive(), "the second thread never got its turn"
        if self.error is not None:
            raise self.error


@pytest.fixture
def table(db):
    db.execute("CREATE TABLE t (v TEXT)")
    return db


def values(conn):
    return [row[0] for row in conn.execute("SELECT v FROM t ORDER BY v")]


def test_resolving_a_notification_waits_for_a_transaction_in_another_thread(db):
    """BackupRunner resolves "backup-failed" while a request handled by another event loop is writing."""
    notifications = NotificationService(db)
    notifications.notify("important", profile_id=None, dedupe_key="backup-failed", title="Backup failed", summary="x")
    rival = Rival(lambda: notifications.resolve("backup-failed"))
    with transaction(db):
        waited = rival.collide()
    rival.finish()                          # was: cannot start a transaction within a transaction
    assert waited
    assert notifications.all(profile_id=FIRST_PROFILE_ID)[0].state == "resolved"


def test_a_statement_from_another_thread_is_not_lost_in_a_rollback(table):
    rival = Rival(lambda: table.execute("INSERT INTO t VALUES ('theirs')"))
    with pytest.raises(RuntimeError, match="boom"):
        with transaction(table):
            table.execute("INSERT INTO t VALUES ('ours')")
            rival.collide()
            raise RuntimeError("boom")
    rival.finish()
    assert values(table) == ["theirs"]


@pytest.mark.parametrize("end", ["commit", "rollback"])
def test_another_thread_cannot_end_a_transaction_it_did_not_open(table, end):
    rival = Rival(getattr(table, end))
    with transaction(table):
        table.execute("INSERT INTO t VALUES ('one')")
        rival.collide()
        table.execute("INSERT INTO t VALUES ('two')")
    rival.finish()
    assert values(table) == ["one", "two"]


def test_a_nested_transaction_is_still_refused_and_leaves_the_connection_usable(table):
    with pytest.raises(sqlite3.OperationalError, match="within a transaction"):
        with transaction(table):
            table.execute("INSERT INTO t VALUES ('outer')")
            with transaction(table):
                pass
    rival = Rival(lambda: table.execute("INSERT INTO t VALUES ('after')"))
    rival.collide()
    rival.finish()                          # the lock was released, whatever the outcome
    assert values(table) == ["after"]
