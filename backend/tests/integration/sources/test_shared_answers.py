"""One page, asked for once: identical requests of one source share an answer (sources/shared.py)."""
import asyncio

import pytest
from starlette.testclient import TestClient

from oneshelf.api.app import AppConfig, create_app
from oneshelf.net.governor import Priority, TrafficGovernor
from oneshelf.plugins.manager import PluginManager
from oneshelf.plugins.package import load_package
from oneshelf.plugins.runtime import CapabilityError, FetchedResponse, RecipeRequest
from oneshelf.sessions.manager import SessionManager
from oneshelf.sessions.store import SecretsStore, SessionState, load_or_create_key
from oneshelf.sources import shared
from oneshelf.sources.service import SourceService
from oneshelf.sources.shared import SharedAnswers
from tests.integration.sources.one_page_source import SITE, SOURCE, BackgroundSite, OnePageSite, build_one_page

WORK, CATALOG = ("work", {"listing_key": "one"}), ("catalog", {"listing_key": "one"})
READER = ("reader", {"unit_key": "one"})


# -- through the app: what the site is asked when a person opens a work --------------------------------------

@pytest.fixture
def app(tmp_path):
    with BackgroundSite() as site:
        config = AppConfig.from_env({
            "ONESHELF_DATA_DIR": str(tmp_path / "data"), "ONESHELF_ALLOWED_HOSTS": "testserver",
            "ONESHELF_SESSION_KEY_FILE": str(tmp_path / "keys" / "session.key"), "ONESHELF_DEV_TEST_SOURCE": "1",
            "ONESHELF_DEV_TEST_SOURCE_ADDRESS": f"127.0.0.1:{site.port}"})
        with TestClient(create_app(config), client=("127.0.0.1", 50000)) as client:
            review = client.post("/api/sources/uploads", content=build_one_page(tmp_path / "one.osp").read_bytes(),
                                 headers={"Content-Type": "application/octet-stream"}).json()
            installed = client.post("/api/sources/install", json={
                "upload_id": review["upload_id"], "approved_permissions": review["permissions"]})
            assert installed.status_code < 300, installed.text
            site.log.clear()
            yield client, site


def open_work(client, **extra):
    return client.post("/api/listings/open", json={"source_id": SOURCE, "listing_key": "one", "title": "One Page",
                                                   "url": None, "language": "en", **extra}).json()


def first_unit(client, opened):
    return client.get(f"/api/works/{opened['work_id']}").json()["units"][0]["id"]


def test_opening_a_work_and_its_first_unit_asks_for_the_page_once(app):
    client, site = app
    opened = open_work(client)
    assert (opened["details"], opened["catalog"]) == ("fetched", "refreshed")
    assert client.get(f"/api/reader/units/{first_unit(client, opened)}/pages").status_code == 200
    assert site.pages == 1


def test_the_work_page_s_own_first_look_shares_what_the_open_asked_for(app):
    client, site = app
    opened = open_work(client, defer=True)
    listed = client.post(f"/api/tracks/{opened['track_id']}/catalog/refresh", json={"first": True}).json()
    assert listed["unit_count"] == 1 and site.pages == 1


def test_a_person_s_refresh_really_asks_the_site_every_time(app):
    client, site = app
    opened = open_work(client)
    for expected in (2, 3):
        site.page = site.page.replace("</ul>", f"<li><a data-unit='new-{expected}'>New</a></li></ul>")
        refreshed = client.post(f"/api/tracks/{opened['track_id']}/catalog/refresh").json()
        assert (site.pages, refreshed["unit_count"]) == (expected, expected)


# -- through the service --------------------------------------------------------------------------------------

@pytest.fixture
def run(db, tmp_path):
    """Runs `scenario(service, site)` with the one-page source installed."""
    def runner(scenario):
        async def main():
            manager = PluginManager(db, store_dir=tmp_path / "plugins")
            path = build_one_page(tmp_path / "one.osp")
            await manager.install_file(path, approved_permissions=load_package(path).permissions)
            store = SecretsStore(tmp_path / "secrets.db", load_or_create_key(tmp_path / "key"))
            try:
                async with OnePageSite() as site, SourceService(
                        db, manager, TrafficGovernor(), SessionManager(db, store, events=None), dev_test_source=True,
                        dev_hosts=site.hosts()) as service:
                    return await scenario(service, site)
            finally:
                store.close()
        return asyncio.run(asyncio.wait_for(main(), 20))
    return runner


