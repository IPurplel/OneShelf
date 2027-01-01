"""Fetching, keeping and warming covers (INV-28; Master §11, §15).

A cover still only ever comes from the source's own network policy. What this adds is that it is fetched once:
requests for the same cover share one fetch, the result is kept (see `cache.py`), and the covers of the shelf
are filled in quietly in the background, at the lowest priority the traffic governor has.
"""
from __future__ import annotations

import asyncio
import io
import logging
import sqlite3
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from urllib.parse import urlsplit

from PIL import Image

from oneshelf.covers.cache import WIDTHS, CachedCover, CoverCache, resized
from oneshelf.downloads.engine import detect_image_suffix
from oneshelf.integrity.validators import _IMAGE_SLOTS, validate_image_off_loop
from oneshelf.net.governor import Priority
from oneshelf.net.http import ResponseTooLarge
from oneshelf.net.policy import DisallowedTarget
from oneshelf.plugins.manager import PluginUnavailable
from oneshelf.plugins.runtime import AuthRequired, RateLimited, TrafficDeferred

logger = logging.getLogger(__name__)

MEDIA_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp"}
CAPABILITY_ORDER = ("work", "search", "reader", "catalog")
# An answer that will not change by asking again at once: no such image, not an image, too large.
REFUSAL_SECONDS = 600
MAX_REMEMBERED_REFUSALS = 2000
# A larger file is kept only as a reduced picture, and only when its size in pixels is modest: the header says so
# before anything is decoded. (Pillow's own decompression-bomb limit still applies to every image.)
KEEP_WHOLE_BYTES = 4 * 1024 * 1024
MAX_REDUCED_PIXELS = 40_000_000
# The warm-up stops at this share of the cache, well before anything has to be evicted for it.
WARM_UP_TO = 0.8


class CoverProblem(Exception):
    def __init__(self, status: int, code: str, message: str, *, lasting: bool = False,
                 retry_after: float | None = None) -> None:
        super().__init__(message)
        self.status, self.code, self.message, self.lasting = status, code, message, lasting
        self.retry_after = retry_after


@dataclass(frozen=True)
class Cover:
    body: bytes
    media_type: str
    etag: str


