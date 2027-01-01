"""Background download runner: keeps the queue moving while the application is running."""
from __future__ import annotations

import asyncio
import logging

from oneshelf.downloads.engine import RunReport

logger = logging.getLogger(__name__)


class DownloadRunner:
    def __init__(self, engine, *, idle_seconds: float = 0.5) -> None:
        self.engine = engine
        self.idle_seconds = idle_seconds
        self._task: asyncio.Task | None = None

    async def start(self) -> None:
        await self.engine.recover()
        self._task = asyncio.create_task(self._loop())

    async def _loop(self) -> None:
        """Fill whatever places are free, twice a second. A long download holds its own place only: waiting for
        a whole round to finish left every other download, of any source, queued behind the slowest one."""
        running: set[asyncio.Task] = set()

        def finished(task: asyncio.Task) -> None:
            running.discard(task)
            if not task.cancelled() and task.exception() is not None:
                logger.error("download pass failed", exc_info=task.exception())

        try:
            while True:
                try:
                    if self.engine.free_slots:
                        for task in self.engine.start_jobs(self.engine.free_slots, RunReport()):
                            running.add(task)
                            task.add_done_callback(finished)
                except Exception:  # a failing pass must never stop the queue
                    logger.exception("download pass failed")
                await asyncio.sleep(self.idle_seconds)
        finally:
            for task in list(running):
                task.cancel()
            await asyncio.gather(*running, return_exceptions=True)

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
