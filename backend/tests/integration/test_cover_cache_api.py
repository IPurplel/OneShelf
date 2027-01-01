"""Covers kept on this device, against the live Test Source: asked for once, sized, and re-validated cheaply."""
import time
from types import SimpleNamespace
from urllib.parse import quote

import pytest

from oneshelf.api import covers as covers_api
from oneshelf.net.governor import Priority
from oneshelf.plugins.runtime import TrafficDeferred

from .test_library_api import TS, api  # noqa: F401  (the live Test Source fixture)

COVER = "http://cdn.testsource.example/covers/irregular.png"


def path(url=COVER, **extra):
    return f"/api/covers?source={TS}&url={quote(url, safe='')}" + "".join(f"&{k}={v}" for k, v in extra.items())


def count_requests(client, monkeypatch) -> list[str]:
    sources = client.app.state.services.source_service
    asked, original = [], sources.fetch_resource

    async def counted(source_id, url, **options):
        asked.append(url)
        return await original(source_id, url, **options)

    monkeypatch.setattr(sources, "fetch_resource", counted)
    return asked


def test_a_second_browser_does_not_ask_the_source_again(api, monkeypatch):  # noqa: F811
    client, _ = api
    asked = count_requests(client, monkeypatch)
    first, second = client.get(path()), client.get(path())
    assert first.status_code == second.status_code == 200 and first.content == second.content
    assert asked == [COVER]


def test_the_page_can_ask_which_covers_are_kept_without_any_source_being_asked(api, monkeypatch):  # noqa: F811
    client, _ = api
    other, listing = path(COVER.replace("irregular", "big")), f"/api/covers?source={TS}&listing_key=paged"
    client.get(path(w=240))
    client.get(listing)
    asked = count_requests(client, monkeypatch)
    answer = client.post("/api/covers/kept", json={"covers": [
        path(), other, listing, "/api/covers?source=nobody&listing_key=paged", "nonsense"]})
    assert answer.json() == {"kept": [path(), listing]} and asked == []
    assert client.post("/api/covers/kept", json={"covers": [path()] * 101}).status_code == 422


def test_only_a_works_own_page_asks_for_its_cover_beside_its_other_requests(api, monkeypatch):  # noqa: F811
    client, _ = api
    sources, asked = client.app.state.services.source_service, []
    original = sources.fetch_resource

    async def noted(source_id, url, **options):
        asked.append(options["priority"])
        return await original(source_id, url, **options)

    monkeypatch.setattr(sources, "fetch_resource", noted)
    client.get(path())
    client.get(path(COVER.replace("irregular", "big"), now=1))
    assert asked == [Priority.READ_AHEAD, Priority.INTERACTIVE]


def test_a_browser_that_has_it_is_told_so_without_the_image(api):  # noqa: F811
    client, _ = api
    tag = client.get(path()).headers["etag"]
    again = client.get(path(), headers={"If-None-Match": f'"other", W/{tag}'})
    assert again.status_code == 304 and not again.content and again.headers["etag"] == tag
    assert client.get(path(), headers={"If-None-Match": '"other"'}).status_code == 200


def test_only_the_known_sizes_are_made(api):  # noqa: F811
    client, _ = api
    assert client.get(path(w=240)).status_code == 200
    refused = client.get(path(w=241))
    assert refused.status_code == 422 and refused.json()["error"]["code"] == "INVALID_SIZE"


def test_a_listing_preview_reads_the_page_once(api, monkeypatch):  # noqa: F811
    client, _ = api
    sources = client.app.state.services.source_service
    asked = count_requests(client, monkeypatch)
    runs, original = [], sources.run

    async def counted(source_id, capability, *args, **options):
        runs.append(capability)
        return await original(source_id, capability, *args, **options)

    monkeypatch.setattr(sources, "run", counted)
    preview = f"/api/covers?source={TS}&listing_key=irregular&language=en"
    assert client.get(preview).status_code == client.get(preview).status_code == 200
    assert runs == ["work"] and asked == [COVER]


def answering(client, monkeypatch, answer):
    runs = []

    async def run(source_id, capability, inputs, *, priority):
        runs.append(inputs["listing_key"])
        return answer()

    monkeypatch.setattr(client.app.state.services.source_service, "run", run)
    return runs


def test_a_listing_without_a_cover_is_asked_once_a_day_not_on_every_scroll(api, monkeypatch):  # noqa: F811
    client, _ = api
    runs = answering(client, monkeypatch, lambda: SimpleNamespace(cover_url=None))
    preview = f"/api/covers?source={TS}&listing_key=plain"
    assert [client.get(preview).status_code for _ in range(3)] == [404] * 3 and len(runs) == 1
    monkeypatch.setattr(covers_api, "time", SimpleNamespace(time=lambda: time.time() + covers_api.NO_COVER_SECONDS + 1))
    assert client.get(preview).status_code == 404 and len(runs) == 2


def test_a_source_under_pressure_says_when_to_come_back(api, monkeypatch):  # noqa: F811
    client, _ = api

    def deferred():
        raise TrafficDeferred(7.2)

    answering(client, monkeypatch, deferred)
    response = client.get(f"/api/covers?source={TS}&listing_key=irregular")
    assert response.status_code == 503 and response.headers["retry-after"] == "8"
    assert response.json()["error"]["code"] == "SOURCE_BUSY"


@pytest.mark.parametrize("card", [path(), f"/api/covers?source={TS}&listing_key=irregular&language=en"])
def test_a_card_that_scrolled_past_stops_waiting(api, monkeypatch, card):  # noqa: F811
    client, _ = api
    services = client.app.state.services
    governor, seen = services.governor, []

    async def gone(self):
        seen.append(governor.snapshot()["waiting"])
        return True

    governor.set_retry_after(TS, 1.0)                    # the cover has to wait its turn
    monkeypatch.setattr("starlette.requests.Request.is_disconnected", gone)
    before = governor.snapshot()["hosts"]
    assert client.get(card).status_code == 204
    deadline = time.monotonic() + 0.5                    # it leaves the line a moment after the answer, long before its turn
    while governor.snapshot()["waiting"] and time.monotonic() < deadline:
        time.sleep(0.005)
    after = governor.snapshot()
    assert seen == [1] and after["waiting"] == 0 and after["hosts"] == before      # nothing reached the source


def test_a_busy_source_is_not_asked_for_the_page_of_a_known_cover(api, monkeypatch):  # noqa: F811
    client, tmp_path = api
    sources = client.app.state.services.source_service
    preview = f"/api/covers?source={TS}&listing_key=irregular&language=en"
    assert client.get(preview).status_code == 200
    for kept in [p for p in (tmp_path / "data" / "cover-cache").rglob("*") if p.is_file()]:
        kept.unlink()
    runs = answering(client, monkeypatch, lambda: SimpleNamespace(cover_url=COVER))

    async def busy(*args, **options):
        raise TrafficDeferred(3.0)

    monkeypatch.setattr(sources, "fetch_resource", busy)
    assert client.get(preview).status_code == 503 and runs == []


def test_the_cache_is_outside_the_database_and_its_backup(api):  # noqa: F811
    client, tmp_path = api
    client.get(path())
    assert [p for p in (tmp_path / "data" / "cover-cache").rglob("*") if p.is_file()]
