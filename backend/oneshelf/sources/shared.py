"""One answer for identical page requests of one source.

Most sources describe a work, list its units and often list a unit's pages on one and the same page, so opening
a work asked the site for it two or three times, and each copy waited out the source's whole spacing. Here a
request that is already on its way is joined, and an answer is used again for a short while.

- Only a page a recipe reads for a work or a unit, asked for with GET and answered 200. Never a search, a
  session check or a health probe, never an image or a file, never between sources, and nothing on disk.
- Identical means the same package, address, headers and account (sources/fetcher.py builds the key).
- A list never gets the same answer twice: a second check of a catalogue is a second look at the site (catalogue
  trust counts agreeing checks), and a page list is asked for again because its links stopped working.
- `fresh` always asks the site: a person's own refresh, and checks for something new.
- The first asker's failure is its own. Whoever joined it asks again, with its own priority.
"""
from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Hashable
from dataclasses import dataclass, field

from oneshelf.net.governor import Priority, TrafficGovernor
from oneshelf.plugins.runtime import FetchedResponse

KEEP_SECONDS = 60.0
MAX_ANSWERS = 32
MAX_ANSWER_BYTES = 4 * 1024**2
MAX_TOTAL_BYTES = 16 * 1024**2
SHARED_CAPABILITIES = frozenset({"work", "catalog", "reader", "downloads"})
ONCE_CAPABILITIES = frozenset({"catalog", "reader", "downloads"})

Key = tuple[Hashable, ...]              # the source's ID comes first


@dataclass(eq=False)
class _Answer:
    started: float
    task: asyncio.Task | None
    arrived: asyncio.Future             # the response, or None when there is nothing to share
    used_by: set[str] = field(default_factory=set)
    response: FetchedResponse | None = None
    kept_at: float = 0.0

    def serves(self, capability: str) -> bool:
        return capability not in ONCE_CAPABILITIES or capability not in self.used_by

    def use(self, capability: str) -> bool:
        """Whether this is the first time the capability reads this answer (it is then evidence about it)."""
        first = capability not in self.used_by
        self.used_by.add(capability)
        return first


class SharedAnswers:
    def __init__(self, governor: TrafficGovernor, *, clock: Callable[[], float] = time.monotonic) -> None:
        self.governor = governor
        self.clock = clock
        self._asking: dict[Key, _Answer] = {}
        self._kept: OrderedDict[Key, _Answer] = OrderedDict()
        self._bytes = 0
        self._timer: asyncio.TimerHandle | None = None

    async def get(self, key: Key, capability: str, priority: Priority,
                  ask: Callable[[], Awaitable[FetchedResponse]], *, fresh: bool = False) -> tuple[FetchedResponse, bool]:
        """The answer, and whether it is new to this capability."""
        while not fresh:
            kept = self._usable(key)
            if kept is not None and kept.serves(capability):
                return kept.response, kept.use(capability)
            asking = self._asking.get(key)
            if asking is None or not asking.serves(capability):
                break
            new = asking.use(capability)
            response = await self._join(asking, priority)
            if response is not None:
                return response, new
        return await self._ask(key, capability, ask), True

    def forget(self, source_id: str) -> None:
        """A page that could not be read is not used again: the next request asks the site."""
        for key in [key for key in self._kept if key[0] == source_id]:
            self._drop(key)

    def close(self) -> None:
        self._kept.clear()
        self._bytes = 0
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None

    # -- asking and joining -----------------------------------------------------------------------

    async def _ask(self, key: Key, capability: str, ask) -> FetchedResponse:
        # In the caller's own task: whoever raises that task's priority still raises this request.
        answer = _Answer(self.clock(), asyncio.current_task(), asyncio.get_running_loop().create_future(), {capability})
        self._asking[key] = answer
        shared = None
        try:
            response = await ask()
            if response.status == 200:
                shared = answer.response = response
                self._keep(key, answer)
            return response
        finally:
            if self._asking.get(key) is answer:
                del self._asking[key]
            answer.arrived.set_result(shared)

    async def _join(self, asking: _Answer, priority: Priority) -> FetchedResponse | None:
        task = asyncio.current_task()
        self.governor.join(task, asking.task, priority)
        try:
            return await asyncio.shield(asking.arrived)       # leaving must not end it for the others
        finally:
            self.governor.part(task)

    # -- keeping ----------------------------------------------------------------------------------

    def _usable(self, key: Key) -> _Answer | None:
        kept = self._kept.get(key)
        if kept is None:
            return None
        if self.clock() - kept.kept_at >= KEEP_SECONDS:
            self._drop(key)
            return None
        return kept

    def _keep(self, key: Key, answer: _Answer) -> None:
        size = len(answer.response.body)
        older = self._kept.get(key)
        if older is not None and older.started > answer.started:
            return                       # a slow answer never replaces one that was asked for later
        if older is not None:
            self._drop(key)
        if size > MAX_ANSWER_BYTES:
            return
        answer.kept_at = self.clock()
        self._kept[key] = answer
        self._bytes += size
        while len(self._kept) > MAX_ANSWERS or self._bytes > MAX_TOTAL_BYTES:
            self._drop(next(iter(self._kept)))
        self._sweep_later()

    def _drop(self, key: Key) -> None:
        self._bytes -= len(self._kept.pop(key).response.body)

    def _sweep_later(self) -> None:
        """Memory is given back when an answer expires, not when somebody happens to ask next."""
        if self._timer is None and self._kept:
            self._timer = asyncio.get_running_loop().call_later(KEEP_SECONDS, self._sweep)

    def _sweep(self) -> None:
        self._timer = None
        now = self.clock()
        for key in [key for key, answer in self._kept.items() if now - answer.kept_at >= KEEP_SECONDS]:
            self._drop(key)
        self._sweep_later()
