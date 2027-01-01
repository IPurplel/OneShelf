"""C6 gate through the API: Shelf, Follow, notifications and health (Master §20-§23, §30, §44)."""
import asyncio
import threading
import time

import aiohttp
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
            async with TestSourceServer(scenario=None) as server:
                server.scenario.big_collapsed = True   # start small so growth produces new releases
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
        yield client, holder["server"], tmp_path
    stop.set()
    thread.join(10)


def control(server, **changes):
    async def send():
        async with aiohttp.ClientSession() as s:
            async with s.post(f"http://127.0.0.1:{server.port}/__control", json=changes) as r:
                assert r.status == 200
    asyncio.run(send())


def bind(client, listing_key, title, content_type="manhwa"):
    return client.post("/api/listings/bind", json={"source_id": TS, "listing_key": listing_key, "title": title,
                                                   "language": "en", "content_type": content_type}).json()


def test_i72_manual_check_all_ignores_due_time_without_changing_scheduler(api):
    client, _, _ = api
    assert client.post("/api/follows/check-all").json() == {"checked": []}
    works = [bind(client, key, title) for key, title in (("irregular", "First"), ("paged", "Second"))]
    for work in works:
        client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
        client.post(f"/api/follows/{work['work_id']}", json={
            "language": "en", "source_id": TS, "track_id": work["track_id"]})
    runner = client.app.state.services.follow_runner
    assert runner.follows.due_tracks() == []
    assert asyncio.run(runner.check_all()) == []
    manual = client.post("/api/follows/check-all")
    assert manual.status_code == 200
    assert {row["work_id"] for row in manual.json()["checked"]} == {work["work_id"] for work in works}
    assert all(row["state"] == "up_to_date" for row in manual.json()["checked"])
    assert runner.follows.due_tracks() == []
    client.app.state.services.conn.execute("UPDATE source_tracks SET listing_id = NULL WHERE id = ?",
                                           (works[0]["track_id"],))
    partial = client.post("/api/follows/check-all").json()["checked"]
    assert {row["work_id"]: row["state"] for row in partial} == {
        works[0]["work_id"]: "degraded", works[1]["work_id"]: "up_to_date"}


def test_shelf_actions_and_views(api):
    client, _, _ = api
    bound = bind(client, "irregular", "The Irregular Chronicle", content_type="manga")
    work = bound["work_id"]
    entry = client.post(f"/api/shelf/{work}", json={"favorite": True, "pinned": True}).json()
    assert entry["is_favorite"] and entry["is_pinned"]
    assert [e["work_id"] for e in client.get("/api/shelf?view=favorites").json()["entries"]] == [work]
    assert [e["work_id"] for e in client.get("/api/shelf?q=irregular").json()["entries"]] == [work]
    assert client.get("/api/shelf?q=مدرسة").json()["entries"] == []
    completed = client.post(f"/api/shelf/{work}", json={"completed": True}).json()
    assert completed["completed_at"] is not None
    assert [e["work_id"] for e in client.get("/api/shelf?view=completed").json()["entries"]] == [work]


def test_follow_reports_new_releases_and_notifies_without_downloading(api):
    client, server, _ = api
    bound = bind(client, "big", "A Very Long Saga")
    work, track = bound["work_id"], bound["track_id"]
    client.post(f"/api/tracks/{track}/catalog/refresh")
    followed = client.post(f"/api/follows/{work}", json={"language": "en", "source_id": TS, "track_id": track}).json()
    assert followed["baseline_units"] == 7 and followed["baseline_kind"] == "first_follow"
    assert client.post(f"/api/follows/{work}/check").json()["new_units"] == []

    control(server, big_collapsed=False)   # the source publishes the full catalog
    checked = client.post(f"/api/follows/{work}/check").json()
    assert len(checked["new_units"]) == 293 and checked["state"] == "new_releases"
    assert client.get("/api/downloads").json()["batches"] == []      # INV-09

    notifications = client.get("/api/notifications").json()
    release = next(n for n in notifications["notifications"] if n["dedupe_key"] == f"new-release:{work}")
    assert release["summary"].startswith("293 new releases")
    assert notifications["needs_attention"] == 0                      # releases are inbox items, not problems
    follow = client.get("/api/follows").json()["follows"][0]
    assert follow["state"] == "new_releases" and follow["unseen_releases"] == 293
    # Enough for a card of its own: a followed Work need not be on the shelf.
    assert follow["content_type"] == client.get(f"/api/works/{work}").json()["work"]["content_type"]
    assert "cover_url" in follow
    fresh = client.get("/api/home", params={"feeds": False}).json()["new_chapters"]
    assert [(i["work_id"], i["count"], i["newest_at"]) for i in fresh] == [(work, 293, follow["newest_release_at"])]
    client.post(f"/api/follows/{work}/seen")
    assert client.get("/api/home", params={"feeds": False}).json()["new_chapters"] == []


