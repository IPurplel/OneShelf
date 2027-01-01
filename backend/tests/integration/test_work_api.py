"""Work Details (Master §32.8): one screen's worth of truth about a Work, from real library state."""
import pytest
from starlette.testclient import TestClient

from oneshelf.api.app import AppConfig, create_app
from oneshelf.plugins.runtime import CapabilityError, RateLimited
from tests.fixtures.builders import make_cbz, make_pdf


@pytest.fixture
def api(tmp_path):
    config = AppConfig.from_env({"ONESHELF_DATA_DIR": str(tmp_path / "data"), "ONESHELF_ALLOWED_HOSTS": "testserver",
                                 "ONESHELF_SESSION_KEY_FILE": str(tmp_path / "keys" / "session.key")})
    with TestClient(create_app(config), client=("127.0.0.1", 50000)) as client:
        (tmp_path / "library").mkdir()
        client.post("/api/storage/roots", json={"name": "Library", "path": str(tmp_path / "library")})
        yield client, tmp_path


def import_work(client, tmp_path, title="The Irregular Chronicle", name="one.cbz"):
    path = make_cbz(tmp_path / name)
    review = client.post(f"/api/import/uploads?filename={name}", content=path.read_bytes(),
                         headers={"Content-Type": "application/octet-stream"}).json()
    return client.post("/api/import", json={"upload_id": review["upload_id"], "title": title,
                                            "content_type": "manga", "language": "en"}).json()


def test_work_details_describe_the_work_its_tracks_and_its_units(api):
    client, tmp_path = api
    imported = import_work(client, tmp_path)
    details = client.get(f"/api/works/{imported['work_id']}").json()

    assert details["work"]["title"] == "The Irregular Chronicle"
    assert details["work"]["content_type"] == "manga"
    assert details["shelf"]["on_shelf"] is True and details["shelf"]["completed"] is False
    assert details["follow"]["following"] is False

    track = details["tracks"][0]
    assert track["source_id"] == "local" and track["language"] == "en" and track["kind"] == "local"
    assert track["unit_count"] == 1 and details["selected_track_id"] == track["id"]

    unit = details["units"][0]
    assert unit["id"] == imported["reading_unit_id"]
    assert unit["downloaded"] is True and unit["formats"] == ["cbz"]
    assert unit["read_state"] == "unread" and unit["fraction"] == 0.0


def test_units_keep_source_order_and_report_reading_state(api):
    client, tmp_path = api
    first = import_work(client, tmp_path, name="a.cbz")
    second = client.post("/api/import", json={
        "upload_id": client.post("/api/import/uploads?filename=b.cbz",
                                 content=make_cbz(tmp_path / "b.cbz").read_bytes(),
                                 headers={"Content-Type": "application/octet-stream"}).json()["upload_id"],
        "work_id": first["work_id"], "language": "en", "unit_label": "Chapter 2"}).json()

    progress = client.post(f"/api/reader/units/{second['reading_unit_id']}/progress",
                           json={"fraction": 0.5, "revision": 0, "locator": {"page": 2}})
    assert progress.status_code == 200, progress.text
    details = client.get(f"/api/works/{first['work_id']}").json()

    assert [u["id"] for u in details["units"]] == [first["reading_unit_id"], second["reading_unit_id"]]
    assert details["units"][1]["read_state"] == "partial" and details["units"][1]["fraction"] == 0.5
    assert details["continue_unit_id"] == second["reading_unit_id"]


def test_a_second_language_is_a_separate_track_and_must_be_chosen_explicitly(api):
    client, tmp_path = api
    first = import_work(client, tmp_path, name="en.cbz")
    client.post("/api/import", json={
        "upload_id": client.post("/api/import/uploads?filename=ar.cbz",
                                 content=make_cbz(tmp_path / "ar.cbz").read_bytes(),
                                 headers={"Content-Type": "application/octet-stream"}).json()["upload_id"],
        "work_id": first["work_id"], "language": "ar", "unit_label": "الفصل ١"})

    details = client.get(f"/api/works/{first['work_id']}").json()
    assert sorted(t["language"] for t in details["tracks"]) == ["ar", "en"]
    assert len(details["units"]) == 1                       # only the selected track's units (INV-02)

    arabic = next(t for t in details["tracks"] if t["language"] == "ar")
    chosen = client.get(f"/api/works/{first['work_id']}", params={"track_id": arabic["id"]}).json()
    assert chosen["selected_track_id"] == arabic["id"]
    assert chosen["units"][0]["title"] == "الفصل ١"


