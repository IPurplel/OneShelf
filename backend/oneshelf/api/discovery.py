"""Discovery API: search (streamed), direct URL entry, Home sections, catalog trust and mappings."""
from __future__ import annotations

import asyncio
import json
from contextlib import aclosing
from dataclasses import asdict
from functools import lru_cache
from typing import Callable, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from oneshelf.plugins.classification import classify, classify_listing, defaults_for
from oneshelf.api.sources import error, positions_saved, services, source_failed
from oneshelf.catalog.trust import TrustRejected
from oneshelf.plugins.manager import PluginUnavailable
from oneshelf.plugins.labels import CATEGORIES
from oneshelf.plugins.runtime import AuthRequired, CapabilityError, RateLimited
from oneshelf.library.places import readings_of
from oneshelf.net.governor import Priority
from oneshelf.profiles.current import CurrentProfile, require_profile
from oneshelf.search.grouping import LiveListing, persist_listing
from oneshelf.search.presentation import cover_lookup_path, cover_path, raw_cover_url
from oneshelf.search.mapping import MappingError, MappingService
from oneshelf.search.url_resolve import UnsupportedUrl

router = APIRouter(prefix="/api")


def _provenance(p, can_download: Callable[[str], bool]) -> dict:
    # `downloadable`: whether this listing can be kept in one tap (a source with a download or reader recipe).
    return {**asdict(p), "cover_url": cover_path(p.source_id, p.cover_url), "downloadable": can_download(p.source_id)}


def _download_checker(source_service) -> Callable[[str], bool]:
    @lru_cache(maxsize=None)
    def can_download(source_id: str) -> bool:
        if source_id == "local":
            return False
        try:
            return bool(source_service.supports_download(source_id))
        except Exception:
            return False

    return can_download


def _no_download(_source_id: str) -> bool:
    return False


def _cover_previewer(plugins) -> Callable[[str], bool]:
    @lru_cache(maxsize=None)
    def can_preview(source_id: str) -> bool:
        try:
            recipe = plugins.load_active(source_id).recipes.get("work")
        except PluginUnavailable:
            return False
        return recipe is not None and "listing_key" in recipe.inputs and "cover_url" in recipe.extract.fields

    return can_preview


def _result(result, can_preview: Callable[[str], bool], can_download: Callable[[str], bool] = _no_download) -> dict:
    cover = result.cover_url
    if cover is None:
        candidates = [p for p in result.provenance if p.listing_key and can_preview(p.source_id)][:5]
        if candidates:
            first = candidates[0]
            alternates = [(p.source_id, p.listing_key, p.language) for p in candidates[1:]]
            cover = cover_lookup_path(first.source_id, first.listing_key, first.language, alternates)
    return {"work_id": result.work_id, "title": result.title, "content_type": result.content_type,
            "soft": result.soft, "availability": result.availability, "cover_url": cover,
            "provenance": [_provenance(p, can_download) for p in result.provenance]}


def _marked(s, results, can_preview: Callable[[str], bool], can_download: Callable[[str], bool], who: CurrentProfile) -> list[dict]:
    """Results that say which of them this person has on their shelf already, and how far they have read those."""
    shelf = s.discover.shelf_ids(profile_id=who.id)
    readings = readings_of(s.conn, [r.work_id for r in results if r.work_id in shelf], profile_id=who.id)
    return [{**_result(r, can_preview, can_download), "on_shelf": r.work_id in shelf,
             "read_fraction": readings[r.work_id].fraction if r.work_id in shelf else 0.0} for r in results]


def _update(s, update, can_preview: Callable[[str], bool], can_download: Callable[[str], bool], who: CurrentProfile) -> dict:
    return {"stage": update.stage, "results": _marked(s, update.results, can_preview, can_download, who),
            "source_status": update.source_status, "sources_total": update.sources_total,
            "sources_available": update.sources_available,
            "sources_done": update.sources_done, "sources_failed": update.sources_failed}


def _categories(values: list[str]) -> set[str] | None:
    by_name = {category.casefold(): category for category in CATEGORIES}
    resolved = [by_name.get(value.strip().casefold()) for value in values]
    return None if any(category is None for category in resolved) else set(resolved)


def _sse(payload: dict) -> str:
    return f"event: {payload['stage']}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.get("/search")
