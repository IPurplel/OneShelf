"""Master §33.8: scheduled backups keep their schedule whatever one pass runs into."""
import asyncio
import logging
import sqlite3
from types import SimpleNamespace

import pytest

from oneshelf.backup.runner import BackupRunner


class Backups:
    """Due on every pass; the archive itself is not what these tests are about."""

    def __init__(self, conn, failures=()):
        self.conn = conn
        self.passes = 0
        self._failures = list(failures)

    def due(self):
        self.passes += 1
        if self._failures:
            raise self._failures.pop(0)
        return True

    def create(self, kind):
        return SimpleNamespace(path=f"{kind}-{self.passes}")


class Notifications:
    def __init__(self, failures=()):
        self.resolved = 0
        self._failures = list(failures)

    def resolve(self, _dedupe_key):
        if self._failures:
            raise self._failures.pop(0)
        self.resolved += 1


async def _run_until(runner, done):
    await runner.start()
    try:
        async with asyncio.timeout(5):
            while not done():
                await asyncio.sleep(0.005)
    finally:
        await runner.stop()


@pytest.mark.parametrize("where", ["due", "resolve"])
def test_a_failing_pass_is_logged_and_the_next_one_still_runs(db, caplog, where):
    locked = [sqlite3.OperationalError("database is locked")]
    backups = Backups(db, locked if where == "due" else ())
    notifications = Notifications(locked if where == "resolve" else ())
    runner = BackupRunner(backups, interval_seconds=0, notifications=notifications)
    with caplog.at_level(logging.ERROR, logger="oneshelf.backup.runner"):
        asyncio.run(_run_until(runner, lambda: notifications.resolved))
    assert backups.passes >= 2
    assert "backup pass failed" in caplog.text and "database is locked" in caplog.text


def test_stopping_after_a_failing_pass_does_not_raise_into_shutdown(db):
    """The application closes its caches, secrets and database after this call (api/app.py)."""
    backups = Backups(db, [sqlite3.OperationalError("database is locked")])
    runner = BackupRunner(backups, interval_seconds=3600)
    asyncio.run(_run_until(runner, lambda: backups.passes))
    assert backups.passes == 1