def ask(service, what, **options):
    return asyncio.create_task(service.run(SOURCE, *what, **options))


async def until(condition):
    while not condition():
        await asyncio.sleep(0.005)


def signals(db):
    return {tuple(row) for row in db.execute(
        "SELECT capability, outcome, count(*) FROM source_health_signals GROUP BY capability, outcome")}


def asked_of_site(service):
    return sum(host["requests"] for host in service.governor.snapshot()["hosts"])


def test_a_request_on_its_way_is_joined_and_counted_once(run, db):
    async def scenario(service, site):
        gate = asyncio.Event()
        site.answers = [gate]
        together = [ask(service, WORK), ask(service, WORK), ask(service, CATALOG)]
        await until(lambda: site.pages == 1)
        gate.set()
        results = await asyncio.gather(*together)
        assert results[0].title == results[1].title == "One Page" and len(results[2].entries) == 1
        return site.pages, asked_of_site(service)
    assert run(scenario) == (1, 1)
    # `work` was read twice from one answer: one signal. That the catalogue recipe reads the page is its own.
    assert signals(db) == {("work", "success", 1), ("catalog", "success", 1)}


def test_a_finished_answer_used_again_is_not_counted_again(run, db):
    async def scenario(service, site):
        for _ in range(3):
            await service.run(SOURCE, *WORK)
        return site.pages, asked_of_site(service)
    assert run(scenario) == (1, 1)
    assert signals(db) == {("work", "success", 1)}


def test_an_answer_is_used_for_a_short_time_only(run):
    async def scenario(service, site):
        now = [100.0]
        service._shared.clock = lambda: now[0]
        await service.run(SOURCE, *WORK)
        now[0] += shared.KEEP_SECONDS - 1
        await service.run(SOURCE, *WORK)
        before = site.pages
        now[0] += 1
        await service.run(SOURCE, *WORK)
        return before, site.pages
    assert run(scenario) == (1, 2)


def test_a_failed_first_request_does_not_fail_the_ones_that_joined(run):
    async def scenario(service, site):
        site.answers = [500]
        first, joined = ask(service, WORK), ask(service, CATALOG)
        with pytest.raises(CapabilityError) as failure:
            await first
        return failure.value.category, len((await joined).entries), site.pages
    assert run(scenario) == ("server_error", 1, 2)


@pytest.mark.parametrize("sent", [False, True])
def test_a_cancelled_first_request_does_not_cancel_the_ones_that_joined(run, sent):
    async def scenario(service, site):
        busy = asyncio.Event()
        if sent:
            site.answers = [busy]
        else:                                   # the source's only place is taken: the first is still queued
            site.answers = [busy, 200]
            other = asyncio.create_task(service.fetch_resource(SOURCE, f"{SITE}/book/other", capability="reader"))
            await until(lambda: site.pages == 1)
        first, joined = ask(service, WORK), ask(service, CATALOG)
        await (until(lambda: site.pages == 1) if sent else until(lambda: service._shared._asking))
        await asyncio.sleep(0.01)
        first.cancel()
        await asyncio.sleep(0.01)
        busy.set()
        assert len((await joined).entries) == 1 and first.cancelled()
        if not sent:
            await other
        return site.pages
    assert run(scenario) == 2


def test_leaving_a_joined_request_does_not_disturb_the_others(run):
    async def scenario(service, site):
        gate = asyncio.Event()
        site.answers = [gate]
        first, joined, other = ask(service, WORK), ask(service, CATALOG), ask(service, WORK)
        await until(lambda: site.pages == 1)
        joined.cancel()
        await asyncio.sleep(0.01)
        gate.set()
        return (await first).title, (await other).title, site.pages
    assert run(scenario) == ("One Page", "One Page", 1)


def test_only_a_200_is_shared(run):
    async def scenario(service, site):
        site.answers = [404, 404]
        for _ in range(2):
            with pytest.raises(CapabilityError):
                await service.run(SOURCE, *WORK)
        await service.run(SOURCE, *WORK)
        return site.pages
    assert run(scenario) == 3


