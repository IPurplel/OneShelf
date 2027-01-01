"""Master §26.18: what the server reads ahead first, how much at once, and what gives way when the reader moves on."""
import asyncio
import zipfile

import pytest
from multidict import CIMultiDict

from oneshelf.net.governor import Priority
from oneshelf.net.http import HttpResponse
from oneshelf.plugins.results import Evidence, ListResult, ResourceDescriptor
from oneshelf.plugins.runtime import CapabilityError, TrafficDeferred
from oneshelf.reader import service as reader_module
from tests.fixtures.builders import png_bytes
from tests.integration.downloads.conftest import TS, run
from tests.integration.reader.test_read_ahead import with_reader
from tests.integration.reader.test_reading import reading  # noqa: F401

from ...fixtures.people import FIRST

PAGE = png_bytes()
# In the source's own order: prologue, 1, 2, special, 3.5, 3.


class Source:
    """A source whose units all have `pages` pages, answering when `gate` is open. Every request goes through the
    governor, and is written down when it is asked for and when it starts."""

    def __init__(self, env, monkeypatch, *, pages=12, places=1):
        self.env, self.pages, self.places = env, pages, places
        self.asked, self.sent, self.failing = [], [], {}
        self.gate, self.now, self.open, self.most = asyncio.Event(), 0, 0, 0
        self.gate.set()
        env.governor.configure_source(TS, concurrency=places, requests_per_minute=None)
        monkeypatch.setattr(env.service, "run", self._list)
        monkeypatch.setattr(env.service, "fetch_resource", self._page)
        monkeypatch.setattr(env.service, "resource_places", lambda source: places)

    async def _answer(self, step, priority):
        self.asked.append(step)
        if step in self.failing:
            raise self.failing[step]
        self.open += 1
        self.most = max(self.most, self.open)              # asked for and not answered yet
        try:
            async with self.env.governor.acquire(TS, priority):
                self.sent.append(step)
                self.now += 1
                try:
                    await self.gate.wait()
                finally:
                    self.now -= 1
        finally:
            self.open -= 1

    async def _list(self, source_id, capability, inputs, *, priority, **_):
        unit = inputs["unit_key"]
        await self._answer((unit, "list"), priority)
        return ListResult("reader", [ResourceDescriptor(f"https://test.invalid/{unit}/{i}", i)
                                     for i in range(1, self.pages + 1)], True, Evidence())

    async def _page(self, source_id, url, *, capability, priority):
        unit, page = url.rsplit("/", 2)[-2:]
        await self._answer((unit, int(page)), priority)
        return HttpResponse(url, 200, CIMultiDict(), PAGE)

    async def until(self, condition):
        async with asyncio.timeout(5):
            while not condition(self):
                await asyncio.sleep(0.001)


def steps(unit, *pages):
    return [(unit, page) for page in pages]


@pytest.mark.parametrize("next_pages, expected", [
    # The next page, then the next unit's list and first page, a little more of both, then on through this unit.
    (2, steps("irr-1", "list", 2) + steps("irr-2", "list", 1) + steps("irr-1", 3, 4) + steps("irr-2", 2)
     + steps("irr-1", *range(5, 13)) + steps("irr-2", 3, 4)),
    (1, steps("irr-1", "list", 2) + steps("irr-2", "list", 1) + steps("irr-1", *range(3, 13)) + steps("irr-2", 2, 3, 4)),
    # None of the next unit early: this unit to its end, and only then what follows it.
    (0, steps("irr-1", "list", *range(2, 13)) + steps("irr-2", "list", 1, 2, 3, 4)),
])
def test_the_next_unit_is_ready_early_and_the_bound_stays_the_same(reading, monkeypatch, next_pages, expected):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        reader.read_ahead.follow(env.unit_id("irr-1"), page=2, next_pages=next_pages, profile_id=FIRST)
        await reader.read_ahead.settled()
        return source.asked, env.assets()

    asked, assets = with_reader(reading, body)
    assert asked == expected and len([page for _, page in asked if page != "list"]) == 15 and assets == []


