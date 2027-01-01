"""Downloads and Reader API against the live Test Source (Master §16, §19, §26, §27; INV-07, INV-23)."""
import asyncio
import threading
import time

import pytest
from starlette.testclient import TestClient

from oneshelf.api.app import AppConfig, create_app
from testsource.build import build_package
from testsource.server import TestSourceServer

TS = "oneshelf.test-source"


@pytest.fixture
def api(tmp_path):
    ready, stop, holder = threading.Event(), threading.Event(), {}

    def serve():
        async def main():
            async with TestSourceServer() as server:
                holder["server"] = server
                ready.set()
                while not stop.is_set():
                    await asyncio.sleep(0.05)
        asyncio.run(main())

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    assert ready.wait(10)
    config = AppConfig.from_env({
        "ONESHELF_DATA_DIR": str(tmp_path / "data"), "ONESHELF_ALLOWED_HOSTS": "testserver",
        "ONESHELF_SESSION_KEY_FILE": str(tmp_path / "keys" / "session.key"),
        "ONESHELF_DEV_TEST_SOURCE": "1", "ONESHELF_DEV_TEST_SOURCE_ADDRESS": f"127.0.0.1:{holder['server'].port}",
    })
    with TestClient(create_app(config), client=("127.0.0.1", 50000)) as client:
        data = build_package(tmp_path / "ts.osp").read_bytes()
        review = client.post("/api/sources/uploads", content=data,
                             headers={"Content-Type": "application/octet-stream"}).json()
        client.post("/api/sources/install", json={"upload_id": review["upload_id"],
                                                  "approved_permissions": review["permissions"]})
        client.post("/api/storage/roots", json={"name": "Library", "path": str(tmp_path / "library")}) \
            if False else None
        yield client, tmp_path
    stop.set()
    thread.join(10)


def prepare(client, tmp_path, listing_key="irregular", title="The Irregular Chronicle", content_type="manga"):
    """Register a storage root directly, bind the listing and refresh its catalog."""
    from oneshelf.db.connection import open_database
    from oneshelf.storage.roots import list_roots, register_root

    library = tmp_path / "library"
    library.mkdir(exist_ok=True)
    with open_database(tmp_path / "data" / "oneshelf.db") as conn:
        if not list_roots(conn):
            register_root(conn, "Library", library)
    bound = client.post("/api/listings/bind", json={"source_id": TS, "listing_key": listing_key, "title": title,
                                                    "language": "en", "content_type": content_type}).json()
    client.post(f"/api/tracks/{bound['track_id']}/catalog/refresh")
    return bound


def unit_ids(client, tmp_path, keys):
    from oneshelf.db.connection import open_database

    with open_database(tmp_path / "data" / "oneshelf.db") as conn:
        return [conn.execute("SELECT id FROM reading_units WHERE source_unit_key = ?", (k,)).fetchone()[0] for k in keys]


