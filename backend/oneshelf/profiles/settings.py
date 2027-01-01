"""What one person prefers (ADR 0006): how they read, what they aim for, which news they want.

How the household's OneShelf works is `Settings` (downloads/contract.py). Each refuses the other's keys, so a
preference can never be stored where it would change everybody's.
"""
from __future__ import annotations

import json
import sqlite3

from oneshelf.db.connection import transaction
from oneshelf.domain.clock import utcnow_iso

PERSONAL_KEYS = frozenset({"goals.books_per_year", "notifications.source_recovered"})
PERSONAL_PREFIX = "reader."


def is_personal(key: str) -> bool:
    return key in PERSONAL_KEYS or key.startswith(PERSONAL_PREFIX)


class ProfileSettings:
    def __init__(self, conn: sqlite3.Connection, *, profile_id: str) -> None:
        self.conn = conn
        self.profile_id = profile_id

    def set(self, key: str, value) -> None:
        if not is_personal(key):
            raise ValueError(f"{key!r} is a setting of the household, not of one person")
        with transaction(self.conn):
            self.conn.execute(
                "INSERT INTO profile_settings (profile_id, key, value_json, updated_at) VALUES (?,?,?,?)"
                " ON CONFLICT (profile_id, key) DO UPDATE SET value_json=excluded.value_json,"
                " updated_at=excluded.updated_at", (self.profile_id, key, json.dumps(value), utcnow_iso()))

    def get(self, key: str, default=None):
        row = self.conn.execute("SELECT value_json FROM profile_settings WHERE profile_id = ? AND key = ?",
                                (self.profile_id, key)).fetchone()
        return default if row is None else json.loads(row[0])

    def delete(self, key: str) -> None:
        with transaction(self.conn):
            self.conn.execute("DELETE FROM profile_settings WHERE profile_id = ? AND key = ?",
                              (self.profile_id, key))
