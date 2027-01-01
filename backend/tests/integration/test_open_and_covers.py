"""Opening a search result, and the covers that go with it — against the live Test Source.

Both defects were found on the real UI (2026-09-21): a live result with no Work yet could be seen but not
opened, and no cover reached a single screen. Opening is an explicit choice of one concrete listing: it binds
exactly that listing, never the others it was shown with, and brings its details and catalogue so the Work can
be read at once. Covers are presentation that belongs to a listing (INV-28): they never group, match or merge
anything, and the browser only ever sees a same-origin path that Core serves through the source's own network
policy.
"""
import json
import sqlite3
from contextlib import closing
from urllib.parse import parse_qs, quote, urlsplit

import pytest

from oneshelf.search.grouping import LiveListing, group_results, persist_listing

from .test_library_api import TS, api  # noqa: F401  (the live Test Source fixture)
from ..fixtures.people import FIRST

COVER = "http://cdn.testsource.example/covers/irregular.png"


def search(client, q):
    raw = client.get("/api/search", params={"q": q}).text
    return json.loads([l for l in raw.splitlines() if l.startswith("data: ")][-1][6:])


def durable(tmp_path):
    with closing(sqlite3.connect(tmp_path / "data" / "oneshelf.db")) as conn:
        return {t: conn.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
                for t in ("works", "source_listings", "source_tracks", "work_mappings")}


def result_for(results, title):
    return next(r for r in results["results"] if r["title"] == title)


def open_listing(client, provenance, **extra):
    body = {"source_id": provenance["source_id"], "listing_key": provenance["listing_key"],
            "title": provenance["title"], "url": provenance["url"], "language": provenance["language"],
            "cover_url": provenance.get("cover_url"), **extra}
    return client.post("/api/listings/open", json=body)


def cover_request(client, url, source=TS, **headers):
    return client.get(f"/api/covers?source={source}&url={quote(url, safe='')}", headers=headers)


# -- search: shown, never stored ---------------------------------------------------------------------------------

def test_displaying_search_results_creates_nothing_durable(api):
    client, tmp_path = api
    before = durable(tmp_path)
    results = search(client, "chronicle")
    assert results["results"] and all(r["work_id"] is None for r in results["results"])
    assert durable(tmp_path) == before


def test_a_result_carries_its_source_cover_as_a_same_origin_path(api):
    client, _ = api
    result = result_for(search(client, "chronicle"), "The Irregular Chronicle")
    cover = result["cover_url"]
    assert cover.startswith("/api/covers?")
    query = parse_qs(urlsplit(cover).query)
    assert query == {"source": [TS], "url": [COVER]}
    assert result["provenance"][0]["cover_url"] == cover


def test_a_result_without_a_search_cover_previews_it_without_opening(api):
    client, tmp_path = api
    before = durable(tmp_path)
    result = result_for(search(client, "coverless"), "The Irregular Chronicle")
    cover = result["cover_url"]
    assert parse_qs(urlsplit(cover).query) == {"source": [TS], "listing_key": ["irregular"],
                                                  "language": ["en"]}

    response = client.get(cover)
    assert response.status_code == 200 and response.content[:4] == b"\x89PNG"
    assert durable(tmp_path) == before


def test_a_coverless_group_uses_a_source_that_can_supply_a_cover(api):
    from oneshelf.api.discovery import _cover_previewer, _result
    from oneshelf.search.grouping import Provenance, ResultWork

    client, _ = api
    first = Provenance("oneshelf.no-cover", "absent", "en", "The Irregular Chronicle", None)
    second = Provenance(TS, "irregular", "en", "The Irregular Chronicle", None)
    result = ResultWork(None, first.title, "manga", True, provenance=[first, second])
    preview = _cover_previewer(client.app.state.services.plugins)
    assert parse_qs(urlsplit(_result(result, preview)["cover_url"]).query) == {
        "source": [TS], "listing_key": ["irregular"], "language": ["en"]}
    assert _result(ResultWork(None, first.title, "manga", True, provenance=[first]), preview)["cover_url"] is None


