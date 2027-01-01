"""Tags, collections and work notes API. All of them are one person's: another's is answered as if it were not there."""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from oneshelf.api.sources import error, services
from oneshelf.domain.ids import new_id
from oneshelf.domain.clock import utcnow_iso
from oneshelf.profiles.current import CurrentProfile, require_profile
from oneshelf.search.presentation import work_covers

router = APIRouter(prefix="/api")


OWNED = {"tag": "tags", "collection": "collections"}


def _exists(conn, kind: str, row_id: str, who: CurrentProfile) -> bool:
    if kind == "work":
        return conn.execute("SELECT 1 FROM works WHERE id = ?", (row_id,)).fetchone() is not None
    return conn.execute(f"SELECT 1 FROM {OWNED[kind]} WHERE id = ? AND profile_id = ?",
                        (row_id, who.id)).fetchone() is not None


def _missing(conn, who: CurrentProfile, **rows: str):
    """A 404 for the first named row that is not there, or not theirs, instead of a foreign-key failure (500)."""
    for kind, row_id in rows.items():
        if not _exists(conn, kind, row_id, who):
            return error(404, f"{kind.upper()}_NOT_FOUND", f"no {kind} {row_id}")
    return None


# ── Tags ─────────────────────────────────────────────────────────────────────

class TagBody(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    color: str | None = None


@router.get("/tags")
async def list_tags(request: Request, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    rows = conn.execute(
        "SELECT t.id, t.name, t.color, count(wt.work_id) AS work_count FROM tags t"
        " LEFT JOIN work_tags wt ON wt.tag_id = t.id WHERE t.profile_id = ? GROUP BY t.id"
        " ORDER BY t.name COLLATE NOCASE", (who.id,)).fetchall()
    return {"tags": [dict(r) for r in rows]}


@router.post("/tags")
async def create_tag(request: Request, body: TagBody, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    existing = conn.execute("SELECT id FROM tags WHERE profile_id = ? AND name = ? COLLATE NOCASE",
                            (who.id, body.name)).fetchone()
    if existing:
        return error(409, "TAG_EXISTS", f"tag {body.name!r} already exists")
    tag_id = new_id()
    try:
        conn.execute("INSERT INTO tags (id, profile_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)",
                     (tag_id, who.id, body.name, body.color, utcnow_iso()))
    except sqlite3.IntegrityError:          # created by another request in the meantime
        return error(409, "TAG_EXISTS", f"tag {body.name!r} already exists")
    conn.commit()
    return {"id": tag_id, "name": body.name, "color": body.color}


@router.delete("/tags/{tag_id}")
async def delete_tag(request: Request, tag_id: str, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    conn.execute("DELETE FROM tags WHERE id = ? AND profile_id = ?", (tag_id, who.id))   # its works go with it
    conn.commit()
    return {"deleted": tag_id}


@router.post("/works/{work_id}/tags/{tag_id}")
async def tag_work(request: Request, work_id: str, tag_id: str, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    if (problem := _missing(conn, who, work=work_id, tag=tag_id)) is not None:
        return problem
    conn.execute("INSERT INTO work_tags (work_id, tag_id, created_at) VALUES (?, ?, ?)"
                 " ON CONFLICT (work_id, tag_id) DO NOTHING",
                 (work_id, tag_id, utcnow_iso()))
    conn.commit()
    return {"work_id": work_id, "tag_id": tag_id}


@router.delete("/works/{work_id}/tags/{tag_id}")
async def untag_work(request: Request, work_id: str, tag_id: str, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    conn.execute("DELETE FROM work_tags WHERE work_id = ? AND tag_id IN"
                 " (SELECT id FROM tags WHERE id = ? AND profile_id = ?)", (work_id, tag_id, who.id))
    conn.commit()
    return {"work_id": work_id, "tag_id": tag_id}


@router.get("/works/{work_id}/tags")
async def work_tags(request: Request, work_id: str, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    rows = conn.execute(
        "SELECT t.* FROM tags t JOIN work_tags wt ON wt.tag_id = t.id WHERE wt.work_id = ? AND t.profile_id = ?"
        " ORDER BY t.name COLLATE NOCASE", (work_id, who.id)).fetchall()
    return {"tags": [{"id": r["id"], "name": r["name"], "color": r["color"]} for r in rows]}


# ── Collections ──────────────────────────────────────────────────────────────

class CollectionBody(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    is_smart: bool = False
    filter_json: str | None = None


# How many covers a shelf shows standing on it in My Shelf; the rest are counted.
SHELF_COVERS = 6


class RenameBody(BaseModel):
    name: str = Field(min_length=1, max_length=120)


def _shelf_works(conn, collection_id: str, who: CurrentProfile, limit: int | None = None) -> list[dict]:
    """A shelf's works, most recently placed first, as cards: title, kind and cover (INV-28: presentation)."""
    rows = conn.execute(
        "SELECT w.id, w.display_title, w.content_type FROM works w JOIN collection_works cw ON cw.work_id = w.id"
        " JOIN collections c ON c.id = cw.collection_id WHERE cw.collection_id = ? AND c.profile_id = ?"
        " ORDER BY cw.added_at DESC, w.display_title LIMIT ?",
        (collection_id, who.id, -1 if limit is None else limit)).fetchall()
    covers = work_covers(conn, [r["id"] for r in rows], profile_id=who.id)
    return [{"work_id": r["id"], "title": r["display_title"], "content_type": r["content_type"],
             "cover_url": covers.get(r["id"])} for r in rows]


@router.get("/collections")
async def list_collections(request: Request, who: CurrentProfile = Depends(require_profile)):
    """Your own shelves ("Novels", "Summer"...), each with its first covers so it can be drawn as a shelf."""
    conn = services(request).conn
    rows = conn.execute(
        "SELECT c.*, (SELECT count(*) FROM collection_works cw WHERE cw.collection_id = c.id) AS work_count"
        " FROM collections c WHERE c.profile_id = ? ORDER BY c.name COLLATE NOCASE", (who.id,)).fetchall()
    result = []
    for r in rows:
        shown = _shelf_works(conn, r["id"], who, SHELF_COVERS)
        result.append({"id": r["id"], "name": r["name"], "is_smart": bool(r["is_smart"]),
                        "filter_json": r["filter_json"], "work_count": r["work_count"],
                        "works": shown, "covers": [w["cover_url"] for w in shown]})
    return {"collections": result}


@router.get("/collections/{collection_id}")
async def get_collection(request: Request, collection_id: str, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    row = conn.execute("SELECT * FROM collections WHERE id = ? AND profile_id = ?",
                       (collection_id, who.id)).fetchone()
    if row is None:
        return error(404, "COLLECTION_NOT_FOUND", "This shelf does not exist.")
    return {"id": row["id"], "name": row["name"], "works": _shelf_works(conn, collection_id, who)}


@router.patch("/collections/{collection_id}")
async def rename_collection(request: Request, collection_id: str, body: RenameBody,
                            who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    cursor = conn.execute("UPDATE collections SET name = ?, updated_at = ? WHERE id = ? AND profile_id = ?",
                          (body.name.strip(), utcnow_iso(), collection_id, who.id))
    conn.commit()
    if cursor.rowcount == 0:
        return error(404, "COLLECTION_NOT_FOUND", "This shelf does not exist.")
    return {"id": collection_id, "name": body.name.strip()}


@router.get("/works/{work_id}/collections")
async def work_collections(request: Request, work_id: str, who: CurrentProfile = Depends(require_profile)):
    """Which of your shelves hold this work, for the picker on its page."""
    conn = services(request).conn
    return {"collection_ids": [r[0] for r in conn.execute(
        "SELECT cw.collection_id FROM collection_works cw JOIN collections c ON c.id = cw.collection_id"
        " WHERE cw.work_id = ? AND c.profile_id = ? ORDER BY cw.added_at", (work_id, who.id))]}


@router.post("/collections")
async def create_collection(request: Request, body: CollectionBody,
                            who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    cid = new_id()
    now = utcnow_iso()
    conn.execute("INSERT INTO collections (id, profile_id, name, is_smart, filter_json, created_at, updated_at)"
                 " VALUES (?, ?, ?, ?, ?, ?, ?)",
                 (cid, who.id, body.name, int(body.is_smart), body.filter_json, now, now))
    conn.commit()
    return {"id": cid, "name": body.name, "is_smart": body.is_smart}


@router.delete("/collections/{collection_id}")
async def delete_collection(request: Request, collection_id: str,
                            who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    conn.execute("DELETE FROM collections WHERE id = ? AND profile_id = ?", (collection_id, who.id))   # not its works
    conn.commit()
    return {"deleted": collection_id}


@router.post("/collections/{collection_id}/works/{work_id}")
async def add_to_collection(request: Request, collection_id: str, work_id: str,
                            who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    if (problem := _missing(conn, who, collection=collection_id, work=work_id)) is not None:
        return problem
    conn.execute("INSERT INTO collection_works (collection_id, work_id, added_at) VALUES (?, ?, ?)"
                 " ON CONFLICT (collection_id, work_id) DO NOTHING",
                 (collection_id, work_id, utcnow_iso()))
    conn.commit()
    # A work on one of your shelves is in your library: it joins My Shelf too (already there, nothing changes).
    services(request).shelf.add(work_id, profile_id=who.id)
    return {"collection_id": collection_id, "work_id": work_id}


@router.delete("/collections/{collection_id}/works/{work_id}")
async def remove_from_collection(request: Request, collection_id: str, work_id: str,
                                 who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    conn.execute("DELETE FROM collection_works WHERE work_id = ? AND collection_id IN"
                 " (SELECT id FROM collections WHERE id = ? AND profile_id = ?)", (work_id, collection_id, who.id))
    conn.commit()
    return {"collection_id": collection_id, "work_id": work_id}


@router.get("/collections/{collection_id}/works")
async def collection_works(request: Request, collection_id: str,
                           who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    rows = conn.execute(
        "SELECT w.id, w.display_title FROM works w JOIN collection_works cw ON cw.work_id = w.id"
        " JOIN collections c ON c.id = cw.collection_id WHERE cw.collection_id = ? AND c.profile_id = ?"
        " ORDER BY cw.added_at DESC", (collection_id, who.id)).fetchall()
    return {"works": [{"work_id": r["id"], "title": r["display_title"]} for r in rows]}


# ── Work Notes & Ratings ─────────────────────────────────────────────────────

class NoteBody(BaseModel):
    rating: int | None = Field(default=None, ge=1, le=10)
    note: str | None = None


@router.get("/works/{work_id}/notes")
async def get_notes(request: Request, work_id: str, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    row = conn.execute("SELECT * FROM work_notes WHERE profile_id = ? AND work_id = ?",
                       (who.id, work_id)).fetchone()
    if row is None:
        return {"work_id": work_id, "rating": None, "note": None}
    return {"work_id": work_id, "rating": row["rating"], "note": row["note"]}


@router.put("/works/{work_id}/notes")
async def set_notes(request: Request, work_id: str, body: NoteBody,
                    who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    if (problem := _missing(conn, who, work=work_id)) is not None:
        return problem
    now = utcnow_iso()
    conn.execute(
        "INSERT INTO work_notes (profile_id, work_id, rating, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
        " ON CONFLICT (profile_id, work_id) DO UPDATE SET rating = excluded.rating, note = excluded.note,"
        " updated_at = excluded.updated_at",
        (who.id, work_id, body.rating, body.note, now, now))
    conn.commit()
    return {"work_id": work_id, "rating": body.rating, "note": body.note}


@router.delete("/works/{work_id}/notes")
async def delete_notes(request: Request, work_id: str, who: CurrentProfile = Depends(require_profile)):
    conn = services(request).conn
    conn.execute("DELETE FROM work_notes WHERE profile_id = ? AND work_id = ?", (who.id, work_id))
    conn.commit()
    return {"work_id": work_id}
