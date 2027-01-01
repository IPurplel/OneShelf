"""My Shelf, Follow, notifications and health API."""
from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from oneshelf.api.sources import error, managers_only, positions_saved, services
from oneshelf.follow.service import fresh_works
from oneshelf.notifications.about import subjects
from oneshelf.profiles.current import CurrentProfile, require_profile
from oneshelf.profiles.settings import ProfileSettings
from oneshelf.search.presentation import work_covers
from oneshelf.services.worker import in_worker, rebound

router = APIRouter(prefix="/api")


def _entry(entry) -> dict:
    return asdict(entry)


@router.get("/shelf", dependencies=[Depends(positions_saved)])
async def shelf_view(request: Request, view: str = "all", q: str | None = None,
                     who: CurrentProfile = Depends(require_profile)):
    shelf = services(request).shelf
    try:
        entries = shelf.search(q, profile_id=who.id) if q else shelf.view(view, profile_id=who.id)
    except ValueError as exc:
        return error(422, "UNKNOWN_VIEW", str(exc))
    return {"view": "search" if q else view, "entries": [_entry(e) for e in entries]}


class ShelfBody(BaseModel):
    favorite: bool | None = None
    pinned: bool | None = None
    completed: bool | None = None


class BatchBody(BaseModel):
    work_ids: list[str] = Field(min_length=1, max_length=200)
    action: str = Field(pattern=r"^(favorite|unfavorite|complete|uncomplete|remove|delete_files)$")


# Registered before `/shelf/{work_id}`: that route would otherwise take "batch" for a work id.
@router.post("/shelf/batch")
async def shelf_batch(request: Request, body: BatchBody, who: CurrentProfile = Depends(require_profile)):
    if body.action == "delete_files" and not who.is_manager:
        return managers_only()
    shelf = services(request).shelf
    count = deleted = freed = 0
    for wid in body.work_ids:
        if shelf.get(wid, profile_id=who.id) is None:         # not on the shelf: nothing to change for that one
            continue
        try:
            if body.action == "delete_files":
                # Files only: the Work stays on the shelf, followed and with its progress (§23, INV-10).
                files, size = shelf.delete_work_files(wid)
                if not files:
                    continue
                deleted, freed = deleted + files, freed + size
            elif body.action == "favorite":
                shelf.set_favorite(wid, True, profile_id=who.id)
            elif body.action == "unfavorite":
                shelf.set_favorite(wid, False, profile_id=who.id)
            elif body.action == "complete":
                shelf.set_completed(wid, True, profile_id=who.id)
            elif body.action == "uncomplete":
                shelf.set_completed(wid, False, profile_id=who.id)
            elif body.action == "remove":
                shelf.remove(wid, profile_id=who.id)
        except ValueError:
            continue
        count += 1
    if body.action == "delete_files":
        return {"action": body.action, "affected": count, "deleted_files": deleted, "freed_bytes": freed}
    return {"action": body.action, "affected": count}


@router.post("/shelf/{work_id}")
async def shelf_add(request: Request, work_id: str, body: ShelfBody | None = None,
                    who: CurrentProfile = Depends(require_profile)):
    shelf = services(request).shelf
    try:
        entry = shelf.add(work_id, profile_id=who.id)
    except ValueError as exc:
        return error(404, "WORK_NOT_FOUND", str(exc))
    body = body or ShelfBody()
    if body.favorite is not None:
        entry = shelf.set_favorite(work_id, body.favorite, profile_id=who.id)
    if body.pinned is not None:
        entry = shelf.set_pinned(work_id, body.pinned, profile_id=who.id)
    if body.completed is not None:
        entry = shelf.set_completed(work_id, body.completed, profile_id=who.id)
    return _entry(entry)


@router.get("/shelf/{work_id}/removal-summary")
async def removal_summary(request: Request, work_id: str, who: CurrentProfile = Depends(require_profile)):
    return services(request).shelf.removal_summary(work_id, profile_id=who.id, may_delete_files=who.is_manager)