def test_group_preview_tries_next_capable_listing_when_first_has_no_cover(api):
    from oneshelf.api.discovery import _cover_previewer, _result
    from oneshelf.search.grouping import Provenance, ResultWork

    client, tmp_path = api
    first = Provenance(TS, "coverless-detail", "en", "The Irregular Chronicle", None)
    second = Provenance(TS, "irregular", "en", "The Irregular Chronicle", None)
    result = ResultWork(None, first.title, "manga", True, provenance=[first, second])
    cover = _result(result, _cover_previewer(client.app.state.services.plugins))["cover_url"]
    before = durable(tmp_path)
    response = client.get(cover)
    assert response.status_code == 200 and response.content[:4] == b"\x89PNG"
    assert durable(tmp_path) == before


def test_cover_preview_rejects_unbounded_alternatives(api):
    client, _ = api
    params = [("source", TS), ("listing_key", "irregular")]
    for _ in range(5):
        params.extend((("alt_source", TS), ("alt_listing_key", "irregular"), ("alt_language", "en")))
    response = client.get("/api/covers", params=params)
    assert response.status_code == 422


def test_a_source_without_work_cover_does_not_offer_preview(api, monkeypatch):
    from types import SimpleNamespace

    from oneshelf.api.discovery import _cover_previewer

    client, _ = api
    manager = client.app.state.services.plugins
    package = manager.load_active(TS)
    original = manager.load_active

    def load(source):
        if source == "oneshelf.no-cover":
            recipe = package.recipes["work"].model_copy(update={"extract": SimpleNamespace(fields={"title": object()})})
            return SimpleNamespace(recipes={"work": recipe})
        return original(source)

    monkeypatch.setattr(manager, "load_active", load)
    assert not _cover_previewer(manager)("oneshelf.no-cover")
    response = client.get("/api/covers", params={"source": "oneshelf.no-cover", "listing_key": "x"})
    assert response.status_code == 404 and response.json()["error"]["code"] == "NO_COVER"


def test_a_language_dependent_work_recipe_receives_the_listing_language(api, monkeypatch):
    from dataclasses import replace
    from types import SimpleNamespace

    client, _ = api
    s = client.app.state.services
    package = s.plugins.load_active(TS)
    recipe = package.recipes["work"].model_copy(update={"inputs": ["listing_key", "language"]})
    modified = replace(package, recipes={**package.recipes, "work": recipe})
    original_load = s.plugins.load_active
    original_run = s.source_service.run
    received = []

    def load(source):
        return modified if source == TS else original_load(source)

    async def run(source, capability, inputs, *, priority):
        received.append(inputs)
        return SimpleNamespace(cover_url=COVER)

    monkeypatch.setattr(s.plugins, "load_active", load)
    monkeypatch.setattr(s.source_service, "run", run)
    try:
        response = client.get("/api/covers", params={"source": TS, "listing_key": "irregular", "language": "ar"})
    finally:
        monkeypatch.setattr(s.source_service, "run", original_run)
    assert response.status_code == 200
    assert received == [{"listing_key": "irregular", "language": "ar"}]


def test_local_search_shows_an_already_known_cover_in_its_first_update(api):
    client, _ = api
    result = result_for(search(client, "chronicle"), "The Irregular Chronicle")
    open_listing(client, result["provenance"][0])

    stream = client.get("/api/search", params={"q": "chronicle"}).text
    first = json.loads(next(line[6:] for line in stream.splitlines() if line.startswith("data: ")))
    local = result_for(first, "The Irregular Chronicle")
    assert first["stage"] == "local"
    assert local["cover_url"] == result["cover_url"]


# -- opening: exactly one listing, and something to read -----------------------------------------------------

