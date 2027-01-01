"""Reader backend: local and online pages, progress, and auto-download while reading.

Master §19 (reading ≠ downloading, OFF by default, engagement threshold, bounded read-ahead, leaving
the Work cancels unstarted read-ahead), §26.11–26.15 (progress), §26.20 (Reader Cache), §26.23
(multi-tab progress), §42 (defaults).
"""
from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import time
import zipfile
from collections import OrderedDict
from collections.abc import Iterable
from dataclasses import asdict, dataclass, field
from pathlib import Path

from oneshelf.db.connection import transaction
from oneshelf.domain.clock import utcnow_iso
from oneshelf.domain.ids import new_id
from oneshelf.downloads.engine import NoStorageLocation
from oneshelf.integrity.validators import _is_image_entry, _natural_key, validate_image_off_loop
from oneshelf.library.copies import local_copy
from oneshelf.net.governor import Priority
from oneshelf.plugins.results import ResourceDescriptor
from oneshelf.plugins.runtime import (
    AuthRequired, CapabilityError, PageTemporarilyRefused, PublicReaderExpired, RateLimited, TrafficDeferred,
)
from oneshelf.goals.service import record_reading
from oneshelf.profiles.settings import ProfileSettings
from oneshelf.reader.cache import ReaderCache, content_etag
from oneshelf.reader.page_image import normalize_page_image
from oneshelf.reader.read_ahead import MAX_WORKS, ReadAhead
from oneshelf.services.worker import in_worker, rebound
from oneshelf.settings.defaults import DEFAULTS
from oneshelf.storage.paths import resolve_within
from oneshelf.storage.roots import get_root
from oneshelf.text.container import TextUnit, open_text_container
from oneshelf.text.direction import content_direction
from oneshelf.text.sanitise import unit_sections

READ_AHEAD_STATES = ("QUEUED",)
# Page lists of units read online (I-107): a bounded, expiring memory, because the links a source hands out can
# expire (signed CDN links), and a long-running server must not keep every unit it has ever shown.
DESCRIPTOR_CACHE_UNITS = 256
DESCRIPTOR_TTL_SECONDS = 30 * 60
# An old page list is asked for anew only after the pages being opened have had their turn: a source that allows
# one request every few seconds would otherwise spend the first one on the list, and the page would wait.
REVALIDATE_AFTER_SECONDS = 1.5

# How long a screen waits for a reading position that is just being written.
SAVE_WAIT_SECONDS = 1.0

logger = logging.getLogger(__name__)


Reading = tuple[str, str]      # a person and the Work they read


class StaleProgress(RuntimeError):
    """A newer progress revision exists; a stale tab must not undo it (§26.23)."""


class DownloadRequired(RuntimeError):
    """The source has no reader: this unit is read from its downloaded file, which is not here yet."""


class SourceUnavailable(RuntimeError):
    """The unit's source is disabled or not installed, and what was asked for is not cached (§26.21)."""


class MarkOperationConflict(RuntimeError):
    """One mark operation ID cannot be reused for different content."""


@dataclass(frozen=True)
class PageInfo:
    index: int
    label: str | None = None
    url: str | None = None


@dataclass(frozen=True)
class PageData:
    index: int
    data: bytes
    origin: str  # local | cache | online
    content_type: str = "image/*"
    etag: str | None = None
    unchanged: bool = False      # the caller already has these bytes (its etag matched), so `data` is empty


@dataclass
class _DescriptorGate:
    lock: asyncio.Lock
    waiting: list[Priority] = field(default_factory=list)      # how urgent it is to each who waits for this list
    loading: asyncio.Task | None = None

    @property
    def priority(self) -> Priority:
        return min(self.waiting, default=Priority.HEALTH)


@dataclass
class _PageFlight:
    task: asyncio.Task[tuple[bytes, str | None]] | None = None
    interests: int = 0
    visible: int = 0             # how many of them show it: it is urgent as long as one does, whoever asked first
    answered: bool = False       # the source has sent it: what is left is checking and keeping it
    orphan_timer: asyncio.TimerHandle | None = None


@dataclass(frozen=True)
class LocalArtefact:
    format: str
    path: Path


@dataclass(frozen=True)
class Bookmark:
    id: str
    locator: dict
    label: str | None
    created_at: str


@dataclass(frozen=True)
class Highlight:
    id: str
    locator: dict
    text: str
    colour: str
    created_at: str


@dataclass(frozen=True)
class Marks:
    bookmarks: list[Bookmark]
    highlights: list[Highlight]


@dataclass(frozen=True)
class ProgressState:
    read_state: str
    fraction: float | None
    locator: dict | None
    revision: int