@router.delete("/shelf/{work_id}")
async def shelf_remove(request: Request, work_id: str, delete_files: bool = False,
                       who: CurrentProfile = Depends(require_profile)):
    """Removing from the Shelf never unfollows and only deletes files when asked (§23). The files are the
    household's, so only a manager can ask for that."""
    if delete_files and not who.is_manager:
        return managers_only()
    return services(request).shelf.remove(work_id, profile_id=who.id, delete_files=delete_files)


@router.delete("/works/{work_id}/files")
async def delete_files(request: Request, work_id: str):
    files, freed = services(request).shelf.delete_work_files(work_id)
    return {"work_id": work_id, "deleted_files": files, "freed_bytes": freed}


@router.delete("/units/{unit_id}/files")
async def delete_unit_files(request: Request, unit_id: str):
    """One chapter's or book's files. The unit, its progress and its Work stay (§23)."""
    outcome = services(request).shelf.delete_unit_files(unit_id)
    if outcome is None:
        return error(404, "UNIT_NOT_FOUND", "No reading unit by that id.")
    return {"unit_id": unit_id, "deleted_files": outcome[0], "freed_bytes": outcome[1]}


class FollowBody(BaseModel):
    language: str = Field(min_length=1, max_length=35)
    source_id: str = Field(min_length=1, max_length=64)
    track_id: str = Field(min_length=1, max_length=64)


@router.get("/follows")
async def list_follows(request: Request, who: CurrentProfile = Depends(require_profile)):
    s = services(request)
    rows = s.conn.execute(
        "SELECT f.work_id, f.language, w.display_title AS work_title, w.content_type"
        " FROM follows f JOIN works w ON w.id = f.work_id"
        " WHERE f.profile_id = ? ORDER BY f.created_at DESC, f.language", (who.id,)).fetchall()
    names = {plugin.id: plugin.name for plugin in s.plugins.list()}
    covers = work_covers(s.conn, list({r["work_id"] for r in rows}), profile_id=who.id)
    newest = {work.work_id: work.newest_at for work in fresh_works(s.conn, profile_id=who.id)}
    follows = []
    for r in rows:
        status = asdict(s.follows.status(r["work_id"], profile_id=who.id, language=r["language"]))
        follows.append({**status, "work_title": r["work_title"], "content_type": r["content_type"],
                        "cover_url": covers.get(r["work_id"]), "newest_release_at": newest.get(r["work_id"]),
                        "source_name": names.get(status["source_id"], status["source_id"])})
    return {"follows": follows}


class UndoBody(BaseModel):
    undo_token: str = Field(min_length=1, max_length=64)


@router.post("/follows/undo")
async def undo_unfollow(request: Request, body: UndoBody, who: CurrentProfile = Depends(require_profile)):
    try:
        return asdict(services(request).follows.undo_unfollow(body.undo_token, profile_id=who.id))
    except ValueError as exc:
        return error(409, "UNDO_EXPIRED", str(exc))


@router.post("/follows/check-all")
async def check_all_follows(request: Request, who: CurrentProfile = Depends(require_profile)):
    return {"checked": await services(request).follow_runner.check_mine(profile_id=who.id)}


@router.post("/follows/{work_id}")
async def follow(request: Request, work_id: str, body: FollowBody, who: CurrentProfile = Depends(require_profile)):
    s = services(request)
    try:
        record = s.follows.follow(work_id, language=body.language, source_id=body.source_id, track_id=body.track_id,
                                  profile_id=who.id)
    except ValueError as exc:
        return error(422, "INVALID_FOLLOW", str(exc))
    return asdict(record)


@router.post("/follows/{work_id}/preferred-source")
async def change_preferred_source(request: Request, work_id: str, body: FollowBody,
                                  who: CurrentProfile = Depends(require_profile)):
    s = services(request)
    try:
        return asdict(s.follows.change_preferred_source(work_id, language=body.language,
                                                          source_id=body.source_id, track_id=body.track_id,
                                                          profile_id=who.id))
    except ValueError as exc:
        return error(404, "NOT_FOLLOWED", str(exc))