def test_a_page_that_could_not_be_read_is_not_used_again(run):
    """A site's "technical difficulties" page with status 200: trying again must ask again."""
    async def scenario(service, site):
        good, site.page = site.page, "<html><body>Technical difficulties</body></html>"
        with pytest.raises(CapabilityError):
            await service.run(SOURCE, *WORK)
        site.page = good
        return (await service.run(SOURCE, *WORK)).title, site.pages
    assert run(scenario) == ("One Page", 2)


@pytest.mark.parametrize("priority", [Priority.FOLLOW, Priority.HEALTH])
def test_a_check_for_something_new_never_gets_an_older_answer(run, priority):
    async def scenario(service, site):
        await service.run(SOURCE, *CATALOG)                                  # finished before the check began
        await service.run(SOURCE, *CATALOG, priority=priority)
        assert site.pages == 2
        gate = asyncio.Event()
        site.answers = [gate]
        running = ask(service, CATALOG, fresh=True)                          # asked before the check began
        await until(lambda: site.pages == 3)
        check = ask(service, CATALOG, priority=priority)
        await asyncio.sleep(0.01)
        gate.set()
        await asyncio.gather(running, check)
        assert site.pages == 4
        await service.run(SOURCE, *WORK)                                     # what the check brought serves others
        return site.pages
    assert run(scenario) == 4


def test_a_page_list_asked_for_again_is_a_new_one(run):
    """The reader asks a second time because the links of the first list were refused."""
    async def scenario(service, site):
        await service.run(SOURCE, *WORK)
        await service.run(SOURCE, *READER)
        before = site.pages
        await service.run(SOURCE, *READER)
        return before, site.pages
    assert run(scenario) == (1, 2)


def test_two_checks_of_a_catalogue_are_two_looks_at_the_site(run):
    """Catalogue trust accepts a changed list once two checks agree: one answer must not agree with itself."""
    async def scenario(service, site):
        await service.run(SOURCE, *CATALOG)
        await service.run(SOURCE, *CATALOG)
        one_after_the_other = site.pages
        gate = asyncio.Event()
        site.answers = [gate, gate]
        service._shared.forget(SOURCE)
        together = [ask(service, WORK), ask(service, CATALOG), ask(service, CATALOG)]
        await until(lambda: len(service._shared._asking) and service.governor._waiters)
        gate.set()
        await asyncio.gather(*together)
        return one_after_the_other, site.pages
    assert run(scenario) == (2, 4)


def test_images_and_files_are_never_shared(run):
    async def scenario(service, site):
        for _ in range(2):
            await service.fetch_resource(SOURCE, f"{SITE}/image/1", capability="reader")
            await service.fetch_resource(SOURCE, f"{SITE}/book/one", capability="reader")
        return site.log.count("/image/1"), site.pages
    assert run(scenario) == (2, 2)


def test_an_answer_belongs_to_the_account_it_was_given_to(run):
    def account(value):
        return SessionState(storage_state={"cookies": [{"name": "sid", "value": value, "domain": "testsource.example",
                                                        "path": "/"}], "origins": []}, session_storage={})

    async def scenario(service, site):
        await service.run(SOURCE, *CATALOG)                    # signed out
        seen = [site.pages]
        for value in ("a", "b"):
            service.sessions.connect(SOURCE, account(value))
            await service.run(SOURCE, *CATALOG)
            await service.run(SOURCE, *WORK)                   # the same account shares
            seen.append(site.pages)
        await service.run(SOURCE, *READER)                     # asked without the account: the signed-out answer
        seen.append(site.pages)
        return seen
    assert run(scenario) == [1, 2, 3, 3]


def test_what_makes_two_requests_the_same(run):
    async def scenario(service, site):
        _, fetcher = await service._fetcher(SOURCE, Priority.INTERACTIVE)

        def key(capability="work", method="GET", url=f"{SITE}/book/one", headers=None, form=None):
            return fetcher._shared_key(RecipeRequest(capability, method, url, headers or {}, form, "http", "none"))

        assert key() == key("catalog") and key()[0] == SOURCE
        assert key(headers={"Accept": "a"}) == key(headers={"accept": "a"})
        assert len({key(), key(headers={"Accept": "a"}), key(headers={"Accept": "b"}), key(url=f"{SITE}/book/two")}) == 4
        assert [key(method="POST"), key(form={"a": "b"}), key("search"), key("latest"), key("check_session"),
                key("health")] == [None] * 6
        candidate = service._make_fetcher(fetcher.package, fetcher.client, None, Priority.INTERACTIVE)
        assert candidate.shared is None                         # a login being tried out shares nothing
    run(scenario)