async def search(request: Request, q: str, refresh: bool = False,
                 category: list[str] | None = Query(default=None),
                 language: list[str] | None = Query(default=None),
                 who: CurrentProfile = Depends(require_profile)):
    """Local-first results stream in immediately; live sources enrich them progressively (§6.1)."""
    s = services(request)
    service = s.search
    can_preview = _cover_previewer(s.plugins)
    can_download = _download_checker(s.source_service)
    categories = _categories(category or [])
    if categories is None:
        return error(422, "INVALID_SEARCH_SCOPE", "Unknown search category.")

    async def stream():
        async with aclosing(service.search(q, profile_id=who.id, refresh=refresh, categories=categories,
                                           languages=set(language or ()))) as updates:
            async for update in updates:
                yield _sse(_update(s, update, can_preview, can_download, who))

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


class RetryBody(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    source_id: str = Field(min_length=1, max_length=64)
    categories: list[str] = Field(default_factory=list)
    languages: list[str] = Field(default_factory=list)


@router.post("/search/retry")
async def retry_source(request: Request, body: RetryBody, who: CurrentProfile = Depends(require_profile)):
    s = services(request)
    service = s.search
    categories = _categories(body.categories)
    if categories is None:
        return error(422, "INVALID_SEARCH_SCOPE", "Unknown search category.")
    last = None
    async for update in service.retry_source(body.query, body.source_id, profile_id=who.id,
                                             categories=categories, languages=set(body.languages)):
        last = update
    return _update(s, last, _cover_previewer(s.plugins), _download_checker(s.source_service), who)


class UrlBody(BaseModel):
    url: str = Field(min_length=1, max_length=2048)


@router.post("/resolve-url")
async def resolve_url(request: Request, body: UrlBody, who: CurrentProfile = Depends(require_profile)):
    s = services(request)
    try:
        preview = await s.url_resolver.preview(body.url, profile_id=who.id)
    except UnsupportedUrl as exc:
        return error(422, "UNSUPPORTED_URL", str(exc))
    except AuthRequired:
        return error(409, "SESSION_REQUIRED", "This source needs a connected account for that page.")
    except RateLimited as exc:
        return error(429, "RATE_LIMITED", f"The source is rate limited (retry after {exc.retry_after}s).")
    except CapabilityError as exc:
        return source_failed(exc)
    return {"source_id": preview.resolved.plugin_id, "capability": preview.resolved.capability,
            "identifier": preview.resolved.identifier, "result": _result(preview.result, _cover_previewer(s.plugins),
                                                                     _download_checker(s.source_service)),
            "details": asdict(preview.details) if preview.details else None}


@router.get("/home", dependencies=[Depends(positions_saved)])
async def home(request: Request, feeds: bool = True, who: CurrentProfile = Depends(require_profile)):
    s = services(request)
    sections = await s.home.sections(profile_id=who.id, feeds=feeds)
    hero = await s.home.hero(sections.continue_reading, profile_id=who.id)
    can_preview = _cover_previewer(s.plugins)
    can_download = _download_checker(s.source_service)
    return {"hero": asdict(hero) if hero else None,
            "continue_reading": [asdict(i) for i in sections.continue_reading],
            "new_chapters": [asdict(i) for i in sections.new_chapters],
            "trending": [_result(r, can_preview, can_download) for r in sections.trending],
            "latest": [_result(r, can_preview, can_download) for r in sections.latest],
            "recently_added": [asdict(i) for i in sections.recently_added]}


class BindBody(BaseModel):
    source_id: str = Field(min_length=1, max_length=64)
    listing_key: str = Field(min_length=1, max_length=512)
    title: str = Field(min_length=1, max_length=500)
    url: str | None = Field(default=None, max_length=2048)
    language: str | None = Field(default=None, max_length=35)
    content_type: str | None = Field(default=None, max_length=32)
    work_id: str | None = Field(default=None, max_length=64)
    decided_by: Literal["user", "evidence"] = "user"
    cover_url: str | None = Field(default=None, max_length=4096)     # a cover path this API issued, if any


def _bind(s, body: BindBody, who: CurrentProfile):
    """Bind a listing for whoever asked. The Work in the answer is where it is, which need not be the one named:
    moving it elsewhere breaks the follows and unread chapters of everybody who has it, so only a manager may."""
    # The same classifier as search and URL entry, so how a listing was reached never changes what it is (I-92).
    defaults = defaults_for(s.plugins, body.source_id)
    classified = classify(language=body.language, content_type=body.content_type, defaults=defaults)
    listing = classify_listing(LiveListing(source_id=body.source_id, listing_key=body.listing_key, title=body.title,
                                           url=body.url, content_type=body.content_type, language=body.language,
                                           cover_url=raw_cover_url(body.cover_url, body.source_id)), defaults)
    type_source = classified.content_type_source
    if type_source == "source" and defaults is not None and body.content_type == defaults.content_type:
        type_source = "plugin_default"   # the UI echoes what search showed; it is the plugin's default
    work_id = body.work_id
    if work_id is None or not who.is_manager:
        existing = s.conn.execute("SELECT work_id FROM source_listings WHERE source_id = ? AND source_listing_key = ?",
                                  (body.source_id, body.listing_key)).fetchone()
        work_id = (existing["work_id"] if existing is not None else None) or work_id
    if work_id is None:  # a listing nobody has bound yet becomes its own Work
        from oneshelf.domain.clock import utcnow_iso
        from oneshelf.domain.ids import new_id
        from oneshelf.db.connection import transaction
        from oneshelf.search.index import index_work

        work_id = new_id()
        now = utcnow_iso()
        with transaction(s.conn):
            s.conn.execute("INSERT INTO works (id, display_title, content_type, content_type_source, created_at,"
                           " updated_at) VALUES (?,?,?,?,?,?)",
                           (work_id, body.title, listing.content_type or "unknown", type_source, now, now))
        index_work(s.conn, work_id)
    return persist_listing(s.conn, listing, work_id=work_id, decided_by=body.decided_by)


@router.post("/listings/bind")
async def bind_listing(request: Request, body: BindBody, who: CurrentProfile = Depends(require_profile)):
    """Durable actions (Shelf, Follow, Download) bind a concrete listing and track (INV-03)."""
    binding = _bind(services(request), body, who)
    return {"listing_id": binding.listing_id, "work_id": binding.work_id, "track_id": binding.track_id}


class OpenBody(BaseModel):
    source_id: str = Field(min_length=1, max_length=64)
    listing_key: str = Field(min_length=1, max_length=512)
    title: str = Field(min_length=1, max_length=500)
    url: str | None = Field(default=None, max_length=2048)
    language: str | None = Field(default=None, max_length=35)
    content_type: str | None = Field(default=None, max_length=32)
    cover_url: str | None = Field(default=None, max_length=4096)
    work_id: str | None = Field(default=None, min_length=1, max_length=64)
    # Bind and return at once: the details are fetched in the background and announced with `work.changed`,
    # and the catalogue is left to the Work page, which asks for it when a track has no units.
    defer: bool = False


# Details fetched after a deferred open, held here so a running task is never garbage-collected.
_DEFERRED_DETAILS: set[asyncio.Task] = set()


def _source_problem(exc: Exception) -> str:
    if isinstance(exc, AuthRequired):
        return "session_required"
    if isinstance(exc, RateLimited):
        return "rate_limited"
    return "failed"


async def _open_details(s, package, work_id: str, body: OpenBody, *,
                        priority: Priority = Priority.INTERACTIVE) -> str:
    """What the source says about the work, kept only where the library knows nothing yet. The title, aliases
    and type are identity and matching evidence, so they are never rewritten here."""
    if "work" not in package.manifest.capabilities:
        return "unsupported"
    try:
        details = await s.source_service.run(body.source_id, "work",
                                             {"listing_key": body.listing_key, "language": body.language},
                                             priority=priority)
    except (AuthRequired, RateLimited, CapabilityError) as exc:
        return _source_problem(exc)
    except Exception:           # transport failures and the like: the Work opens anyway, and says so
        return "failed"
    from oneshelf.db.connection import transaction
    with transaction(s.conn):
        s.conn.execute("UPDATE works SET description = COALESCE(description, ?), creator = COALESCE(creator, ?)"
                       " WHERE id = ?", (getattr(details, "description", None), getattr(details, "creator", None),
                                         work_id))
        cover = getattr(details, "cover_url", None)
        if cover:
            s.conn.execute("UPDATE source_listings SET cover_url = COALESCE(cover_url, ?)"
                           " WHERE source_id = ? AND source_listing_key = ?", (cover, body.source_id, body.listing_key))
    return "fetched"


async def _open_catalog(s, package, track_id: str, body: OpenBody) -> tuple[str, str | None]:
    if "catalog" not in package.manifest.capabilities:
        return "unsupported", None
    if s.conn.execute("SELECT 1 FROM reading_units WHERE track_id = ? LIMIT 1", (track_id,)).fetchone():
        return "present", None
    try:
        result = await s.source_service.run(body.source_id, "catalog",
                                            {"listing_key": body.listing_key, "language": body.language or "und"},
                                            priority=Priority.INTERACTIVE)
    except (AuthRequired, RateLimited, CapabilityError) as exc:
        return _source_problem(exc), exc.category if isinstance(exc, CapabilityError) else None
    except Exception:           # transport failures and the like: the Work opens anyway, and says so
        return "failed", None
    if not result.entries:
        # Nothing to show: a failed first page is a failure, not an empty catalogue to record.
        if result.evidence.issues:
            return "failed", result.evidence.issues[0].category
        if not result.complete:
            return "incomplete", result.evidence.stop_reason
        return "empty", None
    outcome = s.catalog.refresh(track_id, result, plugin_version=package.version)
    if outcome.state in ("incomplete", "suspicious"):
        return outcome.state, outcome.reason
    return "refreshed", None


async def _details_then_announce(s, package, work_id: str, body: OpenBody, bus, *, profile_id: str,
                                 priority: Priority = Priority.INTERACTIVE) -> None:
    """Only whoever opened it is told: to anybody else the event would say which work somebody just looked at."""
    if await _open_details(s, package, work_id, body, priority=priority) == "fetched":
        bus.publish("work.changed", {"work_id": work_id}, profile_id=profile_id)


@router.post("/listings/open")
async def open_listing(request: Request, body: OpenBody, who: CurrentProfile = Depends(require_profile)):
    """Open one concrete search result: the person chose this listing, so it is bound — it alone, never the
    other listings it was shown with — and given its details and catalogue so the Work can be read at once.
    A source that cannot answer right now still leaves an openable Work; the response says what happened.
    With `defer`, the person reaches the Work without waiting for the source (see OpenBody.defer)."""
    s = services(request)
    if body.work_id is not None and s.conn.execute(
            "SELECT 1 FROM works WHERE id = ?", (body.work_id,)).fetchone() is None:
        return error(404, "WORK_NOT_FOUND", "This work is not in your library.")
    try:
        package = s.plugins.load_active(body.source_id)
    except PluginUnavailable as exc:
        return error(409, "SOURCE_UNAVAILABLE", str(exc))
    binding = _bind(s, BindBody(**body.model_dump(exclude={"defer"}), decided_by="user"), who)
    if body.defer:
        details = "unsupported"
        if "work" in package.manifest.capabilities:
            details = "pending"
            task = asyncio.create_task(_details_then_announce(s, package, binding.work_id, body,
                                                              request.app.state.bus, profile_id=who.id))
            _DEFERRED_DETAILS.add(task)
            task.add_done_callback(_DEFERRED_DETAILS.discard)
        return {"listing_id": binding.listing_id, "work_id": binding.work_id, "track_id": binding.track_id,
                "details": details, "catalog": "deferred", "catalog_reason": None}
    # Asked together: the catalogue no longer waits for the details, so the governor can start the second as soon as
    # the source's own limits allow (PERFORMANCE_STUDY §3.2). Each writes only its own rows in a short transaction
    # with no await inside it, so they never interleave in the database, and neither raises: a source problem
    # comes back as a state.
    details, (catalog, catalog_reason) = await asyncio.gather(
        _open_details(s, package, binding.work_id, body), _open_catalog(s, package, binding.track_id, body))
    return {"listing_id": binding.listing_id, "work_id": binding.work_id, "track_id": binding.track_id,
            "details": details, "catalog": catalog, "catalog_reason": catalog_reason}


# The most unit IDs one download batch accepts (EnqueueBody); a longer catalogue is queued in several batches.
BATCH_UNITS = 2000


@router.post("/listings/download")
async def download_listing(request: Request, body: OpenBody, who: CurrentProfile = Depends(require_profile)):
    """Keep a search result in one tap: bind exactly this listing, bring its catalogue when the library has
    none yet, and queue every unit that is available and not already here. Its details follow in the
    background (announced with `work.changed`), as after a deferred open."""
    from oneshelf.downloads.engine import NoStorageLocation

    s = services(request)
    if body.work_id is not None and s.conn.execute(
            "SELECT 1 FROM works WHERE id = ?", (body.work_id,)).fetchone() is None:
        return error(404, "WORK_NOT_FOUND", "This work is not in your library.")
    try:
        package = s.plugins.load_active(body.source_id)
    except PluginUnavailable as exc:
        return error(409, "SOURCE_UNAVAILABLE", str(exc))
    if not s.source_service.supports_download(body.source_id):
        return error(409, "DOWNLOAD_UNSUPPORTED", "This source can be read online, but not downloaded.")
    if not s.conn.execute("SELECT 1 FROM storage_roots LIMIT 1").fetchone():
        return error(409, "NO_STORAGE_LOCATION", "Choose where OneShelf keeps your library before downloading.")
    binding = _bind(s, BindBody(**body.model_dump(exclude={"defer"}), decided_by="user"), who)
    if "work" in package.manifest.capabilities:
        # In the background: the catalogue is what this request waits for, and on a slow source the details
        # asked first would hold it back a whole request gap (measured 12 s in the browser, 2026-11-09).
        task = asyncio.create_task(_details_then_announce(s, package, binding.work_id, body, request.app.state.bus,
                                                          profile_id=who.id, priority=Priority.READ_AHEAD))
        _DEFERRED_DETAILS.add(task)
        task.add_done_callback(_DEFERRED_DETAILS.discard)
    catalog, catalog_reason = await _open_catalog(s, package, binding.track_id, body)
    if catalog not in ("present", "refreshed"):
        return error(502, "CATALOG_UNAVAILABLE", f"The source did not list this work's units ({catalog}"
                     + (f": {catalog_reason}" if catalog_reason else "") + ").")
    unit_ids = [row[0] for row in s.conn.execute(
        "SELECT u.id FROM reading_units u WHERE u.track_id = ? AND u.availability != 'unavailable'"
        " AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.reading_unit_id = u.id AND a.integrity = 'ok')"
        " ORDER BY u.source_order", (binding.track_id,))]
    batch_ids, queued = [], 0
    try:
        for start in range(0, len(unit_ids), BATCH_UNITS):
            batch_id = s.downloads.enqueue(unit_ids[start:start + BATCH_UNITS], profile_id=who.id)
            jobs = s.downloads.batch(batch_id)["total"]
            if jobs:
                batch_ids.append(batch_id)
                queued += jobs
    except NoStorageLocation as exc:
        return error(409, "NO_STORAGE_LOCATION", str(exc))
    except (ValueError, PluginUnavailable) as exc:
        return error(422, "CANNOT_ENQUEUE", str(exc))
    return {"listing_id": binding.listing_id, "work_id": binding.work_id, "track_id": binding.track_id,
            "queued": queued, "batch_ids": batch_ids}


@router.get("/tracks/{track_id}/catalog")
async def catalog_state(request: Request, track_id: str):
    s = services(request)
    trusted = s.catalog.trusted_catalog(track_id)
    candidate = s.catalog.suspicious_candidate(track_id)
    previous = s.catalog.previous_catalog(track_id)
    return {"track_id": track_id,
            "trusted": {"snapshot_id": trusted.snapshot_id, "unit_count": trusted.unit_count,
                        "fetched_at": trusted.fetched_at} if trusted else None,
            "previous": {"snapshot_id": previous.snapshot_id, "unit_count": previous.unit_count} if previous else None,
            "suspicious": {"snapshot_id": candidate.snapshot_id, "unit_count": candidate.unit_count} if candidate else None}


@router.get("/tracks/{track_id}/languages")
async def track_languages(request: Request, track_id: str):
    """Offer a saved source listing's actual reading languages for an explicit track choice."""
    s = services(request)
    row = s.conn.execute(
        "SELECT t.source_id, t.language, l.source_listing_key, w.display_title, w.content_type"
        " FROM source_tracks t JOIN source_listings l ON l.id = t.listing_id"
        " JOIN works w ON w.id = t.work_id WHERE t.id = ?", (track_id,)).fetchone()
    if row is None:
        return error(404, "TRACK_NOT_FOUND", "Unknown source track.")
    try:
        package = s.plugins.load_active(row["source_id"])
        if "work" not in package.manifest.capabilities:
            return error(409, "UNSUPPORTED", "This source cannot list reading languages.")
        details = await s.source_service.run(row["source_id"], "work",
                                             {"listing_key": row["source_listing_key"],
                                              "language": row["language"]}, priority=Priority.INTERACTIVE)
    except PluginUnavailable as exc:
        return error(409, "SOURCE_UNAVAILABLE", str(exc))
    except AuthRequired:
        return error(409, "SESSION_REQUIRED", "This source needs a connected account.")
    except RateLimited as exc:
        return error(429, "RATE_LIMITED", f"The source is rate limited (retry after {exc.retry_after}s).")
    except CapabilityError as exc:
        return source_failed(exc)
    return {"source_id": row["source_id"], "listing_key": row["source_listing_key"],
            "title": row["display_title"], "content_type": row["content_type"],
            "languages": list(dict.fromkeys(details.available_languages or []))}


class RefreshBody(BaseModel):
    # The Work page's own first look at a list the library does not have yet. It may use the page the source sent
    # a moment ago for the work's details; without it, this is a person's refresh and always asks the source.
    first: bool = False


@router.post("/tracks/{track_id}/catalog/refresh")
async def refresh_catalog(request: Request, track_id: str, body: RefreshBody | None = None):
    s = services(request)
    row = s.conn.execute(
        "SELECT t.source_id, t.language, l.source_listing_key FROM source_tracks t"
        " LEFT JOIN source_listings l ON l.id = t.listing_id WHERE t.id = ?", (track_id,)).fetchone()
    if row is None:
        return error(404, "TRACK_NOT_FOUND", "Unknown source track.")
    if row["source_listing_key"] is None:
        return error(409, "NO_LISTING", "This track has no source listing to refresh.")
    try:
        package = s.plugins.load_active(row["source_id"])
        result = await s.source_service.run(row["source_id"], "catalog",
                                            {"listing_key": row["source_listing_key"], "language": row["language"]},
                                            fresh=body is None or not body.first)
    except PluginUnavailable as exc:
        return error(409, "SOURCE_UNAVAILABLE", str(exc))
    except AuthRequired:
        return error(409, "SESSION_REQUIRED", "This source needs a connected account.")
    except RateLimited as exc:
        return error(429, "RATE_LIMITED", f"The source is rate limited (retry after {exc.retry_after}s).")
    except CapabilityError as exc:
        return source_failed(exc)
    outcome = s.catalog.refresh(track_id, result, plugin_version=package.version)
    return {"track_id": track_id, "state": outcome.state, "unit_count": outcome.unit_count,
            "previous_count": outcome.previous_count, "lost": outcome.lost, "reason": outcome.reason,
            "snapshot_id": outcome.snapshot_id, "evidence": outcome.evidence}


class TrustBody(BaseModel):
    snapshot_id: str = Field(min_length=1, max_length=64)


@router.post("/tracks/{track_id}/catalog/trust")
async def trust_catalog(request: Request, track_id: str, body: TrustBody):
    s = services(request)
    try:
        outcome = s.catalog.trust_catalog(track_id, body.snapshot_id)
    except TrustRejected as exc:
        return error(409, "CANNOT_TRUST_CATALOG", str(exc))
    return {"track_id": track_id, "state": outcome.state, "unit_count": outcome.unit_count}


class MergeBody(BaseModel):
    work_id: str = Field(min_length=1, max_length=64)
    other_work_id: str = Field(min_length=1, max_length=64)


class ListingBody(BaseModel):
    listing_id: str = Field(min_length=1, max_length=64)
    work_id: str | None = Field(default=None, max_length=64)
    title: str | None = Field(default=None, max_length=500)


def _mappings(request: Request) -> MappingService:
    return MappingService(services(request).conn)


@router.post("/mappings/merge")
async def merge(request: Request, body: MergeBody):
    try:
        _mappings(request).merge(body.work_id, body.other_work_id)
    except MappingError as exc:
        return error(409, "MERGE_REFUSED", str(exc))
    return {"work_id": body.work_id, "merged": body.other_work_id}


@router.post("/mappings/split")
async def split(request: Request, body: ListingBody):
    try:
        work_id = _mappings(request).split(body.listing_id, title=body.title)
    except MappingError as exc:
        return error(404, "LISTING_NOT_FOUND", str(exc))
    return {"listing_id": body.listing_id, "work_id": work_id}


@router.post("/mappings/unlink")
async def unlink(request: Request, body: ListingBody):
    try:
        _mappings(request).unlink(body.listing_id)
    except MappingError as exc:
        return error(404, "LISTING_NOT_FOUND", str(exc))
    return {"listing_id": body.listing_id, "work_id": None}


@router.post("/mappings/never-match")
async def never_match(request: Request, body: ListingBody):
    if not body.work_id:
        return error(422, "WORK_REQUIRED", "A work id is required.")
    _mappings(request).never_match(body.listing_id, body.work_id)
    return {"listing_id": body.listing_id, "never_match": body.work_id}