class CoverService:
    def __init__(self, sources, governor, cache: CoverCache, *, clock: Callable[[], float] = time.monotonic) -> None:
        self.sources = sources
        self.governor = governor
        self.cache = cache
        self.clock = clock
        self._flights: dict[tuple, asyncio.Task] = {}
        self._refusals: dict[str, tuple[float, CoverProblem]] = {}
        self._wanted: dict[asyncio.Task, int] = {}       # how many are waiting for each fetch

    async def aclose(self) -> None:
        flights = list(self._flights.values())
        for task in flights:
            task.cancel()
        await asyncio.gather(*flights, return_exceptions=True)

    async def get(self, source_id: str, package, url: str, width: int | None = None, *, max_bytes: int,
                  priority: Priority = Priority.READ_AHEAD) -> Cover:
        """The cover, from this device when it is here. Raises CoverProblem when it cannot be had.

        The source's current policy is asked every time: a cover kept from before is not a way around an
        update that no longer allows its host.

        A cover someone is looking at on its own (a work's page) may ask with a higher priority, so it does not
        wait behind the work's whole chapter list. A host under pressure is still left alone, as for any cover.
        """
        if priority < Priority.READ_AHEAD and self.governor.under_pressure(source_id, urlsplit(url).hostname):
            priority = Priority.READ_AHEAD
        try:
            self.sources.policy_for(package).check_url(url)
        except DisallowedTarget:
            raise CoverProblem(403, "COVER_UNAVAILABLE",
                               "The cover could not be fetched within this source's policy.") from None
        key = self.cache.key(source_id, url)
        fetch = lambda: self._fetch(source_id, package, url, key, max_bytes, priority)  # noqa: E731
        original: bytes | None = None
        found = await asyncio.to_thread(self.cache.get, key, width)
        if found is None:
            kept = await asyncio.to_thread(self.cache.get, key) if width else None
            original = kept.body if kept else await self._fetched(key, fetch, priority)
            found = (await self.shared((key, width), lambda: self._resize(key, original, width))
                     if width else self._as_cached(original))
        elif found.expired and self._refusal(key) is None:
            self._start((key, None), fetch)              # shown now, and fetched again for the next time
        return Cover(found.body, MEDIA_TYPES.get(detect_image_suffix(found.body), "application/octet-stream"),
                     found.etag)

    # -- one fetch per cover -----------------------------------------------------------------------

    def _start(self, flight: tuple, work: Callable[[], Awaitable]) -> asyncio.Task:
        task = self._flights.get(flight)
        if task is None:
            task = asyncio.ensure_future(work())
            self._flights[flight] = task

            def landed(done: asyncio.Task) -> None:
                if self._flights.get(flight) is done:
                    del self._flights[flight]
                if not done.cancelled():
                    done.exception()                     # retrieved: a background refresh may have no one waiting
            task.add_done_callback(landed)
        return task

    async def shared(self, flight: tuple, work: Callable[[], Awaitable], priority: Priority | None = None):
        """One piece of work for everyone who wants it now; given up while still queued, once nobody does."""
        task = self._start(flight, work)
        if priority is not None:
            self.governor.promote(task, priority)        # someone is waiting for what the warm-up had queued
        self._wanted[task] = self._wanted.get(task, 0) + 1
        try:
            return await asyncio.shield(task)
        finally:
            self._wanted[task] -= 1
            if self._wanted[task] == 0:
                del self._wanted[task]
                # Nobody waits for it any more. Still in the queue, it gives up its turn; once the source has been
                # asked, throwing the answer away would only mean asking again.
                if self.governor.queued(task):
                    self._flights.pop(flight, None)      # whoever comes next starts anew
                    task.cancel()

    async def _fetched(self, key: str, fetch, priority: Priority) -> bytes:
        refusal = self._refusal(key)
        if refusal is not None:
            raise refusal
        return await self.shared((key, None), fetch, priority)

    def _refusal(self, key: str) -> CoverProblem | None:
        until, problem = self._refusals.get(key, (0.0, None))
        if problem is not None and self.clock() >= until:
            self._refusals.pop(key, None)
            return None
        return None if problem is None else _again(problem)

    async def _fetch(self, source_id: str, package, url: str, key: str, max_bytes: int, priority: Priority) -> bytes:
        try:
            body = await self._from_source(source_id, package, url, max_bytes, priority)
        except CoverProblem as problem:
            if problem.lasting:
                if len(self._refusals) >= MAX_REMEMBERED_REFUSALS:
                    self._refusals.pop(next(iter(self._refusals)))
                self._refusals[key] = (self.clock() + REFUSAL_SECONDS, problem)
            raise
        def keep() -> None:
            self.cache.put(key, body)
            self.cache.forget_sizes(key)
        await asyncio.to_thread(keep)
        return body

    async def _from_source(self, source_id: str, package, url: str, max_bytes: int, priority: Priority) -> bytes:
        capability = next((c for c in CAPABILITY_ORDER if c in package.manifest.capabilities), None)
        if capability is None:
            raise CoverProblem(404, "NO_COVER", "This source has no recipe that could carry a cover.")
        # Image hosts sometimes want what the source's own pages send (a Referer, say): whatever the source's
        # recipes declare for their resources, nothing more.
        headers: dict[str, str] = {}
        for name in reversed(CAPABILITY_ORDER):
            if name in package.recipes:
                headers.update(package.recipes[name].resource_headers)
        try:
            response = await self.sources.fetch_resource(source_id, url, capability=capability, priority=priority,
                                                         max_bytes=max_bytes, headers=headers or None)
        except ResponseTooLarge:
            raise _too_large() from None
        except AuthRequired:
            raise CoverProblem(404, "SESSION_REQUIRED", "This cover needs a connected account.") from None
        except TrafficDeferred as exc:
            raise CoverProblem(503, "SOURCE_BUSY", "The source is busy; the cover waits.",
                               retry_after=exc.retry_after) from None
        except RateLimited:
            raise CoverProblem(429, "RATE_LIMITED", "The source is rate limited.") from None
        except (ValueError, RuntimeError, OSError) as exc:   # policy refusals, redirects away, network failures
            refused = type(exc).__name__ in ("DisallowedTarget", "BlockedDestination", "DomainRuleError")
            raise CoverProblem(403 if refused else 502, "COVER_UNAVAILABLE",
                               "The cover could not be fetched within this source's policy.") from None
        if response.status != 200:
            raise CoverProblem(404, "COVER_UNAVAILABLE", f"The source answered {response.status}.",
                               lasting=response.status in (404, 410))
        if len(response.body) > KEEP_WHOLE_BYTES and _pixels(response.body) > MAX_REDUCED_PIXELS:
            raise _too_large()
        if await validate_image_off_loop(response.body) or detect_image_suffix(response.body) not in MEDIA_TYPES:
            raise CoverProblem(415, "NOT_AN_IMAGE", "The source did not return an image.", lasting=True)
        return response.body if len(response.body) <= KEEP_WHOLE_BYTES else await self._reduced(response.body)

    @staticmethod
    async def _reduced(body: bytes) -> bytes:
        """A cover too heavy to keep, as the widest picture the interface ever draws."""
        def work() -> bytes:
            with _IMAGE_SLOTS:
                return resized(body, WIDTHS[-1])

        try:
            small = await asyncio.to_thread(work)
        except Exception:                                # Pillow raises many types
            small = body
        if len(small) > KEEP_WHOLE_BYTES:                # an animation, say, which is never re-made
            raise _too_large()
        return small

    # -- sizes -------------------------------------------------------------------------------------

    @staticmethod
    def _as_cached(body: bytes) -> CachedCover:
        return CachedCover(body, CoverCache.etag(body), expired=False)

    async def _resize(self, key: str, original: bytes, width: int) -> CachedCover:
        def work() -> bytes:
            with _IMAGE_SLOTS:                           # shared with every other image check
                return resized(original, width)

        try:
            body = await asyncio.to_thread(work)
        except Exception as exc:                         # Pillow raises many types; the original still shows
            logger.warning("a cover could not be resized: %s", type(exc).__name__)
            return self._as_cached(original)
        await asyncio.to_thread(self.cache.put, key, body, width)
        return self._as_cached(body)


