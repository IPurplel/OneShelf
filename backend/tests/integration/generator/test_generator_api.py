"""Master §12.2–12.3 over HTTP: preview, tests, Generate, submission bundle, repair — each explicit."""
import zipfile

import pytest
from starlette.testclient import TestClient

from oneshelf.api.app import AppConfig, create_app
from oneshelf.net.http import FetchFailed, ResponseTooLarge, TooManyRedirects
from oneshelf.net.policy import BlockedDestination, DisallowedTarget
from testsource.server import HOST, BackgroundTestSource


@pytest.fixture
def live(tmp_path):
    """The app with the Test Source running, exactly as a developer's dev instance would be."""
    with BackgroundTestSource() as server:
        config = AppConfig.from_env({
            "ONESHELF_DATA_DIR": str(tmp_path / "data"),
            "ONESHELF_ALLOWED_HOSTS": "testserver",
            "ONESHELF_SESSION_KEY_FILE": str(tmp_path / "keys" / "session.key"),
            "ONESHELF_DEV_TEST_SOURCE": "1",
            "ONESHELF_DEV_TEST_SOURCE_ADDRESS": server.address(),
        })
        with TestClient(create_app(config), client=("127.0.0.1", 50000)) as client:
            yield client


def start_draft(live, path=f"http://{HOST}/gen/search?q=a"):
    return live.post("/api/generator/drafts", json={"url": path, "name": "Generated Test Source"})


def test_discovery_preview_shows_recipes_confidence_and_every_fetch(live):
    created = start_draft(live)
    assert created.status_code == 200
    draft_id = created.json()["id"]

    preview = live.get(f"/api/generator/drafts/{draft_id}").json()
    assert preview["manifest"]["network"]["domains"] == [HOST]
    assert set(preview["recipes"]) == {"search", "work", "catalog", "reader"}
    assert preview["confidence"]["search"] in ("confirmed", "probable")
    assert preview["fetches"] and all("url" in f and "status" in f for f in preview["fetches"])
    assert live.get("/api/generator/drafts").json()["drafts"][0]["id"] == draft_id


def test_tests_run_before_anything_is_generated(live):
    draft_id = start_draft(live).json()["id"]
    report = live.post(f"/api/generator/drafts/{draft_id}/test").json()
    assert report["passed"] is True and report["cases"] >= 1


def test_generate_writes_a_package_and_does_not_install_it(live, tmp_path):
    draft_id = start_draft(live).json()["id"]
    generated = live.post(f"/api/generator/drafts/{draft_id}/generate").json()
    assert generated["path"].endswith(".osp") and zipfile.is_zipfile(generated["path"])
    assert generated["installed"] is False
    assert live.get("/api/sources").json()["sources"] == []          # §12.3: Generate != Install


def test_a_submission_bundle_is_prepared_locally_and_never_published(live):
    draft_id = start_draft(live).json()["id"]
    live.post(f"/api/generator/drafts/{draft_id}/generate")
    bundle = live.post(f"/api/generator/drafts/{draft_id}/submission").json()
    assert bundle["published"] is False and bundle["path"].endswith(".zip")
    with zipfile.ZipFile(bundle["path"]) as archive:
        names = set(archive.namelist())
    assert "submission.json" in names and any(n.endswith(".osp") for n in names)


def test_an_unsupported_site_is_reported_not_faked(live):
    created = start_draft(live, f"http://{HOST}/js-search?q=a")
    body = created.json()
    assert created.status_code == 200
    preview = live.get(f"/api/generator/drafts/{body['id']}").json()
    assert "search" in preview["unsupported"]
    assert any("javascript" in note.lower() for note in preview["notes"])


def test_repair_diffs_and_validates_before_the_developer_installs(live):
    draft_id = start_draft(live).json()["id"]
    generated = live.post(f"/api/generator/drafts/{draft_id}/generate").json()
    permissions = live.get(f"/api/generator/drafts/{draft_id}").json()["permissions"]
    installed = live.post(f"/api/generator/drafts/{draft_id}/install",
                          json={"approved_permissions": permissions})
    assert installed.status_code == 200, installed.text
    plugin_id = installed.json()["plugin_id"]

    live.post("/api/generator/test-source/markup", json={"version": 2})
    response = live.post(f"/api/generator/repair/{plugin_id}/diagnose")
    assert response.status_code == 200, response.text
    assert response.json()["broken"] == ["catalog"]

    repaired = live.post(f"/api/generator/repair/{plugin_id}").json()
    assert repaired["validated"] is True and repaired["version"] == "0.1.1"
    assert any(change["capability"] == "catalog" for change in repaired["changes"])
    assert repaired["installed"] is False                              # activation stays an explicit action

    activated = live.post(f"/api/generator/repair/{plugin_id}/activate",
                          json={"path": repaired["path"], "approved_permissions": permissions})
    assert activated.status_code == 200 and activated.json()["version"] == "0.1.1"


