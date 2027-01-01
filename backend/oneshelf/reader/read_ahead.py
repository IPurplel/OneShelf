"""Reading ahead on the server (Master §26.18): the next pages are here before they are asked for.

A source allows a request every few seconds, so a page is only quick when it was fetched during the time spent
on the pages before it. The server does that itself, instead of the browser asking page by page: it goes on
while the browser decodes, and works the same in every reading mode.

What a person does next is one of two things: turn the page, or go to another chapter. So the order is
  1. the page after the one on screen;
  2. the next unit in Source Track order: its page list and the page it will open at (someone going backwards
     through the chapters gets the unit before this one first);
  3. a few more pages of this unit, then a few more of the next one;
  4. the rest of this unit, the rest of the next one, and on into the units after it.
The first and third are counted from the opening of a unit, not from the page on screen: someone who turns the
pages as fast as the source gives them would otherwise never have anything of the next unit ready.

Bounded and polite: never more pages than the reader setting asks for, at least one of the places the
source declares for its images left free where it has several (and one at a time until it has answered one), in the background priority every
visible page overtakes, into the temporary Reader Cache only (INV-07), and it stops at the first sign that the
source would rather not. When the reader moves on, what was queued for the old place gives way at once; what
the source is already sending is kept.
"""
from __future__ import annotations

import asyncio
import logging
import zipfile
from dataclasses import dataclass, field

from oneshelf.plugins.runtime import CapabilityError, TrafficDeferred
from oneshelf.profiles.settings import ProfileSettings
from oneshelf.settings.defaults import DEFAULTS

logger = logging.getLogger(__name__)

# One person reads one work at a time; a household reads a few.
MAX_WORKS = 8
FIRST_PAGES = 1      # what is asked for in a unit, once it is opened, before the next one's list and first page
NEAR_PAGES = 3       # and before more than that of the next one
NEXT_PAGES = 2       # how many pages of the next unit are made ready early, unless the reader says otherwise
# What can be wrong with one unit's page list without saying anything about the source as a whole.
UNIT_PROBLEMS = {"not_found", "resource_missing", "incomplete_result", "selector_missing"}

Step = tuple[str, int | None]      # a unit and one of its pages; without a page: the unit's page list


@dataclass
class _Reading:
    profile_id: str
    unit_id: str
    page: int
    limit: int
    next_pages: int = NEXT_PAGES
    backwards: bool = False
    # Asked for once from this unit on: what cannot be had, or kept, is not asked for in a circle.
    tried: set[Step] = field(default_factory=set)
    counts: dict[str, int] = field(default_factory=dict)      # pages in downloaded archives, by asset
    proven: bool = False         # the source has answered a page: more than one may be on its way
    moved: asyncio.Event = field(default_factory=asyncio.Event)
    task: asyncio.Task | None = None


@dataclass(frozen=True)
class _Unit:
    """What is known here of a unit, without asking its source."""
    row: object
    count: int = 0                     # its pages
    urls: list[str] | None = None      # where they come from; None when they are on this device already
    listed: bool = True                # else its page list has to come first
    text: bool = False                 # whole once it is listed


