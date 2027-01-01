"""C7 gate through the API: storage, import, backup, restore and export."""
import asyncio
import json
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from starlette.requests import ClientDisconnect, Request
from starlette.testclient import TestClient

from oneshelf.api.app import AppConfig, create_app
from tests.fixtures.builders import make_cbz


@pytest.fixture
def api(tmp_path):
    config = AppConfig.from_env({"ONESHELF_DATA_DIR": str(tmp_path / "data"), "ONESHELF_ALLOWED_HOSTS": "testserver",
                                 "ONESHELF_SESSION_KEY_FILE": str(tmp_path / "keys" / "session.key")})
    with TestClient(create_app(config), client=("127.0.0.1", 50000)) as client:
        (tmp_path / "library").mkdir()
        root = client.post("/api/storage/roots", json={"name": "Library", "path": str(tmp_path / "library")}).json()
        yield client, tmp_path, root


def import_cbz(client, tmp_path, title="Imported Work", name="chapter.cbz"):
    path = make_cbz(tmp_path / name)
    review = client.post(f"/api/import/uploads?filename={name}", content=path.read_bytes(),
                         headers={"Content-Type": "application/octet-stream"}).json()
    return review, client.post("/api/import", json={"upload_id": review["upload_id"], "title": title,
                                                    "content_type": "manga", "language": "en"}).json()


def test_storage_overview_and_scan(api):
    client, tmp_path, root = api
    overview = client.get("/api/storage").json()
    assert overview["roots"][0]["id"] == root["id"] and overview["roots"][0]["available"] is True
    assert overview["roots"][0]["free"] > 0 and overview["roots"][0]["reserve"] > 0
    assert client.post("/api/storage/scan").json()["missing"] == 0


def test_i71_interrupted_migration_resumes_through_api(api):
    client, tmp_path, root = api
    import_cbz(client, tmp_path, title="First", name="first.cbz")
    import_cbz(client, tmp_path, title="Second", name="second.cbz")
    destination = tmp_path / "new-root"
    destination.mkdir()
    migration = client.app.state.services.migrations
    attempts = {"copied": 0}

    def interrupt(point):
        if point == "file_copied":
            attempts["copied"] += 1
            if attempts["copied"] == 1:
                raise OSError("interrupted after one file")

    migration.fault = interrupt
    failed = client.post(f"/api/storage/roots/{root['id']}/migrate", json={"path": str(destination)})
    assert failed.status_code == 422
    migration.fault = lambda _point: None
    history = client.get("/api/storage/migrations", params={"root_id": root["id"]})
    assert history.status_code == 200
    record = history.json()["migrations"][0]
    assert record["state"] == "failed"
    migration_id = record["id"]
    resumed = client.post(f"/api/storage/migrations/{migration_id}/resume")
    assert resumed.status_code == 200
    assert resumed.json()["state"] == "completed"
    assert resumed.json()["copied"] == 1
    assert resumed.json()["verified"] == 2
    assert len(list(destination.rglob("*.cbz"))) == 2
    assert client.get(f"/api/storage/migrations/{migration_id}").json()["state"] == "completed"
    assert client.post(f"/api/storage/migrations/{migration_id}/resume").status_code == 409
    unknown = client.post("/api/storage/migrations/does-not-exist/resume")
    assert unknown.status_code == 404 and unknown.json()["error"]["code"] == "MIGRATION_NOT_FOUND"


def test_import_upload_review_and_commit(api):
    client, tmp_path, _ = api
    review, outcome = import_cbz(client, tmp_path)
    assert review["format"] == "cbz" and review["page_count"] == 3 and review["suggested_title"] == "chapter"
    assert review["suggestions"] == []           # nothing in the library to associate with yet
    assert outcome["asset_id"] and outcome["path"].endswith(".cbz")
    assert (tmp_path / "library" / outcome["path"]).exists()

    again, _ = import_cbz(client, tmp_path, name="Imported Work.cbz")
    assert again["suggested_title"] == "Imported Work"
    assert again["suggestions"][0]["work_id"] == outcome["work_id"]
    assert again["suggestions"][0]["confident"] is True