def test_opening_an_unbound_result_binds_exactly_it_and_brings_its_units(api):
    client, tmp_path = api
    result = result_for(search(client, "chronicle"), "The Irregular Chronicle")
    opened = open_listing(client, result["provenance"][0])
    assert opened.status_code == 200, opened.text
    body = opened.json()
    assert body["work_id"] and body["track_id"] and body["details"] == "fetched" and body["catalog"] == "refreshed"
    details = client.get(f"/api/works/{body['work_id']}", params={"track_id": body["track_id"]}).json()
    assert details["selected_track_id"] == body["track_id"]
    assert len(details["units"]) == 9
    assert details["tracks"][0]["source_id"] == TS and details["tracks"][0]["language"] == "en"
    assert details["cover_url"] == result["cover_url"]
    assert durable(tmp_path)["source_listings"] == 1


def test_opening_one_provenance_leaves_everything_else_unbound(api):
    client, tmp_path = api
    results = search(client, "a")                          # several unrelated works
    assert len(results["results"]) > 1
    chosen = result_for(results, "The Irregular Chronicle")["provenance"][0]
    open_listing(client, chosen)
    with closing(sqlite3.connect(tmp_path / "data" / "oneshelf.db")) as conn:
        keys = [r[0] for r in conn.execute("SELECT source_listing_key FROM source_listings")]
        mappings = conn.execute("SELECT count(*) FROM work_mappings").fetchone()[0]
    assert keys == ["irregular"] and mappings == 0


def test_opening_again_reuses_the_same_work_and_track(api):
    client, tmp_path = api
    provenance = result_for(search(client, "chronicle"), "The Irregular Chronicle")["provenance"][0]
    first, second = open_listing(client, provenance).json(), open_listing(client, provenance).json()
    assert (first["work_id"], first["track_id"]) == (second["work_id"], second["track_id"])
    assert second["catalog"] == "present"                  # units already there: the source is not asked again
    assert durable(tmp_path)["works"] == 1 and durable(tmp_path)["source_tracks"] == 1


def test_opening_second_edition_from_same_source_loads_its_own_catalog(api):
    client, _ = api
    first = client.post("/api/listings/open", json={"source_id": TS, "listing_key": "irregular",
                "title": "The Irregular Chronicle", "language": "en", "content_type": "manga"}).json()
    second = client.post("/api/listings/open", json={"source_id": TS, "listing_key": "big",
                "title": "A Very Long Saga", "language": "en", "content_type": "manga",
                "work_id": first["work_id"]}).json()
    assert second["track_id"] != first["track_id"]
    assert second["catalog"] == "refreshed"
    work = client.get(f"/api/works/{first['work_id']}", params={"track_id": second["track_id"]}).json()
    assert len(work["units"]) == 300
    assert len(work["tracks"]) == 2
    editions = {track["id"]: (track["listing_title"], track["listing_key"]) for track in work["tracks"]}
    assert editions == {first["track_id"]: ("The Irregular Chronicle", "irregular"),
                        second["track_id"]: ("A Very Long Saga", "big")}


def test_unlinked_source_track_cannot_refresh_from_old_listing(api):
    client, _ = api
    opened = client.post("/api/listings/open", json={"source_id": TS, "listing_key": "irregular",
                "title": "The Irregular Chronicle", "language": "en"}).json()
    client.post("/api/mappings/unlink", json={"listing_id": opened["listing_id"]})
    response = client.post(f"/api/tracks/{opened['track_id']}/catalog/refresh")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "NO_LISTING"
    work = client.get(f"/api/works/{opened['work_id']}").json()
    archived = next(track for track in work["tracks"] if track["id"] == opened["track_id"])
    assert (archived["listing_id"], archived["listing_title"], archived["listing_key"]) == (
        None, "The Irregular Chronicle", "irregular")
    unit_id = work["units"][0]["id"]
    assert client.get(f"/api/reader/units/{unit_id}/pages").status_code == 404
    assert client.post("/api/downloads", json={"unit_ids": [unit_id]}).status_code == 422