class ReadAhead:
    def __init__(self, reader) -> None:
        self.reader = reader
        self._works: dict[tuple[str, str], _Reading] = {}        # a person and the Work they read

    def follow(self, unit_id: str, *, profile_id: str, page: int | None = None, limit: int | None = None,
               next_pages: int = NEXT_PAGES) -> None:
        """Keep the `limit` pages from `page` on ready. Without a page: from where reading would resume."""
        unit = self.reader._unit(unit_id)
        self.reader.keep_open(unit, profile_id=profile_id)
        if page is None:
            page = self.reader.resume_page(unit_id, profile_id=profile_id)
        configured = int(ProfileSettings(self.reader.conn, profile_id=profile_id).get(
            "reader.preload_next", DEFAULTS.reader.preload_next))
        limit = configured if limit is None else min(limit, configured)
        key = (profile_id, unit["work_id"])
        reading = self._works.pop(key, None) or _Reading(profile_id, unit_id, page, limit)
        self._works[key] = reading           # the work read last is the last to be left
        if reading.unit_id != unit_id:
            reading.tried, reading.counts = set(), {}
            reading.backwards = self._before(unit, reading.unit_id)
        reading.unit_id, reading.page, reading.limit, reading.next_pages = unit_id, page, limit, next_pages
        while len(self._works) > MAX_WORKS:
            oldest_profile, oldest_work = next(iter(self._works))
            self.leave(oldest_work, profile_id=oldest_profile)
        if reading.task is None or reading.task.done():
            reading.task = asyncio.create_task(self._run(reading))
        else:
            reading.moved.set()

    def _before(self, unit, other_id: str) -> bool:
        try:
            other = self.reader._unit(other_id)
        except ValueError:                       # no longer in the library
            return False
        return unit["track_id"] == other["track_id"] and unit["source_order"] < other["source_order"]

    def leave(self, work_id: str, *, profile_id: str) -> None:
        reading = self._works.pop((profile_id, work_id), None)
        if reading is not None and reading.task is not None:
            reading.task.cancel()

    async def aclose(self) -> None:
        tasks = [r.task for r in self._works.values() if r.task is not None]
        self._works.clear()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def settled(self) -> None:
        """Until nothing is being read ahead (for tests and shutdown)."""
        while tasks := [r.task for r in self._works.values() if r.task is not None and not r.task.done()]:
            await asyncio.wait(tasks)

    # -- doing it ------------------------------------------------------------------------------------

    async def _run(self, reading: _Reading) -> None:
        running: dict[Step, asyncio.Task] = {}
        try:
            while True:
                # The reader moves on meanwhile, so what comes next is worked out again after every answer.
                reading.moved.clear()
                for step in [step for step, task in running.items() if task.done()]:
                    if not self._goes_on(reading, step, running.pop(step)):
                        return
                places = self._places(reading)
                wanted = [step for step in await self._plan(reading)
                          if step in running or step not in reading.tried][:places]
                for step in [step for step in running if step not in wanted]:
                    if not running[step].done() and not self.reader.on_its_way(*step):
                        await self._give_up(reading, step, running.pop(step))
                for step in wanted:
                    if step not in running and len(running) < places:
                        reading.tried.add(step)
                        running[step] = task = asyncio.create_task(self._take(step))
                        task.add_done_callback(lambda _: reading.moved.set())
                if not running and not reading.moved.is_set():
                    return
                await reading.moved.wait()
        except Exception as exc:
            logger.debug("reading ahead stopped: %s", type(exc).__name__)
        finally:
            for step, task in running.items():
                if task.done():
                    continue
                if not self.reader.on_its_way(*step):
                    reading.tried.discard(step)          # it was never asked for
                elif step[1] is None:
                    self.reader.let_finish(task)         # a list ends with whoever waits for it; a page does not
                    continue
                task.cancel()

    async def _take(self, step: Step) -> None:
        unit_id, page = step
        if page is None:
            await self.reader.list_ahead(unit_id)
        else:
            await self.reader.page(unit_id, page, prefetch=True)

    async def _give_up(self, reading: _Reading, step: Step, task: asyncio.Task) -> None:
        """The reader is somewhere else now: this has not been asked for yet, and something else goes first."""
        task.cancel()
        await asyncio.wait({task})
        if step[1] is not None:
            self.reader.withdraw(*step)
        reading.tried.discard(step)

    def _goes_on(self, reading: _Reading, step: Step, task: asyncio.Task) -> bool:
        """Whether to go on after this. Anything the source refuses or fails at ends it: the page itself says
        what is wrong when the reader gets to it; here it only means: not now."""
        if task.cancelled():
            return True
        exc = task.exception()
        if exc is None:
            if step[1] is not None:
                reading.proven = True
            elif self.reader.listed(step[0]) is not None:
                reading.tried.discard(step)              # it is here; once it is old, it may be asked for again
            return True
        if isinstance(exc, TrafficDeferred):
            reading.tried.discard(step)                  # held back here, so the source was never asked
        elif step[1] is None and step[0] != reading.unit_id and isinstance(exc, CapabilityError) \
                and exc.category in UNIT_PROBLEMS:
            return True                                  # another unit's own trouble: this one is read on
        reading.proven = False
        logger.debug("reading ahead stopped: %s", type(exc).__name__)
        return False

    def _places(self, reading: _Reading) -> int:
        """One place is left free where the source has more than one: a visible page never waits for a slow one."""
        places = getattr(self.reader.sources, "resource_places", None)
        if places is None or not reading.proven:
            return 1
        return max(1, places(self.reader._unit(reading.unit_id)["source_id"]) - 1)

    # -- what comes next -------------------------------------------------------------------------------

    async def _plan(self, reading: _Reading) -> list[Step]:
        """Everything in the band that is not here yet, the most wanted first."""
        here = await self._known(reading, reading.unit_id)
        if here is None:
            return []
        if not here.listed:
            return [(reading.unit_id, None)]
        following = self.reader.next_unit(here.row)
        if here.text:
            # A text unit is whole once it is listed; only the one after it is worth having ready.
            after = await self._known(reading, following) if following is not None else None
            return [(following, None)] if after is not None and not after.listed else []

        bands: list[tuple[str, _Unit, range]] = []       # in the order they are wanted
        left = reading.limit

        def want(unit_id: str, unit: _Unit, first: int, most: int) -> int:
            """Add up to `most` pages from `first` on, within what is left. Returns the page after them."""
            nonlocal left
            end = min(unit.count, first - 1 + max(0, min(most, left)))
            if end >= first:
                bands.append((unit_id, unit, range(first, end + 1)))
                left -= end - first + 1
            return max(first, end + 1)

        page = want(reading.unit_id, here, reading.page, self._near(reading, FIRST_PAGES))
        early: dict[str, tuple[_Unit, int]] = {}         # the neighbours, and how far they are wanted already
        for unit_id in self._neighbours(reading, here, following) if reading.next_pages > 0 else []:
            unit = await self._known(reading, unit_id) if left > 0 else None
            if unit is None:
                continue
            if unit.listed:
                first = max(1, min(self.reader.resume_page(unit_id, profile_id=reading.profile_id), unit.count))
                early[unit_id] = unit, want(unit_id, unit, first, 1)
            else:
                bands.append((unit_id, unit, range(0)))
                left -= min(left, reading.next_pages)    # their room is kept until the list says which they are
        page = want(reading.unit_id, here, page, self._near(reading, NEAR_PAGES) - (page - reading.page))
        for unit_id, (unit, beyond) in early.items():
            early[unit_id] = unit, want(unit_id, unit, beyond, reading.next_pages - 1)
        want(reading.unit_id, here, page, left)
        after, resumed = early.get(following, (None, 1))
        unit_id = following
        while unit_id is not None and left > 0:
            unit = after if after is not None else await self._known(reading, unit_id)
            if unit is None or unit.text:
                break
            if not unit.listed:
                bands.append((unit_id, unit, range(0)))
                break
            want(unit_id, unit, resumed, left)
            after, resumed = None, 1
            unit_id = self.reader.next_unit(unit.row)
        return await asyncio.to_thread(self._not_here, bands)

    def _neighbours(self, reading: _Reading, here: _Unit, following: str | None) -> list[str]:
        """The units someone may go to from here, the likelier first."""
        units = [self.reader.previous_unit(here.row), following] if reading.backwards else [following]
        return [unit_id for unit_id in units if unit_id is not None]

    @staticmethod
    def _near(reading: _Reading, most: int) -> int:
        """How many pages from here on are among the first `most` asked for in this unit: those asked for
        already, and as many more as that leaves."""
        asked = {page for unit_id, page in reading.tried if unit_id == reading.unit_id and page is not None}
        more, page = most - len(asked), reading.page
        while page in asked or more > 0:
            more -= page not in asked
            page += 1
        return page - reading.page

    def _not_here(self, bands: list[tuple[str, _Unit, range]]) -> list[Step]:
        steps: list[Step] = []
        for unit_id, unit, pages in bands:
            if not unit.listed:
                if (unit_id, None) not in steps:
                    steps.append((unit_id, None))
            elif unit.urls is not None:
                urls = {page: unit.urls[page - 1] for page in pages}
                missing = self.reader.cache.missing(unit.row["source_id"], unit.row["source_unit_key"],
                                                    list(urls.values()))
                steps.extend((unit_id, page) for page, url in urls.items() if url in missing)
        return steps

    async def _known(self, reading: _Reading, unit_id: str) -> _Unit | None:
        """The unit as far as it is known here; None when its source is not to be asked for it."""
        row = self.reader._unit(unit_id)
        try:
            count = await self.reader.downloaded_page_count(unit_id, reading.counts)
        except (OSError, ValueError, zipfile.BadZipFile):
            if unit_id == reading.unit_id:
                raise
            return None                  # its file is missing or damaged: no reason to stop at this unit
        if count is not None:
            return _Unit(row, count)
        if not self.reader.read_from_source(row):
            return None
        entries = self.reader.listed(unit_id)
        if entries is None:
            return _Unit(row, listed=False)
        if any(entry.url is None for entry in entries):
            return _Unit(row, text=True)
        return _Unit(row, len(entries), [entry.url for entry in entries])
