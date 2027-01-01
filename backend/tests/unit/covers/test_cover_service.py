"""Covers are asked for once, and never by going around what a source allows."""
import asyncio
import functools
import io
from types import SimpleNamespace

import pytest
from PIL import Image

from oneshelf.covers.cache import CoverCache
from oneshelf.covers.service import CoverProblem, CoverService, CoverWarmer
from oneshelf.net.governor import Priority, TrafficGovernor
from oneshelf.net.policy import DisallowedTarget
from oneshelf.plugins.runtime import TrafficDeferred

URL = "http://cdn.example/a.jpg"
PACKAGE = SimpleNamespace(manifest=SimpleNamespace(capabilities=("work",), native_profile=None), recipes={})
LIMIT = 4 * 1024 * 1024


def runs(test):
    @functools.wraps(test)
    def run(**fixtures):
        asyncio.run(test(**fixtures))
    return run


def jpeg(shade=90) -> bytes:
    out = io.BytesIO()
    Image.effect_noise((1000, 1500), shade).convert("RGB").save(out, "JPEG")
    return out.getvalue()


class Source:
    """Stands in for SourceService and the governor: counts what reaches the source."""

    def __init__(self, body=None, status=200):
        self.body, self.status = body or jpeg(), status
        self.asked: list[tuple[str, Priority]] = []
        self.promoted: list[Priority] = []
        self.allowed = True
        self.gate = asyncio.Event()
        self.gate.set()
        self.raises: Exception | None = None
        self.pressed = False                             # whether the host is under pressure
        self.waiting = False                             # whether requests are still in the governor's queue

    def policy_for(self, package):
        def check_url(url):
            if not self.allowed:
                raise DisallowedTarget("not allowed")
        return SimpleNamespace(check_url=check_url)

    async def fetch_resource(self, source_id, url, *, capability, priority, max_bytes, headers):
        self.asked.append((url, priority))
        await self.gate.wait()
        if self.raises:
            raise self.raises
        return SimpleNamespace(status=self.status, body=self.body)

    def promote(self, task, priority):
        self.promoted.append(priority)

    def queued(self, task):
        return self.waiting

    def under_pressure(self, source, host):
        return self.pressed


def service(tmp_path, source, **options):
    return CoverService(source, source, CoverCache(tmp_path / "covers", **options.pop("cache", {})), **options)


def ask(covers, url=URL, width=None, **options):
    return covers.get("a.source", PACKAGE, url, width, max_bytes=LIMIT, **options)


async def settle(covers):
    while covers._flights:
        await asyncio.sleep(0.01)


@runs
async def test_every_size_comes_from_one_request_to_the_source(tmp_path):
    source = Source()
    covers = service(tmp_path, source)
    sizes = [await ask(covers, width=w) for w in (240, 480, None, 240)]
    assert len(source.asked) == 1
    assert [s.media_type for s in sizes] == ["image/webp", "image/webp", "image/jpeg", "image/webp"]
    assert len(sizes[0].body) < len(sizes[1].body) < len(sizes[2].body) == len(source.body)


@runs
async def test_a_restart_does_not_ask_again(tmp_path):
    source = Source()
    await ask(service(tmp_path, source))
    await ask(service(tmp_path, source))
    assert len(source.asked) == 1


@runs
async def test_people_asking_together_share_one_request(tmp_path):
    source = Source()
    covers = service(tmp_path, source)
    answers = await asyncio.gather(*(ask(covers, width=w) for w in (240, 240, 480, None)))
    assert len(source.asked) == 1 and answers[0] == answers[1]


@runs
async def test_someone_who_leaves_does_not_take_the_cover_from_the_next(tmp_path):
    source = Source()
    source.gate.clear()
    covers = service(tmp_path, source)
    leaving = asyncio.create_task(ask(covers))
    await asyncio.sleep(0.05)
    leaving.cancel()
    source.gate.set()
    assert (await ask(covers)).body == source.body
    assert len(source.asked) == 1


@runs
async def test_a_cover_nobody_waits_for_gives_up_its_place_in_the_queue(tmp_path):
    source = Source()
    source.gate.clear()
    source.waiting = True
    covers = service(tmp_path, source)
    first, second = asyncio.create_task(ask(covers)), asyncio.create_task(ask(covers))
    await asyncio.sleep(0.05)
    first.cancel()
    await asyncio.sleep(0.05)
    assert covers._flights                               # the second still wants it
    second.cancel()
    late = asyncio.create_task(ask(covers))              # and whoever comes right then is not turned away
    await asyncio.sleep(0.05)
    source.gate.set()
    assert (await late).body == source.body
    assert len(source.asked) == 2 and not covers._wanted


