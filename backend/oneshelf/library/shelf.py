"""My Shelf (Master §22, §23; INV-10).

Adding is immediate and needs no files. Shelf, Follow, files and progress are independent: removing a
Work from the Shelf never unfollows or deletes files unless asked, and Delete Files keeps Shelf, Follow
and reading progress. Completed stays Completed when new releases appear (§5.6).
"""
from __future__ import annotations

import sqlite3
from dataclasses import dataclass

from oneshelf.db.connection import transaction
from oneshelf.search.presentation import work_covers
from oneshelf.domain.clock import utcnow_iso
from oneshelf.search.index import search_local
from oneshelf.storage.paths import PathSafetyError, delete_managed_file
from oneshelf.storage.roots import get_root

VIEWS = ("all", "saved", "reading", "completed", "favorites", "pinned", "downloaded")


def _content_type(row: sqlite3.Row) -> str | None:
    value = row["content_type"]
    return None if value in (None, "unknown") else value


@dataclass(frozen=True)
class ShelfEntry:
    work_id: str
    title: str
    added_at: str
    is_favorite: bool
    is_pinned: bool
    completed_at: str | None
    releases_since_completion: int = 0
    cover_url: str | None = None          # presentation only (INV-28)
    last_read_at: str | None = None
    read_fraction: float = 0.0
    total_bytes: int = 0
    content_type: str | None = None
    downloaded_units: int = 0


def put_on_shelf(conn: sqlite3.Connection, work_id: str, profile_id: str, now: str) -> None:
    """Idempotent, for whoever already holds a transaction. Not `INSERT OR IGNORE`: that would also pass over a
    missing owner in silence."""
    conn.execute("INSERT INTO shelf_entries (profile_id, work_id, added_at) VALUES (?, ?, ?)"
                 " ON CONFLICT (profile_id, work_id) DO NOTHING", (profile_id, work_id, now))


