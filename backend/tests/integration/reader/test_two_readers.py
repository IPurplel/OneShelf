"""ADR 0006: two people read, download and leave the same Work without touching each other's place or files."""
import asyncio

import pytest

from oneshelf.importer.service import CreateLocalWork, import_file, registrars
from oneshelf.profiles.settings import ProfileSettings
from oneshelf.storage.commit import CommitEngine, Crash
from oneshelf.storage.roots import register_root
from tests.fixtures.builders import make_cbz

from ...fixtures.people import FIRST, add_person
from .test_reading import reading  # noqa: F401

SARA = "sara"


def run(coro):
    return asyncio.run(coro)


def shelves(db):
    return [tuple(r) for r in db.execute("SELECT profile_id, work_id FROM shelf_entries ORDER BY profile_id")]


def test_each_keeps_their_own_place(reading):  # noqa: F811
    async def scenario():
        async with reading() as (env, reader, _cache):
            add_person(env.db, SARA)
            await env.add_work("irregular", "The Irregular Chronicle")
            unit = env.unit_id("irr-1")
            reader.set_progress(unit, locator={"page": 2}, fraction=0.9, profile_id=FIRST)
            await reader.save_progress(unit, locator={"page": 1}, fraction=0.1, revision=0, profile_id=SARA)
            reader.mark_read(unit, profile_id=FIRST)
            return [reader.progress(unit, profile_id=who) for who in (FIRST, SARA)]

    his, hers = run(scenario())
    assert (his.read_state, hers.read_state, hers.fraction, hers.revision) == ("read", "partial", 0.1, 1)


def test_leaving_cancels_ones_own_read_ahead_only(reading):  # noqa: F811
    async def scenario():
        async with reading() as (env, reader, _cache):
            add_person(env.db, SARA)
            binding = await env.add_work("irregular", "The Irregular Chronicle")
            for who in (FIRST, SARA):
                mine = ProfileSettings(env.db, profile_id=who)
                mine.set("reader.auto_download.enabled", True)
                mine.set("reader.auto_download.mode", "current_plus_read_ahead")
                mine.set("reader.auto_download.read_ahead", 1)
            await reader.record_engagement(env.unit_id("irr-prologue"), fraction=0.2, interacted=True, profile_id=FIRST)
            await reader.record_engagement(env.unit_id("irr-2"), fraction=0.2, interacted=True, profile_id=SARA)
            canceled = await reader.leaving_work(binding.work_id, profile_id=FIRST)
            states = [tuple(r) for r in env.db.execute(
                "SELECT b.profile_id, j.state FROM download_jobs j JOIN download_batches b ON b.id = j.batch_id"
                " ORDER BY b.profile_id, j.queue_position")]
            return canceled, states

    canceled, states = run(scenario())
    assert canceled == 1
    assert states == [(FIRST, "QUEUED"), (FIRST, "CANCELED"), (SARA, "QUEUED"), (SARA, "QUEUED")]


def test_the_chapter_each_has_open_stays_cached_until_they_leave(reading):  # noqa: F811
    async def scenario():
        async with reading() as (env, reader, cache):
            add_person(env.db, SARA)
            binding = await env.add_work("irregular", "The Irregular Chronicle")
            await reader.page(env.unit_id("irr-prologue"), 1, opened_by=FIRST)
            await reader.page(env.unit_id("irr-3"), 1, opened_by=SARA)
            cache.cap_bytes = 1
            kept = []
            for leaver in (None, FIRST, SARA):
                if leaver:
                    await reader.leaving_work(binding.work_id, profile_id=leaver)
                cache.evict()
                kept.append(sorted(key.split("|")[1] for key in cache.keys()))
            return kept

    assert run(scenario()) == [["irr-3", "irr-prologue"], ["irr-3"], []]


def test_a_second_person_asking_for_the_same_file_gets_it_on_their_shelf_without_a_second_download(reading):  # noqa: F811
    async def scenario():
        async with reading() as (env, _reader, _cache):
            add_person(env.db, SARA)
            binding = await env.add_work("irregular", "The Irregular Chronicle")
            unit = env.unit_id("irr-1")
            env.engine.enqueue([unit], profile_id=FIRST)
            await env.engine.run_until_idle()
            before = len(env.server.scenario.request_log)
            env.engine.enqueue([unit], profile_id=SARA)
            await env.engine.run_until_idle()
            return binding.work_id, before, len(env.server.scenario.request_log), len(env.assets()), shelves(env.db)

    work, before, after, files, on_shelf = run(scenario())
    assert before == after and files == 1
    assert on_shelf == [(FIRST, work), (SARA, work)]


def test_a_download_finished_by_the_journal_after_a_crash_lands_on_the_shelf_of_who_asked(reading):  # noqa: F811
    def crash(point):
        raise Crash(point)

    async def scenario():
        async with reading() as (env, _reader, _cache):
            add_person(env.db, SARA)
            binding = await env.add_work("irregular", "The Irregular Chronicle")
            env.engine.enqueue([env.unit_id("irr-1")], profile_id=SARA)
            env.engine.fault = lambda point: crash(point) if point == "after_verify" else None
            with pytest.raises(Crash):
                await env.engine.run_until_idle()
            assert env.assets() == [] and shelves(env.db) == []
            env.engine.fault = lambda _point: None
            await env.engine.recover()
            await env.engine.run_until_idle()
            return binding.work_id, len(env.assets()), shelves(env.db)

    work, files, on_shelf = run(scenario())
    assert files == 1 and on_shelf == [(SARA, work)]


# -- an import that was cut off ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("before_accounts", [False, True])
def test_an_import_finished_by_the_journal_lands_on_the_shelf_of_who_imported(db, tmp_path, before_accounts):
    add_person(db, SARA)
    (tmp_path / "lib").mkdir()
    (tmp_path / "inbox").mkdir()
    register_root(db, "Library", tmp_path / "lib")

    def crash(point):
        if point == "after_verify":
            raise Crash(point)

    with pytest.raises(Crash):
        import_file(db, make_cbz(tmp_path / "inbox" / "a.cbz"), profile_id=SARA, fault=crash,
                    decision=CreateLocalWork(title="C", content_type="comic"))
    if before_accounts:             # written by a version that did not know who was importing
        db.execute("UPDATE commit_journal SET registration_json = json_remove(registration_json, '$.payload.profile_id')")
    CommitEngine(db, registrars=registrars()).recover()
    assert [who for who, _ in shelves(db)] == [FIRST if before_accounts else SARA]