@runs
async def test_a_busy_source_is_said_to_be_busy_and_for_how_long(tmp_path):
    source = Source()
    source.raises = TrafficDeferred(12.0)
    covers = service(tmp_path, source)
    with pytest.raises(CoverProblem) as problem:
        await ask(covers)
    assert (problem.value.status, problem.value.code, problem.value.retry_after) == (503, "SOURCE_BUSY", 12.0)
    source.raises = None
    assert (await ask(covers)).body == source.body       # and it is not held against the cover


@runs
async def test_a_person_moves_a_background_fetch_up_the_queue(tmp_path):
    source = Source()
    source.gate.clear()
    covers = service(tmp_path, source)
    background = asyncio.create_task(ask(covers, priority=Priority.HEALTH))
    await asyncio.sleep(0.05)
    person = asyncio.create_task(ask(covers))
    await asyncio.sleep(0.05)
    source.gate.set()
    await asyncio.gather(background, person)
    assert source.asked == [(URL, Priority.HEALTH)] and source.promoted[-1] == Priority.READ_AHEAD


@runs
async def test_a_works_own_cover_takes_its_turn_with_the_page_unless_the_host_is_unwell(tmp_path):
    source = Source()
    covers = service(tmp_path, source)
    await ask(covers, priority=Priority.INTERACTIVE)
    source.pressed = True
    await ask(covers, "http://cdn.example/b.jpg", priority=Priority.INTERACTIVE)
    assert [priority for _, priority in source.asked] == [Priority.INTERACTIVE, Priority.READ_AHEAD]
    assert source.promoted == [Priority.INTERACTIVE, Priority.READ_AHEAD]


def test_the_governor_says_when_a_host_is_under_pressure():
    governor = TrafficGovernor()
    assert not governor.under_pressure("a.source", "cdn.example")
    for _ in range(2):
        governor.observe("a.source", "cdn.example", "throttled")
    assert governor.under_pressure("a.source", "CDN.example")
    assert not governor.under_pressure("a.source", "other.example")


@runs
async def test_a_kept_cover_is_refused_once_the_source_no_longer_allows_its_host(tmp_path):
    source = Source()
    covers = service(tmp_path, source)
    await ask(covers)
    source.allowed = False
    with pytest.raises(CoverProblem) as problem:
        await ask(covers)
    assert problem.value.status == 403


@runs
async def test_an_old_cover_is_shown_at_once_and_replaced_for_next_time(tmp_path):
    now = [2_000_000_000.0]
    source = Source()
    covers = service(tmp_path, source, cache={"ttl_seconds": 100, "clock": lambda: now[0]})
    old = await ask(covers, width=240)
    now[0] += 101
    source.body = jpeg(shade=20)
    assert await ask(covers, width=240) == old
    await settle(covers)
    assert len(source.asked) == 2 and (await ask(covers, width=240)).etag != old.etag
    assert (await ask(covers)).body == source.body


@runs
async def test_an_old_cover_survives_a_source_that_is_down(tmp_path):
    now = [2_000_000_000.0]
    source = Source()
    covers = service(tmp_path, source, cache={"ttl_seconds": 100, "clock": lambda: now[0]})
    await ask(covers)
    now[0] += 101
    source.raises = OSError("down")
    for _ in range(2):
        assert (await ask(covers)).body == source.body
        await settle(covers)


@runs
async def test_a_missing_cover_is_not_asked_for_again_and_again(tmp_path):
    now = [0.0]
    source = Source(status=404)
    covers = service(tmp_path, source, clock=lambda: now[0])
    for _ in range(3):
        with pytest.raises(CoverProblem) as problem:
            await ask(covers)
        assert problem.value.status == 404
    assert len(source.asked) == 1
    now[0] += 601
    source.status = 200
    assert (await ask(covers)).body == source.body


@runs
async def test_a_passing_failure_is_tried_again_at_once(tmp_path):
    source = Source(status=503)
    covers = service(tmp_path, source)
    with pytest.raises(CoverProblem):
        await ask(covers)
    source.status = 200
    assert (await ask(covers)).body == source.body


def noisy_png(width, height) -> bytes:
    out = io.BytesIO()
    Image.effect_noise((width, height), 90).convert("RGB").save(out, "PNG", compress_level=1)
    return out.getvalue()