def _too_large() -> CoverProblem:
    return CoverProblem(413, "COVER_TOO_LARGE", "The cover is larger than OneShelf accepts.", lasting=True)


def _pixels(body: bytes) -> int:
    """How many pixels an image says it has, read from its header alone; 0 when it is not an image."""
    try:
        with Image.open(io.BytesIO(body)) as image:
            return image.width * image.height
    except Image.DecompressionBombError:
        return MAX_REDUCED_PIXELS + 1
    except Exception:
        return 0


def _again(problem: CoverProblem) -> CoverProblem:
    """A fresh exception for each caller: raising one object repeatedly would grow its traceback."""
    return CoverProblem(problem.status, problem.code, problem.message, lasting=problem.lasting,
                        retry_after=problem.retry_after)


class CoverWarmer:
    """Fills in the shelf's missing covers, slowly, so the shelf is complete before it is opened.

    Works at Health priority with a long pause between requests: anything a person asks for goes first, and a
    source sees a fraction of the rate it allows. Sources that need the browser are left alone.
    """

    def __init__(self, conn: sqlite3.Connection, plugins, covers: CoverService, *, max_bytes: int,
                 start_after: float = 30, pause: float = 10, every: float = 6 * 3600) -> None:
        self.conn = conn
        self.plugins = plugins
        self.covers = covers
        self.max_bytes = max_bytes
        self.start_after, self.pause, self.every = start_after, pause, every
        self._task: asyncio.Task | None = None

    async def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="oneshelf-cover-warmer")

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None

    async def _run(self) -> None:
        await asyncio.sleep(self.start_after)
        while True:
            try:
                await self.warm()
            except Exception as exc:                     # the next pass tries again; nothing waits for this
                logger.warning("cover warm-up stopped: %s", type(exc).__name__)
            await asyncio.sleep(self.every)

    def _on_shelf(self) -> list[tuple[str, str]]:
        rows = self.conn.execute(
            "SELECT DISTINCT l.source_id, l.cover_url FROM shelf_entries s JOIN source_listings l"
            " ON l.work_id = s.work_id WHERE l.cover_url IS NOT NULL ORDER BY s.added_at DESC").fetchall()
        return [(row["source_id"], row["cover_url"]) for row in rows]

    def _missing(self, covers: list[tuple[str, str]]) -> dict[str, list[str]]:
        cache = self.covers.cache
        # A shelf larger than the cache would otherwise push out on every pass what the last one brought in.
        if cache.total_bytes() > cache.cap_bytes * WARM_UP_TO:
            return {}
        missing: dict[str, list[str]] = {}
        for source_id, url in covers:
            if not cache.has(CoverCache.key(source_id, url)):
                missing.setdefault(source_id, []).append(url)
        return missing

    async def warm(self) -> int:
        """One pass. Returns how many covers were added."""
        missing = await asyncio.to_thread(self._missing, self._on_shelf())
        return sum(await asyncio.gather(*(self._warm_source(source, urls) for source, urls in missing.items())))

    async def _warm_source(self, source_id: str, urls: list[str]) -> int:
        added = 0
        for url in urls:
            try:
                package = self.plugins.load_active(source_id)
            except PluginUnavailable:
                break
            if package.manifest.native_profile is not None:
                break
            try:
                for width in WIDTHS[:2]:
                    await self.covers.get(source_id, package, url, width, max_bytes=self.max_bytes,
                                          priority=Priority.HEALTH)
                added += 1
            except CoverProblem as problem:
                if not problem.lasting:                  # the source is unwell, not this one cover: leave it be
                    break
            await asyncio.sleep(self.pause)
        return added