def test_follow_state_and_following_rows_belong_to_each_selected_language(api):
    client, tmp_path = api
    first = import_work(client, tmp_path, name="en-follow.cbz")
    client.post("/api/import", json={
        "upload_id": client.post("/api/import/uploads?filename=ar-follow.cbz",
                                 content=make_cbz(tmp_path / "ar-follow.cbz").read_bytes(),
                                 headers={"Content-Type": "application/octet-stream"}).json()["upload_id"],
        "work_id": first["work_id"], "language": "ar", "unit_label": "الفصل ١"})
    work = first["work_id"]
    tracks = client.get(f"/api/works/{work}").json()["tracks"]
    en = next(track for track in tracks if track["language"] == "en")
    ar = next(track for track in tracks if track["language"] == "ar")

    assert client.post(f"/api/follows/{work}", json={
        "language": "en", "source_id": en["source_id"], "track_id": en["id"]}).status_code == 200
    assert client.get(f"/api/works/{work}", params={"track_id": ar["id"]}).json()["follow"]["following"] is False
    assert client.post(f"/api/follows/{work}", json={
        "language": "ar", "source_id": ar["source_id"], "track_id": ar["id"]}).status_code == 200

    rows = client.get("/api/follows").json()["follows"]
    assert {(row["work_id"], row["language"], row["track_id"], row["work_title"]) for row in rows} == {
        (work, "en", en["id"], "The Irregular Chronicle"),
        (work, "ar", ar["id"], "The Irregular Chronicle"),
    }
    assert client.get(f"/api/works/{work}", params={"track_id": en["id"]}).json()["follow"]["language"] == "en"
    assert client.get(f"/api/works/{work}", params={"track_id": ar["id"]}).json()["follow"]["language"] == "ar"
    assert client.delete(f"/api/follows/{work}", params={"language": "ar"}).status_code == 200
    assert client.get(f"/api/works/{work}", params={"track_id": ar["id"]}).json()["follow"]["following"] is False
    assert client.get(f"/api/works/{work}", params={"track_id": en["id"]}).json()["follow"]["following"] is True


def test_unknown_work_is_a_plain_404(api):
    client, _ = api
    response = client.get("/api/works/does-not-exist")
    assert response.status_code == 404 and response.json()["error"]["code"] == "WORK_NOT_FOUND"


def test_a_local_book_file_is_served_for_the_isolated_viewer(api):
    """Master §26.22, §27: EPUB and PDF bytes reach a sandboxed viewer, never the app origin."""
    client, tmp_path = api
    pdf = make_pdf(tmp_path / "book.pdf", pages=2)
    review = client.post("/api/import/uploads?filename=book.pdf", content=pdf.read_bytes(),
                         headers={"Content-Type": "application/octet-stream"}).json()
    assert review["format"] == "pdf"
    imported = client.post("/api/import", json={"upload_id": review["upload_id"], "title": "A Book",
                                                "content_type": "book", "language": "en"}).json()

    response = client.get(f"/api/reader/units/{imported['reading_unit_id']}/file")
    assert response.status_code == 200
    assert response.content.startswith(b"%PDF-")
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["content-security-policy"] == "sandbox; default-src 'none'"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["content-disposition"].startswith("inline")
    assert response.headers["cache-control"] == "no-store"


def test_asking_for_a_file_that_is_not_downloaded_says_so(api):
    client, tmp_path = api
    imported = import_work(client, tmp_path)
    missing = client.get("/api/reader/units/does-not-exist/file")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "UNIT_NOT_FOUND"
    # A CBZ is read page by page rather than handed over whole.
    cbz = client.get(f"/api/reader/units/{imported['reading_unit_id']}/file")
    assert cbz.status_code == 200 and cbz.headers["content-type"] == "application/vnd.comicbook+zip"


def test_progress_can_be_read_back_so_a_reader_knows_the_revision_it_must_carry(api):
    client, tmp_path = api
    imported = import_work(client, tmp_path)
    unit = imported["reading_unit_id"]

    fresh = client.get(f"/api/reader/units/{unit}/progress")
    assert fresh.status_code == 200, fresh.text
    assert fresh.json() == {"read_state": "unread", "fraction": None, "locator": None, "revision": 0}

    client.post(f"/api/reader/units/{unit}/progress", json={"fraction": 0.4, "revision": 0, "locator": {"page": 2}})
    again = client.get(f"/api/reader/units/{unit}/progress").json()
    assert again["revision"] == 1 and again["locator"] == {"page": 2}

    # A tab that carries the revision it just read is accepted; a stale one is not (§26.23).
    assert client.post(f"/api/reader/units/{unit}/progress",
                       json={"fraction": 0.6, "revision": again["revision"]}).status_code == 200
    stale = client.post(f"/api/reader/units/{unit}/progress", json={"fraction": 0.5, "revision": 1})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "STALE_PROGRESS"

    assert client.get("/api/reader/units/nope/progress").status_code == 404