def test_i110_deleting_an_imported_works_files_works(api):
    """The import keeps its record of what was imported; the file and its asset go (I-110)."""
    client, tmp_path, _root = api
    _review, outcome = import_cbz(client, tmp_path)
    stored = tmp_path / "library" / outcome["path"]
    assert stored.is_file()
    response = client.delete(f"/api/works/{outcome['work_id']}/files")
    assert response.status_code == 200 and response.json()["deleted_files"] == 1
    assert not stored.exists()
    assert client.get(f"/api/reader/units/{outcome['reading_unit_id']}/context").json()["formats"] == []


def test_unsupported_import_is_rejected(api):
    client, tmp_path, _ = api
    response = client.post("/api/import/uploads", content=b"<html>not a book</html>",
                           headers={"Content-Type": "application/octet-stream"})
    assert response.status_code == 422 and response.json()["error"]["code"] == "UNSUPPORTED_FILE"


def test_invalid_import_content_type_is_validation_error(api):
    client, tmp_path, _ = api
    upload = client.post("/api/import/uploads?filename=chapter.cbz",
                         content=make_cbz(tmp_path / "chapter.cbz").read_bytes()).json()
    response = client.post("/api/import", json={"upload_id": upload["upload_id"],
                                                "title": "A work", "content_type": "invalid"})
    assert response.status_code == 422
    assert not list((tmp_path / "library").rglob("*.cbz"))


def test_interrupted_import_upload_removes_partial_file(tmp_path):
    from oneshelf.api.storage import upload_import

    data_dir = tmp_path / "data"
    app = SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(data_dir=data_dir), services=SimpleNamespace()))
    events = iter(({"type": "http.request", "body": b"partial", "more_body": True},
                   {"type": "http.disconnect"}))

    async def receive():
        return next(events)

    request = Request({"type": "http", "method": "POST", "headers": [], "app": app}, receive)
    with pytest.raises(ClientDisconnect):
        asyncio.run(upload_import(request))
    assert list((data_dir / "uploads" / "import").iterdir()) == []


def test_backup_restore_round_trip(api):
    client, tmp_path, _ = api
    _, outcome = import_cbz(client, tmp_path)
    created = client.post("/api/backups", json={"kind": "full", "works": [outcome["work_id"]]}).json()
    assert Path(created["path"]).exists() and created["kind"] == "full"
    listing = client.get("/api/backups").json()
    assert listing["due"] is False and listing["location_warning"]["same_device_as_library"] is True
    # The list is read by a person: how big the archive is, and whether the file is still there (§33.4).
    entry = listing["backups"][0]
    assert entry["size_bytes"] == Path(created["path"]).stat().st_size
    assert entry["present"] is True

    client.delete(f"/api/shelf/{outcome['work_id']}")
    assert client.get("/api/shelf").json()["entries"] == []

    preflight = client.post("/api/restore/preflight", json={"path": created["path"]}).json()
    assert preflight["compatible"] is True and preflight["counts"]["works"] == 1
    report = client.post("/api/restore", json={"path": created["path"], "mode": "merge"}).json()
    assert report["accounts"] == {"locked": [], "manager_password_required": False, "message": None}
    assert report["added"].get("shelf_entries") == 1
    assert client.get("/api/shelf").json()["entries"][0]["work_id"] == outcome["work_id"]


def test_a_backup_is_restored_with_what_the_list_gave(api):
    """The list names no folder, so what it gives has to be enough by itself."""
    client, tmp_path, _ = api
    _, outcome = import_cbz(client, tmp_path)
    client.post("/api/backups", json={"kind": "library"})
    listed = client.get("/api/backups").json()["backups"][0]
    assert listed["path"] == Path(listed["path"]).name
    which = {"backup_id": listed["id"]}
    assert client.post("/api/backups/verify", json=which).json() == {"ok": True, "reason": None}
    assert client.post("/api/restore/preflight", json=which).json()["counts"]["works"] == 1
    for mode in ("merge", "replace"):
        client.delete(f"/api/shelf/{outcome['work_id']}")
        assert client.get("/api/shelf").json()["entries"] == []
        restored = client.post("/api/restore", json={**which, "mode": mode})
        assert restored.status_code == 200 and restored.json()["accounts"]["locked"] == []
        assert [entry["work_id"] for entry in client.get("/api/shelf").json()["entries"]] == [outcome["work_id"]]