def test_turning_pages_does_not_keep_the_next_unit_waiting(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        source.gate.clear()
        unit = env.unit_id("irr-1")
        page = 2
        reader.read_ahead.follow(unit, page=page, profile_id=FIRST)
        # The reader turns a page for every answer, so there is always more of this unit to want.
        for answered in range(1, 6):
            await source.until(lambda s: len(s.sent) >= answered)
            page += 1
            reader.read_ahead.follow(unit, page=page, profile_id=FIRST)
            source.gate.set()
            await asyncio.sleep(0)
            await source.until(lambda s: len(s.sent) > answered)
        await reader.read_ahead.settled()
        return source.sent

    sent = with_reader(reading, body)
    assert ("irr-2", 1) in sent[:5]


def test_the_next_unit_is_made_ready_where_it_will_open(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        reader.set_progress(env.unit_id("irr-2"), locator={"page": 7}, fraction=0.5, profile_id=FIRST)
        reader.read_ahead.follow(env.unit_id("irr-1"), page=2, limit=5, profile_id=FIRST)
        await reader.read_ahead.settled()
        return source.asked

    assert with_reader(reading, body) == (steps("irr-1", "list", 2) + steps("irr-2", "list", 7)
                                          + steps("irr-1", 3, 4) + steps("irr-2", 8))


def test_someone_going_backwards_gets_the_unit_before(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        reader.read_ahead.follow(env.unit_id("irr-2"), page=2, limit=1, profile_id=FIRST)
        await reader.read_ahead.settled()
        source.asked.clear()
        reader.read_ahead.follow(env.unit_id("irr-1"), page=2, limit=6, profile_id=FIRST)
        await reader.read_ahead.settled()
        return source.asked

    assert with_reader(reading, body) == (steps("irr-1", "list", 2) + steps("irr-prologue", "list", 1)
                                          + steps("irr-2", 1) + steps("irr-1", 3, 4) + steps("irr-prologue", 2))


@pytest.mark.parametrize("places, used", [(1, 1), (2, 1), (3, 2)])
def test_it_leaves_one_of_the_places_a_source_declares_free(reading, monkeypatch, places, used):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch, places=places)
        source.gate.clear()
        unit = env.unit_id("irr-1")
        reader.read_ahead.follow(unit, page=2, profile_id=FIRST)
        await source.until(lambda s: s.sent)
        await asyncio.sleep(0.02)
        before = len(source.asked)                         # nothing has been answered: one at a time
        source.gate.set()
        await reader.read_ahead.settled()
        return before, source.most, len(source.asked), len(set(source.asked))

    before, most, asked, different = with_reader(reading, body)
    assert before == 1 and most == used and asked == different


def test_going_to_another_unit_takes_what_was_queued_out_of_its_way(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        held, release = asyncio.Event(), asyncio.Event()

        async def holder():
            async with env.governor.acquire(TS, Priority.MANUAL):
                held.set()
                await release.wait()

        await reader.pages(env.unit_id("irr-1"))
        source.sent.clear()
        holding = asyncio.create_task(holder())
        await held.wait()
        reader.read_ahead.follow(env.unit_id("irr-1"), page=2, profile_id=FIRST)
        await source.until(lambda s: env.governor.snapshot()["waiting"] == 1)      # page 2 of the old unit, queued
        reader.read_ahead.follow(env.unit_id("irr-3-5"), page=2, limit=1, profile_id=FIRST)
        await source.until(lambda s: ("irr-3-5", "list") in s.asked)
        waiting = env.governor.snapshot()["waiting"]
        release.set()
        await holding
        await reader.read_ahead.settled()
        return waiting, source.sent

    waiting, sent = with_reader(reading, body)
    assert waiting == 1 and sent == steps("irr-3-5", "list", 2)      # the old page never reached the source


def test_what_the_source_is_already_sending_is_kept_when_the_reader_moves_on(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        old = env.unit_id("irr-1")
        await reader.pages(old)
        source.gate.clear()
        reader.read_ahead.follow(old, page=2, profile_id=FIRST)
        await source.until(lambda s: ("irr-1", 2) in s.sent)
        reader.read_ahead.follow(env.unit_id("irr-3-5"), page=2, limit=1, profile_id=FIRST)
        await asyncio.sleep(0.3)                             # past the hand-over window
        source.gate.set()
        await reader.read_ahead.settled()
        return (await reader.page(old, 2)).origin, source.asked.count(("irr-1", 2))

    assert with_reader(reading, body) == ("cache", 1)


def test_a_visible_page_overtakes_every_place_and_joins_what_is_on_its_way(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch, places=3)
        unit = env.unit_id("irr-1")
        await reader.page(unit, 1, prefetch=True)
        reader.read_ahead.follow(unit, page=2, limit=1, profile_id=FIRST)
        await reader.read_ahead.settled()                    # a page has come: more than one place is used from here
        source.gate.clear()
        reader.read_ahead.follow(unit, page=3, profile_id=FIRST)
        await source.until(lambda s: s.now == 2)
        first, second = source.sent[-2:]
        preload = asyncio.create_task(reader.page(unit, 10, prefetch=True))        # the browser's take the last place
        await source.until(lambda s: s.now == 3)
        queued = asyncio.create_task(reader.page(unit, 12, prefetch=True))         # a preload of the browser's
        await source.until(lambda s: env.governor.snapshot()["waiting"] == 1)
        visible = asyncio.create_task(reader.page(unit, 11))
        joined = asyncio.create_task(reader.page(unit, first[1])) if first[1] != "list" else None
        await source.until(lambda s: env.governor.snapshot()["waiting"] == 2)
        source.gate.set()
        await asyncio.gather(*(task for task in (visible, preload, queued, joined) if task is not None))
        await reader.read_ahead.settled()
        started = [step for step in source.sent if step not in (first, second)]
        return started.index(("irr-1", 11)) < started.index(("irr-1", 12)), len(source.asked) == len(set(source.asked))

    assert with_reader(reading, body) == (True, True)


def test_another_units_trouble_does_not_stop_this_one_and_is_asked_about_once(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        source.failing[("irr-2", "list")] = CapabilityError("not_found", "gone")
        for page in (2, 3, 4):
            reader.read_ahead.follow(env.unit_id("irr-1"), page=page, profile_id=FIRST)
            await reader.read_ahead.settled()
        return source.asked

    assert with_reader(reading, body) == steps("irr-1", "list", 2) + [("irr-2", "list")] + steps("irr-1", *range(3, 13))


def test_a_source_that_fails_at_the_next_unit_is_left_alone(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        source.failing[("irr-2", "list")] = CapabilityError("server_error", "down")
        reader.read_ahead.follow(env.unit_id("irr-1"), page=2, profile_id=FIRST)
        await reader.read_ahead.settled()
        return source.asked

    assert with_reader(reading, body) == steps("irr-1", "list", 2) + [("irr-2", "list")]


def test_what_core_held_back_is_asked_for_when_the_pressure_is_over(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        unit = env.unit_id("irr-1")
        source.failing[("irr-1", 2)] = TrafficDeferred(5)
        reader.read_ahead.follow(unit, page=2, limit=1, profile_id=FIRST)
        await reader.read_ahead.settled()
        source.failing.clear()
        reader.read_ahead.follow(unit, page=2, limit=1, profile_id=FIRST)
        await reader.read_ahead.settled()
        return source.sent

    assert with_reader(reading, body) == steps("irr-1", "list", 2)


def test_leaving_stops_every_place(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch, places=3)
        unit = env.unit_id("irr-1")
        reader.read_ahead.follow(unit, page=2, limit=1, profile_id=FIRST)
        await reader.read_ahead.settled()
        source.gate.clear()
        reader.read_ahead.follow(unit, page=3, profile_id=FIRST)
        await source.until(lambda s: s.now == 2)
        asked = len(source.asked)
        await reader.leaving_work(reader.context(unit)["work_id"], profile_id=FIRST)
        source.gate.set()
        await asyncio.sleep(0.3)
        return len(source.asked) - asked, len(reader._page_fetches), env.governor.snapshot()["waiting"]

    assert with_reader(reading, body) == (0, 0, 0)


@pytest.mark.parametrize("whose", ["irr-1", "irr-2"])         # the unit being read, and the one after it
def test_a_list_older_than_its_lifetime_is_renewed_before_its_links_are_used_ahead(reading, monkeypatch, whose):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        unit = env.unit_id("irr-1")
        reader.read_ahead.follow(unit, page=2, limit=3, profile_id=FIRST)
        await reader.read_ahead.settled()
        monkeypatch.setattr(reader_module, "REVALIDATE_AFTER_SECONDS", 0)
        old = env.unit_id(whose)
        since, entries = reader._descriptors[old]
        reader._descriptors[old] = (since - reader_module.DESCRIPTOR_TTL_SECONDS, entries)       # half an hour later
        monkeypatch.setattr(cache, "descriptors_age", lambda source_id, unit_key: (
            reader_module.DESCRIPTOR_TTL_SECONDS if unit_key == whose else 0.0))
        source.sent.clear()
        source.gate.clear()
        reader.read_ahead.follow(unit, page=2, limit=12, profile_id=FIRST)
        await source.until(lambda s: (whose, "list") in s.sent)
        shown = await asyncio.wait_for(reader.page(old, 1 if whose == "irr-2" else 2), 1)    # not behind the renewal
        source.gate.set()
        await reader.read_ahead.settled()
        started = [page for unit_key, page in source.sent if unit_key == whose]
        return shown.origin, started[0], started.count("list"), len(started) > 1, reader.listed(old) is not entries

    assert with_reader(reading, body) == ("cache", "list", 1, True, True)


@pytest.mark.parametrize("what", ["list", "page"])
@pytest.mark.parametrize("first", ["read ahead", "visitor"])
def test_a_unit_that_was_left_again_does_not_go_before_the_one_that_was_opened(reading, monkeypatch, what, first):
    """1 -> 2 -> 3, quickly: unit 2 is still wanted ahead of unit 1, and that is all it is wanted for."""
    async def body(env, reader, cache):
        source = Source(env, monkeypatch)
        held, release = asyncio.Event(), asyncio.Event()

        async def holder():
            async with env.governor.acquire(TS, Priority.MANUAL):
                held.set()
                await release.wait()

        two, three = env.unit_id("irr-2"), env.unit_id("irr-3-5")
        if what == "page":
            await reader.pages(two)
            await reader.pages(three)
            source.sent.clear()

        def ask(unit, ahead=False):
            if what == "list":
                return reader.list_ahead(unit) if ahead else reader.pages(unit)
            return reader.page(unit, 1, prefetch=ahead)

        holding = asyncio.create_task(holder())
        await held.wait()
        asked = {}
        for who in (("read ahead", "visitor") if first == "read ahead" else ("visitor", "read ahead")):
            asked[who] = asyncio.create_task(ask(two, ahead=who == "read ahead"))
            await source.until(lambda s: env.governor.snapshot()["waiting"] == 1)
            await asyncio.sleep(0.02)
        asked["visitor"].cancel()
        await asyncio.wait({asked["visitor"]})
        opened = asyncio.create_task(ask(three))
        await source.until(lambda s: env.governor.snapshot()["waiting"] == 2)
        release.set()
        await asyncio.gather(holding, opened, asked["read ahead"])
        return source.sent

    step = "list" if what == "list" else 1
    assert with_reader(reading, body) == [("irr-3-5", step), ("irr-2", step)]


@pytest.mark.parametrize("problem", [FileNotFoundError("gone"), OSError("the NAS is away"), zipfile.BadZipFile("damaged")])
def test_a_neighbour_whose_file_cannot_be_opened_does_not_stop_this_unit(reading, monkeypatch, problem):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch, pages=4)
        neighbour, count = env.unit_id("irr-2"), reader.downloaded_page_count

        async def counted(unit_id, known):
            if unit_id == neighbour:
                raise problem
            return await count(unit_id, known)

        monkeypatch.setattr(reader, "downloaded_page_count", counted)
        reader.read_ahead.follow(env.unit_id("irr-1"), page=1, profile_id=FIRST)
        await reader.read_ahead.settled()
        return source.sent

    assert with_reader(reading, body) == steps("irr-1", "list", 1, 2, 3, 4)


def test_a_list_on_its_way_is_kept_when_a_page_fails(reading, monkeypatch):
    async def body(env, reader, cache):
        source = Source(env, monkeypatch, places=3)
        unit, following = env.unit_id("irr-1"), env.unit_id("irr-2")
        await reader.page(unit, 1, prefetch=True)
        reader.read_ahead.follow(unit, page=2, limit=1, next_pages=0, profile_id=FIRST)
        await reader.read_ahead.settled()
        source.gate.clear()
        source.failing[("irr-1", 3)] = CapabilityError("not_found", "page 3 is gone")
        listing, failing = asyncio.Event(), source.failing.pop(("irr-1", 3))
        answer = source._answer

        async def answered(step, priority):
            if step == ("irr-1", 3):
                await listing.wait()
                raise failing
            return await answer(step, priority)

        monkeypatch.setattr(source, "_answer", answered)
        reader.read_ahead.follow(unit, page=3, profile_id=FIRST)
        await source.until(lambda s: ("irr-2", "list") in s.sent)
        listing.set()                                        # page 3 fails while the list is being sent
        await reader.read_ahead.settled()
        source.gate.set()
        await source.until(lambda s: reader.listed(following) is not None)
        return source.sent.count(("irr-2", "list"))

    assert with_reader(reading, body) == 1


def test_a_save_that_does_not_finish_holds_a_screen_up_only_briefly(reading, monkeypatch):
    async def body(env, reader, cache):
        monkeypatch.setattr(reader_module, "SAVE_WAIT_SECONDS", 0.05)
        stuck = asyncio.create_task(asyncio.sleep(30))
        reader._saving.add(stuck)
        await asyncio.wait_for(reader.saved(), 2)
        still = not stuck.done()
        stuck.cancel()
        return still

    assert with_reader(reading, body)


def test_a_visible_page_never_gets_the_refusal_meant_for_reading_ahead(reading, monkeypatch):
    async def body(env, reader, cache):
        unit = env.unit_id("irr-1")
        await reader.pages(unit)
        refuse, calls, fetch = asyncio.Event(), [], reader._fetch_online_page

        async def fetched(*args, **kwargs):
            calls.append(1)
            if len(calls) == 1:
                await refuse.wait()
                raise TrafficDeferred("later")
            return await fetch(*args, **kwargs)

        monkeypatch.setattr(reader, "_fetch_online_page", fetched)
        ahead = asyncio.create_task(reader.page(unit, 1, prefetch=True))
        await asyncio.sleep(0.02)
        visible = asyncio.create_task(reader.page(unit, 1))
        await asyncio.sleep(0.02)
        refuse.set()
        page = await visible
        with pytest.raises(TrafficDeferred):
            await ahead
        return len(page.data) > 0, len(calls)

    assert with_reader(reading, body) == (True, 2)
