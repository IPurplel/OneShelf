"""Follow scheduler: checks due follows about every 12 hours with jitter, grouped by source (§20).

A source is asked once for a track, however many people follow it. Then each of them is compared with what came
back: their own releases, their own notice, and a download only for who asked for one (ADR 0006).
"""
from __future__ import annotations

import asyncio
import logging

from oneshelf.catalog.trust import CatalogTrust
from oneshelf.net.governor import Priority
from oneshelf.plugins.runtime import AuthRequired, CapabilityError, RateLimited

logger = logging.getLogger(__name__)


class FollowRunner:
    def __init__(self, conn, follows, sources, plugins, catalog: CatalogTrust, notifications=None, *,
                 interval_seconds: float = 300, downloads=None) -> None:
        self.conn = conn
        self.follows = follows
        self.sources = sources
        self.plugins = plugins
        self.catalog = catalog
        self.notifications = notifications
        self.downloads = downloads
        self.interval_seconds = interval_seconds
        self._task: asyncio.Task | None = None

    async def check_work(self, work_id: str, *, profile_id: str, language: str | None = None) -> dict:
        """One person's Follow, checked now. Whoever else follows the same track is served by the same answer."""
        row = self.follows.row(work_id, language, profile_id=profile_id)
        if row is None:
            raise ValueError("this work is not followed")
        results = await self._check_track(row["track_id"])
        if row["id"] not in results:
            raise ValueError("this work is no longer followed")
        return results[row["id"]]

    async def _check_track(self, track_id: str) -> dict[str, dict]:
        """Refresh the catalog, then compare it with the baseline of each Follow on it (never numbers). By follow id."""
        track = self.conn.execute(
            "SELECT t.source_id, t.language, l.source_listing_key FROM source_tracks t"
            " LEFT JOIN source_listings l ON l.id = t.listing_id WHERE t.id = ?", (track_id,)).fetchone()
        source_id = track["source_id"]
        if track["source_listing_key"] is None:
            return self._failed(track_id, source_id, "no_listing", {"state": "degraded"})
        try:
            package = self.plugins.load_active(source_id)
            result = await self.sources.run(source_id, "catalog",
                                            {"listing_key": track["source_listing_key"],
                                             "language": track["language"]}, priority=Priority.FOLLOW)
        except AuthRequired:
            if self.notifications:
                self.notifications.reconnect_required(source_id)
            return self._failed(track_id, source_id, "auth_failure", {"state": "reconnect_required"})
        except RateLimited as exc:
            return self._failed(track_id, source_id, "rate_limit",
                                {"state": "rate_limited", "retry_after": exc.retry_after})
        except CapabilityError as exc:
            return self._failed(track_id, source_id, exc.category, {"state": "degraded", "category": exc.category})
        except Exception as exc:
            category = getattr(exc, "category", "transport")
            return self._failed(track_id, source_id, category, {"state": "degraded", "category": category})
        outcome = self.catalog.refresh(track_id, result, plugin_version=package.version)
        # Who follows it is read now, not before the wait: someone may have stopped meanwhile.
        return {row["id"]: self._tell(row, outcome.state) for row in self.follows.on_track(track_id)}

    def _tell(self, row, catalog_state: str) -> dict:
        """What the refreshed catalog means for one person: their releases, their notice, their download."""
        work_id, profile_id = row["work_id"], row["profile_id"]
        title = self.conn.execute("SELECT display_title FROM works WHERE id = ?", (work_id,)).fetchone()[0]
        if catalog_state == "suspicious" and self.notifications:
            # It names the Work, so it goes to who follows it and not to the whole household.
            self.notifications.catalog_suspicious(row["preferred_source_id"], title, profile_id=profile_id)
        check = self.follows.check(work_id, profile_id=profile_id, language=row["language"])
        if check.new_units:
            if self.notifications:
                self.notifications.new_releases(work_id, title, check.new_units, profile_id=profile_id)
            if row["auto_download"]:
                self._download_new(title, check.new_units, profile_id)
        return {"work_id": work_id, "state": check.state, "new_units": check.new_units,
                "catalog_state": catalog_state}

    def _download_new(self, title: str, new_units: list[dict], profile_id: str) -> None:
        """Queue exactly the releases this check reported, in catalogue order, labelled with the Work (ADR 0005).
        A download that cannot be queued (no storage location yet, a source that is read-only) leaves the
        release reported as usual; it is recorded, never raised into the check. The engine skips what is stored or
        queued already, so a second person's download of the same release costs the source nothing."""
        unit_ids = [unit["reading_unit_id"] for unit in new_units if unit.get("reading_unit_id")]
        if not unit_ids or self.downloads is None:
            return
        try:
            self.downloads.enqueue(unit_ids, label=title, profile_id=profile_id)
        except Exception as exc:
            logger.warning("follow auto-download could not be queued: %s", type(exc).__name__)

    def _failed(self, track_id: str, source_id: str, category: str, answer: dict) -> dict[str, dict]:
        """A check that did not work is worth keeping: Follow's own record, and a local diagnostic (§20, §43).

        The reason is a category, never anything the source sent back. The log says which source, not which work:
        whoever manages OneShelf reads it, and only some at home follow that work.
        """
        rows = self.follows.on_track(track_id)
        for row in rows:
            self.follows.record_attempt(row["id"], successful=False, category=category)
        if rows:
            logger.warning("follow check via %s failed: %s", source_id, category)
        return {row["id"]: {"work_id": row["work_id"], **answer, "new_units": []} for row in rows}

    async def check_all(self, *, concurrency: int = 5) -> list[dict]:
        """The scheduler's pass: every track a check is due for, whoever follows it."""
        checked = await self._check_tracks(self.follows.due_tracks(), concurrency)
        return [result for results in checked for result in results.values()]

    async def check_mine(self, *, profile_id: str, concurrency: int = 5) -> list[dict]:
        """Everything one person follows, now. The answer holds only theirs."""
        checked = await self._check_tracks(self.follows.tracks_of(profile_id=profile_id), concurrency)
        mine = {r[0] for r in self.conn.execute("SELECT id FROM follows WHERE profile_id = ?", (profile_id,))}
        return [result for results in checked for follow_id, result in results.items() if follow_id in mine]

    async def _check_tracks(self, track_ids: list[str], concurrency: int) -> list[dict[str, dict]]:
        semaphore = asyncio.Semaphore(concurrency)

        async def _bounded(track_id: str) -> dict[str, dict]:
            async with semaphore:
                return await self._check_track(track_id)

        return list(await asyncio.gather(*(_bounded(track_id) for track_id in track_ids)))

    async def start(self) -> None:
        self._task = asyncio.create_task(self._loop())

    async def _loop(self) -> None:
        while True:
            try:
                await self.check_all()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("follow check pass failed")
            await asyncio.sleep(self.interval_seconds)

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