def test_a_notice_names_what_it_is_about_as_it_is_called_now(api):
    client, _, tmp_path = api
    bound = bind(client, "big", "A Very Long Saga")
    client.post(f"/api/tracks/{bound['track_id']}/catalog/refresh")
    (tmp_path / "shelf").mkdir()
    client.post("/api/storage/roots", json={"name": "Big disk", "path": str(tmp_path / "shelf")})
    s = client.app.state.services
    unit = s.conn.execute("SELECT id, COALESCE(display_title, raw_title) AS title, source_number FROM reading_units"
                          " WHERE track_id = ? LIMIT 1", (bound["track_id"],)).fetchone()
    root = s.conn.execute("SELECT id, name FROM storage_roots").fetchone()
    me = client.get("/api/profiles").json()["current"]

    def things_happen():
        s.notifications.download_failed(unit["id"], "old words", profile_id=me, category="transport",
                                        work_id=bound["work_id"], source_id=TS)
        s.notifications.low_storage(root["id"], free_bytes=5)
        s.notifications.reconnect_required("gone-source")
        s.conn.execute("UPDATE works SET display_title = 'Renamed' WHERE id = ?", (bound["work_id"],))

    # On the server's own thread: its connection is in no transaction of somebody else's there.
    client.portal.call(things_happen)

    answer = client.get("/api/notifications").json()
    about = {n["dedupe_key"].split(":")[0]: n["about"] for n in answer["notifications"]}
    source = next(p["name"] for p in client.get("/api/sources").json()["sources"] if p["id"] == TS)
    nothing = {"work_title": None, "unit": None, "source_name": None, "storage_root_name": None}
    assert about == {
        "download-failed": {**nothing, "work_title": "Renamed", "source_name": source,
                            "unit": {"title": unit["title"], "number": unit["source_number"]}},
        "storage-low": {**nothing, "storage_root_name": root["name"]}, "source-auth": nothing}
    assert [n["needs_attention"] for n in answer["notifications"]] == [True] * 3 and answer["needs_attention"] == 3
    client.portal.call(s.notifications.resolve, "source-auth:gone-source")
    assert {n["dedupe_key"]: n["needs_attention"] for n in client.get("/api/notifications").json()["notifications"]}[
        "source-auth:gone-source"] is False


def test_marking_notifications_seen_never_changes_reading_state(api):
    client, server, tmp_path = api
    bound = bind(client, "big", "A Very Long Saga")
    client.post(f"/api/tracks/{bound['track_id']}/catalog/refresh")
    client.post(f"/api/follows/{bound['work_id']}", json={"language": "en", "source_id": TS,
                                                          "track_id": bound["track_id"]})
    control(server, big_collapsed=False)
    client.post(f"/api/follows/{bound['work_id']}/check")

    from oneshelf.db.connection import open_database
    with open_database(tmp_path / "data" / "oneshelf.db") as conn:
        unit = conn.execute("SELECT id FROM reading_units LIMIT 1").fetchone()[0]
    client.post(f"/api/reader/units/{unit}/progress", json={"fraction": 0.4, "locator": {"page": 2}})

    assert client.post("/api/notifications/mark-all-seen").json()["updated"] >= 1
    with open_database(tmp_path / "data" / "oneshelf.db") as conn:
        state = conn.execute("SELECT read_state, fraction FROM reading_state WHERE reading_unit_id = ?",
                             (unit,)).fetchone()
    assert state["read_state"] == "partial" and state["fraction"] == pytest.approx(0.4)   # INV-22
    assert client.post("/api/notifications/clear-seen").json()["removed"] >= 1