class ShelfService:
    def __init__(self, conn: sqlite3.Connection, *, events=None) -> None:
        self.conn = conn
        self.events = events

    # -- queries ----------------------------------------------------------------------------------

    def _row(self, work_id: str, profile_id: str) -> sqlite3.Row | None:
        return self.conn.execute(
            "SELECT s.*, w.display_title, w.content_type FROM shelf_entries s JOIN works w ON w.id = s.work_id"
            " WHERE s.profile_id = ? AND s.work_id = ?", (profile_id, work_id)).fetchone()

    def get(self, work_id: str, *, profile_id: str) -> ShelfEntry | None:
        row = self._row(work_id, profile_id)
        return self._batch_entries([row], profile_id)[0] if row else None

    def _batch_entries(self, rows: list[sqlite3.Row], profile_id: str) -> list[ShelfEntry]:
        if not rows:
            return []
        work_ids = [r["work_id"] for r in rows]
        ph = ",".join("?" * len(work_ids))

        releases_map: dict[str, int] = {wid: 0 for wid in work_ids}
        completed = {r["work_id"]: r["completed_at"] for r in rows if r["completed_at"]}
        if completed:
            c_ids = list(completed)
            c_ph = ",".join("?" * len(c_ids))
            for ev in self.conn.execute(
                    f"SELECT r.work_id, r.detected_at FROM follows f JOIN release_events r ON r.follow_id = f.id"
                    f" WHERE f.profile_id = ? AND r.work_id IN ({c_ph})", [profile_id, *c_ids]).fetchall():
                if ev["detected_at"] > completed[ev["work_id"]]:
                    releases_map[ev["work_id"]] = releases_map.get(ev["work_id"], 0) + 1

        # One walk over the units and one over the files: each covers every unit of every Work shown.
        last_read_map: dict[str, str | None] = {}
        fraction_map: dict[str, float] = {}
        for row in self.conn.execute(
                f"SELECT t.work_id,"
                f" max(CASE WHEN rs.read_state != 'unread' THEN rs.updated_at END) AS last_read,"
                f" count(CASE WHEN rs.read_state = 'read' THEN 1 END) AS read_count,"
                f" count(*) AS total"
                f" FROM reading_units u"
                f" JOIN source_tracks t ON t.id = u.track_id"
                f" LEFT JOIN reading_state rs ON rs.reading_unit_id = u.id AND rs.profile_id = ?"
                f" WHERE t.work_id IN ({ph})"
                f" GROUP BY t.work_id", [profile_id, *work_ids]).fetchall():
            last_read_map[row["work_id"]] = row["last_read"]
            fraction_map[row["work_id"]] = row["read_count"] / row["total"]

        bytes_map: dict[str, int] = {}
        downloaded_map: dict[str, int] = {}
        for row in self.conn.execute(
                f"SELECT t.work_id, coalesce(sum(a.size_bytes), 0) AS total_bytes,"
                f" count(DISTINCT CASE WHEN a.integrity = 'ok' THEN a.reading_unit_id END) AS units"
                f" FROM assets a"
                f" JOIN reading_units u ON u.id = a.reading_unit_id"
                f" JOIN source_tracks t ON t.id = u.track_id"
                f" WHERE t.work_id IN ({ph})"
                f" GROUP BY t.work_id", work_ids).fetchall():
            bytes_map[row["work_id"]] = row["total_bytes"]
            downloaded_map[row["work_id"]] = row["units"]

        covers = work_covers(self.conn, work_ids, profile_id=profile_id)

        return [ShelfEntry(
            r["work_id"], r["display_title"], r["added_at"],
            bool(r["is_favorite"]), bool(r["is_pinned"]), r["completed_at"],
            releases_map.get(r["work_id"], 0), covers.get(r["work_id"]),
            last_read_map.get(r["work_id"]), fraction_map.get(r["work_id"], 0.0),
            bytes_map.get(r["work_id"], 0), _content_type(r), downloaded_map.get(r["work_id"], 0),
        ) for r in rows]

    def view(self, name: str = "all", *, profile_id: str) -> list[ShelfEntry]:
        if name not in VIEWS:
            raise ValueError(f"unknown shelf view {name!r}")
        clauses = {
            "all": "",
            "favorites": " AND s.is_favorite = 1",
            "pinned": " AND s.is_pinned = 1",
            "completed": " AND s.completed_at IS NOT NULL",
            "reading": " AND s.completed_at IS NULL AND EXISTS (SELECT 1 FROM reading_state rs"
                       " JOIN reading_units u ON u.id = rs.reading_unit_id JOIN source_tracks t ON t.id = u.track_id"
                       " WHERE t.work_id = s.work_id AND rs.profile_id = s.profile_id"
                       " AND rs.read_state IN ('partial', 'read'))",
            "saved": " AND s.completed_at IS NULL AND NOT EXISTS (SELECT 1 FROM reading_state rs"
                     " JOIN reading_units u ON u.id = rs.reading_unit_id JOIN source_tracks t ON t.id = u.track_id"
                     " WHERE t.work_id = s.work_id AND rs.profile_id = s.profile_id"
                     " AND rs.read_state IN ('partial', 'read'))",
            "downloaded": " AND EXISTS (SELECT 1 FROM assets a"
                          " JOIN reading_units u ON u.id = a.reading_unit_id"
                          " JOIN source_tracks t ON t.id = u.track_id"
                          " WHERE t.work_id = s.work_id AND a.integrity = 'ok')",
        }[name]
        rows = self.conn.execute(
            "SELECT s.*, w.display_title, w.content_type FROM shelf_entries s JOIN works w ON w.id = s.work_id"
            f" WHERE s.profile_id = ?{clauses} ORDER BY s.is_pinned DESC, s.added_at DESC", (profile_id,)).fetchall()
        return self._batch_entries(rows, profile_id)

    def search(self, query: str, *, profile_id: str, limit: int = 50) -> list[ShelfEntry]:
        """Shelf search is local only: the same index and ranking, no live source requests (§22)."""
        matched_rows = []
        for result in search_local(self.conn, query, profile_id=profile_id, limit=limit):
            row = self._row(result.work_id, profile_id)
            if row is not None:
                matched_rows.append(row)
        return self._batch_entries(matched_rows, profile_id)

    # -- mutations --------------------------------------------------------------------------------

    def _emit(self, event: str, payload: dict, *, profile_id: str | None) -> None:
        if self.events is not None:
            self.events.publish(event, payload, profile_id=profile_id)

    def add(self, work_id: str, *, profile_id: str) -> ShelfEntry:
        if self.conn.execute("SELECT 1 FROM works WHERE id = ?", (work_id,)).fetchone() is None:
            raise ValueError(f"unknown work {work_id}")
        with transaction(self.conn):
            put_on_shelf(self.conn, work_id, profile_id, utcnow_iso())
        self._emit("shelf.changed", {"work_id": work_id, "action": "added"}, profile_id=profile_id)
        return self.get(work_id, profile_id=profile_id)

    def _set_flag(self, work_id: str, column: str, value, profile_id: str) -> ShelfEntry:
        with transaction(self.conn):
            self.conn.execute(f"UPDATE shelf_entries SET {column} = ? WHERE profile_id = ? AND work_id = ?",
                              (value, profile_id, work_id))
        self._emit("shelf.changed", {"work_id": work_id, "action": column}, profile_id=profile_id)
        return self.get(work_id, profile_id=profile_id)

    def set_favorite(self, work_id: str, value: bool, *, profile_id: str) -> ShelfEntry:
        return self._set_flag(work_id, "is_favorite", int(value), profile_id)

    def set_pinned(self, work_id: str, value: bool, *, profile_id: str) -> ShelfEntry:
        return self._set_flag(work_id, "is_pinned", int(value), profile_id)

    def set_completed(self, work_id: str, value: bool, *, profile_id: str) -> ShelfEntry:
        return self._set_flag(work_id, "completed_at", utcnow_iso() if value else None, profile_id)

    # -- removal ----------------------------------------------------------------------------------

    def _assets(self, work_id: str) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT a.* FROM assets a JOIN reading_units u ON u.id = a.reading_unit_id"
            " JOIN source_tracks t ON t.id = u.track_id WHERE t.work_id = ?", (work_id,)).fetchall()

    def removal_summary(self, work_id: str, *, profile_id: str, may_delete_files: bool = False) -> dict:
        """What a destructive dialog must state before removing (§47).

        The files are everybody's: whoever may delete them is told how many other people have this Work on their
        shelf, never who. Nobody else is, or the question would be a way to look into another's shelf.
        """
        assets = self._assets(work_id)
        progress = self.conn.execute(
            "SELECT count(*) FROM reading_state rs JOIN reading_units u ON u.id = rs.reading_unit_id"
            " JOIN source_tracks t ON t.id = u.track_id WHERE rs.profile_id = ? AND t.work_id = ?"
            " AND rs.read_state != 'unread'", (profile_id, work_id)).fetchone()[0]
        followed = self.conn.execute("SELECT count(*) FROM follows WHERE profile_id = ? AND work_id = ?",
                                     (profile_id, work_id)).fetchone()[0]
        others = self.conn.execute("SELECT count(*) FROM shelf_entries WHERE work_id = ? AND profile_id != ?",
                                   (work_id, profile_id)).fetchone()[0] if may_delete_files else None
        return {"work_id": work_id, "files": len(assets), "bytes": sum(a["size_bytes"] for a in assets),
                "has_progress": progress > 0, "is_followed": followed > 0, "others_with_it": others}

    def delete_files(self, work_id: str) -> int:
        """Deletes managed files only: Shelf, Follow and progress stay (§23, INV-10).

        A file OneShelf refuses to touch — a symlink standing where a managed file should be, or anything
        else that is not a regular file inside the root — keeps its record and is not counted. Reporting
        a deletion that did not happen would be a lie on a destructive path, and forgetting the asset
        would leave a file on disk that the library no longer knows about (§24.4, §47).
        """
        return self.delete_work_files(work_id)[0]

    def delete_work_files(self, work_id: str) -> tuple[int, int]:
        """(files deleted, bytes freed) for a whole Work."""
        return self._delete_assets(work_id, self._assets(work_id))

    def delete_unit_files(self, unit_id: str) -> tuple[int, int] | None:
        """One chapter's or book's files, with the same safety as a whole Work's. None: no such unit."""
        row = self.conn.execute(
            "SELECT t.work_id FROM reading_units u JOIN source_tracks t ON t.id = u.track_id WHERE u.id = ?",
            (unit_id,)).fetchone()
        if row is None:
            return None
        assets = self.conn.execute("SELECT * FROM assets WHERE reading_unit_id = ?", (unit_id,)).fetchall()
        return self._delete_assets(row["work_id"], assets)

    def _delete_assets(self, work_id: str, assets: list[sqlite3.Row]) -> tuple[int, int]:
        removed = freed = 0
        for asset in assets:
            root = get_root(self.conn, asset["storage_root_id"])
            try:
                delete_managed_file(root.path, asset["relative_path"])
            except PathSafetyError:
                continue                    # not ours to delete: keep the record, count nothing
            except FileNotFoundError:
                pass                        # already gone: the record should follow it
            with transaction(self.conn):
                # The download or import that made the file stays in history, no longer pointing at it (I-110).
                self.conn.execute("UPDATE download_jobs SET asset_id = NULL WHERE asset_id = ?", (asset["id"],))
                self.conn.execute("UPDATE imports SET asset_id = NULL WHERE asset_id = ?", (asset["id"],))
                self.conn.execute("DELETE FROM assets WHERE id = ?", (asset["id"],))
            removed += 1
            freed += asset["size_bytes"]
        if removed:
            self._emit("shelf.changed", {"work_id": work_id, "action": "files_deleted", "files": removed},
                       profile_id=None)
        return removed, freed

    def remove(self, work_id: str, *, profile_id: str, delete_files: bool = False) -> dict:
        """From this person's shelf. `delete_files` removes the household's copies too: the caller has checked
        that this person may."""
        summary = self.removal_summary(work_id, profile_id=profile_id, may_delete_files=delete_files)
        if delete_files:
            summary["deleted_files"] = self.delete_files(work_id)
        with transaction(self.conn):
            self.conn.execute("DELETE FROM shelf_entries WHERE profile_id = ? AND work_id = ?", (profile_id, work_id))
        self._emit("shelf.changed", {"work_id": work_id, "action": "removed"}, profile_id=profile_id)
        return summary
