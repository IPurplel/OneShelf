"""A backup of one OneShelf restored in another, by the person who does it: over HTTP, with the real boundary."""
from contextlib import contextmanager

import pytest
from starlette.testclient import TestClient

from oneshelf.api.app import AppConfig, create_app

from ..fixtures.sign_in_budget import roomy_sign_in_budget

LOOKS = {"icon": "moon", "color": "sea"}


@pytest.fixture(autouse=True)
def _budget():
    with roomy_sign_in_budget():
        yield


@contextmanager
def machine(tmp_path):
    """A running OneShelf, and how to open another browser on it."""
    app = create_app(AppConfig.from_env({
        "ONESHELF_DATA_DIR": str(tmp_path / "data"), "ONESHELF_ALLOWED_HOSTS": "testserver",
        "ONESHELF_SESSION_KEY_FILE": str(tmp_path / "keys" / "session.key")}))
    with TestClient(app, client=("127.0.0.1", 50000)) as running:
        def browser():
            client = TestClient(app, client=("127.0.0.1", 50001))
            client.portal = running.portal
            return client

        yield browser


def ok(response):
    assert response.status_code < 300, response.text
    return response.json()


def code(response):
    return response.status_code, response.json()["error"]["code"]


@pytest.mark.parametrize("mode", ["merge", "replace"])
def test_alone_and_without_a_password_nothing_is_left_to_do(tmp_path, mode):
    with machine(tmp_path / "old") as browser:
        omar = browser()
        ok(omar.post("/api/profiles/setup", json={"name": "Omar", **LOOKS}))
        ok(omar.post("/api/tags", json={"name": "Omar's tag"}))
        archive = ok(omar.post("/api/backups", json={"kind": "library"}))["path"]
    with machine(tmp_path / "new") as browser:
        answer = ok(browser().post("/api/restore", json={"path": archive, "mode": mode}))
        assert answer["accounts"] == {"locked": [], "manager_password_required": False, "message": None}
        anyone = browser()                                                  # no cookie, no question
        here = ok(anyone.get("/api/profiles"))
        assert here["setup_required"] is False and here["current"] == here["profiles"][0]["id"]
        assert [(p["name"], p["is_manager"]) for p in here["profiles"]] == [("Omar", True)]
        assert "Omar's tag" in anyone.get("/api/tags").text
        ok(anyone.get("/api/backups"))                                      # and manages everything


@pytest.mark.parametrize("had_password", [True, False])
@pytest.mark.parametrize("mode", ["merge", "replace"])
def test_a_household_gets_back_in_by_doing_what_the_answer_says(tmp_path, mode, had_password):
    with machine(tmp_path / "old") as browser:
        omar, sara = browser(), browser()
        ok(omar.post("/api/profiles/setup", json={"name": "Omar", "password": "omar at the old place", **LOOKS}))
        ok(sara.post("/api/profiles", json={
            "name": "Sara", "password": "sara at the old place" if had_password else None, **LOOKS}))
        ok(sara.post("/api/tags", json={"name": "Sara's tag"}))
        archive = ok(omar.post("/api/backups", json={"kind": "library"}))["path"]
    with machine(tmp_path / "new") as browser:
        omar, sara = browser(), browser()
        left = ok(omar.post("/api/restore", json={"path": archive, "mode": mode}))["accounts"]
        assert left["manager_password_required"] is True and [who["name"] for who in left["locked"]] == ["Sara"]
        ids = {p["name"]: p["id"] for p in ok(omar.get("/api/profiles"))["profiles"]}

        # Nobody opens Sara's account before a manager acts, and an open manager cannot act either.
        for password in (None, "sara at the old place"):
            assert code(sara.post(f"/api/profiles/{ids['Sara']}/select", json={"password": password})) == (
                401, "WRONG_PASSWORD")
        ok(omar.post(f"/api/profiles/{ids['Omar']}/select", json={}))
        reset = {"current_password": None, "new_password": "sara at the new place"}
        assert code(omar.put(f"/api/profiles/{ids['Sara']}/password", json=reset)) == (409, "MANAGER_PASSWORD_REQUIRED")

        # What the answer says: one's own password first, then Sara's.
        ok(omar.put(f"/api/profiles/{ids['Omar']}/password", json={"new_password": "omar at the new place"}))
        ok(omar.put(f"/api/profiles/{ids['Sara']}/password", json={**reset, "current_password": "omar at the new place"}))
        ok(sara.post(f"/api/profiles/{ids['Sara']}/select", json={"password": "sara at the new place"}))
        assert "Sara's tag" in sara.get("/api/tags").text and "Sara's tag" not in omar.get("/api/tags").text
        ok(omar.get("/api/backups"))
        assert code(sara.get("/api/backups")) == (403, "MANAGER_REQUIRED")


@pytest.mark.parametrize("mode", ["merge", "replace"])
def test_a_household_without_its_first_account_gets_back_in_through_the_setup(tmp_path, mode):
    """Nobody in the archive has a password or the first account, so whoever sets the machine up lets them in."""
    with machine(tmp_path / "old") as browser:
        omar, sara = browser(), browser()
        ok(omar.post("/api/profiles/setup", json={"name": "Omar", "password": "omar at the old place", **LOOKS}))
        sara_id = ok(sara.post("/api/profiles", json={"name": "Sara", "password": "sara at the old place", **LOOKS}))[
            "profile"]["id"]
        ok(browser().post("/api/profiles", json={"name": "Noor", **LOOKS}))
        ok(omar.patch(f"/api/profiles/{sara_id}", json={"is_manager": True}))
        ok(omar.request("DELETE", "/api/profiles/first", json={"current_password": "omar at the old place"}))
        archive = ok(sara.post("/api/backups", json={"kind": "library"}))["path"]
    with machine(tmp_path / "new") as browser:
        who = browser()
        left = ok(who.post("/api/restore", json={"path": archive, "mode": mode}))["accounts"]
        assert [each["name"] for each in left["locked"]] == ["Noor", "Sara"]
        assert ok(who.get("/api/profiles"))["setup_required"] is True
        assert code(browser().post("/api/profiles", json={"name": "Lea", **LOOKS})) == (409, "SETUP_FIRST")
        ok(who.post("/api/profiles/setup", json={"name": "Omar", "password": "omar at the new place", **LOOKS}))
        for each in left["locked"]:
            theirs = browser()
            assert code(theirs.post(f"/api/profiles/{each['id']}/select", json={})) == (401, "WRONG_PASSWORD")
            ok(who.put(f"/api/profiles/{each['id']}/password",
                       json={"current_password": "omar at the new place", "new_password": "welcome back"}))
            ok(theirs.post(f"/api/profiles/{each['id']}/select", json={"password": "welcome back"}))