def test_suspicious_catalog_raises_needs_attention_and_keeps_trusted_units(api):
    client, server, _ = api
    control(server, big_collapsed=False)
    bound = bind(client, "big", "A Very Long Saga")
    client.post(f"/api/tracks/{bound['track_id']}/catalog/refresh")
    client.post(f"/api/follows/{bound['work_id']}", json={"language": "en", "source_id": TS,
                                                          "track_id": bound["track_id"]})
    control(server, big_collapsed=True)
    checked = client.post(f"/api/follows/{bound['work_id']}/check").json()
    assert checked["catalog_state"] == "suspicious" and checked["new_units"] == []
    attention = client.get("/api/notifications?attention=true").json()
    assert [n["dedupe_key"] for n in attention["notifications"]] == [f"catalog-suspicious:{TS}"]
    assert client.get(f"/api/tracks/{bound['track_id']}/catalog").json()["trusted"]["unit_count"] == 300


def test_unfollow_undo_and_independence_from_shelf(api):
    client, _, _ = api
    bound = bind(client, "irregular", "The Irregular Chronicle", content_type="manga")
    work, track = bound["work_id"], bound["track_id"]
    client.post(f"/api/tracks/{track}/catalog/refresh")
    client.post(f"/api/shelf/{work}")
    client.post(f"/api/follows/{work}", json={"language": "en", "source_id": TS, "track_id": track})
    token = client.delete(f"/api/follows/{work}").json()["undo_token"]
    assert client.get("/api/follows").json()["follows"] == []
    assert client.get("/api/shelf").json()["entries"][0]["work_id"] == work     # INV-10
    restored = client.post("/api/follows/undo", json={"undo_token": token}).json()
    assert restored["track_id"] == track and len(client.get("/api/follows").json()["follows"]) == 1


def test_removal_summary_then_remove_keeps_follow_and_progress(api):
    client, _, tmp_path = api
    bound = bind(client, "irregular", "The Irregular Chronicle", content_type="manga")
    work, track = bound["work_id"], bound["track_id"]
    client.post(f"/api/tracks/{track}/catalog/refresh")
    client.post(f"/api/shelf/{work}")
    client.post(f"/api/follows/{work}", json={"language": "en", "source_id": TS, "track_id": track})
    summary = client.get(f"/api/shelf/{work}/removal-summary").json()
    assert summary["is_followed"] is True and summary["files"] == 0
    client.delete(f"/api/shelf/{work}")
    assert client.get("/api/shelf").json()["entries"] == []
    assert len(client.get("/api/follows").json()["follows"]) == 1


def test_health_state_reflects_recorded_signals(api):
    client, server, _ = api
    bound = bind(client, "paged", "Paged Archive", content_type="comic")
    control(server, paged_mode="fail_page_3")
    for _ in range(3):
        client.post(f"/api/tracks/{bound['track_id']}/catalog/refresh")
    health = client.get(f"/api/sources/{TS}/health/state").json()
    assert health["capabilities"]["catalog"]["state"] in ("degraded", "unavailable")
    assert health["capabilities"]["catalog"]["plugin_version"] == "1.0.0"
    control(server, paged_mode="normal")
    for _ in range(2):
        client.post(f"/api/tracks/{bound['track_id']}/catalog/refresh")
    assert client.get(f"/api/sources/{TS}/health/state").json()["capabilities"]["catalog"]["state"] == "healthy"


def test_history_lists_what_was_read_with_its_work(api):
    client, _, tmp_path = api
    bound = bind(client, "irregular", "The Irregular Chronicle", content_type="manga")
    client.post(f"/api/tracks/{bound['track_id']}/catalog/refresh")
    assert client.get("/api/history").json() == {"entries": []}
    unit = client.get(f"/api/works/{bound['work_id']}").json()["units"][0]["id"]
    client.post(f"/api/reader/units/{unit}/progress", json={"fraction": 0.5, "locator": {"page": 3}})

    response = client.get("/api/history")
    assert response.status_code == 200
    [entry] = response.json()["entries"]
    assert entry["work_id"] == bound["work_id"] and entry["work_title"] == "The Irregular Chronicle"
    assert entry["read_state"] == "partial" and entry["fraction"] == pytest.approx(0.5)
    assert "cover_url" in entry
    assert client.get("/api/history?limit=0").status_code == 422