@runs
async def test_a_cover_too_heavy_to_keep_is_shown_reduced_and_asked_for_once(tmp_path):
    heavy = noisy_png(1500, 2200)
    assert len(heavy) > LIMIT
    source = Source(body=heavy)
    covers = service(tmp_path, source)
    whole, card = await ask(covers), await ask(covers, width=240)
    assert Image.open(io.BytesIO(whole.body)).size == (1080, 1584) and whole.media_type == "image/webp"
    assert Image.open(io.BytesIO(card.body)).width == 240
    assert len(source.asked) == 1 and covers.cache.total_bytes() < LIMIT


@runs
async def test_a_heavy_cover_with_too_many_pixels_is_refused_before_it_is_decoded(tmp_path, monkeypatch):
    from oneshelf.covers import service as module
    monkeypatch.setattr(module, "MAX_REDUCED_PIXELS", 1500 * 2200 - 1)

    async def decoded(body):
        raise AssertionError("it was decoded")

    monkeypatch.setattr(module, "validate_image_off_loop", decoded)
    covers = service(tmp_path, Source(body=noisy_png(1500, 2200)))
    with pytest.raises(CoverProblem) as refused:
        await ask(covers)
    assert refused.value.status == 413 and refused.value.lasting


@runs
async def test_what_is_not_an_image_is_never_kept(tmp_path):
    source = Source(body=b"<html>not a cover</html>")
    covers = service(tmp_path, source)
    with pytest.raises(CoverProblem) as problem:
        await ask(covers)
    assert problem.value.status == 415 and covers.cache.total_bytes() == 0


# -- the warm-up -------------------------------------------------------------------------------------------------

@pytest.fixture
def shelf(db):
    def add(work, source_id, cover, on_shelf=True):
        now = "2026-01-01T00:00:00Z"
        db.execute("INSERT INTO works (id, display_title, created_at, updated_at) VALUES (?, ?, ?, ?)",
                   (work, work, now, now))
        db.execute("INSERT INTO source_listings (id, source_id, source_listing_key, raw_title, work_id,"
                   " created_at, cover_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
                   (f"l-{work}", source_id, work, work, work, now, cover))
        if on_shelf:
            db.execute("INSERT INTO shelf_entries (profile_id, work_id, added_at) VALUES ('first', ?, ?)", (work, now))
    return SimpleNamespace(conn=db, add=add)


def warmer(shelf, covers, package=PACKAGE):
    plugins = SimpleNamespace(load_active=lambda source_id: package)
    return CoverWarmer(shelf.conn, plugins, covers, max_bytes=LIMIT, pause=0)


@runs
async def test_the_warm_up_fills_the_shelf_once_and_quietly(tmp_path, shelf):
    source = Source()
    covers = service(tmp_path, source)
    shelf.add("w1", "a.source", "http://cdn.example/1.jpg")
    shelf.add("w2", "a.source", "http://cdn.example/2.jpg")
    shelf.add("w3", "a.source", None)
    shelf.add("w4", "a.source", "http://cdn.example/4.jpg", on_shelf=False)
    assert await warmer(shelf, covers).warm() == 2
    assert {url for url, _ in source.asked} == {"http://cdn.example/1.jpg", "http://cdn.example/2.jpg"}
    assert {priority for _, priority in source.asked} == {Priority.HEALTH}
    assert await warmer(shelf, covers).warm() == 0 and len(source.asked) == 2
    await ask(covers, "http://cdn.example/1.jpg", 240)
    assert len(source.asked) == 2


@runs
async def test_the_warm_up_leaves_an_unwell_source_alone(tmp_path, shelf):
    source = Source(status=503)
    for n in range(5):
        shelf.add(f"w{n}", "a.source", f"http://cdn.example/{n}.jpg")
    assert await warmer(shelf, service(tmp_path, source)).warm() == 0
    assert len(source.asked) == 1


@runs
async def test_the_warm_up_leaves_browser_sources_alone(tmp_path, shelf):
    source = Source()
    shelf.add("w1", "a.source", URL)
    package = SimpleNamespace(manifest=SimpleNamespace(capabilities=("work",), native_profile="x"), recipes={})
    assert await warmer(shelf, service(tmp_path, source), package).warm() == 0 and not source.asked


@runs
async def test_the_warm_up_stops_before_the_cache_is_full(tmp_path, shelf):
    source = Source()
    covers = service(tmp_path, source, cache={"cap_bytes": 1000})
    covers.cache.put("aa", b"x" * 900)
    shelf.add("w1", "a.source", URL)
    assert await warmer(shelf, covers).warm() == 0 and not source.asked
