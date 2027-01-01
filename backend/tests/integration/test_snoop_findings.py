"""What the review of accounts found open. Each test says what should hold and fails today; `strict` makes it speak up
the day it is mended, and then the mark goes."""
import pytest

from .test_profiles_api import (  # noqa: F401  (fixtures)
    LOOK, SECRET, app, browser, child, config, create, limiter, parent, select,
)

NEW = "set by mona 1"


def _id_of(client):
    return client.get("/api/profiles").json()["current"]


@pytest.mark.xfail(strict=True, reason="the notice can be seen and cleared by whoever set the password")
def test_a_manager_who_set_a_password_cannot_take_the_notice_about_it_away(browser, parent, child):
    child_id = _id_of(child)
    assert parent.put(f"/api/profiles/{child_id}/password",
                      json={"current_password": SECRET, "new_password": NEW}).status_code == 200
    manager_inside = browser()
    assert select(manager_inside, child_id, NEW).status_code == 200
    manager_inside.post("/api/notifications/mark-all-seen")
    manager_inside.post("/api/notifications/clear-seen")
    manager_inside.post("/api/profiles/sign-out")

    owner = browser()
    assert select(owner, child_id, NEW).status_code == 200
    titles = [n["title"] for n in owner.get("/api/notifications").json()["notifications"]]
    assert "A new password was set for you" in titles


@pytest.mark.xfail(strict=True, reason="merge adds the account as it was: without a password, open to anyone")
def test_an_account_deleted_with_a_password_does_not_come_back_open(browser, parent):
    sami = browser()
    sami_id = create(sami, "Sami")["id"]
    assert sami.post("/api/tags", json={"name": "only mine"}).status_code < 300
    backup = parent.post("/api/backups", json={"kind": "library"}).json()["id"]
    assert sami.put(f"/api/profiles/{sami_id}/password", json={"new_password": "sami reads 1"}).status_code == 200
    assert sami.request("DELETE", f"/api/profiles/{sami_id}",
                        json={"current_password": "sami reads 1"}).status_code == 200

    restored = parent.post("/api/restore", json={"backup_id": backup, "mode": "merge"})
    assert restored.status_code == 200, restored.text
    assert select(browser(), sami_id).status_code in (401, 404)


@pytest.mark.xfail(strict=True, reason="bind and open take a work_id and move the listing without asking for a manager")
def test_a_member_cannot_move_a_source_away_from_a_work_others_follow(app, parent, child):
    body = {"source_id": "a.source", "listing_key": "k1", "title": "Ash", "language": "en"}
    ash = parent.post("/api/listings/bind", json=body)
    other = parent.post("/api/listings/bind", json={**body, "listing_key": "k2", "title": "Birch"})
    assert ash.status_code == other.status_code == 200, ash.text
    track = ash.json()["track_id"]
    child.post("/api/listings/bind", json={**body, "work_id": other.json()["work_id"]})
    listing = app.state.services.conn.execute("SELECT listing_id FROM source_tracks WHERE id = ?", (track,)).fetchone()
    assert listing[0] is not None


@pytest.mark.xfail(strict=True, reason="others_with_it is counted for any work, also one not on the manager's shelf")
def test_a_manager_is_not_told_whether_someone_else_has_a_work(parent, child):
    work = parent.post("/api/listings/bind", json={"source_id": "a.source", "listing_key": "k1", "title": "Ash",
                                                   "language": "en"}).json()["work_id"]
    before = parent.get(f"/api/shelf/{work}/removal-summary").json()
    assert child.post(f"/api/shelf/{work}").status_code < 300
    assert parent.get(f"/api/shelf/{work}/removal-summary").json() == before