def test_shelf_batch_actions_reach_the_batch_route(api):
    client, _, _ = api
    works = [bind(client, key, title)["work_id"] for key, title in (("irregular", "First"), ("paged", "Second"))]
    for work in works:
        client.post(f"/api/shelf/{work}")
    done = client.post("/api/shelf/batch", json={"work_ids": works, "action": "favorite"})
    assert done.status_code == 200 and done.json() == {"action": "favorite", "affected": 2}
    assert {e["work_id"] for e in client.get("/api/shelf?view=favorites").json()["entries"]} == set(works)
    assert client.post("/api/shelf/batch", json={"work_ids": works, "action": "remove"}).json()["affected"] == 2
    assert client.get("/api/shelf").json()["entries"] == []


def test_tags_and_collections_refuse_unknown_works_and_tags(api):
    client, _, _ = api
    work = bind(client, "irregular", "The Irregular Chronicle")["work_id"]
    tag = client.post("/api/tags", json={"name": "Favourites of 2026"}).json()["id"]
    assert client.post(f"/api/works/{work}/tags/{tag}").status_code == 200
    assert client.post(f"/api/works/no-such-work/tags/{tag}").status_code == 404
    assert client.post(f"/api/works/{work}/tags/no-such-tag").status_code == 404
    collection = client.post("/api/collections", json={"name": "Shelf A"}).json()["id"]
    assert client.post(f"/api/collections/{collection}/works/no-such-work").status_code == 404
    assert client.post(f"/api/collections/no-such-collection/works/{work}").status_code == 404
    assert client.put("/api/works/no-such-work/notes", json={"rating": 7}).status_code == 404
    assert client.post("/api/tags", json={"name": "favourites OF 2026"}).status_code == 409


def test_notification_preferences_are_the_ones_the_service_honours(api):
    """§30.10: Source Recovered is optional and silent by default, and Settings can turn it on."""
    client = api[0] if isinstance(api, tuple) else api

    assert client.get("/api/notifications/settings").json() == {"source_recovered": False}
    assert client.post("/api/notifications/settings", json={"source_recovered": True}).status_code == 200
    assert client.get("/api/notifications/settings").json() == {"source_recovered": True}


def test_units_say_which_of_them_are_new(api):
    """§26.12: the contents drawer can show what arrived since you last looked, from Follow's own record."""
    client, server, _ = api
    bound = bind(client, "big", "A Very Long Saga")
    work, track = bound["work_id"], bound["track_id"]
    client.post(f"/api/tracks/{track}/catalog/refresh")
    client.post(f"/api/follows/{work}", json={"language": "en", "source_id": TS, "track_id": track})
    control(server, big_collapsed=False)
    checked = client.post(f"/api/follows/{work}/check").json()
    assert len(checked["new_units"]) > 0

    units = client.get(f"/api/works/{work}").json()["units"]
    new_ids = {u["id"] for u in units if u["is_new"]}
    assert len(new_ids) == len(checked["new_units"])
    assert any(not u["is_new"] for u in units), "the units that were always there are not new"

    # Acknowledging the releases is what clears "new" — marking notifications seen is a different thing
    # and must not touch reading state or this (§30.3).
    assert client.post(f"/api/follows/{work}/seen").json()["marked"] == len(new_ids)
    after = client.get(f"/api/works/{work}").json()["units"]
    assert all(not u["is_new"] for u in after)


def test_batch_favorites_updates_selected_works_without_creating_batch_work(api):
    client, _, tmp_path = api
    works = [bind(client, key, title)["work_id"] for key, title in (("irregular", "First"), ("paged", "Second"))]
    for work in works:
        assert client.post(f"/api/shelf/{work}").status_code == 200

    response = client.post("/api/shelf/batch", json={"action": "favorite", "work_ids": works})

    assert response.status_code == 200
    assert response.json() == {"action": "favorite", "affected": 2}
    entries = client.get("/api/shelf").json()["entries"]
    assert {entry["work_id"] for entry in entries if entry["is_favorite"]} == set(works)
    from oneshelf.db.connection import open_database
    with open_database(tmp_path / "data" / "oneshelf.db") as conn:
        assert conn.execute("SELECT count(*) FROM shelf_entries WHERE work_id = 'batch'").fetchone()[0] == 0


