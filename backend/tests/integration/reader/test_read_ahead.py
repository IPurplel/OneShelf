"""Master §26.18, INV-07, INV-24: the server reads ahead of the reader, within bounds and behind every visible page."""
import asyncio

import pytest

from oneshelf.profiles.settings import ProfileSettings
from oneshelf.net.governor import Priority
from oneshelf.plugins.runtime import CapabilityError
from oneshelf.reader import service as reader_module
from oneshelf.reader.service import ReaderService
from tests.fixtures.library import library  # noqa: F401
from tests.integration.downloads.conftest import TS, run
from tests.integration.reader.test_reading import image_requests, reading  # noqa: F401

from ...fixtures.people import FIRST


def lists(env, unit_key):
    return [r for r in env.server.scenario.request_log if r.endswith(f"/api/units/{unit_key}/pages")]


def with_reader(reading, body, **cache):
    async def scenario():
        async with reading(**cache) as (env, reader, kept):
            await env.add_work("irregular", "The Irregular Chronicle")
            try:
                return await body(env, reader, kept)
            finally:
                await reader.aclose()
    return run(scenario())


def test_it_goes_on_into_the_next_unit_in_source_order_and_stops_at_the_limit(reading):
    async def body(env, reader, cache):
        reader.read_ahead.follow(env.unit_id("irr-2"), page=2, limit=4, profile_id=FIRST)
        await reader.read_ahead.settled()
        # irr-2 has three pages, and the special follows it in the source's own order (never "chapter + 1").
        return {key: len(image_requests(env, key)) for key in ("irr-1", "irr-2", "irr-special", "irr-3-5")}, env.assets()

    asked, assets = with_reader(reading, body)
    assert asked == {"irr-1": 0, "irr-2": 2, "irr-special": 2, "irr-3-5": 0}
    assert assets == []                                      # INV-07: reading ahead is not downloading


def test_the_reader_setting_is_the_most_it_will_ever_fetch(reading):
    async def body(env, reader, cache):
        ProfileSettings(env.db, profile_id=FIRST).set("reader.preload_next", 1)
        reader.read_ahead.follow(env.unit_id("irr-1"), page=1, limit=50, profile_id=FIRST)
        await reader.read_ahead.settled()
        return cache.count()

    assert with_reader(reading, body) == 1


def test_without_a_page_it_starts_where_reading_would_resume(reading):
    async def body(env, reader, cache):
        unit = env.unit_id("irr-1")
        reader.set_progress(unit, locator={"page": 3}, fraction=0.9, profile_id=FIRST)
        reader.read_ahead.follow(unit, limit=1, profile_id=FIRST)
        await reader.read_ahead.settled()
        return image_requests(env, "irr-1")

    asked = with_reader(reading, body)
    assert len(asked) == 1 and asked[0].endswith("/3.png")


def test_pages_already_here_are_not_asked_for_again(reading):
    async def body(env, reader, cache):
        unit = env.unit_id("irr-1")
        for _ in range(2):
            reader.read_ahead.follow(unit, page=1, limit=3, next_pages=0, profile_id=FIRST)
            await reader.read_ahead.settled()
        page = await reader.page(unit, 2)
        return len(image_requests(env, "irr-1")), len(lists(env, "irr-1")), page.origin

    assert with_reader(reading, body) == (3, 1, "cache")


def test_a_page_that_cannot_be_kept_is_not_fetched_in_a_circle(reading):
    async def body(env, reader, cache):
        reader.read_ahead.follow(env.unit_id("irr-1"), page=1, limit=3, next_pages=0, profile_id=FIRST)
        await asyncio.wait_for(reader.read_ahead.settled(), 10)
        return len(image_requests(env, "irr-1"))

    assert with_reader(reading, body, cap_bytes=1) == 3


def test_everything_it_asks_for_waits_behind_a_visible_page(reading, monkeypatch):
    async def body(env, reader, cache):
        asked = []
        run_, fetch = env.service.run, env.service.fetch_resource

        async def run_seen(*args, priority, **kwargs):
            asked.append(priority)
            return await run_(*args, priority=priority, **kwargs)

        async def fetch_seen(*args, priority, **kwargs):
            asked.append(priority)
            return await fetch(*args, priority=priority, **kwargs)

        monkeypatch.setattr(env.service, "run", run_seen)
        monkeypatch.setattr(env.service, "fetch_resource", fetch_seen)
        reader.read_ahead.follow(env.unit_id("irr-1"), page=1, limit=2, profile_id=FIRST)
        await reader.read_ahead.settled()
        return asked

    # This unit's list and page, and the next one's.
    assert with_reader(reading, body) == [Priority.READ_AHEAD] * 4