# -- priority ------------------------------------------------------------------------------------------------

async def let_through(joiner_priority, promote_to=None):
    """A warm-up's request waits in the queue; someone joins it. In which order does the source get them?"""
    governor = TrafficGovernor()
    governor.configure_source("s", concurrency=1, requests_per_minute=None)
    answers, order, release = SharedAnswers(governor), [], asyncio.Event()

    async def request(name, priority):
        async with governor.acquire("s", priority):
            order.append(name)
            if name == "running":
                await release.wait()
        return FetchedResponse("u", 200, {}, b"page")

    async def warm_up():
        await answers.get(("s", 1), "work", Priority.READ_AHEAD, lambda: request("shared", Priority.READ_AHEAD))
        await request("warm-up's next", Priority.READ_AHEAD)

    tasks = [asyncio.create_task(request("running", Priority.READER))]
    await asyncio.sleep(0)
    tasks += [asyncio.create_task(warm_up()), asyncio.create_task(request("manual", Priority.MANUAL))]
    await asyncio.sleep(0)
    joined = asyncio.create_task(answers.get(("s", 1), "catalog", joiner_priority,
                                             lambda: request("own", joiner_priority)))
    await asyncio.sleep(0)
    if promote_to is not None:
        governor.promote(joined, promote_to)
    release.set()
    await asyncio.gather(*tasks, joined)
    answers.close()
    return order


def test_joining_raises_the_queued_request_but_nothing_else_its_owner_does():
    assert asyncio.run(let_through(Priority.INTERACTIVE)) == ["running", "shared", "manual", "warm-up's next"]


def test_a_joined_request_that_is_promoted_later_raises_the_one_it_waits_for():
    assert asyncio.run(let_through(Priority.READ_AHEAD)) == ["running", "manual", "shared", "warm-up's next"]
    assert asyncio.run(let_through(Priority.READ_AHEAD, Priority.READER)) == ["running", "shared", "manual",
                                                                               "warm-up's next"]


# -- bounds --------------------------------------------------------------------------------------------------

def filled(sizes):
    async def main():
        answers = SharedAnswers(TrafficGovernor())
        for number, size in enumerate(sizes):
            async def answer(size=size):
                return FetchedResponse("u", 200, {}, b"x" * size)
            await answers.get(("s", number), "work", Priority.INTERACTIVE, answer)
        kept = [key[1] for key in answers._kept], answers._bytes
        answers.close()
        return kept
    return asyncio.run(main())


def test_memory_is_bounded_by_count_and_by_bytes():
    kept, size = filled([10] * (shared.MAX_ANSWERS + 5))
    assert len(kept) == shared.MAX_ANSWERS and kept[0] == 5 and size == 10 * shared.MAX_ANSWERS
    kept, size = filled([shared.MAX_ANSWER_BYTES] * 6)
    assert kept == [2, 3, 4, 5] and size == shared.MAX_TOTAL_BYTES
    assert filled([shared.MAX_ANSWER_BYTES + 1]) == ([], 0)


def test_memory_is_given_back_without_another_request(monkeypatch):
    monkeypatch.setattr(shared, "KEEP_SECONDS", 0.02)

    async def main():
        answers = SharedAnswers(TrafficGovernor())

        async def answer():
            return FetchedResponse("u", 200, {}, b"page")
        await answers.get(("s", 1), "work", Priority.INTERACTIVE, answer)
        await asyncio.sleep(0.1)
        return len(answers._kept), answers._bytes, answers._timer
    assert asyncio.run(main()) == (0, 0, None)


def test_a_slow_answer_does_not_replace_a_newer_one():
    async def main():
        answers, gate = SharedAnswers(TrafficGovernor()), asyncio.Event()

        async def slow():
            await gate.wait()
            return FetchedResponse("u", 200, {}, b"old")

        async def quick():
            return FetchedResponse("u", 200, {}, b"new")
        old = asyncio.create_task(answers.get(("s", 1), "work", Priority.INTERACTIVE, slow))
        await asyncio.sleep(0.001)
        await answers.get(("s", 1), "work", Priority.INTERACTIVE, quick, fresh=True)
        gate.set()
        await old
        response, _ = await answers.get(("s", 1), "catalog", Priority.INTERACTIVE, slow)
        answers.close()
        return response.body
    assert asyncio.run(main()) == b"new"
