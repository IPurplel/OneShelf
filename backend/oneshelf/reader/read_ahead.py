"""Reading ahead on the server (Master §26.18): the next pages are here before they are asked for.

A source allows a request every few seconds, so a page is only quick when it was fetched during the time spent
on the pages before it. The server does that itself, instead of the browser asking page by page: it goes on
while the browser decodes, works the same in every reading mode, and carries on into the next unit in Source
Track order, so the last pages of a chapter are not spent waiting for the first of the next.

Bounded and polite: never more than the pages the reader setting asks for, one at a time, in the background
priority every visible page overtakes, into the temporary Reader Cache only (INV-07), and it stops at the first
sign that the source would rather not.
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field

from oneshelf.net.governor import Priority
from oneshelf.settings.defaults import DEFAULTS

logger = logging.getLogger(__name__)

# One person reads one work at a time; a household reads a few.
MAX_WORKS = 8


@dataclass
class _Reading:
    unit_id: str
    page: int
    limit: int
    # Pages asked for once from this unit on: a page that cannot be had, or kept, is not asked for in a circle.
    tried: set[tuple[str, int]] = field(default_factory=set)
    task: asyncio.Task | None = None


class ReadAhead:
    def __init__(self, reader) -> None:
        self.reader = reader
        self._works: dict[str, _Reading] = {}

    def follow(self, unit_id: str, *, page: int | None = None, limit: int | None = None) -> None:
        """Keep the `limit` pages from `page` on ready. Without a page: from where reading would resume."""
        unit = self.reader._unit(unit_id)
        if page is None:
            locator = self.reader.progress(unit_id).locator
            stored = locator.get("page") if isinstance(locator, dict) else None
            page = stored if isinstance(stored, int) and stored > 0 else 1
        configured = int(self.reader.settings.get("global", None, "reader.preload_next", DEFAULTS.reader.preload_next))
        limit = configured if limit is None else min(limit, configured)
        reading = self._works.get(unit["work_id"])
        if reading is None or reading.task is None or reading.task.done():
            tried = reading.tried if reading is not None and reading.unit_id == unit_id else set()
            reading = _Reading(unit_id, page, limit, tried)
            self._works.pop(unit["work_id"], None)
            self._works[unit["work_id"]] = reading
            while len(self._works) > MAX_WORKS:
                self.leave(next(iter(self._works)))
            reading.task = asyncio.create_task(self._run(reading))
            return
        if reading.unit_id != unit_id:
            reading.tried = set()
        reading.unit_id, reading.page, reading.limit = unit_id, page, limit

    def leave(self, work_id: str) -> None:
        reading = self._works.pop(work_id, None)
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

    async def _run(self, reading: _Reading) -> None:
        try:
            while True:
                # The reader moves on meanwhile, so what comes next is worked out again after every page.
                target = (reading.unit_id, reading.page, reading.limit)
                step = await self._next(reading)
                if step is not None:
                    reading.tried.add(step)
                    await self.reader.page(*step, prefetch=True)
                elif target == (reading.unit_id, reading.page, reading.limit):
                    return
        except Exception as exc:
            # The page itself says what is wrong when the reader gets to it; here it only means: not now.
            logger.debug("reading ahead stopped: %s", type(exc).__name__)

    async def _next(self, reading: _Reading) -> tuple[str, int] | None:
        """The first page of the band that is neither here nor tried, going on into the units that follow."""
        unit_id, page, left = reading.unit_id, reading.page, reading.limit
        while unit_id is not None and left > 0:
            unit = self.reader._unit(unit_id)
            count = await self.reader.downloaded_page_count(unit_id)
            if count is None:
                if not self.reader.read_from_source(unit):
                    return None
                descriptors = await self.reader._online_descriptors(unit_id, priority=Priority.READ_AHEAD)
                if any(d.url is None for d in descriptors):
                    # A text unit is whole once it is listed; only the one after it is worth having ready.
                    if unit_id != reading.unit_id:
                        return None
                    count, left = 0, 1
                else:
                    count = len(descriptors)
                    wanted = descriptors[page - 1:page - 1 + left]
                    missing = await asyncio.to_thread(self.reader.cache.missing, unit["source_id"],
                                                      unit["source_unit_key"], [d.url for d in wanted])
                    for index, descriptor in enumerate(wanted, start=page):
                        if descriptor.url in missing and (unit_id, index) not in reading.tried:
                            return unit_id, index
            left -= max(0, count - page + 1)
            unit_id, page = self.reader.next_unit(unit), 1
        return None