def test_two_backups_of_one_name_are_told_apart(api):
    client, tmp_path, _ = api
    conn = client.app.state.services.conn
    import_cbz(client, tmp_path, title="First Work", name="first.cbz")
    one = client.post("/api/backups", json={"kind": "library", "location": str(tmp_path / "one")}).json()
    import_cbz(client, tmp_path, title="Second Work", name="second.cbz")
    two = client.post("/api/backups", json={"kind": "library", "location": str(tmp_path / "two")}).json()
    moved = Path(two["path"]).rename(tmp_path / "two" / Path(one["path"]).name)
    conn.execute("UPDATE backup_records SET location = ? WHERE id = ?", (str(moved), two["id"]))
    conn.commit()
    listed = {entry["id"]: entry["path"] for entry in client.get("/api/backups").json()["backups"]}
    assert listed[one["id"]] == listed[two["id"]]
    for record, works in ((one, 1), (two, 2)):
        assert client.post("/api/restore/preflight", json={"backup_id": record["id"]}).json()["counts"]["works"] == works


@pytest.mark.parametrize("route", ["/api/backups/verify", "/api/restore/preflight", "/api/restore"])
def test_a_backup_that_cannot_be_opened_says_why(api, route, monkeypatch):
    client, tmp_path, _ = api
    created = client.post("/api/backups", json={"kind": "library"}).json()
    monkeypatch.chdir(Path(created["path"]).parent)     # where a bare name would be found by accident

    def refused(**which):
        answer = client.post(route, json=which)
        return answer.status_code, answer.json()["error"]["code"]

    assert refused(path=Path(created["path"]).name) == (422, "BACKUP_PATH_INCOMPLETE")
    assert refused() == (422, "BACKUP_PATH_INCOMPLETE")
    assert refused(path=created["path"], backup_id=created["id"]) == (422, "BACKUP_PATH_INCOMPLETE")
    assert refused(backup_id="nobody") == (404, "BACKUP_NOT_FOUND")
    Path(created["path"]).unlink()
    assert refused(backup_id=created["id"]) == (422, "BACKUP_FILE_GONE")


def test_export_preview_and_run(api):
    client, tmp_path, _ = api
    _, outcome = import_cbz(client, tmp_path)
    destination = tmp_path / "usb"
    destination.mkdir()
    body = {"work_id": outcome["work_id"], "language": "en", "source_id": "local",
            "unit_ids": [outcome["reading_unit_id"]], "destination": str(destination)}
    preview = client.post("/api/export/preview", json=body).json()
    assert preview["files"] == 1 and preview["missing_units"] == [] and preview["disclosure"] is None
    report = client.post("/api/export", json=body).json()
    assert report["state"] == "completed" and report["copied"] == 1
    exported = list(destination.rglob("*.cbz"))
    assert len(exported) == 1 and zipfile.is_zipfile(exported[0])
    metadata = json.loads((exported[0].parent / "oneshelf-export.json").read_text())
    assert metadata["source"] == "local" and metadata["units"][0]["files"][0]["sha256"]
    assert client.delete("/api/export/history").json()["removed"] == 0     # recent job is kept


@pytest.mark.parametrize("route,code", [("/api/storage/roots", "ROOT_REJECTED"), ("/api/first-run/storage", "STORAGE_REJECTED")])
def test_a_folder_that_cannot_hold_the_library_is_refused_with_the_reason(api, monkeypatch, route, code):
    client, tmp_path, _ = api
    known = lambda: [(r["id"], r["path"]) for r in client.get("/api/storage").json()["roots"]]   # not the free space: it moves
    before = known()
    inside = tmp_path / "library" / "inside"
    inside.mkdir()
    closed = tmp_path / "closed"
    closed.mkdir()
    real_mkdir = Path.mkdir

    def mkdir(self, *args, **kwargs):
        if str(self).startswith(str(closed)):
            raise PermissionError(13, "Permission denied", str(self))
        return real_mkdir(self, *args, **kwargs)
    monkeypatch.setattr(Path, "mkdir", mkdir)
    for path, category in ((tmp_path / "nowhere", "folder_missing"), (inside, "folder_overlaps"), (closed, "folder_closed")):
        refused = client.post(route, json={"name": "New", "path": str(path)})
        assert refused.status_code == 422, path
        assert refused.json()["error"]["code"] == code and refused.json()["error"]["category"] == category
    assert known() == before      # and nothing half added