def test_downloaded_view_lists_only_works_with_sound_local_files(api):
    client, _, tmp_path = api
    kept = bind(client, "irregular", "Kept", content_type="manga")
    other = bind(client, "paged", "Online only", content_type="comic")
    for work in (kept, other):
        client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
        client.post(f"/api/shelf/{work['work_id']}")
    entries = {e["work_id"]: e for e in client.get("/api/shelf").json()["entries"]}
    assert entries[kept["work_id"]]["content_type"] == "manga"
    assert entries[kept["work_id"]]["downloaded_units"] == 0
    assert client.get("/api/shelf?view=downloaded").json()["entries"] == []

    from oneshelf.storage.roots import register_root
    conn = client.app.state.services.conn
    (tmp_path / "lib").mkdir()
    root = register_root(conn, "Library", tmp_path / "lib")
    unit = client.get(f"/api/works/{kept['work_id']}").json()["units"][0]["id"]
    conn.execute(
        "INSERT INTO assets (id, reading_unit_id, format, storage_root_id, relative_path, size_bytes, sha256,"
        " integrity, created_at, updated_at) VALUES ('a1', ?, 'cbz', ?, 'kept/1.cbz', 10, ?, 'ok', 'now', 'now')",
        (unit, root.id, "0" * 64))
    conn.commit()

    downloaded = client.get("/api/shelf?view=downloaded").json()["entries"]
    assert [e["work_id"] for e in downloaded] == [kept["work_id"]]
    assert downloaded[0]["downloaded_units"] == 1


def _downloaded(client, tmp_path, work, units: int) -> list[str]:
    """Give a work real files on disk, as finished downloads would, and return their unit ids."""
    from oneshelf.db.connection import open_database
    from oneshelf.storage.roots import list_roots, register_root
    # A connection of its own: the app's belongs to the app's thread, which may be in the middle of a transaction.
    conn = open_database(client.app.state.services.conn.execute("PRAGMA database_list").fetchone()["file"])
    library = tmp_path / "lib"
    if not list_roots(conn):
        library.mkdir()
        register_root(conn, "Library", library)
    root = list_roots(conn)[0]
    unit_ids = [u["id"] for u in client.get(f"/api/works/{work['work_id']}").json()["units"][:units]]
    for index, unit in enumerate(unit_ids):
        relative = f"{work['work_id']}/{index}.cbz"
        (library / work["work_id"]).mkdir(exist_ok=True)
        (library / relative).write_bytes(b"x" * 100)
        conn.execute(
            "INSERT INTO assets (id, reading_unit_id, format, storage_root_id, relative_path, size_bytes, sha256,"
            " integrity, created_at, updated_at) VALUES (?, ?, 'cbz', ?, ?, 100, ?, 'ok', 'now', 'now')",
            (f"{work['work_id']}-{index}", unit, root.id, relative, "0" * 64))
    conn.commit()
    conn.close()
    return unit_ids


def test_a_new_follow_is_checking_not_degraded_and_is_checked_within_minutes(api):
    client, _, _ = api
    work = bind(client, "paged", "Paged", content_type="comic")
    client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
    client.post(f"/api/follows/{work['work_id']}", json={"language": "en", "source_id": TS, "track_id": work["track_id"]})

    follow = client.get("/api/follows").json()["follows"][0]
    assert follow["state"] == "checking"
    assert follow["source_name"] == "OneShelf Test Source"
    assert client.get("/api/notifications?attention=true").json()["notifications"] == []
    from datetime import UTC, datetime, timedelta
    soon = (datetime.now(UTC) + timedelta(minutes=5)).isoformat()
    assert client.app.state.services.follows.due_tracks(now=soon) == [work["track_id"]]


def test_stats_count_the_shelf_and_the_files_that_are_really_here(api):
    """Works only opened from search are not the library; never-opened chapters are unread; a downloaded
    file counts while it is on the device."""
    client, _, tmp_path = api
    kept = bind(client, "irregular", "Kept", content_type="manga")
    browsed = bind(client, "paged", "Only browsed", content_type="comic")
    for work in (kept, browsed):
        client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
    client.post(f"/api/shelf/{kept['work_id']}")
    units = client.get(f"/api/works/{kept['work_id']}").json()["units"]
    client.post(f"/api/reader/units/{units[0]['id']}/mark-read", json={})
    client.post(f"/api/reader/units/{units[1]['id']}/progress", json={"fraction": 0.3})
    _downloaded(client, tmp_path, kept, 2)
    (tmp_path / "lib" / kept["work_id"] / "1.cbz").unlink()                 # deleted by hand

    stats = client.get("/api/stats").json()

    assert stats["library"]["works"] == 1 and stats["library"]["shelf"] == 1
    assert stats["library"]["units"] == len(units)
    assert stats["reading"]["read"] == 1 and stats["reading"]["partial"] == 1
    assert stats["reading"]["unread"] == len(units) - 2
    assert stats["downloads"]["completed"] == 1 and stats["downloads"]["total_bytes"] == 100


