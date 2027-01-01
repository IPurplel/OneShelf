"""What a notice is about, by the names people use (the stored payload holds ids).

Looked up when the list is read, so a notice follows a rename and the interface can say it in the reader's language.
"""
from __future__ import annotations

import json
import sqlite3

from oneshelf.notifications.service import Notification


def subjects(conn: sqlite3.Connection, notices: list[Notification], *, source_names: dict[str, str]) -> list[dict]:
    """One answer per notice, in the same order. What is gone, or was never part of it, is None."""
    def ids(key: str) -> str:
        return json.dumps(list({n.payload[key] for n in notices if n.payload.get(key)}))

    works = dict(conn.execute("SELECT id, display_title FROM works WHERE id IN (SELECT value FROM json_each(?))",
                              (ids("work_id"),)).fetchall())
    roots = dict(conn.execute("SELECT id, name FROM storage_roots WHERE id IN (SELECT value FROM json_each(?))",
                              (ids("storage_root_id"),)).fetchall())
    units = {row["id"]: {"title": row["title"], "number": row["number"]} for row in conn.execute(
        "SELECT id, COALESCE(display_title, raw_title) AS title,"
        " COALESCE(user_number, source_number, derived_number) AS number"
        " FROM reading_units WHERE id IN (SELECT value FROM json_each(?))", (ids("unit_id"),))}
    return [{"work_title": works.get(n.payload.get("work_id")), "unit": units.get(n.payload.get("unit_id")),
             "source_name": source_names.get(n.payload.get("source_id")),
             "storage_root_name": roots.get(n.payload.get("storage_root_id"))} for n in notices]