def test_opening_a_live_listing_uses_the_work_the_reader_chose(api):
    from oneshelf.domain.clock import utcnow_iso
    from oneshelf.domain.ids import new_id

    client, tmp_path = api
    work_id, now = new_id(), utcnow_iso()
    conn = client.app.state.services.conn
    conn.execute("INSERT INTO works (id, display_title, content_type, content_type_source, created_at, updated_at)"
                 " VALUES (?,?,?,?,?,?)", (work_id, "The Irregular Chronicle", "manga", "user", now, now))
    before = durable(tmp_path)["works"]
    provenance = result_for(search(client, "chronicle"), "The Irregular Chronicle")["provenance"][0]
    opened = open_listing(client, provenance, work_id=work_id)
    assert opened.status_code == 200, opened.text
    body = opened.json()
    assert body["work_id"] == work_id
    assert durable(tmp_path)["works"] == before
    details = client.get(f"/api/works/{work_id}", params={"track_id": body["track_id"]}).json()
    assert len(details["units"]) == 9


def test_opening_cannot_bind_a_listing_to_a_nonexistent_work(api):
    client, tmp_path = api
    provenance = result_for(search(client, "chronicle"), "The Irregular Chronicle")["provenance"][0]
    before = durable(tmp_path)
    response = open_listing(client, provenance, work_id="does-not-exist")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "WORK_NOT_FOUND"
    assert durable(tmp_path) == before


def test_the_language_chosen_is_the_track_created(api):
    client, _ = api
    result = result_for(search(client, "القمر"), "حكاية القمر")
    body = open_listing(client, result["provenance"][0]).json()
    track = client.get(f"/api/works/{body['work_id']}").json()["tracks"][0]
    assert (track["source_id"], track["language"], track["unit_count"]) == (TS, "ar", 3)


def test_an_empty_source_track_can_find_and_open_a_reading_language(api, monkeypatch):
    from oneshelf.plugins.results import WorkDetails

    client, _ = api
    bound = client.post("/api/listings/bind", json={
        "source_id": TS, "listing_key": "irregular", "title": "The Irregular Chronicle",
        "language": "ja", "content_type": "manga",
    }).json()
    source = client.app.state.services.source_service
    original_run = source.run

    async def work_with_translations(plugin_id, capability, inputs, **kwargs):
        if capability == "work":
            return WorkDetails(title="The Irregular Chronicle", available_languages=["en", "fr"])
        return await original_run(plugin_id, capability, inputs, **kwargs)

    monkeypatch.setattr(source, "run", work_with_translations)
    response = client.get(f"/api/tracks/{bound['track_id']}/languages")
    assert response.status_code == 200, response.text
    assert response.json() == {
        "source_id": TS, "listing_key": "irregular", "title": "The Irregular Chronicle",
        "content_type": "manga", "languages": ["en", "fr"],
    }
    chosen = client.post("/api/listings/open", json={
        "source_id": TS, "listing_key": "irregular", "title": "The Irregular Chronicle",
        "language": "en", "content_type": "manga",
    }).json()
    assert chosen["work_id"] == bound["work_id"]
    assert chosen["track_id"] != bound["track_id"]
    assert chosen["catalog"] == "refreshed"
    details = client.get(f"/api/works/{bound['work_id']}", params={"track_id": chosen["track_id"]}).json()
    assert len(details["units"]) == 9
    assert {track["language"] for track in details["tracks"]} == {"ja", "en"}


def test_an_opened_unit_opens_in_the_reader(api):
    client, _ = api
    body = open_listing(client, result_for(search(client, "chronicle"), "The Irregular Chronicle")["provenance"][0]).json()
    unit = client.get(f"/api/works/{body['work_id']}").json()["units"][1]
    pages = client.get(f"/api/reader/units/{unit['id']}/pages")
    assert pages.status_code == 200 and pages.json()["pages"]
    page = client.get(f"/api/reader/units/{unit['id']}/pages/1")
    assert page.status_code == 200 and page.content[:4] == b"\x89PNG"