def test_one_downloaded_chapter_can_be_deleted_and_the_rest_stays(api):
    client, _, tmp_path = api
    work = bind(client, "irregular", "Kept", content_type="manga")
    client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
    client.post(f"/api/shelf/{work['work_id']}")
    first, second = _downloaded(client, tmp_path, work, 2)

    done = client.delete(f"/api/units/{first}/files").json()

    assert done == {"unit_id": first, "deleted_files": 1, "freed_bytes": 100}
    assert not (tmp_path / "lib" / work["work_id"] / "0.cbz").exists()
    assert (tmp_path / "lib" / work["work_id"] / "1.cbz").exists()
    entry = client.get("/api/shelf?view=downloaded").json()["entries"][0]
    assert entry["downloaded_units"] == 1 and entry["work_id"] == work["work_id"]
    assert client.delete("/api/units/nope/files").status_code == 404


def test_batch_delete_files_frees_space_and_keeps_shelf_and_progress(api):
    client, _, tmp_path = api
    works = [bind(client, key, title) for key, title in (("irregular", "First"), ("paged", "Second"))]
    for work in works:
        client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
        client.post(f"/api/shelf/{work['work_id']}")
        _downloaded(client, tmp_path, work, 2)

    done = client.post("/api/shelf/batch", json={"action": "delete_files",
                                                 "work_ids": [w["work_id"] for w in works]}).json()

    assert done == {"action": "delete_files", "affected": 2, "deleted_files": 4, "freed_bytes": 400}
    assert client.get("/api/shelf?view=downloaded").json()["entries"] == []
    assert len(client.get("/api/shelf").json()["entries"]) == 2


def test_a_follow_can_be_set_to_download_its_new_chapters(api):
    client, _, _ = api
    work = bind(client, "irregular", "First")
    client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
    client.post(f"/api/follows/{work['work_id']}", json={"language": "en", "source_id": TS, "track_id": work["track_id"]})
    turned_on = client.post(f"/api/follows/{work['work_id']}/auto-download", json={"enabled": True, "language": "en"})
    assert turned_on.status_code == 200 and turned_on.json()["auto_download"] is True
    listed = client.get("/api/follows").json()["follows"]
    assert [f["auto_download"] for f in listed if f["work_id"] == work["work_id"]] == [True]
    missing = client.post("/api/follows/nope/auto-download", json={"enabled": True})
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "NOT_FOLLOWED"


def test_shelves_of_your_own_hold_works_with_their_covers(api):
    # Custom shelves (asked for 2026-11-10): "Novels", "Manga", "Summer"... built on collections.
    client, _, _ = api
    work = bind(client, "irregular", "The Irregular Chronicle")["work_id"]
    summer = client.post("/api/collections", json={"name": "Summer"}).json()["id"]
    renamed = client.patch(f"/api/collections/{summer}", json={"name": "Summer reading"})
    assert renamed.status_code == 200 and renamed.json()["name"] == "Summer reading"
    assert client.post(f"/api/collections/{summer}/works/{work}").status_code == 200
    # Putting a work on one of your shelves puts it in your library.
    assert work in {e["work_id"] for e in client.get("/api/shelf").json()["entries"]}
    listed = client.get("/api/collections").json()["collections"]
    assert [(c["name"], c["work_count"], len(c["covers"])) for c in listed] == [("Summer reading", 1, 1)]
    shelf = client.get(f"/api/collections/{summer}").json()
    assert shelf["name"] == "Summer reading" and [w["work_id"] for w in shelf["works"]] == [work]
    assert {"title", "cover_url", "content_type"} <= set(shelf["works"][0])
    assert client.get(f"/api/works/{work}/collections").json() == {"collection_ids": [summer]}
    client.delete(f"/api/collections/{summer}/works/{work}")
    assert client.get(f"/api/works/{work}/collections").json() == {"collection_ids": []}
    assert client.get("/api/collections/nope").status_code == 404
    assert client.patch("/api/collections/nope", json={"name": "x"}).status_code == 404