# -- a site that cannot be read is an answer, not a fault of OneShelf ------------------------------------------

@pytest.mark.parametrize("address, sentence", [
    # The Test Source speaks plain HTTP: over https the connection fails before any answer.
    (f"https://{HOST}/gen/search?q=a&token=s3cret", "did not answer"),
    (f"ftp://{HOST}/list?token=s3cret", "may not open this address"),
])
def test_a_site_that_cannot_be_read_is_said_plainly(live, caplog, address, sentence):
    answer = start_draft(live, address)
    assert answer.status_code == 422, answer.text
    problem = answer.json()["error"]
    assert problem["code"] == "DISCOVERY_FAILED" and sentence in problem["message"]
    assert HOST not in answer.text and "s3cret" not in answer.text
    assert any(record.name == "oneshelf.generator.service" for record in caplog.records)     # why, for the owner
    assert "s3cret" not in caplog.text


def test_a_refused_address_is_not_told_where_it_leads(live, monkeypatch, caplog):
    async def refuse(url, **_):
        raise BlockedDestination("inside.example resolves to a non-public address (10.1.2.3)")
    monkeypatch.setattr("oneshelf.generator.service.discover", refuse)
    answer = start_draft(live, "https://inside.example/")
    assert answer.status_code == 422 and answer.json()["error"]["category"] == "not_allowed"
    assert "inside.example" not in answer.text and "10.1.2.3" not in answer.text and "public" not in answer.text
    assert "BlockedDestination" in caplog.text


@pytest.mark.parametrize("step", ["diagnose", "repair"])
@pytest.mark.parametrize("trouble, category", [
    (FetchFailed("TimeoutError: "), "transport"), (BlockedDestination("no addresses for x"), "not_allowed"),
    (DisallowedTarget("domain not allowlisted: x"), "not_allowed")])
def test_checking_and_repairing_a_source_say_it_the_same_way(live, monkeypatch, step, trouble, category):
    draft_id = start_draft(live).json()["id"]
    live.post(f"/api/generator/drafts/{draft_id}/generate")
    permissions = live.get(f"/api/generator/drafts/{draft_id}").json()["permissions"]
    plugin_id = live.post(f"/api/generator/drafts/{draft_id}/install",
                          json={"approved_permissions": permissions}).json()["plugin_id"]

    async def fail(*_, **__):
        raise trouble
    monkeypatch.setattr(f"oneshelf.generator.service.{step}", fail)
    answer = live.post(f"/api/generator/repair/{plugin_id}" + ("/diagnose" if step == "diagnose" else ""))
    assert answer.status_code == 422, answer.text
    assert (answer.json()["error"]["code"], answer.json()["error"]["category"]) == ("DISCOVERY_FAILED", category)


@pytest.mark.parametrize("address", ["https://[bad/", "https://site.example:port/", "site.example/list", "https:///list"])
def test_what_is_not_a_web_address_is_said_before_anything_is_fetched(live, monkeypatch, address):
    async def reached(*_, **__):
        raise AssertionError("nothing may be fetched")
    monkeypatch.setattr("oneshelf.net.http.HttpClient.fetch", reached)
    answer = start_draft(live, address)
    assert answer.status_code == 422, answer.text
    assert answer.json()["error"]["category"] == "not_an_address" and "example" not in answer.text


def test_a_bare_machine_address_may_not_be_opened(live):
    answer = start_draft(live, "http://127.0.0.1/")
    assert answer.status_code == 422, answer.text
    assert answer.json()["error"]["category"] == "not_allowed" and "127.0.0.1" not in answer.text


@pytest.mark.parametrize("trouble", [TooManyRedirects("5 redirects from x"), ResponseTooLarge("x is larger than 1")])
def test_a_page_that_never_ends_cannot_be_read(live, monkeypatch, trouble):
    async def fail(*_, **__):
        raise trouble
    monkeypatch.setattr("oneshelf.net.http.HttpClient.fetch", fail)
    answer = start_draft(live)
    assert answer.status_code == 422, answer.text
    assert answer.json()["error"]["category"] == "unreadable" and str(trouble) not in answer.text


@pytest.mark.parametrize("mistake", [KeyError("a mistake in the code"), ValueError("a mistake in the code")])
def test_a_fault_of_oneshelf_itself_is_not_dressed_up_as_the_site(live, monkeypatch, mistake):
    async def fault(*_, **__):
        raise mistake
    monkeypatch.setattr("oneshelf.generator.service.discover", fault)
    with pytest.raises(type(mistake)):
        start_draft(live)