def wait_for_state(client, batch_id, state, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        body = client.get(f"/api/downloads/{batch_id}").json()
        if body["state"] == state:
            return body
        time.sleep(0.2)
    raise AssertionError(f"batch stayed in {body['state']!r}")


def test_enqueue_and_complete_a_download_then_read_it_locally(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    units = unit_ids(client, tmp_path, ["irr-1"])
    batch = client.post("/api/downloads", json={"unit_ids": units}).json()
    assert batch["state"] in ("active", "completed")
    done = wait_for_state(client, batch["batch_id"], "completed")
    assert done["completed"] == 1 and done["failed"] == 0

    pages = client.get(f"/api/reader/units/{units[0]}/pages").json()
    assert len(pages["pages"]) == 3
    page = client.get(f"/api/reader/units/{units[0]}/pages/1")
    assert page.status_code == 200 and page.headers["x-oneshelf-origin"] == "local"
    assert "sandbox" in page.headers["content-security-policy"] and page.headers["x-content-type-options"] == "nosniff"
    assert page.content[:8] == b"\x89PNG\r\n\x1a\n"


def test_reading_online_is_not_a_download(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    units = unit_ids(client, tmp_path, ["irr-2"])
    page = client.get(f"/api/reader/units/{units[0]}/pages/1")
    assert page.status_code == 200 and page.headers["x-oneshelf-origin"] == "online"
    again = client.get(f"/api/reader/units/{units[0]}/pages/1")
    assert again.headers["x-oneshelf-origin"] == "cache"
    assert client.get("/api/downloads").json()["batches"] == []   # INV-07


def test_reading_ahead_is_asked_for_and_never_waited_for(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    unit = unit_ids(client, tmp_path, ["irr-1"])[0]
    assert client.post(f"/api/reader/units/{unit}/read-ahead", json={"page": 2, "limit": 1}).status_code == 202
    deadline = time.monotonic() + 10
    while client.get(f"/api/reader/units/{unit}/pages/2?prefetch=1").headers["X-OneShelf-Origin"] != "cache":
        assert time.monotonic() < deadline
    assert client.post("/api/reader/units/nope/read-ahead", json={}).status_code == 404
    assert client.post(f"/api/reader/units/{unit}/read-ahead", json={"page": 0}).status_code == 422


def test_i73_reader_page_indices_are_one_based_over_http(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    unit = unit_ids(client, tmp_path, ["irr-1"])[0]
    for index in (1, 2):
        assert client.get(f"/api/reader/units/{unit}/pages/{index}").status_code == 200
    for index in (0, -1, -8, 4):
        response = client.get(f"/api/reader/units/{unit}/pages/{index}")
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "PAGE_NOT_FOUND"


def test_what_shows_reading_progress_waits_for_a_position_being_saved(api, monkeypatch):
    """The position is written off the event loop; going back to the Work right after a page turn still shows it."""
    from oneshelf.reader import service as reader_module
    client, tmp_path = api
    prepare(client, tmp_path)
    unit = unit_ids(client, tmp_path, ["irr-1"])[0]
    work = client.get(f"/api/reader/units/{unit}/context").json()["work_id"]
    in_worker, writing = reader_module.in_worker, threading.Event()

    async def slow(conn, function):
        writing.set()
        await asyncio.sleep(0.2)
        return await in_worker(conn, function)

    monkeypatch.setattr(reader_module, "in_worker", slow)
    for path, shown in ((f"/api/works/{work}", lambda body: next(u for u in body["units"] if u["id"] == unit)["fraction"]),
                        (f"/api/reader/units/{unit}/progress", lambda body: body["fraction"])):
        for fraction in (0.25, 0.5):
            writing.clear()
            saving = threading.Thread(target=client.post, args=(f"/api/reader/units/{unit}/progress",),
                                      kwargs={"json": {"locator": {"page": 2}, "fraction": fraction}})
            saving.start()
            assert writing.wait(5)
            assert shown(client.get(path).json()) == fraction
            saving.join()


def test_progress_endpoints_and_stale_writes(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    unit = unit_ids(client, tmp_path, ["irr-1"])[0]
    first = client.post(f"/api/reader/units/{unit}/progress", json={"locator": {"page": 2}, "fraction": 0.2}).json()
    assert first["read_state"] == "partial" and first["revision"] == 1
    stale = client.post(f"/api/reader/units/{unit}/progress",
                        json={"locator": {"page": 1}, "fraction": 0.1, "revision": 0})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "STALE_PROGRESS"
    assert client.post(f"/api/reader/units/{unit}/mark-unread").json()["read_state"] == "unread"


def test_auto_download_stays_off_by_default(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    unit = unit_ids(client, tmp_path, ["irr-2"])[0]
    body = client.post(f"/api/reader/units/{unit}/engagement", json={"fraction": 0.9, "interacted": True}).json()
    assert body["queued"] == [] and client.get("/api/downloads").json()["batches"] == []


def test_batch_controls_and_history_clearing(api):
    client, tmp_path = api
    bound = prepare(client, tmp_path)
    units = unit_ids(client, tmp_path, ["irr-1", "irr-2", "irr-3"])
    batch = client.post("/api/downloads", json={"unit_ids": units}).json()
    client.post(f"/api/downloads/{batch['batch_id']}/pause")
    paused = client.get(f"/api/downloads/{batch['batch_id']}").json()
    assert paused["state"] == "paused"
    client.post(f"/api/downloads/{batch['batch_id']}/resume")
    done = wait_for_state(client, batch["batch_id"], "completed")
    assert done["completed"] == 3

    removed = client.delete("/api/downloads/history").json()["removed"]
    assert removed == 3
    # The finished batch leaves the Downloads list too: clearing used to empty a table that list never read,
    # so every finished download stayed on screen (found 2026-11-09).
    assert client.get("/api/downloads").json()["batches"] == []
    page = client.get(f"/api/reader/units/{units[0]}/pages/1")
    assert page.status_code == 200 and page.headers["x-oneshelf-origin"] == "local"  # content survived (INV-23)


def test_download_settings_are_the_ones_the_engine_actually_reads(api):
    """§19, §16.6, §14: Settings shows knobs the engine honours — nothing invented in the UI."""
    client = api[0] if isinstance(api, tuple) else api

    defaults = client.get("/api/downloads/settings")
    assert defaults.status_code == 200, defaults.text
    body = defaults.json()
    assert body["auto_download"] == {"enabled": False, "mode": "current", "read_ahead": 5, "threshold": 0.12}
    assert body["keep_partial_on_cancel"] is False
    assert body["extraction"]["mode"] == "preferred_ask"

    changed = client.post("/api/downloads/settings", json={
        "auto_download": {"enabled": True, "mode": "read_ahead", "read_ahead": 3},
        "keep_partial_on_cancel": True,
        "extraction": {"method": "direct", "mode": "strict"},
    })
    assert changed.status_code == 200, changed.text
    again = client.get("/api/downloads/settings").json()
    assert again["auto_download"] == {"enabled": True, "mode": "read_ahead", "read_ahead": 3, "threshold": 0.12}
    assert again["keep_partial_on_cancel"] is True
    assert again["extraction"]["method"] == "direct" and again["extraction"]["mode"] == "strict"

    assert client.post("/api/downloads/settings",
                       json={"extraction": {"method": "telepathy"}}).status_code == 422
    assert client.post("/api/downloads/settings",
                       json={"auto_download": {"read_ahead": 99}}).status_code == 422


@pytest.mark.parametrize("limit", [-1, 0, 1000000])
def test_i86_download_batch_listing_rejects_unbounded_or_invalid_limits(api, limit):
    client, _ = api
    assert client.get(f"/api/downloads?limit={limit}").status_code == 422


def test_reordering_a_queue_reaches_the_engine(api):
    """§16.1: a reader can reorder a queue. The endpoint was unreachable behind `{action}` (I-15)."""
    client, tmp_path = api
    prepare(client, tmp_path)
    units = unit_ids(client, tmp_path, ["irr-1", "irr-2", "irr-3"])
    batch = client.post("/api/downloads", json={"unit_ids": units}).json()
    client.post(f"/api/downloads/{batch['batch_id']}/pause")

    jobs = client.get(f"/api/downloads/{batch['batch_id']}").json()["jobs"]
    reversed_ids = [job["id"] for job in jobs][::-1]

    response = client.post(f"/api/downloads/{batch['batch_id']}/reorder", json={"job_ids": reversed_ids})
    assert response.status_code == 200, response.text
    assert response.json().get("error") is None

    after = [job["id"] for job in client.get(f"/api/downloads/{batch['batch_id']}").json()["jobs"]]
    assert after == reversed_ids


def test_i103_a_unit_lists_the_formats_its_source_offers(api):
    """§22, §41.3: the formats on offer, which of them OneShelf can keep, and which are already here."""
    client, tmp_path = api
    from .test_open_and_covers import open_listing, result_for, search
    work_id = open_listing(client, result_for(search(client, "editions"), "A Book in Two Editions")["provenance"][0]).json()["work_id"]
    unit = client.get(f"/api/works/{work_id}").json()["units"][0]["id"]
    offered = client.get(f"/api/reading-units/{unit}/formats")
    assert offered.status_code == 200, offered.text
    assert offered.json()["formats"] == [{"format": "pdf", "variant": None, "size_bytes": None, "supported": True,
                                          "downloaded": False},
                                         {"format": "epub", "variant": None, "size_bytes": 50_000_000,
                                          "supported": True, "downloaded": False}]
    assert client.post("/api/downloads", json={"unit_ids": [unit], "formats": ["azw3"]}).status_code == 422
    assert client.get("/api/reading-units/nope/formats").status_code == 404


def test_i107_a_disabled_source_is_reported_as_unavailable_not_as_download_only(api):
    """§26.21, §46: say what happened — the source is off — instead of asking for a download."""
    client, tmp_path = api
    from .test_open_and_covers import open_listing, result_for, search
    work_id = open_listing(client, result_for(search(client, "chronicle"), "The Irregular Chronicle")["provenance"][0]).json()["work_id"]
    unit = client.get(f"/api/works/{work_id}").json()["units"][1]["id"]
    assert client.post(f"/api/sources/{TS}/disable").status_code == 200
    pages = client.get(f"/api/reader/units/{unit}/pages")
    assert pages.status_code == 409 and pages.json()["error"]["code"] == "SOURCE_UNAVAILABLE"
    assert client.get(f"/api/reader/units/{unit}/pages/1").json()["error"]["code"] == "SOURCE_UNAVAILABLE"



def test_clearing_history_keeps_a_batch_that_is_still_working(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    units = unit_ids(client, tmp_path, ["irr-1", "irr-2"])
    batch = client.post("/api/downloads", json={"unit_ids": units}).json()
    client.post(f"/api/downloads/{batch['batch_id']}/pause")
    client.delete("/api/downloads/history")
    assert [b["batch_id"] for b in client.get("/api/downloads").json()["batches"]] == [batch["batch_id"]]


def _register_root(tmp_path):
    from oneshelf.db.connection import open_database
    from oneshelf.storage.roots import list_roots, register_root

    library = tmp_path / "library"
    library.mkdir(exist_ok=True)
    with open_database(tmp_path / "data" / "oneshelf.db") as conn:
        if not list_roots(conn):
            register_root(conn, "Library", library)


def _search_result(client, q, title):
    import json as _json
    raw = client.get("/api/search", params={"q": q}).text
    final = _json.loads([l for l in raw.splitlines() if l.startswith("data: ")][-1][6:])
    return next(r for r in final["results"] if r["title"] == title)


def test_a_search_result_downloads_whole_in_one_tap(api):
    # A result could only be downloaded after opening it and finding the chapters (asked for 2026-11-09):
    # one tap now binds the listing, brings its catalogue and queues everything not already here.
    client, tmp_path = api
    _register_root(tmp_path)
    result = _search_result(client, "chronicle", "The Irregular Chronicle")
    provenance = result["provenance"][0]
    assert provenance["downloadable"] is True
    body = {k: provenance[k] for k in ("source_id", "listing_key", "title", "url", "language")}
    first = client.post("/api/listings/download", json=body)
    assert first.status_code == 200, first.text
    queued = first.json()
    assert queued["work_id"] and queued["track_id"] and queued["queued"] == 9 and len(queued["batch_ids"]) == 1
    done = wait_for_state(client, queued["batch_ids"][0], "completed")
    assert done["completed"] == 9
    again = client.post("/api/listings/download", json=body).json()
    assert again["queued"] == 0 and again["batch_ids"] == []      # nothing downloaded twice


def test_one_tap_download_says_when_there_is_nowhere_to_keep_files(api):
    client, _ = api
    provenance = _search_result(client, "chronicle", "The Irregular Chronicle")["provenance"][0]
    body = {k: provenance[k] for k in ("source_id", "listing_key", "title", "url", "language")}
    response = client.post("/api/listings/download", json=body)
    assert response.status_code == 409 and response.json()["error"]["code"] == "NO_STORAGE_LOCATION"


def test_going_back_to_a_page_costs_no_bytes(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    unit = unit_ids(client, tmp_path, ["irr-1"])[0]
    url = f"/api/reader/units/{unit}/pages/1"
    first = client.get(url)
    etag = first.headers["ETag"]
    assert "stale-while-revalidate" in first.headers["Cache-Control"] and "private" in first.headers["Cache-Control"]
    for sent in (etag, f'W/{etag}, "other"'):
        same = client.get(url, headers={"If-None-Match": sent})
        assert same.status_code == 304 and same.content == b"" and same.headers["ETag"] == etag
        assert "sandbox" in same.headers["Content-Security-Policy"]
    other = client.get(url, headers={"If-None-Match": '"another page"'})
    assert other.status_code == 200 and other.content == first.content and other.headers["ETag"] == etag
    assert client.get(f"/api/reader/units/{unit}/pages/2").status_code == 200


def test_a_downloaded_page_that_was_replaced_is_sent_again(api):
    import os

    client, tmp_path = api
    prepare(client, tmp_path)
    unit = unit_ids(client, tmp_path, ["irr-1"])[0]
    client.post("/api/downloads", json={"unit_ids": [unit]})
    deadline = time.monotonic() + 20
    url = f"/api/reader/units/{unit}/pages/1"
    while (first := client.get(url)).headers["X-OneShelf-Origin"] != "local":
        assert time.monotonic() < deadline
        time.sleep(0.05)
    sent = {"If-None-Match": first.headers["ETag"]}
    assert client.get(url, headers=sent).status_code == 304
    file = next((tmp_path / "library").rglob("*.cbz"))
    os.utime(file, ns=(1, 1))                                # another file under the same name
    again = client.get(url, headers=sent)
    assert again.status_code == 200 and again.headers["ETag"] != first.headers["ETag"]


def test_read_ahead_takes_how_much_of_the_next_unit_to_have_ready(api):
    client, tmp_path = api
    prepare(client, tmp_path)
    unit, following = unit_ids(client, tmp_path, ["irr-1", "irr-2"])
    path = f"/api/reader/units/{unit}/read-ahead"
    for wrong in (-1, 4, "many"):
        assert client.post(path, json={"next_pages": wrong}).status_code == 422
    assert client.post(path, json={"page": 1, "next_pages": 1}).status_code == 202
    deadline = time.monotonic() + 10
    while client.get(f"/api/reader/units/{following}/pages/1?prefetch=1").headers["X-OneShelf-Origin"] != "cache":
        assert time.monotonic() < deadline