def test_a_catalogue_that_needs_a_session_still_opens_the_work(api):
    client, _ = api
    result = result_for(search(client, "members"), "Members Only")
    body = open_listing(client, result["provenance"][0])
    assert body.status_code == 200
    assert body.json()["work_id"] and body.json()["catalog"] == "session_required"


def test_opening_reports_an_incomplete_catalogue_without_claiming_chapters(api, monkeypatch):
    from oneshelf.plugins.results import Evidence, Issue, ListResult, UnitDescriptor

    client, _ = api
    source = client.app.state.services.source_service
    original_run = source.run

    async def partial_catalog(plugin_id, capability, inputs, **kwargs):
        if capability == "catalog":
            return ListResult("catalog", [UnitDescriptor("first", 0, "Chapter 1")], False,
                              Evidence(pages=1, issues=[Issue("server_error", "HTTP 502")]))
        return await original_run(plugin_id, capability, inputs, **kwargs)

    monkeypatch.setattr(source, "run", partial_catalog)
    provenance = result_for(search(client, "chronicle"), "The Irregular Chronicle")["provenance"][0]
    opened = open_listing(client, provenance)
    assert opened.status_code == 200, opened.text
    body = opened.json()
    assert body["catalog"] == "incomplete" and body["catalog_reason"] == "server_error"
    assert client.get(f"/api/works/{body['work_id']}").json()["units"] == []


def test_open_refuses_a_source_that_is_not_installed(api):
    client, _ = api
    response = client.post("/api/listings/open", json={"source_id": "oneshelf.nope", "listing_key": "x", "title": "X"})
    assert response.status_code == 409


# -- covers: stored with the listing, chosen for presentation, never identity ----------------------------------

def test_a_known_cover_is_not_erased_by_a_result_without_one(db):
    listing = LiveListing(TS, "irregular", "The Irregular Chronicle", cover_url=COVER)
    persist_listing(db, listing)
    persist_listing(db, LiveListing(TS, "irregular", "The Irregular Chronicle"))
    assert db.execute("SELECT cover_url FROM source_listings").fetchone()[0] == COVER
    persist_listing(db, LiveListing(TS, "irregular", "The Irregular Chronicle", cover_url=COVER + "?v=2"))
    assert db.execute("SELECT cover_url FROM source_listings").fetchone()[0] == COVER + "?v=2"


def test_covers_never_group_or_split_results(db):
    same_cover = "http://cdn.testsource.example/covers/shared.png"
    groups = group_results(db, [
        LiveListing(TS, "a", "Alpha Story", cover_url=same_cover),
        LiveListing(TS, "b", "Beta Story", cover_url=same_cover),                 # same cover, different work
        LiveListing("oneshelf.other", "a2", "Alpha Story", cover_url="http://x.example/other.png"),
    ], profile_id=FIRST)
    assert sorted(len(g.provenance) for g in groups) == [1, 2]
    alpha = next(g for g in groups if g.title == "Alpha Story")
    assert [p.cover_url for p in alpha.provenance] == [same_cover, "http://x.example/other.png"]


def test_work_details_follow_the_selected_tracks_cover(api):
    client, _ = api
    irregular = result_for(search(client, "chronicle"), "The Irregular Chronicle")
    opened = open_listing(client, irregular["provenance"][0]).json()
    other_cover = f"/api/covers?source={TS}&url={quote('http://cdn.testsource.example/covers/arabic.png', safe='')}"
    second = client.post("/api/listings/bind", json={
        "source_id": TS, "listing_key": "arabic", "title": "حكاية القمر", "language": "ar",
        "work_id": opened["work_id"], "cover_url": other_cover}).json()
    first_view = client.get(f"/api/works/{opened['work_id']}", params={"track_id": opened["track_id"]}).json()
    second_view = client.get(f"/api/works/{opened['work_id']}", params={"track_id": second["track_id"]}).json()
    assert first_view["cover_url"] == irregular["cover_url"]
    assert second_view["cover_url"] == other_cover


