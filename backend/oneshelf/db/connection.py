"""SQLite connection policy (Master §18): WAL, FULL sync, foreign keys, explicit transactions."""
from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

BUSY_TIMEOUT_MS = 5000


class Connection(sqlite3.Connection):
    """Closes on context exit (the stdlib connection only commits/rolls back).

    SQLite keeps transaction state per connection, not per thread. A connection that several threads use
    therefore needs one lock for whole transactions *and* for single statements: otherwise a second BEGIN
    is refused, and a lone write lands inside a stranger's transaction and disappears with its rollback.
    The lock is re-entrant, so a transaction's own statements pass and nesting still fails loudly.

    It is a safety net, not a licence to share: rows are fetched outside it, and a query another thread has
    only half read can still make BEGIN fail as locked. Threads open their own connection (services/worker.py).
    """

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.lock = threading.RLock()

    def execute(self, *args):  # type: ignore[override]
        with self.lock:
            return super().execute(*args)

    def executemany(self, *args):  # type: ignore[override]
        with self.lock:
            return super().executemany(*args)

    def commit(self) -> None:
        with self.lock:
            super().commit()

    def rollback(self) -> None:
        with self.lock:
            super().rollback()

    def __exit__(self, exc_type, exc, tb):  # type: ignore[override]
        self.close()
        return False


def open_database(path: str | Path) -> Connection:
    conn = sqlite3.connect(
        str(path),
        factory=Connection,
        isolation_level=None,  # autocommit; writes use explicit transaction()
        check_same_thread=False,
    )
    conn.row_factory = sqlite3.Row
    conn.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = FULL")
    conn.execute("PRAGMA foreign_keys = ON")
    return conn  # type: ignore[return-value]


@contextmanager
def transaction(conn: Connection) -> Iterator[Connection]:
    """Short write transaction; takes the write lock up front to avoid upgrade deadlocks.

    Other threads using the same connection wait until it ends, so never `await` inside one.
    """
    with conn.lock:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            conn.execute("ROLLBACK")
            raise
        else:
            conn.execute("COMMIT")