def _pages_in(archive: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    return sorted((info for info in archive.infolist() if _is_image_entry(info)),
                  key=lambda info: _natural_key(info.filename))


class ReaderService:
    def __init__(self, conn: sqlite3.Connection, sources, cache: ReaderCache, downloads=None, *,
                 events=None) -> None:
        self.conn = conn
        self.sources = sources
        self.cache = cache
        self.downloads = downloads
        self.events = events
        # Who reads which Work -> the unit they are in. Two people can read one Work, each at their own place.
        self._reading: dict[Reading, str] = {}
        # The same, with the units whose cached pages are kept for it
        self._open: OrderedDict[Reading, tuple[str, frozenset[tuple[str, str]]]] = OrderedDict()
        self._descriptors: OrderedDict[str, tuple[float, list]] = OrderedDict()
        self._descriptor_gates: dict[str, _DescriptorGate] = {}
        self._renewals: dict[str, asyncio.Task] = {}         # units shown from an old page list -> its renewal
        self._public_refusals: OrderedDict[str, float] = OrderedDict()
        self._refusal_clock = time.monotonic
        self._page_fetches: dict[tuple[str, str, str], _PageFlight] = {}
        self._background: set[asyncio.Task] = set()
        self._saving: set[asyncio.Task] = set()              # positions on their way to the disk
        self.read_ahead = ReadAhead(self)

    async def aclose(self) -> None:
        await self.saved()
        await self.read_ahead.aclose()
        background = list(self._background)
        for task in background:
            task.cancel()
        await asyncio.gather(*background, return_exceptions=True)

    # -- unit context ------------------------------------------------------------------------------

    def _unit(self, unit_id: str) -> sqlite3.Row:
        row = self.conn.execute(
            "SELECT u.id AS unit_id, u.source_unit_key, u.url_hint, u.track_id, u.source_order, t.source_id,"
            " t.language, t.work_id, t.availability AS track_availability FROM reading_units u"
            " JOIN source_tracks t ON t.id = u.track_id WHERE u.id = ?",
            (unit_id,)).fetchone()
        if row is None:
            raise ValueError(f"unknown reading unit {unit_id}")
        return row

    def context(self, unit_id: str) -> dict:
        unit = self._unit(unit_id)
        formats = [row[0] for row in self.conn.execute(
            "SELECT DISTINCT format FROM assets WHERE reading_unit_id = ? AND integrity = 'ok' ORDER BY format",
            (unit_id,))]
        context = {"work_id": unit["work_id"], "track_id": unit["track_id"], "formats": formats}
        if not formats and self._file_only(unit["source_id"]) and not self._delivers_files(unit["source_id"]):
            # Listed, described and catalogued, but the source lets OneShelf neither read nor download it
            # (Noor Book): the honest offer is the source's own page, not a download that cannot work.
            listing = self.conn.execute(
                "SELECT l.canonical_url FROM source_tracks t JOIN source_listings l ON l.id = t.listing_id"
                " WHERE t.id = ?", (unit["track_id"],)).fetchone()
            return {**context, "kind": "external",
                    "url": unit["url_hint"] or (listing["canonical_url"] if listing else None)}
        if not formats and self._file_only(unit["source_id"]):
            job = self.conn.execute(
                "SELECT state, last_error FROM download_jobs WHERE reading_unit_id = ?"
                " ORDER BY created_at DESC, id DESC LIMIT 1", (unit_id,)).fetchone()
            return {**context, "kind": "download",
                    "download": {"state": job["state"] if job else None, "error": job["last_error"] if job else None}}
        kind = "text" if "text" in formats or self._reads_text(unit["source_id"]) else "images"
        return {**context, "kind": kind}

    def _reads_text(self, source_id: str) -> bool:
        reads_text = getattr(self.sources, "reads_text", None)
        return bool(reads_text and source_id != "local" and reads_text(source_id))

    def _file_only(self, source_id: str) -> bool:
        """A download-only source: its units are read from their file, never through a `reader` recipe.

        A source that is disabled or not installed is not "download only": it is unavailable, and says so.
        """
        reads_online = getattr(self.sources, "reads_online", None)
        if source_id == "local" or not self._source_available(source_id):
            return False
        return bool(reads_online and not reads_online(source_id))

    def _delivers_files(self, source_id: str) -> bool:
        downloads = getattr(self.sources, "downloads", None)
        return downloads is None or bool(downloads(source_id))

    def _source_available(self, source_id: str) -> bool:
        available = getattr(self.sources, "available", None)
        return available is None or source_id == "local" or available(source_id)

    def _record(self, source_id: str, outcome: str, category: str | None) -> None:
        record = getattr(self.sources, "record_outcome", None)
        if record is not None:
            record(source_id, "reader", outcome, category)

    def _local_asset(self, unit_id: str, format: str | None = None) -> sqlite3.Row | None:
        return local_copy(self.conn, unit_id, format)        # the copy Downloads calls openable (UI-003)

    def _local_path(self, asset: sqlite3.Row) -> Path:
        root = get_root(self.conn, asset["storage_root_id"])
        return resolve_within(root.path, asset["relative_path"])

    @staticmethod
    def _archive_pages(path: Path) -> list[zipfile.ZipInfo]:
        with zipfile.ZipFile(path) as archive:
            return _pages_in(archive)

    @classmethod
    def _local_page(cls, path: Path, asset_id: str, index: int, known: Iterable[str]) -> tuple[bytes | None, str]:
        """The page and its etag; without the page when the caller has it. The file as it is on disk now is part
        of the etag, so a chapter that was downloaded again or replaced is a different one."""
        found = path.stat()
        etag = content_etag(f"{asset_id}|{found.st_mtime_ns}|{found.st_size}|{index}".encode())
        return (None if etag in known else cls._archive_page(path, index)), etag

    @staticmethod
    def _archive_page(path: Path, index: int) -> bytes:
        with zipfile.ZipFile(path) as archive:
            pages = _pages_in(archive)
            if index > len(pages):
                raise IndexError("page index exceeds page count")
            return archive.read(pages[index - 1])

    # -- reading ahead (§26.18) ----------------------------------------------------------------------

    async def downloaded_page_count(self, unit_id: str, counted: dict[str, int]) -> int | None:
        """How many pages the unit's downloaded archive has; None when its pages come from the source.
        `counted` remembers the answer per asset, so an archive is opened once while its unit is read."""
        asset = self._local_asset(unit_id, "cbz")
        if asset is None:
            return None
        if asset["id"] not in counted:
            counted[asset["id"]] = len(await asyncio.to_thread(self._archive_pages, self._local_path(asset)))
        return counted[asset["id"]]

    def read_from_source(self, unit: sqlite3.Row) -> bool:
        """Whether asking the source for this unit now is reading it, and not an error or a needless request."""
        return (unit["source_id"] != "local" and unit["track_availability"] != "unavailable"
                and self._source_available(unit["source_id"]) and not self._file_only(unit["source_id"])
                and self._local_asset(unit["unit_id"]) is None)

    def next_unit(self, unit: sqlite3.Row) -> str | None:
        """The next unit in Source Track order, never "chapter + 1" (INV-24)."""
        return self._neighbour(unit, "source_order > ?", "source_order")

    def previous_unit(self, unit: sqlite3.Row) -> str | None:
        """The unit before this one in Source Track order, never "chapter - 1" (INV-24)."""
        return self._neighbour(unit, "source_order < ?", "source_order DESC")

    def _neighbour(self, unit: sqlite3.Row, condition: str, order: str) -> str | None:
        row = self.conn.execute(
            f"SELECT id FROM reading_units WHERE track_id = ? AND {condition} AND availability != 'unavailable'"
            f" ORDER BY {order} LIMIT 1", (unit["track_id"], unit["source_order"])).fetchone()
        return row["id"] if row is not None else None

    def resume_page(self, unit_id: str, *, profile_id: str) -> int:
        """The page the unit opens at for this person (§26.15): where they left it, else its first."""
        locator = self.progress(unit_id, profile_id=profile_id).locator
        stored = locator.get("page") if isinstance(locator, dict) else None
        return stored if isinstance(stored, int) and stored > 0 else 1

    def keep_open(self, unit: sqlite3.Row, *, profile_id: str) -> None:
        """The unit being read, and those before and after it, stay in the Reader Cache (§42)."""
        reading = (profile_id, unit["work_id"])
        if self.cache is None:
            return
        if self._open.get(reading, (None,))[0] == unit["unit_id"]:
            self._open.move_to_end(reading)
            return
        near = [unit] + [self._unit(u) for u in (self.previous_unit(unit), self.next_unit(unit)) if u is not None]
        self._open[reading] = (unit["unit_id"], frozenset((u["source_id"], u["source_unit_key"]) for u in near))
        self._open.move_to_end(reading)
        while len(self._open) > MAX_WORKS:
            self._open.popitem(last=False)
        self._protect_open()

    def _protect_open(self) -> None:
        if self.cache is not None:
            self.cache.protect(key for _, keys in self._open.values() for key in keys)

    def listed(self, unit_id: str) -> list | None:
        """The unit's page list when a fresh one is held here, without asking for it. An old one does for the
        pages kept with it, but the links in it may have expired (some are signed for an hour), and reading
        ahead does not ask a source for what it will refuse: the list is renewed first."""
        held = self._descriptors.get(unit_id)
        if held is None or time.monotonic() - held[0] >= DESCRIPTOR_TTL_SECONDS or unit_id in self._renewals:
            return None
        return held[1]

    async def list_ahead(self, unit_id: str) -> None:
        """Have a fresh page list for this unit. A renewal is waited for here, and not by someone who opens the
        unit meanwhile: they are shown the old list."""
        await self._online_descriptors(unit_id, priority=Priority.READ_AHEAD)
        renewal = self._renewals.get(unit_id)
        if renewal is not None:
            await asyncio.shield(renewal)

    def _flight(self, unit_id: str, index: int) -> tuple[tuple[str, str, str], _PageFlight] | None:
        held = self._descriptors.get(unit_id)
        entries = held[1] if held is not None else []
        if index > len(entries):
            return None
        unit = self._unit(unit_id)
        key = (unit["source_id"], unit["source_unit_key"], entries[index - 1].url)
        flight = self._page_fetches.get(key)
        return (key, flight) if flight is not None else None

    def on_its_way(self, unit_id: str, index: int | None) -> bool:
        """Whether the source has already been asked for this page (or, without one, this unit's page list):
        past the queue, so giving it up would only mean asking again."""
        if index is None:
            gate = self._descriptor_gates.get(unit_id)
            asking = gate.loading if gate is not None else None
        else:
            found = self._flight(unit_id, index)
            asking = found[1].task if found is not None else None
        governor = getattr(self.sources, "governor", None)
        return asking is not None and (governor is None or not governor.queued(asking))

    def let_finish(self, task: asyncio.Task) -> None:
        """Keep a request going that the source is already answering, though nobody waits for it any more."""
        def done(task: asyncio.Task) -> None:
            self._background.discard(task)
            if not task.cancelled():
                task.exception()

        self._background.add(task)
        task.add_done_callback(done)

    def withdraw(self, unit_id: str, index: int) -> None:
        """Take a page nobody waits for any more out of the source's queue now, not after the hand-over window."""
        found = self._flight(unit_id, index)
        if found is not None and found[1].interests == 0:
            self._cancel_orphan_page(*found)

    # -- pages -------------------------------------------------------------------------------------

    # -- text units ----------------------------------------------------------------------------------

    async def text(self, unit_id: str) -> tuple[TextUnit, str]:
        """A text unit's sanitised sections: the downloaded container, else the source's reader output.

        Online markup was sanitised by the runtime; it is sanitised again here, as stored markup is
        by the validator, so the reader never depends on one layer alone (Master §27).
        """
        asset = self._local_asset(unit_id, "text")
        if asset is not None:
            path = self._local_path(asset)
            if path.is_file():
                return await asyncio.to_thread(open_text_container, path), "local"
        unit = self._unit(unit_id)
        if self._source_available(unit["source_id"]) and not self._reads_text(unit["source_id"]):
            raise FileNotFoundError("this reading unit has no text")
        descriptors = await self._online_descriptors(unit_id)
        sections = unit_sections([(d.html, d.title) for d in descriptors])
        if not sections:
            raise FileNotFoundError("the source returned no text for this reading unit")
        title = next((d.title for d in descriptors if d.title), None)
        language = unit["language"] if unit["language"] != "und" else None
        return TextUnit(title=title, language=language, direction=content_direction(language),
                        source_url=unit["url_hint"], sections=sections), "online"

    async def pages(self, unit_id: str) -> list[PageInfo]:
        asset = self._local_asset(unit_id, "cbz")
        if asset is not None:
            names = await asyncio.to_thread(self._archive_pages, self._local_path(asset))
            return [PageInfo(index=i, label=str(i)) for i, _ in enumerate(names, start=1)]
        if self._unit(unit_id)["source_id"] == "local":
            raise FileNotFoundError("this local reading unit has no image pages; open its file instead")
        descriptors = await self._online_descriptors(unit_id)
        if any(d.url is None for d in descriptors):
            raise ValueError("this reading unit is text, not pages; open it in the Book Reader")
        return [PageInfo(index=i, label=d.page_label, url=d.url) for i, d in enumerate(descriptors, start=1)]

    def _check_public_refusal(self, unit_id: str) -> None:
        now = self._refusal_clock()
        for key, deadline in list(self._public_refusals.items()):
            if deadline <= now:
                self._public_refusals.pop(key, None)
        deadline = self._public_refusals.get(unit_id)
        if deadline is not None:
            raise PageTemporarilyRefused(deadline - now)

    def _remember_public_refusal(self, unit) -> None:
        try:
            self._check_public_refusal(unit["unit_id"])
        except PageTemporarilyRefused:
            return  # concurrent failures neither extend the window nor duplicate health signals
        self._public_refusals[unit["unit_id"]] = self._refusal_clock() + 120
        while len(self._public_refusals) > DESCRIPTOR_CACHE_UNITS:
            self._public_refusals.popitem(last=False)
        self._record(unit["source_id"], "failure", "expired_link")

    async def _online_descriptors(self, unit_id: str, *, stale: list | None = None,
                                  priority: Priority = Priority.READER) -> list:
        gate = self._descriptor_gates.setdefault(unit_id, _DescriptorGate(asyncio.Lock()))
        gate.waiting.append(priority)
        governor = getattr(self.sources, "governor", None)
        if gate.loading is not None and governor is not None:
            governor.promote(gate.loading, gate.priority)     # someone is now waiting for what was read ahead
        try:
            async with gate.lock:
                return await self._load_online_descriptors(unit_id, gate, stale=stale)
        finally:
            gate.waiting.remove(priority)
            if not gate.waiting:
                self._descriptor_gates.pop(unit_id, None)
            elif gate.loading is not None and governor is not None and gate.priority > priority:
                # Who opened the unit left it again: what is left of the interest does not go before the next one.
                governor.demote(gate.loading, gate.priority)

    async def _load_online_descriptors(self, unit_id: str, gate: _DescriptorGate, *, stale: list | None) -> list:
        if stale is not None:
            self._check_public_refusal(unit_id)
        unit = self._unit(unit_id)
        if unit["track_availability"] == "unavailable":
            raise FileNotFoundError("this source edition is no longer linked")
        if not self._source_available(unit["source_id"]):
            # §26.21: cached online pages stay usable while the source cannot be asked.
            stored = (self.cache.get_descriptors(unit["source_id"], unit["source_unit_key"])
                      if self.cache is not None else None)
            if stored is not None:
                return [ResourceDescriptor(**d) for d in stored]
            raise SourceUnavailable("this unit's source is disabled or not installed; enable it to read online")
        if self._file_only(unit["source_id"]):
            # Asking anyway fails as "unsupported" and is recorded against the source's health.
            raise DownloadRequired("this book has to be downloaded before it can be read")
        held = self._descriptors.get(unit_id)
        try:
            self._check_public_refusal(unit_id)
        except PageTemporarilyRefused:
            # Keep cached pages readable without reopening the source when the
            # descriptor TTL expires or the in-memory list has been evicted.
            if held is not None:
                return held[1]
            stored = (self.cache.get_descriptors(unit["source_id"], unit["source_unit_key"])
                      if self.cache is not None else None)
            if stored is not None:
                return [ResourceDescriptor(**d) for d in stored]
            raise
        # A late failure from an older list must reuse the renewal already performed.
        # Compare list identity: sources can renew a list without changing every URL.
        if held is not None and ((stale is None and time.monotonic() - held[0] < DESCRIPTOR_TTL_SECONDS)
                                 or (stale is not None and held[1] is not stale)):
            self._descriptors.move_to_end(unit_id)
            return held[1]
        if stale is None:
            # A unit read before opens at once from the page list kept with its cached pages. When that list is
            # old, the source is asked for a fresh one in the background, at read-ahead priority (so a host under
            # pressure is not asked at all). A link that has since expired still comes back here with `stale` set,
            # which goes to the source in the foreground (I-107).
            kept = await asyncio.to_thread(self._kept_descriptors, unit)
            if kept is not None:
                entries, age, settled = kept
                self._hold_descriptors(unit_id, entries, time.monotonic() - age)
                if not settled:
                    self._revalidate_later(unit_id, unit, entries)
                return entries
        entries = await self._fetch_descriptors(unit, gate.priority, gate)
        await self._remember_descriptors(unit_id, unit, entries)
        return entries

    def _revalidate_later(self, unit_id: str, unit: sqlite3.Row, shown: list) -> None:
        """Ask the source for a fresh page list, in the background. Once: the kept list then counts as held."""
        async def revalidate() -> None:
            await asyncio.sleep(REVALIDATE_AFTER_SECONDS)
            entries = await self._fetch_descriptors(unit, Priority.READ_AHEAD)
            held = self._descriptors.get(unit_id)
            if held is None or held[1] is shown:         # else a newer list arrived meanwhile
                await self._remember_descriptors(unit_id, unit, entries)

        def done(task: asyncio.Task) -> None:
            self._background.discard(task)
            self._renewals.pop(unit_id, None)
            if not task.cancelled():
                task.exception()     # deferred, rate limited, offline: the kept list stays, and is tried again later

        if unit_id in self._renewals:
            return
        task = self._renewals[unit_id] = asyncio.create_task(revalidate())
        self._background.add(task)
        task.add_done_callback(done)

    async def _remember_descriptors(self, unit_id: str, unit: sqlite3.Row, entries: list) -> None:
        self._hold_descriptors(unit_id, entries, time.monotonic())
        if self.cache is not None:
            # Off the loop: it is a write, and it waits for whatever page is being kept at the moment.
            await asyncio.to_thread(self.cache.put_descriptors, unit["source_id"], unit["source_unit_key"],
                                    [asdict(e) for e in entries])

    async def _fetch_descriptors(self, unit: sqlite3.Row, priority: Priority, gate: _DescriptorGate | None = None) -> list:
        # A task of its own, so that being promoted ends with this list and not with whoever asked for it.
        asking = asyncio.create_task(self.sources.run(
            unit["source_id"], "reader",
            {"unit_key": unit["source_unit_key"], "url": unit["url_hint"], "language": unit["language"]},
            priority=priority))
        if gate is not None:
            gate.loading = asking
        try:
            result = await asking
        finally:
            if gate is not None:
                gate.loading = None
        entries = list(result.entries)
        if not entries:
            # Never remembered: the next request asks again rather than showing an empty unit until restart.
            issue = result.evidence.issues[0] if result.evidence.issues else None
            raise CapabilityError(issue.category if issue else "resource_missing",
                                  f"the source listed nothing for this unit ({issue.detail if issue else result.evidence.stop_reason})")
        if not result.complete:
            raise CapabilityError("incomplete_result",
                                  f"the source returned {len(entries)} entries but could not confirm completeness "
                                  f"({result.evidence.stop_reason})")
        return entries

    def _hold_descriptors(self, unit_id: str, entries: list, since: float) -> None:
        self._descriptors[unit_id] = (since, entries)
        self._descriptors.move_to_end(unit_id)
        while len(self._descriptors) > DESCRIPTOR_CACHE_UNITS:
            self._descriptors.popitem(last=False)

    def _kept_descriptors(self, unit: sqlite3.Row) -> tuple[list, float, bool] | None:
        """The stored page list, how old to consider it, and whether the source need not be asked about it.

        It need not while the list is as fresh as one held in memory would be (a restart changes nothing), nor
        for as long as every page on it is still here: such a unit opens without any request, and a source that
        signs its links anew each time cannot make the pages that are here look like pages that are not.
        """
        if self.cache is None:
            return None
        source_id, unit_key = unit["source_id"], unit["source_unit_key"]
        age = self.cache.descriptors_age(source_id, unit_key)
        stored = self.cache.get_descriptors(source_id, unit_key) if age is not None else None
        if not stored:
            return None
        try:
            entries = [ResourceDescriptor(**d) for d in stored]
        except TypeError:           # written by another version of OneShelf: ask the source
            return None
        if 0 <= age < DESCRIPTOR_TTL_SECONDS:
            return entries, age, True
        urls = [d.url for d in entries]
        return entries, 0.0, None not in urls and not self.cache.missing(source_id, unit_key, urls)

    async def page(self, unit_id: str, index: int, *, timeout: float | None = None,
                   prefetch: bool = False, known: Iterable[str] = (), opened_by: str | None = None) -> PageData:
        """One page's bytes. `known`: the etags of what the caller already has; a match is answered without them.
        `opened_by`: the person who has it on their screen, so what is around it stays cached for them."""
        if index < 1:
            raise IndexError("page index must be at least 1")
        asset = self._local_asset(unit_id, "cbz")
        if asset is not None:
            # Off the loop: a page is a disk read, and on a NAS a slow one must not hold up everything else.
            data, etag = await asyncio.to_thread(self._local_page, self._local_path(asset), asset["id"], index, known)
            return PageData(index, data or b"", "local", etag=etag, unchanged=data is None)
        unit = self._unit(unit_id)
        if unit["source_id"] == "local":
            raise FileNotFoundError("this local reading unit has no image pages; open its file instead")
        if opened_by is not None and not prefetch:
            self.keep_open(unit, profile_id=opened_by)
        descriptors = await self._online_descriptors(
            unit_id, priority=Priority.READ_AHEAD if prefetch else Priority.READER)
        if index > len(descriptors):
            raise IndexError("page index exceeds page count")
        descriptor = descriptors[index - 1]
        if descriptor.url is None:
            raise ValueError("this reading unit is text, not pages; open it in the Book Reader")
        key = (unit["source_id"], unit["source_unit_key"], descriptor.url)
        if key not in self._page_fetches:       # what is on its way here is not here yet
            cached = await asyncio.to_thread(self._cached_page, key, known)
            if cached is not None:
                data, etag = cached
                return PageData(index, data or b"", "cache", etag=etag, unchanged=data is None)
        if not self._source_available(unit["source_id"]):
            raise SourceUnavailable("this page was never cached, and its source is disabled or not installed")
        self._check_public_refusal(unit_id)
        governor = getattr(self.sources, "governor", None)
        flight = self._page_fetches.get(key)
        joined = flight is not None
        if flight is None:
            flight = _PageFlight()
            task = flight.task = asyncio.create_task(self._fetch_online_page(
                unit, descriptor.url, index, Priority.READ_AHEAD if prefetch else Priority.READER, descriptors, flight))
            self._page_fetches[key] = flight

            def clear(done: asyncio.Task) -> None:
                if flight.orphan_timer is not None:
                    flight.orphan_timer.cancel()
                    flight.orphan_timer = None
                if self._page_fetches.get(key) is flight:
                    self._page_fetches.pop(key, None)
                if not done.cancelled():
                    done.exception()  # consume an error when the HTTP waiter has gone away

            task.add_done_callback(clear)
        elif not prefetch:
            if governor is not None:
                governor.promote(flight.task, Priority.READER)
        if flight.orphan_timer is not None:
            flight.orphan_timer.cancel()
            flight.orphan_timer = None
        flight.interests += 1
        flight.visible += not prefetch
        try:
            data, etag = await (asyncio.wait_for(asyncio.shield(flight.task), timeout)
                                if timeout else asyncio.shield(flight.task))
        except TrafficDeferred:
            if prefetch or not joined:
                raise
            # Refused as read-ahead in the very moment this page was turned to: a visible page asks for itself.
            data = None
        finally:
            flight.interests -= 1
            flight.visible -= not prefetch
            if not prefetch and flight.visible == 0 and governor is not None and not flight.task.done():
                governor.demote(flight.task, Priority.READ_AHEAD)
            if flight.interests == 0 and not flight.task.done():
                flight.orphan_timer = asyncio.get_running_loop().call_later(
                    0.15, self._cancel_orphan_page, key, flight)
        if data is None:
            return await self.page(unit_id, index, timeout=timeout, known=known)
        if etag is not None and etag in known:
            return PageData(index, b"", "online", etag=etag, unchanged=True)
        return PageData(index, data, "online", etag=etag)

    def _cached_page(self, key: tuple[str, str, str], known: Iterable[str]) -> tuple[bytes | None, str] | None:
        etag = self.cache.holds(*key, known) if known else None
        return (None, etag) if etag is not None else self.cache.read(*key)

    def _cancel_orphan_page(self, key: tuple[str, str, str], flight: _PageFlight) -> None:
        flight.orphan_timer = None
        governor = getattr(self.sources, "governor", None)
        if flight.answered or (governor is not None and governor.holds(flight.task)):
            return      # the source has already been asked: throwing the answer away would cost asking again
        if self._page_fetches.get(key) is flight and flight.interests == 0 and not flight.task.done():
            self._page_fetches.pop(key)
            flight.task.cancel()

    async def _fetch_online_page(self, unit: sqlite3.Row, url: str, index: int, priority: Priority,
                                 seen: list, flight: _PageFlight) -> tuple[bytes, str | None]:
        source = unit["source_id"]
        self._check_public_refusal(unit["unit_id"])
        public_expiry = False
        try:
            response = await self.sources.fetch_resource(source, url, capability="reader", priority=priority)
            status = response.status
        except (AuthRequired, PublicReaderExpired) as exc:
            public_expiry = isinstance(exc, PublicReaderExpired)
            response, status = None, 403
        if status in (403, 404, 410):
            # A refused or vanished link may simply have expired (signed CDN links): ask the source once for
            # its current page list, and try the page's new link if it changed (Meta Prompt G4; I-107).
            try:
                fresh = await self._online_descriptors(
                    unit["unit_id"], stale=seen, priority=Priority.READER if flight.visible else Priority.READ_AHEAD)
            except CapabilityError as exc:
                if public_expiry and not isinstance(exc, RateLimited):
                    self._remember_public_refusal(unit)
                raise
            if index <= len(fresh) and fresh[index - 1].url and fresh[index - 1].url != url:
                url = fresh[index - 1].url
                try:
                    response = await self.sources.fetch_resource(source, url, capability="reader", priority=priority)
                except PublicReaderExpired:
                    self._remember_public_refusal(unit)
                    self._check_public_refusal(unit["unit_id"])
                status = response.status
            elif public_expiry:
                self._remember_public_refusal(unit)
                self._check_public_refusal(unit["unit_id"])
            elif response is None:
                raise AuthRequired()
        if status != 200:
            # One missing page is not a broken source (§21): a 404 counts as content missing, not a failure.
            category = ("not_found" if status in (404, 410) else "server_error" if status >= 500
                        else "unexpected_response")
            self._record(source, "content_missing" if category == "not_found" else "failure", category)
            raise CapabilityError(category, f"page {index}: the source answered HTTP {status}")
        flight.answered = True
        data = await normalize_page_image(response.body)
        # A full decode proves the page is an image, on a worker thread (at most four at once), so a
        # preloading reader does not stall every other request while it decodes.
        problem = await validate_image_off_loop(data)
        if problem:
            raise ValueError(f"page {index}: {problem}")
        try:
            etag = await asyncio.to_thread(self.cache.put, source, unit["source_unit_key"], url, data)
        except (OSError, sqlite3.Error) as exc:
            # The page is here and sound: that the cache cannot keep it (a full disk) is no reason to refuse it.
            logger.warning("the reader cache could not keep a page: %s", type(exc).__name__)
            etag = None
        self._public_refusals.pop(unit["unit_id"], None)
        return data, etag

    def local_file(self, unit_id: str, *, format: str | None = None) -> LocalArtefact:
        """Where the downloaded artefact is, for readers that render a whole document (§26.22).

        A path, not the bytes: the API streams it in ranges, so a large PDF is never read into memory (I-101).
        """
        self._unit(unit_id)
        asset = self._local_asset(unit_id, format)
        if asset is None:
            raise FileNotFoundError("this reading unit has no downloaded file on this device")
        path = self._local_path(asset)
        if not path.is_file():
            raise FileNotFoundError("the local file is missing; run a storage scan or download it again")
        return LocalArtefact(asset["format"], path)

    # -- progress ----------------------------------------------------------------------------------

    def progress(self, unit_id: str, *, profile_id: str) -> ProgressState:
        self._unit(unit_id)          # a unit that does not exist has no progress, rather than empty progress
        row = self.conn.execute("SELECT * FROM reading_state WHERE profile_id = ? AND reading_unit_id = ?",
                                (profile_id, unit_id)).fetchone()
        if row is None:
            return ProgressState("unread", None, None, 0)
        return ProgressState(row["read_state"], row["fraction"], json.loads(row["locator_json"] or "null"), row["revision"])

    def _write(self, unit_id: str, read_state: str, fraction: float | None, locator: dict | None,
               revision: int | None, profile_id: str) -> ProgressState:
        with transaction(self.conn):
            # Read under the write lock: two tabs that write at once must not both be right (§26.23).
            current = self.progress(unit_id, profile_id=profile_id)
            if revision is not None and revision != current.revision:
                raise StaleProgress(f"progress revision {revision} does not match the stored revision "
                                    f"{current.revision}; reload before writing")
            new_revision = current.revision + 1
            self.conn.execute(
                "INSERT INTO reading_state (profile_id, reading_unit_id, read_state, locator_json, fraction, revision,"
                " updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (profile_id, reading_unit_id) DO UPDATE SET"
                " read_state=excluded.read_state, locator_json=excluded.locator_json, fraction=excluded.fraction,"
                " revision=excluded.revision, updated_at=excluded.updated_at",
                (profile_id, unit_id, read_state, json.dumps(locator) if locator is not None else None, fraction, new_revision,
                 utcnow_iso()))
            if read_state in ("partial", "read"):
                record_reading(self.conn, profile_id=profile_id)          # a reading day for the streak (goals)
        if self.events is not None:
            self.events.publish("reader.progress", {"reading_unit_id": unit_id, "read_state": read_state,
                                                    "fraction": fraction, "revision": new_revision},
                                profile_id=profile_id)
        return ProgressState(read_state, fraction, locator, new_revision)

    def set_progress(self, unit_id: str, *, profile_id: str, locator: dict | None = None,
                     fraction: float | None = None, revision: int | None = None) -> ProgressState:
        return self._write(unit_id, self._read_state(fraction, profile_id), fraction, locator, revision, profile_id)

    async def save_progress(self, unit_id: str, *, profile_id: str, locator: dict | None = None,
                            fraction: float | None = None, revision: int | None = None) -> ProgressState:
        """`set_progress` off the loop. It is written while pages are turned and flushed to the disk before it is
        confirmed; on a busy disk that takes a tenth of a second, in which no page could be answered."""
        read_state = self._read_state(fraction, profile_id)
        saving = asyncio.create_task(in_worker(self.conn, lambda conn: rebound(self, conn)._write(
            unit_id, read_state, fraction, locator, revision, profile_id)))
        self._saving.add(saving)
        saving.add_done_callback(self._saving.discard)
        return await asyncio.shield(saving)

    async def saved(self) -> None:
        """Wait for the positions being written now, so that what is shown next includes them. Not for long: with
        a disk that does not answer, a slightly older position is better than no screen at all."""
        if self._saving:
            await asyncio.wait(set(self._saving), timeout=SAVE_WAIT_SECONDS)

    def _read_state(self, fraction: float | None, profile_id: str) -> str:
        threshold = ProfileSettings(self.conn, profile_id=profile_id).get(
            "reader.auto_read_threshold", DEFAULTS.reader.auto_mark_read_threshold)
        return "read" if fraction is not None and fraction >= threshold else "partial"

    def mark_read(self, unit_id: str, *, profile_id: str, revision: int | None = None) -> ProgressState:
        locator = self.progress(unit_id, profile_id=profile_id).locator
        return self._write(unit_id, "read", 1.0, locator, revision, profile_id)

    def mark_unread(self, unit_id: str, *, profile_id: str, revision: int | None = None) -> ProgressState:
        return self._write(unit_id, "unread", None, None, revision, profile_id)

    # -- bookmarks and highlights (§26.22) ---------------------------------------------------------

    @staticmethod
    def _locator_key(locator: dict) -> str:
        """Two bookmarks are the same place when their locator is the same, however it was written."""
        return json.dumps(locator, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

    def marks(self, unit_id: str, *, profile_id: str) -> Marks:
        self._unit(unit_id)
        bookmarks = [Bookmark(r["id"], json.loads(r["locator_json"]), r["label"], r["created_at"])
                     for r in self.conn.execute(
                         "SELECT * FROM reading_bookmarks WHERE profile_id = ? AND reading_unit_id = ?"
                         " ORDER BY created_at, id", (profile_id, unit_id))]
        highlights = [Highlight(r["id"], json.loads(r["locator_json"]), r["text"], r["colour"], r["created_at"])
                      for r in self.conn.execute(
                          "SELECT * FROM reading_highlights WHERE profile_id = ? AND reading_unit_id = ?"
                          " ORDER BY created_at, id", (profile_id, unit_id))]
        return Marks(bookmarks, highlights)

    def add_bookmark(self, unit_id: str, *, profile_id: str, locator: dict, label: str | None = None,
                     operation_id: str | None = None) -> Bookmark:
        self._unit(unit_id)
        key = self._locator_key(locator)
        with transaction(self.conn):
            if operation_id is not None:
                prior = self.conn.execute(
                    "SELECT * FROM reading_bookmarks WHERE profile_id = ? AND operation_id = ?",
                    (profile_id, operation_id)).fetchone()
                if prior is not None:
                    if (prior["reading_unit_id"] != unit_id or prior["locator_key"] != key
                            or prior["label"] != label):
                        raise MarkOperationConflict("mark operation ID was used for another bookmark")
                    return Bookmark(prior["id"], json.loads(prior["locator_json"]), prior["label"],
                                    prior["created_at"])
            existing = self.conn.execute(
                "SELECT * FROM reading_bookmarks WHERE profile_id = ? AND reading_unit_id = ? AND locator_key = ?",
                (profile_id, unit_id, key)).fetchone()
            if existing is not None:  # the same place is never bookmarked twice
                return Bookmark(existing["id"], json.loads(existing["locator_json"]), existing["label"],
                                existing["created_at"])
            record = Bookmark(new_id(), locator, label, utcnow_iso())
            self.conn.execute(
                "INSERT INTO reading_bookmarks (id, profile_id, reading_unit_id, locator_json, locator_key, label,"
                " created_at, operation_id) VALUES (?,?,?,?,?,?,?,?)",
                (record.id, profile_id, unit_id, json.dumps(locator), key, label, record.created_at, operation_id))
        return record

    def add_highlight(self, unit_id: str, *, profile_id: str, locator: dict, text: str, colour: str = "yellow",
                      operation_id: str | None = None) -> Highlight:
        self._unit(unit_id)
        with transaction(self.conn):
            if operation_id is not None:
                prior = self.conn.execute(
                    "SELECT * FROM reading_highlights WHERE profile_id = ? AND operation_id = ?",
                    (profile_id, operation_id)).fetchone()
                if prior is not None:
                    if (prior["reading_unit_id"] != unit_id
                            or self._locator_key(json.loads(prior["locator_json"])) != self._locator_key(locator)
                            or prior["text"] != text or prior["colour"] != colour):
                        raise MarkOperationConflict("mark operation ID was used for another highlight")
                    return Highlight(prior["id"], json.loads(prior["locator_json"]), prior["text"],
                                     prior["colour"], prior["created_at"])
            record = Highlight(new_id(), locator, text, colour, utcnow_iso())
            self.conn.execute(
                "INSERT INTO reading_highlights (id, profile_id, reading_unit_id, locator_json, text, colour,"
                " created_at, operation_id) VALUES (?,?,?,?,?,?,?,?)",
                (record.id, profile_id, unit_id, json.dumps(locator), text, colour, record.created_at, operation_id))
        return record

    def remove_mark(self, kind: str, mark_id: str, *, profile_id: str) -> bool:
        table = "reading_bookmarks" if kind == "bookmark" else "reading_highlights"
        with transaction(self.conn):
            cursor = self.conn.execute(f"DELETE FROM {table} WHERE id = ? AND profile_id = ?", (mark_id, profile_id))
        return cursor.rowcount > 0

    # -- auto-download while reading (§19) ---------------------------------------------------------

    def _auto_download_settings(self, profile_id: str) -> tuple[bool, str, int, float]:
        settings = ProfileSettings(self.conn, profile_id=profile_id)
        enabled = settings.get("reader.auto_download.enabled", DEFAULTS.auto_download.enabled)
        mode = settings.get("reader.auto_download.mode", "current")
        read_ahead = settings.get("reader.auto_download.read_ahead", DEFAULTS.auto_download.read_ahead_units)
        threshold = settings.get("reader.auto_download.threshold", DEFAULTS.auto_download.engagement_threshold)
        return bool(enabled), mode, int(read_ahead), float(threshold)

    def _needs_download(self, unit_id: str) -> bool:
        if self.conn.execute("SELECT 1 FROM assets WHERE reading_unit_id = ? AND integrity = 'ok'",
                             (unit_id,)).fetchone():
            return False
        return self.conn.execute(
            "SELECT 1 FROM download_jobs WHERE reading_unit_id = ? AND state NOT IN ('FAILED','CANCELED')",
            (unit_id,)).fetchone() is None

    async def record_engagement(self, unit_id: str, *, profile_id: str, fraction: float,
                                interacted: bool) -> list[str]:
        """Genuine engagement may start a permanent download when the user enabled it (§19)."""
        enabled, mode, read_ahead, threshold = self._auto_download_settings(profile_id)
        unit = self._unit(unit_id)
        self._reading[profile_id, unit["work_id"]] = unit_id
        if not enabled or not interacted or fraction < threshold or self.downloads is None:
            return []
        if not self.sources.supports_download(unit["source_id"]):
            return []
        units = [unit_id] if self._needs_download(unit_id) else []
        if mode in ("read_ahead", "current_plus_read_ahead"):
            following = self.conn.execute(
                "SELECT id FROM reading_units WHERE track_id = ? AND source_order > ? AND availability != 'unavailable'"
                " ORDER BY source_order LIMIT ?", (unit["track_id"], unit["source_order"], read_ahead)).fetchall()
            units += [r[0] for r in following if self._needs_download(r[0])]
        if not units:
            return []
        try:
            self.downloads.enqueue(units, profile_id=profile_id, label="auto-download while reading",
                                   reader_read_ahead=[u for u in units if u != unit_id])
        except NoStorageLocation:
            return []          # reading goes on; the Downloads screen says what is missing (I-95)
        return units

    async def leaving_work(self, work_id: str, *, profile_id: str) -> int:
        """Not-yet-started read-ahead jobs are cancelled; the current unit may finish (§19). Only this person's:
        somebody else may still be reading the same Work."""
        self.read_ahead.leave(work_id, profile_id=profile_id)
        if self._open.pop((profile_id, work_id), None) is not None:
            self._protect_open()
        if self.downloads is None:
            return 0
        current = self._reading.pop((profile_id, work_id), None)
        placeholders = ",".join("?" * len(READ_AHEAD_STATES))
        rows = self.conn.execute(
            f"SELECT j.id FROM download_jobs j JOIN reading_units u ON u.id = j.reading_unit_id"
            f" JOIN source_tracks t ON t.id = u.track_id JOIN download_batches b ON b.id = j.batch_id"
            f" WHERE t.work_id = ? AND b.profile_id = ? AND j.state IN ({placeholders})"
            f" AND j.reading_unit_id IN (SELECT value FROM json_each(b.selection_json, '$.reader_read_ahead'))"
            f" AND j.reading_unit_id IS NOT ?", (work_id, profile_id, *READ_AHEAD_STATES, current)).fetchall()
        for row in rows:
            self.downloads.cancel_job(row["id"])
        return len(rows)