def test_reading_counts_toward_the_streak_and_a_yearly_goal_can_be_set(api):
    # Reading goals (asked for 2026-11-10): a yearly book goal and a daily streak.
    client, _, _ = api
    work = bind(client, "irregular", "First")
    client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
    unit = client.get(f"/api/works/{work['work_id']}", params={"track_id": work["track_id"]}).json()["units"][0]["id"]
    assert client.get("/api/goals", params={"offset": -180}).json()["streak"]["read_today"] is False
    client.post(f"/api/reader/units/{unit}/progress", json={"fraction": 0.3})
    goals = client.get("/api/goals", params={"offset": -180}).json()
    assert goals["streak"]["read_today"] is True and goals["streak"]["current"] == 1
    assert client.put("/api/goals", json={"books_per_year": 20}).json()["books"]["goal"] == 20
    assert client.put("/api/goals", json={"books_per_year": 0}).status_code == 422
    assert client.put("/api/goals", json={"books_per_year": None}).json()["books"]["goal"] is None


def test_every_highlight_gathers_on_one_quotes_page(api):
    # Quotes (asked for 2026-11-10): what you highlighted in any book, newest first, with where it came from.
    client, _, _ = api
    work = bind(client, "irregular", "The Irregular Chronicle")
    client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
    units = client.get(f"/api/works/{work['work_id']}", params={"track_id": work["track_id"]}).json()["units"]
    first = client.post(f"/api/reader/units/{units[0]['id']}/highlights",
                        json={"locator": {"chapter": 0}, "text": "The quiet begins.", "colour": "green"}).json()
    client.post(f"/api/reader/units/{units[1]['id']}/highlights", json={"locator": {"chapter": 1}, "text": "Later words."})
    quotes = client.get("/api/highlights").json()["highlights"]
    assert [q["text"] for q in quotes] == ["Later words.", "The quiet begins."]
    assert quotes[1]["id"] == first["id"] and quotes[1]["colour"] == "green"
    assert quotes[1]["work_id"] == work["work_id"] and quotes[1]["work_title"] == "The Irregular Chronicle"
    assert quotes[1]["unit_id"] == units[0]["id"] and "cover_url" in quotes[1]
    assert quotes[1]["unit_title"] == units[0]["title"]


def test_a_quote_from_a_book_that_is_one_file_names_the_book_alone(api):
    client, _, _ = api
    work = bind(client, "irregular", "The Irregular Chronicle")
    client.post(f"/api/tracks/{work['track_id']}/catalog/refresh")
    unit = client.get(f"/api/works/{work['work_id']}", params={"track_id": work["track_id"]}).json()["units"][0]
    client.app.state.services.conn.execute("DELETE FROM reading_units WHERE track_id = ? AND id <> ?",
                                           (work["track_id"], unit["id"]))
    client.post(f"/api/reader/units/{unit['id']}/highlights", json={"locator": {"chapter": 0}, "text": "The quiet begins."})
    [quote] = client.get("/api/highlights").json()["highlights"]
    assert quote["unit_title"] is None and quote["work_title"] == "The Irregular Chronicle"


def test_saying_that_releases_were_seen_keeps_nobody_waiting_for_the_disk(api):
    """A work that is opened says so while its page and covers are asked for; the write waits on another thread."""
    client, server, tmp_path = api
    bound = bind(client, "big", "A Very Long Saga")
    client.post(f"/api/tracks/{bound['track_id']}/catalog/refresh")
    client.post(f"/api/follows/{bound['work_id']}", json={"language": "en", "source_id": TS, "track_id": bound["track_id"]})
    control(server, big_collapsed=False)
    client.post(f"/api/follows/{bound['work_id']}/check")

    from oneshelf.db.connection import open_database
    said = {}
    with open_database(tmp_path / "data" / "oneshelf.db") as busy:
        busy.execute("BEGIN IMMEDIATE")                       # the disk is somebody else's for now
        saying = threading.Thread(target=lambda: said.update(client.post(f"/api/follows/{bound['work_id']}/seen").json()))
        saying.start()
        time.sleep(0.3)
        began = time.monotonic()
        assert client.get(f"/api/works/{bound['work_id']}").status_code == 200
        waited, still = time.monotonic() - began, saying.is_alive()
        busy.execute("ROLLBACK")
    saying.join(10)
    assert waited < 1 and still and said["marked"] > 0
