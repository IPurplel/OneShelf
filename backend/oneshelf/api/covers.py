"""Covers, served same-origin through the source's own network policy (INV-28; Master §11, §48).

The browser never loads a source's image host directly. It asks `/api/covers` with either a known image URL or a
listing key. For a listing, Core reads the work detail cover first and can try up to four grouped alternatives.
It fetches the image with `SourceService.fetch_resource`: only the plugin's approved domains and CDN domains, every redirect
and DNS answer re-checked, private networks refused, the source's session and resource headers, and the traffic
governor at a background priority. The body must decode as an image within a size limit, and it is returned
with the same sandbox and nosniff headers as reader pages. This is not a general proxy: a source id is
required, and nothing outside that source's allowlist can be reached.

A cover is fetched once and kept on this device (`oneshelf/covers`). `w` asks for one of a few display widths:
a card is drawn 150 to 190 pixels wide, and the source's own file is often fifty times larger than that needs.
The image a listing's page names is remembered too, and that it names none for a day. A request whose page went
away (a card scrolled past) gives up its place in the source's queue. `now` is for the one cover a work's own
page shows: it takes its turn beside that page's other requests rather than after all of them.
"""
from __future__ import annotations

import asyncio
import json
import math
import time
from collections.abc import Awaitable
from functools import partial
from typing import Annotated
from urllib.parse import parse_qs, urlsplit

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, Field

from oneshelf.covers.cache import WIDTHS
from oneshelf.covers.service import CoverProblem
from oneshelf.db.connection import transaction
from oneshelf.net.governor import Priority
from oneshelf.plugins.manager import PluginUnavailable
from oneshelf.plugins.runtime import AuthRequired, CapabilityError, RateLimited, TrafficDeferred

router = APIRouter(prefix="/api")

# The most a source may send for one cover. Above `KEEP_WHOLE_BYTES` (covers/service.py) only a reduced one is kept.
MAX_COVER_BYTES = 16 * 1024 * 1024
_SECURITY_HEADERS = {
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
}
HEADERS_URL = {**_SECURITY_HEADERS, "Cache-Control": "private, max-age=604800, immutable"}
HEADERS_LISTING = {**_SECURITY_HEADERS, "Cache-Control": "private, max-age=86400, stale-while-revalidate=86400"}
# Which image a listing's own page names, kept with the other discovery answers and for as long.
LISTING_COVER = "listing_cover"
NO_COVER_SECONDS = 24 * 3600
DISCONNECT_POLL_SECONDS = 0.05
MAX_KEPT_ASKED = 100


class _Gone(Exception):
    """Whoever asked is no longer waiting."""


def _error(status: int, code: str, message: str, *, retry_after: float | None = None) -> Response:
    headers = {"Cache-Control": "private, max-age=3600" if status in (413, 415) else "no-store"}
    if retry_after is not None:
        headers["Retry-After"] = str(max(1, math.ceil(retry_after)))
    return Response(json.dumps({"error": {"code": code, "message": message}}), status_code=status,
                    media_type="application/json", headers=headers)


async def _while_wanted(request: Request, work: Awaitable):
    """The result of `work`, stopped as soon as the browser no longer wants it."""
    task = asyncio.ensure_future(work)
    try:
        while not task.done():
            await asyncio.wait({task}, timeout=DISCONNECT_POLL_SECONDS)
            if not task.done() and await request.is_disconnected():
                raise _Gone
        return task.result()
    finally:
        task.cancel()


async def _image_response(request: Request, source: str, package, url: str, width: int | None, *,
                          headers: dict[str, str] = HEADERS_URL,
                          priority: Priority = Priority.READ_AHEAD) -> Response:
    try:
        cover = await _while_wanted(request, request.app.state.services.covers.get(
            source, package, url, width, max_bytes=MAX_COVER_BYTES, priority=priority))
    except CoverProblem as problem:
        return _error(problem.status, problem.code, problem.message, retry_after=problem.retry_after)
    headers = {**headers, "ETag": cover.etag}
    if cover.etag in [tag.strip().removeprefix("W/") for tag in request.headers.get("if-none-match", "").split(",")]:
        return Response(status_code=304, headers=headers)
    return Response(cover.body, media_type=cover.media_type, headers=headers)


class KeptBody(BaseModel):
    """Cover paths this API issued (`/api/covers?...`), as the page holds them."""
    covers: list[Annotated[str, Field(max_length=8192)]] = Field(max_length=MAX_KEPT_ASKED)


@router.post("/covers/kept")
async def kept_covers(request: Request, body: KeptBody):
    """Which of these covers are already on this device. No source is asked: the page uses the answer to load
    those at once, instead of behind covers that wait for a source. Serving one still checks its source's policy."""
    s = request.app.state.services

    def is_kept(path: str) -> bool:
        query = parse_qs(urlsplit(path).query)
        source, url, key = (query.get(name, [""])[0] for name in ("source", "url", "listing_key"))
        if key and not url:
            try:
                version = s.plugins.load_active(source).version
            except PluginUnavailable:
                return False
            language = query.get("language", [""])[0]
            url = (s.cache.get(source, version, LISTING_COVER, f"{key}|{language}") or {}).get("url") or ""
        return bool(source and url) and s.covers.cache.has(s.covers.cache.key(source, url))

    return {"kept": [path for path in body.covers if is_kept(path)]}