def test_reader_settings_come_from_the_one_defaults_registry(api):
    """§42/D2, §26.18: the reader's preload window has one source of truth, and an override wins."""
    client, _ = api

    defaults = client.get("/api/reader/settings")
    assert defaults.status_code == 200, defaults.text
    assert defaults.json() == {
        "auto_mark_read_threshold": 0.97,
        "smart_controls_hide_after_ms": 3000,
        "remember_per_work": True,
        "preload_next": 15,
        "preload_previous": 4,
    }

    changed = client.post("/api/reader/settings", json={"preload_next": 3})
    assert changed.status_code == 200 and changed.json()["preload_next"] == 3
    assert client.get("/api/reader/settings").json()["preload_next"] == 3
    assert client.get("/api/reader/settings").json()["preload_previous"] == 4    # untouched

    assert client.post("/api/reader/settings", json={"preload_next": 0}).status_code == 422
    assert client.post("/api/reader/settings", json={"preload_next": 500}).status_code == 422


def test_units_say_whether_their_local_copy_is_sound(api):
    """§26.19, §26.21: the reader distinguishes not downloaded from downloaded-but-not-readable."""
    client, tmp_path = api
    imported = import_work(client, tmp_path)

    sound = client.get(f"/api/works/{imported['work_id']}").json()["units"][0]
    assert sound["downloaded"] is True and sound["integrity"] == "ok"

    # The real way a copy goes bad: the file leaves, and the scanner notices (§38).
    for managed in (tmp_path / "library").rglob("*.cbz"):
        managed.unlink()
    assert client.post("/api/storage/scan").status_code == 200

    broken = client.get(f"/api/works/{imported['work_id']}").json()["units"][0]
    assert broken["downloaded"] is False                    # nothing sound to read
    assert broken["integrity"] == "missing_local_file"      # but the library knows what is missing


def test_a_local_work_has_no_source_to_repair_from(api):
    """§26.21, INV-11: a file you imported yourself has no source behind it, and OneShelf says so
    plainly rather than pretending it can fetch it again."""
    client, tmp_path = api
    imported = import_work(client, tmp_path)
    unit = imported["reading_unit_id"]

    plain = client.post("/api/downloads", json={"unit_ids": [unit]}).json()
    assert plain["skipped"] == 1 and plain["pending"] == 0     # a sound unit is not fetched again

    for managed in (tmp_path / "library").rglob("*.cbz"):
        managed.unlink()
    client.post("/api/storage/scan")

    response = client.post("/api/downloads", json={"unit_ids": [unit], "repair": True})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "CANNOT_ENQUEUE"


def test_the_reader_can_ask_what_another_source_offers_for_this_unit(api):
    """§26.16: the reader's own question — same language, named source, and no guess when uncertain."""
    from oneshelf.db.connection import open_database
    from oneshelf.domain.ids import new_id

    client, tmp_path = api
    imported = import_work(client, tmp_path)
    unit = imported["reading_unit_id"]

    offer = client.get(f"/api/reader/units/{unit}/alternatives").json()
    assert offer["unit_id"] == unit and offer["alternatives"] == []     # one track, nothing to offer

    with open_database(tmp_path / "data" / "oneshelf.db") as conn:
        # An imported file carries no chapter number of its own, so numbering it is what makes the
        # question answerable at all — without a number there is nothing two sources can agree on.
        conn.execute("UPDATE reading_units SET user_number = '1' WHERE id = ?", (unit,))
        number = ("1", conn.execute("SELECT unit_type FROM reading_units WHERE id = ?",
                                    (unit,)).fetchone()[0])
        track = new_id()
        conn.execute("INSERT INTO source_tracks (id, work_id, source_id, language, kind, created_at)"
                     " VALUES (?,?,?,?,?,?)",
                     (track, imported["work_id"], "mangadex", "en", "source", "2026-01-01T00:00:00+00:00"))
        conn.execute("INSERT INTO reading_units (id, track_id, source_unit_key, display_title, unit_type,"
                     " source_number, source_order, first_seen_at) VALUES (?,?,?,?,?,?,?,?)",
                     (new_id(), track, "md-1", "Chapter 1", number[1], number[0], 1.0,
                      "2026-01-01T00:00:00+00:00"))

    alternative = client.get(f"/api/reader/units/{unit}/alternatives").json()["alternatives"]
    assert [a["source_id"] for a in alternative] == ["mangadex"]
    assert alternative[0]["confident"] is True and alternative[0]["unit_title"] == "Chapter 1"


def test_asking_about_a_unit_that_is_not_here_is_a_plain_404(api):
    client, _ = api
    response = client.get("/api/reader/units/nope/alternatives")
    assert response.status_code == 404 and response.json()["error"]["code"] == "UNIT_NOT_FOUND"


