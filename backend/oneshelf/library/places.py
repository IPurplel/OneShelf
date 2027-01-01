"""Where one person is in a Work: the chapter they have open, or the next one, and how far along that is.

Home and the shelf both put this on a card, so there is one answer to it. It is taken from the track they read last:
a Work read to its end in one language is finished, whatever else there is of it.
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class Place:
    unit_id: str
    track_id: str
    unit_type: str
    number: str | None
    title: str | None
    volume: str | None
    page: int | None = None           # counted from one; only for what is read in pages
    pages: int | None = None


@dataclass(frozen=True)
class Reading:
    fraction: float = 0.0             # of the chapters of that track
    last_read_at: str | None = None
    place: Place | None = None        # None: not started, or nothing left to read


def readings_of(conn: sqlite3.Connection, work_ids: Sequence[str], *, profile_id: str) -> dict[str, Reading]:
    """One walk over the chapters of all these Works, then only the chapter each of them is at."""
    found = {work_id: Reading() for work_id in work_ids}
    if not found:
        return found
    # From the Work to its chapters to their states, in this order: see WORK_STATES in library/shelf.py.
    tracks = conn.execute(
        "SELECT t.work_id, t.id AS track_id,"
        " max(CASE WHEN rs.read_state IN ('partial', 'read') THEN rs.updated_at END) AS last_read,"
        " max(CASE WHEN rs.read_state = 'partial' AND u.availability != 'unavailable' THEN rs.updated_at END) AS opened,"
        " max(CASE WHEN rs.read_state = 'read' AND u.availability != 'unavailable' THEN u.source_order END) AS finished,"
        " total(CASE WHEN u.availability = 'unavailable' THEN 0 WHEN rs.read_state = 'read' THEN 1"
        "  WHEN rs.read_state = 'partial' THEN rs.fraction END) AS done,"
        " count(CASE WHEN u.availability != 'unavailable' THEN 1 END) AS chapters"
        " FROM source_tracks t CROSS JOIN reading_units u ON u.track_id = t.id"
        " LEFT JOIN reading_state rs ON rs.reading_unit_id = u.id AND rs.profile_id = ?"
        f" WHERE t.work_id IN ({','.join('?' * len(found))}) GROUP BY t.id", (profile_id, *found)).fetchall()
    current: dict[str, sqlite3.Row] = {}
    for track in tracks:
        if track["last_read"] is None:
            continue
        other = current.get(track["work_id"])
        if other is None or track["last_read"] > other["last_read"]:
            current[track["work_id"]] = track
    for work_id, track in current.items():
        found[work_id] = Reading(round(track["done"] / track["chapters"], 4) if track["chapters"] else 0.0,
                                 track["last_read"], _place(conn, track, profile_id))
    return found


def _place(conn: sqlite3.Connection, track: sqlite3.Row, profile_id: str) -> Place | None:
    """The chapter in progress, else the first unread one after the last one finished."""
    here, last = (("rs.read_state = 'partial' AND rs.updated_at = ?", track["opened"]) if track["opened"] is not None
                  else ("coalesce(rs.read_state, 'unread') = 'unread' AND u.source_order > ?", track["finished"]))
    if last is None:
        return None
    unit = conn.execute(
        "SELECT u.id, u.unit_type, coalesce(u.user_number, u.source_number, u.derived_number) AS number,"
        " coalesce(u.display_title, u.raw_title) AS title, u.volume, rs.fraction, rs.locator_json, rs.read_state,"
        " (SELECT a.page_count FROM assets a WHERE a.reading_unit_id = u.id AND a.integrity = 'ok'"
        "  AND a.page_count > 0 ORDER BY a.updated_at DESC LIMIT 1) AS page_count"
        " FROM reading_units u LEFT JOIN reading_state rs ON rs.reading_unit_id = u.id AND rs.profile_id = ?"
        f" WHERE u.track_id = ? AND u.availability != 'unavailable' AND {here} ORDER BY u.source_order LIMIT 1",
        (profile_id, track["track_id"], last)).fetchone()
    if unit is None:
        return None
    page, pages = _pages(unit) if unit["read_state"] == "partial" else (None, None)
    return Place(unit["id"], track["track_id"], unit["unit_type"], unit["number"], unit["title"], unit["volume"], page, pages)


def _pages(unit: sqlite3.Row) -> tuple[int | None, int | None]:
    """The reader stores the page it is on and that page's share of the whole, so the whole follows from the two. A
    share that gives no whole number came from somewhere else: then the file has to say it, or nobody does."""
    locator = json.loads(unit["locator_json"] or "null")
    page = locator.get("page") if isinstance(locator, dict) else None
    if type(page) is not int or page < 1:
        return None, None
    whole = page / unit["fraction"] if unit["fraction"] else 0.0
    if round(whole) >= page and abs(whole - round(whole)) < 1e-6 * whole:
        return page, round(whole)
    return page, unit["page_count"] if unit["page_count"] and unit["page_count"] >= page else None