@router.get("/covers")
async def cover(request: Request, source: str = "", url: str = "", listing_key: str = "", language: str = "",
                alt_source: list[str] = Query(default=[]), alt_listing_key: list[str] = Query(default=[]),
                alt_language: list[str] = Query(default=[]), w: int | None = None, now: bool = False):
    try:
        return await _cover(request, source, url, listing_key, language, alt_source, alt_listing_key, alt_language, w,
                            Priority.INTERACTIVE if now else Priority.READ_AHEAD)
    except _Gone:
        return Response(status_code=204, headers={"Cache-Control": "no-store"})


async def _cover(request: Request, source: str, url: str, listing_key: str, language: str, alt_source: list[str],
                 alt_listing_key: list[str], alt_language: list[str], w: int | None, priority: Priority) -> Response:
    if request.headers.get("sec-fetch-site") == "cross-site":
        return _error(403, "CROSS_SITE", "Covers are only served to this library's own pages.")
    if (bool(url) == bool(listing_key) or len(listing_key) > 512 or len(language) > 35
            or len(alt_source) != len(alt_listing_key) or len(alt_source) != len(alt_language)
            or len(alt_source) > 4 or (url and alt_source)
            or any(not src or len(src) > 64 or not key or len(key) > 512 or len(lang) > 35
                   for src, key, lang in zip(alt_source, alt_listing_key, alt_language))):
        return _error(422, "INVALID_URL", "Provide one cover URL or up to five valid listing keys.")
    if w is not None and w not in WIDTHS:
        return _error(422, "INVALID_SIZE", f"A cover comes in these widths: {', '.join(map(str, WIDTHS))}.")
    if url:
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname or len(url) > 2048:
            return _error(422, "INVALID_URL", "A cover must be an http(s) address.")
        s = request.app.state.services
        try:
            package = s.plugins.load_active(source)
        except PluginUnavailable:
            return _error(404, "SOURCE_UNAVAILABLE", "No active source by that id.")
        return await _image_response(request, source, package, url, w, priority=priority)

    s = request.app.state.services
    candidates = [(source, listing_key, language), *zip(alt_source, alt_listing_key, alt_language)]
    last_error = _error(404, "NO_COVER", "No grouped listing has a cover.")
    for candidate_source, key, candidate_language in candidates:
        try:
            package = s.plugins.load_active(candidate_source)
        except PluginUnavailable:
            continue
        recipe = package.recipes.get("work")
        if recipe is None or "listing_key" not in recipe.inputs or "cover_url" not in recipe.extract.fields:
            continue
        # The answer from last time saves asking for the page again. When its image is gone, the page is read anew.
        kept = s.cache.get(candidate_source, package.version, LISTING_COVER, f"{key}|{candidate_language}") or {}
        if time.time() < kept.get("none_until", 0):
            last_error = _error(404, "NO_COVER", "This listing has no cover.")
            continue
        remembered = kept.get("url")
        if remembered:
            response = await _image_response(request, candidate_source, package, remembered, w,
                                             headers=HEADERS_LISTING)
            if response.status_code in (200, 304):
                return response
            if response.status_code in (429, 503):       # only busy: reading its page would ask for more, not less
                last_error = response
                continue
        inputs = {"listing_key": key}
        if "language" in recipe.inputs:
            inputs["language"] = candidate_language or package.manifest.defaults.language or "und"
        try:
            details = await _while_wanted(request, s.covers.shared(
                ("listing", candidate_source, key, inputs.get("language", "")),
                partial(s.source_service.run, candidate_source, "work", inputs, priority=Priority.READ_AHEAD)))
        except AuthRequired:
            last_error = _error(404, "SESSION_REQUIRED", "This cover needs a connected account.")
            continue
        except TrafficDeferred as exc:
            last_error = _error(503, "SOURCE_BUSY", "The source is busy; the cover waits.", retry_after=exc.retry_after)
            continue
        except RateLimited:
            last_error = _error(429, "RATE_LIMITED", "The source is rate limited.")
            continue
        except (CapabilityError, ValueError, RuntimeError, OSError):
            last_error = _error(502, "COVER_UNAVAILABLE", "The cover could not be fetched within this source's policy.")
            continue
        found_url = getattr(details, "cover_url", None) or ""
        parts = urlsplit(found_url)
        if parts.scheme not in ("http", "https") or not parts.hostname or len(found_url) > 2048:
            s.cache.put(candidate_source, package.version, LISTING_COVER, f"{key}|{candidate_language}",
                        {"none_until": time.time() + NO_COVER_SECONDS})
            last_error = _error(404, "NO_COVER", "This listing has no cover.")
            continue
        response = await _image_response(request, candidate_source, package, found_url, w, headers=HEADERS_LISTING)
        if response.status_code in (200, 304):
            s.cache.put(candidate_source, package.version, LISTING_COVER, f"{key}|{candidate_language}",
                        {"url": found_url})
            _remember_for_library(s, candidate_source, key, found_url)
            return response
        last_error = response
    return last_error


def _remember_for_library(s, source_id: str, listing_key: str, url: str) -> None:
    """A listing the library already holds keeps the cover it was found to have, as opening it would
    (api/discovery.py: _open_details). Presentation only (INV-28); an existing cover is never replaced."""
    try:
        with transaction(s.conn):
            s.conn.execute("UPDATE source_listings SET cover_url = ? WHERE source_id = ? AND source_listing_key = ?"
                           " AND cover_url IS NULL", (url, source_id, listing_key))
    except Exception:          # a busy database must not cost the person their cover
        pass