def test_export_says_what_is_wrong_with_the_folder(api, monkeypatch):
    client, tmp_path, _ = api
    _, outcome = import_cbz(client, tmp_path)
    body = {"work_id": outcome["work_id"], "language": "en", "source_id": "local",
            "unit_ids": [outcome["reading_unit_id"]], "destination": str(tmp_path / "nowhere")}
    for route in ("/api/export/preview", "/api/export"):
        refused = client.post(route, json=body)
        assert refused.status_code == 422
        assert refused.json()["error"]["code"] == "EXPORT_REFUSED"
        assert refused.json()["error"]["category"] == "destination_missing"
    full = tmp_path / "full"
    full.mkdir()
    monkeypatch.setattr("oneshelf.export.service.preflight", lambda **_: type("Full", (), {"allowed": False})())
    assert client.post("/api/export/preview", json={**body, "destination": str(full)}).json()["error"]["category"] == "destination_full"
    # Something else that is wrong is not blamed on the folder.
    other = client.post("/api/export/preview", json={**body, "destination": str(full), "unit_ids": ["unknown"]}).json()["error"]
    assert other["code"] == "EXPORT_REFUSED" and "category" not in other


def test_export_accepts_several_selected_works(api):
    client, tmp_path, _ = api
    first = import_cbz(client, tmp_path, title="First Work", name="first.cbz")[1]
    second = import_cbz(client, tmp_path, title="Second Work", name="second.cbz")[1]
    destination = tmp_path / "usb-many"
    destination.mkdir()
    body = {"destination": str(destination),
            "works": [{"work_id": w["work_id"], "language": "en", "source_id": "local",
                       "unit_ids": [w["reading_unit_id"]]} for w in (first, second)]}
    assert client.post("/api/export/preview", json=body).json()["files"] == 2
    report = client.post("/api/export", json=body).json()
    assert report["state"] == "completed" and report["copied"] == 2
    assert sorted(p.name for p in destination.iterdir()) == ["First Work (en)", "Second Work (en)"]


def test_a_container_starts_with_its_content_folder_already_chosen(tmp_path):
    """Asked for 2026-11-24: downloads work from the first minute, into the folder the host mounts."""
    from starlette.testclient import TestClient
    from oneshelf.api.app import AppConfig, create_app
    content = tmp_path / "content"
    content.mkdir()
    config = AppConfig.from_env({
        "ONESHELF_DATA_DIR": str(tmp_path / "data"), "ONESHELF_ALLOWED_HOSTS": "testserver",
        "ONESHELF_SESSION_KEY_FILE": str(tmp_path / "keys" / "session.key"),
        "ONESHELF_DEFAULT_STORAGE_PATH": str(content),
    })
    for _ in range(2):                                  # a restart must not add it a second time
        with TestClient(create_app(config), client=("127.0.0.1", 50000)) as client:
            state = client.get("/api/first-run").json()
    assert [(r["path"], r["default"]) for r in state["storage"]] == [(str(content), True)]


def test_choosing_a_folder_begins_at_places_people_know(api):
    client, tmp_path, root = api
    start = client.get("/api/storage/browse").json()
    assert start["parent"] is None and "current" not in start
    assert start["entries"][0] == {"kind": "storage", "name": "Library", "path": root["path"]}
    assert start["entries"][-1] == {"kind": "all", "name": "/", "path": "/"}
    assert not {"/bin", "/boot", "/dev", str(tmp_path / "data")} & {entry["path"] for entry in start["entries"]}
    (tmp_path / "library" / "Manga").mkdir()
    inside = client.get("/api/storage/browse", params={"path": root["path"]}).json()
    assert inside["current"] == root["path"] and {"name": "Manga", "path": str(tmp_path / "library" / "Manga")} in inside["entries"]


def test_the_folder_of_the_backups_is_named_only_where_it_is_the_computers_own(api, monkeypatch):
    client, tmp_path, _ = api
    assert client.get("/api/backups").json()["folder"] == str(tmp_path / "data" / "backups")
    monkeypatch.setattr("oneshelf.api.storage.in_container", lambda: True)
    assert client.get("/api/backups").json()["folder"] is None
