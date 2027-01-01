"""Durable user mapping decisions: Merge, Split, Unlink, Never Match (Master §6.6; INV-03, INV-04).

User decisions persist and win: source refreshes, plugin updates and restore merges never silently
overwrite them.

They are the household's: a listing belongs to one Work for everybody. What each person made of a Work (their shelf
entry, notes, tags, collections, Follow) goes with it, person by person (ADR 0006).
"""
from __future__ import annotations

import sqlite3

from oneshelf.db.connection import transaction
from oneshelf.domain.clock import utcnow_iso
from oneshelf.domain.ids import new_id
from oneshelf.search.index import index_work


class MappingError(RuntimeError):
    pass


class MappingService:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self.conn = conn

    def _record(self, kind: str, *, listing_id: str | None = None, work_id: str | None = None,
                other_work_id: str | None = None, decided_by: str = "user") -> None:
        self.conn.execute(
            "INSERT INTO work_mappings (id, kind, listing_id, work_id, other_work_id, decided_by, created_at)"
            " VALUES (?,?,?,?,?,?,?)", (new_id(), kind, listing_id, work_id, other_work_id, decided_by, utcnow_iso()))

    def never_match(self, listing_id: str, work_id: str) -> None:
        with transaction(self.conn):
            self._record("never_match", listing_id=listing_id, work_id=work_id)

    def unlink(self, listing_id: str) -> None:
        row = self.conn.execute("SELECT work_id FROM source_listings WHERE id = ?", (listing_id,)).fetchone()
        if row is None:
            raise MappingError("unknown source listing")
        with transaction(self.conn):
            if row["work_id"]:
                self._record("unlink", listing_id=listing_id, work_id=row["work_id"])
            self.conn.execute("UPDATE source_tracks SET listing_id = NULL, availability = 'unavailable'"
                              " WHERE listing_id = ?", (listing_id,))
            self.conn.execute("UPDATE source_listings SET work_id = NULL, mapping_decided_by = NULL WHERE id = ?",
                              (listing_id,))

    def split(self, listing_id: str, *, title: str | None = None) -> str:
        row = self.conn.execute("SELECT * FROM source_listings WHERE id = ?", (listing_id,)).fetchone()
        if row is None:
            raise MappingError("unknown source listing")
        previous_work = row["work_id"]
        new_work = new_id()
        now = utcnow_iso()
        with transaction(self.conn):
            source_work = self.conn.execute("SELECT content_type FROM works WHERE id = ?", (previous_work,)).fetchone()
            self.conn.execute(
                "INSERT INTO works (id, display_title, content_type, created_at, updated_at) VALUES (?,?,?,?,?)",
                (new_work, title or row["raw_title"] or "Untitled",
                 source_work["content_type"] if source_work else "unknown", now, now))
            self.conn.execute("UPDATE source_listings SET work_id = ?, mapping_decided_by = 'user' WHERE id = ?",
                              (new_work, listing_id))
            self.conn.execute("UPDATE source_tracks SET work_id = ? WHERE listing_id = ?", (new_work, listing_id))
            self._split_people(listing_id, new_work, now)
            if previous_work:
                self._record("split", listing_id=listing_id, work_id=previous_work, other_work_id=new_work)
        index_work(self.conn, new_work)
        if previous_work:
            index_work(self.conn, previous_work)
        return new_work

    def _split_people(self, listing_id: str, new_work: str, now: str) -> None:
        """A Follow goes with the edition it checks, and whoever follows or reads that edition keeps it on their
        shelf: one person's correction takes nothing away from another."""
        self.conn.execute("UPDATE follows SET work_id = ? WHERE track_id IN"
                          " (SELECT id FROM source_tracks WHERE listing_id = ?)", (new_work, listing_id))
        self.conn.execute("UPDATE release_events SET work_id = ? WHERE follow_id IN"
                          " (SELECT id FROM follows WHERE work_id = ?)", (new_work, new_work))
        self.conn.execute(
            "INSERT INTO shelf_entries (profile_id, work_id, added_at)"
            " SELECT f.profile_id, ?, ? FROM follows f WHERE f.work_id = ?"
            " UNION SELECT rs.profile_id, ?, ? FROM source_tracks t JOIN reading_units u ON u.track_id = t.id"
            " JOIN reading_state rs ON rs.reading_unit_id = u.id WHERE t.listing_id = ? AND rs.read_state != 'unread'"
            " ON CONFLICT (profile_id, work_id) DO NOTHING",
            (new_work, now, new_work, new_work, now, listing_id))

    def _merge_people(self, work_id: str, other_work_id: str) -> None:
        """Each person's two records become one. Where only one value can stand the kept Work's does; a mark set on
        either stays set, and nothing anybody wrote is dropped."""
        both = (work_id, other_work_id)
        self.conn.execute(
            "INSERT INTO shelf_entries (profile_id, work_id, added_at, is_favorite, is_pinned, completed_at)"
            " SELECT profile_id, ?, added_at, is_favorite, is_pinned, completed_at FROM shelf_entries WHERE work_id = ?"
            " ON CONFLICT (profile_id, work_id) DO UPDATE SET added_at = min(added_at, excluded.added_at),"
            " is_favorite = max(is_favorite, excluded.is_favorite), is_pinned = max(is_pinned, excluded.is_pinned),"
            " completed_at = coalesce(completed_at, excluded.completed_at)", both)
        self.conn.execute("DELETE FROM shelf_entries WHERE work_id = ?", (other_work_id,))
        self.conn.execute(
            "INSERT INTO work_notes (profile_id, work_id, rating, note, created_at, updated_at)"
            " SELECT profile_id, ?, rating, note, created_at, updated_at FROM work_notes WHERE work_id = ?"
            " ON CONFLICT (profile_id, work_id) DO UPDATE SET rating = coalesce(rating, excluded.rating),"
            " note = CASE WHEN coalesce(note, '') = '' THEN excluded.note"
            "  WHEN coalesce(excluded.note, '') IN ('', note) THEN note ELSE note || char(10, 10) || excluded.note END,"
            " updated_at = max(updated_at, excluded.updated_at)", both)
        for table, owner in (("work_tags", "tag_id"), ("collection_works", "collection_id")):
            # Whose tag or collection it is does not change; where both Works are in it, one entry is enough and
            # the other goes with its Work.
            self.conn.execute(f"UPDATE {table} SET work_id = ? WHERE work_id = ? AND {owner} NOT IN"
                              f" (SELECT {owner} FROM {table} WHERE work_id = ?)", (*both, work_id))
        self.conn.execute("UPDATE OR IGNORE follows SET work_id = ? WHERE work_id = ?", both)
        self.conn.execute("DELETE FROM follows WHERE work_id = ?", (other_work_id,))
        self.conn.execute("UPDATE release_events SET work_id = ? WHERE work_id = ?", both)

    def merge(self, work_id: str, other_work_id: str) -> None:
        if work_id == other_work_id:
            raise MappingError("cannot merge a work with itself")
        works = {r["id"]: r for r in self.conn.execute("SELECT * FROM works WHERE id IN (?, ?)", (work_id, other_work_id))}
        if len(works) != 2:
            raise MappingError("unknown work")
        conflicts = self.conn.execute(
            "SELECT count(*) FROM source_tracks a JOIN source_tracks b ON a.kind = 'local' AND b.kind = 'local'"
            " AND a.language = b.language WHERE a.work_id = ? AND b.work_id = ?", (work_id, other_work_id)).fetchone()[0]
        if conflicts:
            raise MappingError("these works have local tracks for the same language; split them first")
        now = utcnow_iso()
        with transaction(self.conn):
            self.conn.execute("INSERT OR IGNORE INTO work_aliases (id, work_id, title, kind, created_at)"
                              " VALUES (?, ?, ?, 'historical', ?)",
                              (new_id(), work_id, works[other_work_id]["display_title"], now))
            for table in ("source_listings", "source_tracks"):
                self.conn.execute(f"UPDATE {table} SET work_id = ? WHERE work_id = ?", (work_id, other_work_id))
            self.conn.execute("UPDATE work_aliases SET work_id = ? WHERE work_id = ?", (work_id, other_work_id))
            self._merge_people(work_id, other_work_id)
            self.conn.execute("UPDATE imports SET work_id = ? WHERE work_id = ?", (work_id, other_work_id))
            self.conn.execute("UPDATE work_mappings SET work_id = ? WHERE work_id = ?", (work_id, other_work_id))
            self.conn.execute("UPDATE work_mappings SET other_work_id = NULL WHERE other_work_id = ?", (other_work_id,))
            self.conn.execute("DELETE FROM works WHERE id = ?", (other_work_id,))
            self._record("merge", work_id=work_id, other_work_id=None)
            self.conn.execute("DELETE FROM search_index WHERE work_id = ?", (other_work_id,))
        index_work(self.conn, work_id)