@router.delete("/follows/{work_id}")
async def unfollow(request: Request, work_id: str, language: str | None = None,
                   who: CurrentProfile = Depends(require_profile)):
    try:
        token = services(request).follows.unfollow(work_id, profile_id=who.id, language=language)
    except ValueError as exc:
        return error(404, "NOT_FOLLOWED", str(exc))
    return {"work_id": work_id, "undo_token": token}


class AutoDownloadFollowBody(BaseModel):
    enabled: bool
    language: str | None = Field(default=None, max_length=35)


@router.post("/follows/{work_id}/auto-download")
async def set_follow_auto_download(request: Request, work_id: str, body: AutoDownloadFollowBody,
                                   who: CurrentProfile = Depends(require_profile)):
    """Download this Follow's new releases by itself, or only report them (ADR 0005)."""
    try:
        return asdict(services(request).follows.set_auto_download(work_id, profile_id=who.id, language=body.language,
                                                                  enabled=body.enabled))
    except ValueError as exc:
        return error(404, "NOT_FOLLOWED", str(exc))


@router.post("/follows/{work_id}/seen")
async def mark_releases_seen(request: Request, work_id: str, language: str | None = None,
                             who: CurrentProfile = Depends(require_profile)):
    """§20, §26.12: acknowledging releases is what makes "new" stop being new."""
    s = services(request)
    # A work that is opened says this while its page and its covers are asked for: the disk is waited for elsewhere.
    marked = await in_worker(s.conn, lambda conn: rebound(s.follows, conn).mark_releases_seen(
        work_id, profile_id=who.id, language=language))
    return {"work_id": work_id, "marked": marked}


@router.post("/follows/{work_id}/check")
async def check_follow(request: Request, work_id: str, language: str | None = None,
                       who: CurrentProfile = Depends(require_profile)):
    try:
        return await services(request).follow_runner.check_work(work_id, profile_id=who.id, language=language)
    except ValueError as exc:
        return error(404, "NOT_FOLLOWED", str(exc))


class NotificationSettingsBody(BaseModel):
    source_recovered: bool


@router.get("/notifications/settings")
async def notification_settings(request: Request, who: CurrentProfile = Depends(require_profile)):
    """Declared before `/notifications/{action}`, which would otherwise swallow it (I-15)."""
    settings = ProfileSettings(services(request).conn, profile_id=who.id)
    return {"source_recovered": settings.get("notifications.source_recovered", False)}


@router.post("/notifications/settings")
async def set_notification_settings(request: Request, body: NotificationSettingsBody,
                                    who: CurrentProfile = Depends(require_profile)):
    settings = ProfileSettings(services(request).conn, profile_id=who.id)
    settings.set("notifications.source_recovered", body.source_recovered)
    return {"source_recovered": body.source_recovered}


@router.get("/notifications")
async def list_notifications(request: Request, attention: bool = False,
                             who: CurrentProfile = Depends(require_profile)):
    s = services(request)
    needs_attention = s.notifications.needs_attention(profile_id=who.id)
    items = needs_attention if attention else s.notifications.active(profile_id=who.id)
    about = subjects(s.conn, items, source_names={plugin.id: plugin.name for plugin in s.plugins.list()})
    open_ids = {n.id for n in needs_attention}
    return {"notifications": [{**asdict(n), "about": of, "needs_attention": n.id in open_ids}
                              for n, of in zip(items, about, strict=True)],
            "needs_attention": len(needs_attention)}


@router.post("/notifications/{action}")
async def notification_action(request: Request, action: str, who: CurrentProfile = Depends(require_profile)):
    service = services(request).notifications
    if action == "mark-all-seen":
        return {"updated": service.mark_all_seen(profile_id=who.id)}
    if action == "clear-seen":
        return {"removed": service.clear_seen(profile_id=who.id)}
    if action == "cleanup":
        return {"removed": service.cleanup(profile_id=who.id)}
    return error(404, "UNKNOWN_ACTION", f"unknown notification action {action!r}")


@router.get("/sources/{source_id}/health/state")
async def health_state(request: Request, source_id: str):
    service = services(request).health
    capabilities = service.evaluate(source_id)
    return {"source_id": source_id, "overall": service.overall(source_id),
            "capabilities": {name: asdict(value) for name, value in capabilities.items()}}