def test_opening_the_unit_overtakes_the_list_that_is_being_read_ahead(reading):
    async def body(env, reader, cache):
        order, held, release = [], asyncio.Event(), asyncio.Event()
        env.governor.configure_source(TS, concurrency=1, requests_per_minute=None)

        async def holder():
            async with env.governor.acquire(TS, Priority.MANUAL):
                held.set()
                await release.wait()

        async def someone_else():
            async with env.governor.acquire(TS, Priority.MANUAL):
                order.append("download")

        holding = asyncio.create_task(holder())
        await held.wait()
        unit = env.unit_id("irr-1")
        reader.read_ahead.follow(unit, page=1, limit=1, profile_id=FIRST)
        while env.governor.snapshot()["waiting"] < 1:
            await asyncio.sleep(0)
        other = asyncio.create_task(someone_else())

        async def opened():
            await reader.pages(unit)
            order.append("opened")
        opening = asyncio.create_task(opened())
        while env.governor.snapshot()["waiting"] < 2:
            await asyncio.sleep(0)
        await asyncio.sleep(0)
        release.set()
        await asyncio.gather(holding, other, opening)
        return order, len(lists(env, "irr-1"))

    order, asked = with_reader(reading, body)
    assert asked == 1 and order[0] == "opened"


def test_leaving_the_work_stops_it(reading, monkeypatch):
    async def body(env, reader, cache):
        started = asyncio.Event()

        async def never(*args, **kwargs):
            started.set()
            await asyncio.Event().wait()

        monkeypatch.setattr(env.service, "fetch_resource", never)
        unit = env.unit_id("irr-1")
        reader.read_ahead.follow(unit, page=1, profile_id=FIRST)
        await asyncio.wait_for(started.wait(), 5)
        await reader.leaving_work(reader.context(unit)["work_id"], profile_id=FIRST)
        await asyncio.sleep(0.3)
        return len(reader._page_fetches), cache.count()

    assert with_reader(reading, body) == (0, 0)


def test_a_source_that_fails_is_left_alone(reading, monkeypatch):
    async def body(env, reader, cache):
        calls = []

        async def failing(*args, **kwargs):
            calls.append(1)
            raise CapabilityError("server_error", "down")

        monkeypatch.setattr(env.service, "fetch_resource", failing)
        reader.read_ahead.follow(env.unit_id("irr-1"), page=1, profile_id=FIRST)
        await reader.read_ahead.settled()
        return len(calls)

    assert with_reader(reading, body) == 1


def test_a_page_the_source_is_already_sending_is_kept_though_nobody_waits(reading, monkeypatch):
    async def body(env, reader, cache):
        unit = env.unit_id("irr-1")
        await reader.pages(unit)
        sending, finish = asyncio.Event(), asyncio.Event()
        fetch = env.service.fetch_resource

        async def slow(source_id, url, *, capability, priority):
            async with env.governor.acquire(source_id, priority, kind="http"):
                sending.set()
                await finish.wait()
            return await fetch(source_id, url, capability=capability, priority=priority)

        monkeypatch.setattr(env.service, "fetch_resource", slow)
        preload = asyncio.create_task(reader.page(unit, 1, prefetch=True))
        await sending.wait()
        preload.cancel()
        await asyncio.sleep(0.3)                             # past the hand-over window
        finish.set()
        while reader._page_fetches:
            await asyncio.sleep(0.01)
        return cache.count()

    assert with_reader(reading, body) == 1


def reopened(env, cache):
    return ReaderService(env.db, env.service, cache, None)


def test_a_restart_does_not_ask_for_the_page_list_again(reading):
    async def body(env, reader, cache):
        unit = env.unit_id("irr-1")
        await reader.pages(unit)
        again = reopened(env, cache)
        return len(await again.pages(unit)), len(lists(env, "irr-1"))

    assert with_reader(reading, body) == (3, 1)


@pytest.mark.parametrize("pages_here, asked", [(3, 1), (2, 2)])
def test_an_old_page_list_opens_at_once_and_is_asked_for_anew_unless_every_page_is_here(reading, monkeypatch, pages_here, asked):
    async def body(env, reader, cache):
        unit = env.unit_id("irr-1")
        for index in range(1, pages_here + 1):
            await reader.page(unit, index)
        monkeypatch.setattr(reader_module, "DESCRIPTOR_TTL_SECONDS", 0)
        again = reopened(env, cache)
        opened = len(await again.pages(unit))
        await asyncio.gather(*again._background)
        return opened, len(lists(env, "irr-1"))

    assert with_reader(reading, body) == (3, asked)