def test_shelf_and_home_show_the_known_cover(api):
    client, _ = api
    irregular = result_for(search(client, "chronicle"), "The Irregular Chronicle")
    opened = open_listing(client, irregular["provenance"][0]).json()
    assert client.post(f"/api/shelf/{opened['work_id']}", json={}).status_code in (200, 201)
    entry = client.get("/api/shelf").json()["entries"][0]
    assert entry["cover_url"] == irregular["cover_url"]
    home = client.get("/api/home").json()
    assert home["recently_added"][0]["cover_url"] == irregular["cover_url"]


def test_a_work_with_no_known_cover_has_none(api):
    client, _ = api
    bound = client.post("/api/listings/bind", json={"source_id": TS, "listing_key": "manual", "title": "The Manual",
                                                    "language": "en"}).json()
    assert client.get(f"/api/works/{bound['work_id']}").json()["cover_url"] is None


# -- the cover route: the source's network policy, an image, and nothing else -----------------------------------

def test_a_cover_is_served_same_origin_as_a_safe_image(api):
    client, _ = api
    response = cover_request(client, COVER)
    assert response.status_code == 200 and response.content[:4] == b"\x89PNG"
    assert response.headers["content-type"] == "image/png"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in response.headers["content-security-policy"]
    assert response.headers["cross-origin-resource-policy"] == "same-origin"


@pytest.mark.parametrize("url", [
    "http://unapproved.example/cover.png",                    # outside the plugin's domains and CDNs
    "http://127.0.0.1/cover.png",                             # loopback literal
    "http://169.254.169.254/latest/meta-data",                # link-local metadata
    "http://10.0.0.8/cover.png",                              # private network
    "http://testsource.example/redirect-out",                 # an allowed host redirecting away
])
def test_a_cover_cannot_leave_the_sources_network_policy(api, url):
    client, _ = api
    assert cover_request(client, url).status_code in (403, 404, 502)


@pytest.mark.parametrize("path", ["/media/html-as-image.png", "/media/corrupt.png"])
def test_something_that_is_not_an_image_is_refused(api, path):
    client, _ = api
    assert cover_request(client, f"http://testsource.example{path}").status_code == 415


def test_an_oversized_cover_is_refused(api, monkeypatch):
    from oneshelf.api import covers
    monkeypatch.setattr(covers, "MAX_COVER_BYTES", 64)
    client, _ = api
    assert cover_request(client, COVER).status_code == 413


@pytest.mark.parametrize("url", ["file:///etc/passwd", "javascript:alert(1)", "ftp://cdn.testsource.example/x.png", ""])
def test_only_web_addresses_are_accepted(api, url):
    client, _ = api
    assert cover_request(client, url).status_code == 422


def test_an_unknown_source_has_no_covers(api):
    client, _ = api
    assert cover_request(client, COVER, source="oneshelf.nope").status_code == 404