@pytest.mark.parametrize("path,body", [
    ("/api/reader/units/missing/progress", {"fraction": 0.5}),
    ("/api/reader/units/missing/engagement", {"fraction": 0.5, "interacted": True}),
    ("/api/reader/units/missing/mark-read", None),
    ("/api/reader/units/missing/mark-unread", None),
])
def test_reader_writes_for_missing_units_return_404(api, path, body):
    client, _ = api
    response = client.post(path, json=body)
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "UNIT_NOT_FOUND"


@pytest.mark.parametrize("failure,status,code", [
    (RateLimited(12), 429, "RATE_LIMITED"),
    (CapabilityError("transport", "source failed"), 502, "SOURCE_FAILED"),
])
def test_reader_page_reports_source_failures(api, monkeypatch, failure, status, code):
    client, _ = api

    async def failing_page(_unit_id, _index, *, prefetch=False, known=(), opened_by=None):
        raise failure

    monkeypatch.setattr(client.app.state.services.reader, "page", failing_page)
    response = client.get("/api/reader/units/any/pages/1")
    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    if code == "SOURCE_FAILED":
        # A sentence for a person; the engine's category travels beside it, never inside it.
        assert response.json()["error"]["category"] == "transport"
        assert "transport" not in response.json()["error"]["message"]
        assert "source failed" not in response.json()["error"]["message"]


def test_a_failed_source_is_explained_by_what_happened():
    import json

    from oneshelf.api.sources import source_failed

    def said(category):
        return json.loads(source_failed(CapabilityError(category, "engine words")).body)["error"]["message"]

    assert "your network may block it" in said("transport")
    assert "members only" in said("access_refused") and "in a moment" not in said("access_refused")
    assert "in a moment" in said("server_error")
    assert all("engine words" not in said(c) and c not in said(c) for c in ("transport", "access_refused", "server_error"))


def test_local_pdf_pages_report_unavailable_instead_of_server_error(api):
    client, tmp_path = api
    pdf = make_pdf(tmp_path / "book.pdf")
    upload = client.post("/api/import/uploads?filename=book.pdf", content=pdf.read_bytes()).json()
    imported = client.post("/api/import", json={"upload_id": upload["upload_id"], "title": "Book",
                                                    "content_type": "book"}).json()
    unit_id = imported["reading_unit_id"]
    for path in (f"/api/reader/units/{unit_id}/pages", f"/api/reader/units/{unit_id}/pages/1"):
        response = client.get(path)
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "PAGES_NOT_AVAILABLE"


def test_the_same_file_imported_twice_is_stored_twice(api):
    """§49 EX-14: no deduplication. One work's file is never quietly another work's file (INV-23)."""
    from pathlib import Path

    client, tmp_path = api
    content = make_cbz(tmp_path / "same.cbz").read_bytes()
    stored = []
    for title in ("First Work", "Second Work"):
        upload = client.post("/api/import/uploads?filename=same.cbz", content=content,
                             headers={"Content-Type": "application/octet-stream"}).json()
        imported = client.post("/api/import", json={"upload_id": upload["upload_id"], "title": title,
                                                    "content_type": "manga", "language": "en"}).json()
        assert imported["work_id"]
        stored.append(imported)

    files = sorted(p for p in Path(tmp_path / "library").rglob("*.cbz") if p.is_file())
    assert len(files) == 2, "identical content was stored once and shared between two works"
    assert files[0].read_bytes() == files[1].read_bytes()
    assert files[0].stat().st_ino != files[1].stat().st_ino     # two files, not one under two names


def test_i101_a_local_document_is_served_in_ranges_with_its_isolation_headers(api):
    """§26.22 / §56: pdf.js can ask for byte ranges; the whole file is never held in memory to answer."""
    client, tmp_path = api
    path = make_pdf(tmp_path / "book.pdf", pages=3)
    review = client.post("/api/import/uploads?filename=book.pdf", content=path.read_bytes(),
                         headers={"Content-Type": "application/octet-stream"}).json()
    unit = client.post("/api/import", json={"upload_id": review["upload_id"], "title": "A Book",
                                            "content_type": "book", "language": "en"}).json()["reading_unit_id"]
    whole = client.get(f"/api/reader/units/{unit}/file")
    assert whole.status_code == 200 and whole.content == path.read_bytes()
    assert whole.headers["accept-ranges"] == "bytes"
    part = client.get(f"/api/reader/units/{unit}/file", headers={"Range": "bytes=0-99"})
    assert part.status_code == 206 and part.content == path.read_bytes()[:100]
    for response in (whole, part):
        assert response.headers["content-security-policy"] == "sandbox; default-src 'none'"
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["content-type"] == "application/pdf"