def test_another_site_cannot_use_the_library_to_fetch_images(api):
    client, _ = api
    assert cover_request(client, COVER, **{"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert cover_request(client, COVER, **{"Sec-Fetch-Site": "same-origin"}).status_code == 200


# -- a source that cannot answer never costs the person the Work (found in the real-browser check) -------------

def test_a_source_that_cannot_answer_still_leaves_an_openable_work(api):
    client, _ = api
    response = client.post("/api/listings/open", json={"source_id": TS, "listing_key": "no-such-work",
                                                       "title": "Gone Upstream", "language": "en"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["details"], body["catalog"]) == ("failed", "failed")
    assert client.get(f"/api/works/{body['work_id']}").status_code == 200


def test_a_transport_failure_during_open_is_reported_not_raised(api, monkeypatch):
    from oneshelf.net.http import FetchFailed
    client, _ = api
    service = client.app.state.services.source_service
    original = service.run

    async def flaky(plugin_id, capability, inputs, **kwargs):
        if capability == "catalog":
            raise FetchFailed("SocketTimeoutError: Timeout on reading data from socket")
        return await original(plugin_id, capability, inputs, **kwargs)

    monkeypatch.setattr(service, "run", flaky)
    response = client.post("/api/listings/open", json={"source_id": TS, "listing_key": "irregular",
                                                       "title": "The Irregular Chronicle", "language": "en"})
    assert response.status_code == 200 and response.json()["catalog"] == "failed"


def test_a_single_document_capability_reports_page_failures_as_capability_errors(api):
    """The runtime's contract is CapabilityError; its private page failure used to escape it as a 500."""
    client, _ = api
    response = client.post("/api/resolve-url", json={"url": "http://testsource.example/work/no-such-work"})
    assert response.status_code == 502, response.text
    assert response.json()["error"]["category"] == "not_found"          # the reason, beside the sentence


def test_opening_asks_for_details_and_catalogue_together(api, monkeypatch):
    # Asked one after the other, the catalogue waited for the details and then for the source's rate: opening
    # a 3asq manga took 12 s (measured 2026-11-09). Asked together, the slower of the two sets the wait.
    import asyncio
    import time

    client, _ = api
    provenance = result_for(search(client, "chronicle"), "The Irregular Chronicle")["provenance"][0]
    service = client.app.state.services.source_service
    real_run = service.run
    running = {"now": 0, "peak": 0}

    async def slow_run(plugin_id, capability, inputs, **kw):
        if capability not in ("work", "catalog"):
            return await real_run(plugin_id, capability, inputs, **kw)
        running["now"] += 1
        running["peak"] = max(running["peak"], running["now"])
        try:
            await asyncio.sleep(0.3)
            return await real_run(plugin_id, capability, inputs, **kw)
        finally:
            running["now"] -= 1

    monkeypatch.setattr(service, "run", slow_run)
    started = time.monotonic()
    opened = open_listing(client, provenance).json()
    assert opened["details"] == "fetched" and opened["catalog"] == "refreshed"
    assert running["peak"] == 2 and time.monotonic() - started < 0.55


def test_a_deferred_open_returns_before_the_source_answers_and_says_when_details_arrive(api, monkeypatch):
    # Even asked together, a source that wants three seconds between requests kept the card busy for 13 s
    # (3asq, measured 2026-11-09). Deferred, opening binds the listing and returns at once; the Work page then
    # asks for the catalogue itself, and the details announce themselves when they are saved.
    import asyncio
    import time

    client, _ = api
    provenance = result_for(search(client, "chronicle"), "The Irregular Chronicle")["provenance"][0]
    service = client.app.state.services.source_service
    real_run = service.run
    asked = []

    async def slow_run(plugin_id, capability, inputs, **kw):
        if capability in ("work", "catalog"):
            asked.append(capability)
            await asyncio.sleep(0.5)
        return await real_run(plugin_id, capability, inputs, **kw)

    published = []
    bus = client.app.state.bus
    real_publish = bus.publish
    monkeypatch.setattr(service, "run", slow_run)
    monkeypatch.setattr(bus, "publish", lambda kind, data, *, profile_id: (
        published.append((kind, data)), real_publish(kind, data, profile_id=profile_id))[1])

    started = time.monotonic()
    opened = open_listing(client, provenance, defer=True)
    assert opened.status_code == 200, opened.text
    body = opened.json()
    assert time.monotonic() - started < 0.3
    assert body["details"] == "pending" and body["catalog"] == "deferred"
    assert client.get(f"/api/works/{body['work_id']}", params={"track_id": body["track_id"]}).json()["units"] == []

    deadline = time.monotonic() + 5
    while ("work.changed", {"work_id": body["work_id"]}) not in published and time.monotonic() < deadline:
        time.sleep(0.05)
    assert ("work.changed", {"work_id": body["work_id"]}) in published
    assert asked == ["work"]          # the catalogue is the Work page's to ask for, not the open's
