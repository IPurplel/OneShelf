"""Two people in one OneShelf, every route, in both directions (ADR 0006).

Omar manages it, Sara does not, and each has a password and a browser of their own. Both keep something of every
kind, on a Work of their own. Then each asks for everything the other has, and changes everything that can be
changed with the other's ids. The routes come from the register, so a new one is crawled the day it is added, and a
new way to change something fails here until it says how it is called.
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time
from collections import Counter
from contextlib import closing
from dataclasses import dataclass, field, replace

import httpx2
import pytest
from starlette.testclient import TestClient

from oneshelf.api.app import AppConfig, create_app
from oneshelf.notifications.service import IMPORTANT
from oneshelf.profiles.registry import ROUTES, TABLE_OWNERSHIP
from oneshelf.profiles.sessions import COOKIE_NAME
from testsource.build import build_package
from testsource.server import TestSourceServer
from tests.fixtures.builders import make_cbz

from ..fixtures.sign_in_budget import roomy_sign_in_budget

TS = "oneshelf.test-source"
NOBODYS = "nothingbythisid"
LOOKS = {"icon": "moon", "color": "sea"}
PASSWORDS = {"Omar": "omar reads at night", "Sara": "sara reads at noon"}


@dataclass(frozen=True)
class Person:
    """One of the two: their browser, and the ids and words that are theirs alone."""
    name: str
    browser: TestClient
    id: str
    manager: bool
    listing_key: str
    work: str
    track: str
    listing: str
    unit: str
    second_unit: str
    batch: str
    job: str
    tag: str = ""
    collection: str = ""
    bookmark: str = ""
    highlight: str = ""
    session: str = ""
    undo: str = ""
    words: tuple[str, ...] = ()

    def without_ids(self) -> Person:
        """The same requests, with ids of personal things that nobody has. Downloads are among them for a member."""
        return replace(self, tag=NOBODYS, collection=NOBODYS, bookmark=NOBODYS, highlight=NOBODYS, session=NOBODYS,
                       undo=NOBODYS, batch=NOBODYS, job=NOBODYS)


@dataclass
class House:
    app: object
    database: str
    upload: bytes
    people: dict[str, Person] = field(default_factory=dict)
    quiet: dict[str, dict[str, str]] = field(default_factory=dict)      # what Omar saw before Sara did anything

    def rows(self, sql: str, *values) -> list[tuple]:
        with closing(sqlite3.connect(self.database)) as conn:           # from outside: a plain look at the file
            return conn.execute(sql, values).fetchall()

    def owned(self, person: Person) -> dict[str, list[dict]]:
        """Every row that is this person's, by table."""
        person.browser.portal.call(self.app.state.services.reader.saved)     # a page just turned is written soon after
        found = {}
        with closing(sqlite3.connect(self.database)) as conn:
            conn.row_factory = sqlite3.Row
            for table, owner in TABLE_OWNERSHIP.items():
                columns = {c[1] for c in conn.execute(f"PRAGMA table_info({table})")}
                if owner.kind == "through":
                    chain, name = "", table
                    while TABLE_OWNERSHIP[name].kind == "through":
                        step = TABLE_OWNERSHIP[name]
                        chain += f" JOIN {step.parent} ON {step.parent}.id = {name}.{step.column}"
                        name = step.parent
                    sql = f"SELECT {table}.* FROM {table}{chain} WHERE {name}.profile_id = ?"
                elif "profile_id" in columns:
                    sql = f"SELECT * FROM {table} WHERE profile_id = ?"
                elif table == "profiles":
                    sql = "SELECT * FROM profiles WHERE id = ?"
                else:
                    continue
                found[table] = sorted((dict(r) for r in conn.execute(sql, (person.id,))), key=repr)
        return found


# -- the house -------------------------------------------------------------------------------------------------------

def ok(response):
    assert response.status_code < 300, (response.request.method, str(response.request.url), response.text[:400])
    return response.json()


def moving_in(house: House, browser: TestClient, name: str, listing_key: str, library: dict) -> Person:
    """A Work of their own and a finished download of its first unit. Nothing personal yet, but for the shelf."""
    here = next(p for p in ok(browser.get("/api/profiles"))["profiles"] if p["name"] == name)
    bound = library[listing_key]
    units = [r[0] for r in house.rows("SELECT id FROM reading_units WHERE track_id = ? ORDER BY source_order",
                                      bound["track_id"])]
    batch = ok(browser.post("/api/downloads", json={"unit_ids": units[:1]}))["batch_id"]
    deadline = time.time() + 30
    while ok(browser.get(f"/api/downloads/{batch}"))["state"] != "completed":
        assert time.time() < deadline, "the download did not finish"
        time.sleep(0.05)
    job = ok(browser.get(f"/api/downloads/{batch}"))["jobs"][0]["id"]
    session = next(s for s in ok(browser.get("/api/profiles/sessions"))["sessions"] if s["current"])["id"]
    return Person(name=name, browser=browser, id=here["id"], manager=here["is_manager"], listing_key=listing_key,
                  work=bound["work_id"], track=bound["track_id"], listing=bound["listing_id"], unit=units[0],
                  second_unit=units[1], batch=batch, job=job, session=session)


def living(house: House, person: Person, library: dict) -> Person:
    """Something of every kind, through the routes a person uses."""
    browser, work, unit = person.browser, person.work, person.unit
    words = tuple(f"{person.name}-only-{kind}" for kind in
                  ("tag", "collection", "note", "bookmark", "highlight", "notice"))
    ok(browser.post(f"/api/shelf/{work}", json={"favorite": True, "pinned": True}))
    tag = ok(browser.post("/api/tags", json={"name": words[0]}))["id"]
    ok(browser.post(f"/api/works/{work}/tags/{tag}"))
    collection = ok(browser.post("/api/collections", json={"name": words[1]}))["id"]
    ok(browser.post(f"/api/collections/{collection}/works/{work}"))
    ok(browser.put(f"/api/works/{work}/notes", json={"rating": 9, "note": words[2]}))
    ok(browser.post(f"/api/reader/units/{unit}/progress", json={"locator": {"page": 1}, "fraction": 0.37}))
    ok(browser.post(f"/api/reader/units/{person.second_unit}/mark-read"))
    bookmark = ok(browser.post(f"/api/reader/units/{unit}/bookmarks", json={"locator": {"page": 1},
                                                                            "label": words[3]}))["id"]
    highlight = ok(browser.post(f"/api/reader/units/{unit}/highlights", json={"locator": {"page": 1},
                                                                              "text": words[4]}))["id"]
    ok(browser.post(f"/api/follows/{work}", json={"language": "en", "source_id": TS, "track_id": person.track}))
    spare = library["manual"]
    ok(browser.post(f"/api/follows/{spare['work_id']}", json={"language": "en", "source_id": TS,
                                                              "track_id": spare["track_id"]}))
    undo = ok(browser.delete(f"/api/follows/{spare['work_id']}"))["undo_token"]
    ok(browser.put("/api/goals", json={"books_per_year": 7 if person.manager else 70}))
    ok(browser.post("/api/reader/settings", json={"preload_next": 3 if person.manager else 30}))
    ok(browser.post("/api/notifications/settings", json={"source_recovered": True}))
    ok(browser.post("/api/downloads/settings", json={"auto_download": {"read_ahead": 2 if person.manager else 20}}))
    services = house.app.state.services

    async def a_release_is_found():
        services.notifications.notify(IMPORTANT, profile_id=person.id, dedupe_key=f"new-release:{work}",
                                      title=words[5], summary="A new chapter", data={})
        follow = services.conn.execute("SELECT id FROM follows WHERE profile_id = ? AND work_id = ?",
                                       (person.id, work)).fetchone()[0]
        services.conn.execute(
            "INSERT INTO release_events (id, follow_id, work_id, track_id, unit_key, kind, detected_at)"
            " VALUES (?,?,?,?,?,?,?)",
            (f"release-{person.name}", follow, work, person.track, "new", "NEW_RELEASE", "2027-01-01T00:00:00+00:00"))

    browser.portal.call(a_release_is_found)
    return replace(person, tag=tag, collection=collection, bookmark=bookmark, highlight=highlight, undo=undo,
                   words=words)


@pytest.fixture(scope="module")
def source_server():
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
    yield holder["server"]
    stop.set()
    thread.join(10)


@pytest.fixture(scope="module")
def house(source_server, tmp_path_factory):
    tmp = tmp_path_factory.mktemp("house")
    config = AppConfig.from_env({
        "ONESHELF_DATA_DIR": str(tmp / "data"), "ONESHELF_ALLOWED_HOSTS": "testserver",
        "ONESHELF_SESSION_KEY_FILE": str(tmp / "keys" / "session.key"),
        "ONESHELF_DEV_TEST_SOURCE": "1", "ONESHELF_DEV_TEST_SOURCE_ADDRESS": f"127.0.0.1:{source_server.port}"})
    app = create_app(config)
    with roomy_sign_in_budget(), TestClient(app, client=("127.0.0.1", 50000)) as omar:
        sara = TestClient(app, client=("127.0.0.1", 50001))
        sara.portal = omar.portal                        # one event loop for both, as in the real server
        ok(omar.post("/api/profiles/setup", json={"name": "Omar", "password": PASSWORDS["Omar"], **LOOKS}))
        review = ok(omar.post("/api/sources/uploads", content=build_package(tmp / "ts.osp").read_bytes(),
                              headers={"Content-Type": "application/octet-stream"}))
        ok(omar.post("/api/sources/install", json={"upload_id": review["upload_id"],
                                                   "approved_permissions": review["permissions"]}))
        (tmp / "library").mkdir()
        ok(omar.post("/api/storage/roots", json={"name": "Library", "path": str(tmp / "library")}))
        library = {}
        for key, title, kind in (("irregular", "The Irregular Chronicle", "manga"), ("manual", "The Manual", "book"),
                                 ("paged", "Paged Archive", "comic")):
            library[key] = ok(omar.post("/api/listings/bind", json={
                "source_id": TS, "listing_key": key, "title": title, "language": "en", "content_type": kind}))
            ok(omar.post(f"/api/tracks/{library[key]['track_id']}/catalog/refresh"))
        ok(sara.post("/api/profiles", json={"name": "Sara", "password": PASSWORDS["Sara"], **LOOKS}))

        house = House(app, config.db_path, make_cbz(tmp / "upload.cbz").read_bytes())
        first, second = (moving_in(house, omar, "Omar", "irregular", library),
                         moving_in(house, sara, "Sara", "paged", library))
        house.people["Omar"] = living(house, first, library)
        ready = second.without_ids()
        house.quiet["before"] = answers(house.people["Omar"], ready, kinds=("personal", "mixed"))
        house.people["Sara"] = living(house, second, library)
        house.quiet["after"] = answers(house.people["Omar"], ready, kinds=("personal", "mixed"))
        yield house


@pytest.fixture(params=["Sara asks for what is Omar's", "Omar asks for what is Sara's"])
def pair(house, request):
    """(who asks, whose it is)"""
    who, whose = ("Sara", "Omar") if request.param.startswith("Sara") else ("Omar", "Sara")
    return house.people[who], house.people[whose]


# -- how each route is called ----------------------------------------------------------------------------------------

def open_to_everyone(methods) -> list[tuple[str, str]]:
    return [route for route, rule in ROUTES.items() if rule.access == "account" and route[0] in methods]


# An open stream never ends; what goes into it has a test of its own below.
NOT_CRAWLED = {("GET", "/api/events")}

QUERIES = {
    "/api/search": [{"q": "Archive"}, {"q": "Chronicle"}],
    "/api/shelf": [{"view": "all"}, {"view": "favorites"}, {"q": "a"}],
    "/api/discover/list": [{"source": TS}],
    "/api/discover/random": [{"from": "library"}, {"from": "sources"}],
    "/api/notifications": [{}, {"attention": "true"}],
    "/api/covers": [{"source": TS, "url": "https://cdn.testsource.example/cover"}],
}


def filled(template: str, whose: Person) -> str:
    """A route's path, with the ids of the person it belongs to."""
    mark = whose.highlight if "/highlights/" in template else whose.bookmark
    for name, value in {"work_id": whose.work, "unit_id": whose.unit, "track_id": whose.track, "tag_id": whose.tag,
                        "collection_id": whose.collection, "mark_id": mark, "session_id": whose.session,
                        "batch_id": whose.batch, "job_id": whose.job, "plugin_id": TS, "source_id": TS,
                        "profile_id": whose.id, "index": "1"}.items():
        template = template.replace("{" + name + "}", value)
    return template


def reads(whose: Person, kinds=("personal", "mixed", "shared")):
    for method, template in open_to_everyone({"GET"}):
        if (method, template) not in NOT_CRAWLED and ROUTES[method, template].kind in kinds:
            for query in QUERIES.get(template, [{}]):
                yield filled(template, whose), query


def answers(who: Person, whose: Person, **only) -> dict[str, str]:
    found = {}
    for path, query in reads(whose, **only):
        response = who.browser.get(path, params=query)
        # 403 and 404 are answers: not for them, no such thing of theirs. 422 would mean that the crawl asks wrongly.
        assert response.status_code in (200, 204, 403, 404, 409, 502, 503), (path, query, response.status_code, response.text[:300])
        found[f"{path} {json.dumps(query)}"] = response.text
    return found


def _listing(whose: Person) -> dict:
    return {"source_id": TS, "listing_key": whose.listing_key, "title": "A title", "language": "en"}


def _follow(whose: Person) -> dict:
    return {"language": "en", "source_id": TS, "track_id": whose.track}


NOTHING = [None]
# Every way to change something, with the bodies it is called with. `{action}` lists every action there is.
ACTIONS = {
    "/api/notifications/{action}": ("mark-all-seen", "cleanup", "clear-seen"),
    "/api/reader/units/{unit_id}/{action}": ("mark-unread", "mark-read"),
    "/api/downloads/{batch_id}/{action}": ("pause", "resume", "retry-failed", "cancel"),
    "/api/downloads/jobs/{job_id}/{action}": ("retry", "cancel"),
}
CHANGES = {
    ("POST", "/api/profiles/sign-out"): NOTHING,
    ("PATCH", "/api/profiles/{profile_id}"): [{"name": "Somebody else"}, {"is_manager": False}],
    ("PUT", "/api/profiles/{profile_id}/password"): [{"new_password": "a password I know"}],
    ("DELETE", "/api/profiles/{profile_id}/password"): [{"current_password": "guess"}],
    ("DELETE", "/api/profiles/{profile_id}"): [{"current_password": "guess"}],
    ("DELETE", "/api/profiles/sessions/{session_id}"): NOTHING,
    ("POST", "/api/search/retry"): [{"query": "Archive", "source_id": TS}],
    ("POST", "/api/resolve-url"): [{"url": "https://testsource.example/work/paged"}],
    ("POST", "/api/listings/bind"): [_listing],
    ("POST", "/api/listings/open"): [_listing],
    ("POST", "/api/listings/download"): [lambda whose: {**_listing(whose), "listing_key": "editions"}],
    ("POST", "/api/covers/kept"): [{"covers": []}],
    ("PATCH", "/api/works/{work_id}"): [{"title": "Corrected"}, {"title": None}],
    ("PATCH", "/api/reading-units/{unit_id}"): [{"title": "Corrected"}, {"title": None}],
    ("POST", "/api/tracks/{track_id}/catalog/refresh"): NOTHING,
    ("POST", "/api/tracks/{track_id}/catalog/trust"): [{"snapshot_id": NOBODYS}],
    ("POST", "/api/shelf/batch"): [lambda whose, action=action: {"work_ids": [whose.work], "action": action}
                                   for action in ("unfavorite", "complete", "remove", "delete_files")],
    ("POST", "/api/shelf/{work_id}"): [{"favorite": False, "pinned": False, "completed": True}],
    ("DELETE", "/api/shelf/{work_id}"): NOTHING,
    ("POST", "/api/follows/undo"): [lambda whose: {"undo_token": whose.undo}],
    ("POST", "/api/follows/check-all"): NOTHING,
    ("POST", "/api/follows/{work_id}"): [_follow],
    ("DELETE", "/api/follows/{work_id}"): NOTHING,
    ("POST", "/api/follows/{work_id}/preferred-source"): [_follow],
    ("POST", "/api/follows/{work_id}/auto-download"): [{"enabled": True}],
    ("POST", "/api/follows/{work_id}/seen"): NOTHING,
    ("POST", "/api/follows/{work_id}/check"): NOTHING,
    ("POST", "/api/tags"): [lambda whose: {"name": whose.words[0]}],
    ("DELETE", "/api/tags/{tag_id}"): NOTHING,
    ("POST", "/api/works/{work_id}/tags/{tag_id}"): NOTHING,
    ("DELETE", "/api/works/{work_id}/tags/{tag_id}"): NOTHING,
    ("POST", "/api/collections"): [lambda whose: {"name": whose.words[1]}],
    ("PATCH", "/api/collections/{collection_id}"): [{"name": "Renamed"}],
    ("DELETE", "/api/collections/{collection_id}"): NOTHING,
    ("POST", "/api/collections/{collection_id}/works/{work_id}"): NOTHING,
    ("DELETE", "/api/collections/{collection_id}/works/{work_id}"): NOTHING,
    ("PUT", "/api/works/{work_id}/notes"): [{"rating": 1, "note": "overwritten"}],
    ("DELETE", "/api/works/{work_id}/notes"): NOTHING,
    ("POST", "/api/notifications/{action}"): NOTHING,
    ("POST", "/api/notifications/settings"): [{"source_recovered": False}],
    ("PUT", "/api/goals"): [{"books_per_year": 1}],
    ("POST", "/api/reader/settings"): [{"preload_next": 1}],
    ("POST", "/api/reader/units/{unit_id}/progress"): [{"locator": {"page": 2}, "fraction": 0.9}],
    ("POST", "/api/reader/units/{unit_id}/engagement"): [{"fraction": 0.9, "interacted": True}],
    ("POST", "/api/reader/units/{unit_id}/read-ahead"): [{"page": 1}],
    ("POST", "/api/reader/units/{unit_id}/bookmarks"): [{"locator": {"page": 1}, "label": "mine"}],
    ("POST", "/api/reader/units/{unit_id}/highlights"): [{"locator": {"page": 1}, "text": "mine"}],
    ("POST", "/api/reader/units/{unit_id}/{action}"): NOTHING,
    ("DELETE", "/api/reader/bookmarks/{mark_id}"): NOTHING,
    ("DELETE", "/api/reader/highlights/{mark_id}"): NOTHING,
    ("POST", "/api/reader/works/{work_id}/leave"): NOTHING,
    ("POST", "/api/downloads"): [lambda whose: {"unit_ids": [whose.unit]}],
    ("POST", "/api/downloads/settings"): [{"auto_download": {"read_ahead": 1}}],
    ("POST", "/api/downloads/{batch_id}/reorder"): [lambda whose: {"job_ids": [whose.job]}],
    ("POST", "/api/downloads/{batch_id}/{action}"): NOTHING,
    ("POST", "/api/downloads/jobs/{job_id}/{action}"): [{}],
    ("POST", "/api/import/uploads"): [b"upload"],
    ("POST", "/api/import"): [{"upload_id": NOBODYS, "title": "Imported", "content_type": "comic"}],
}
# These correct the library for everybody, so they do touch rows of both, and only a manager may; the last test here
# follows them.
CORRECTIONS = {
    ("POST", "/api/mappings/merge"): lambda whose, other: {"work_id": whose.work, "other_work_id": other},
    ("POST", "/api/mappings/split"): lambda whose, other: {"listing_id": whose.listing, "title": "On its own"},
    ("POST", "/api/mappings/unlink"): lambda whose, other: {"listing_id": whose.listing},
    ("POST", "/api/mappings/never-match"): lambda whose, other: {"listing_id": whose.listing, "work_id": whose.work},
    ("POST", "/api/maintenance/reclassification"): lambda whose, other: None,
}
# What a manager may do to somebody else's account or download, and is tested to do in test_profiles_api.py and
# test_library_api.py. A member asking for the same is crawled.
MANAGERS_MAY = {route for route in CHANGES if route[1].startswith(("/api/profiles/{profile_id}", "/api/downloads/{batch",
                                                                   "/api/downloads/jobs/"))}


def changes(who: Person, whose: Person):
    for (method, template), bodies in CHANGES.items():
        if who.manager and (method, template) in MANAGERS_MAY:
            continue
        for action in ACTIONS.get(template, (None,)):
            for body in bodies:
                yield method, template, action, body


def request(house: House, who: Person, whose: Person, method: str, template: str, action, body):
    path = filled(template, whose).replace("{action}", action or "")
    body = body(whose) if callable(body) else body
    sent = {"content": house.upload} if body == b"upload" else {} if body is None else {"json": body}
    return who.browser.request(method, path, **sent)


def neutral(response, whose: Person) -> tuple[int, str]:
    text = response.text
    for own in (whose.tag, whose.collection, whose.bookmark, whose.highlight, whose.session, whose.undo, whose.batch,
                whose.job):
        text = text.replace(own, NOBODYS)
    return response.status_code, text


# -- the proofs ------------------------------------------------------------------------------------------------------

def test_every_route_is_crawled():
    """A new way to change something has to say here how it is called (I-14: a crawl that skips proves nothing)."""
    assert set(open_to_everyone({"POST", "PUT", "PATCH", "DELETE"})) == set(CHANGES)
    assert {t for _, t in CHANGES if "{action}" in t} == set(ACTIONS)


def private(house: House, who: Person, whose: Person) -> set[str]:
    """Everything that names something of this person's: their own words, and the id of every row that is theirs. Who
    manages OneShelf sees what others download."""
    open_to_who = ("profiles", "download_batches") if who.manager else ("profiles",)
    ids = {row["id"] for table, rows in house.owned(whose).items() if table not in open_to_who
           for row in rows if "id" in row}
    return ids | set(whose.words) | (set() if who.manager else {whose.job})


def test_what_the_other_wrote_and_marked_is_in_no_answer(house, pair):
    who, whose = pair
    secrets = private(house, who, whose)
    theirs = "\n".join(answers(whose, whose).values())
    shown = {secret for secret in secrets if secret in theirs}
    assert set(whose.words) <= shown and {whose.tag, whose.collection, whose.bookmark, whose.highlight} <= shown, \
        "their owner does not see them either, so this proves nothing (I-14)"
    for asked, answer in answers(who, whose).items():
        # An id in the address may come back in a refusal; that tells nobody anything.
        leaked = {secret for secret in secrets if secret in answer and secret not in asked}
        assert leaked == set(), asked


def test_omar_sees_no_difference_after_sara_moved_in(house):
    """Stronger than looking for her words: no count, badge, suggestion or order changed because of her. (What the
    register calls shared is left out: how a source is doing is the household's to know.)"""
    before, after = house.quiet["before"], house.quiet["after"]
    # A surprise is drawn anew each time. What a deletion would take with it is what a manager asks before deleting.
    meant = {asked for asked in before if asked.startswith("/api/discover/random") or "/deletion-summary" in asked}
    assert len(before.keys() - meant) > 30
    for asked in before.keys() - meant:
        assert after[asked] == before[asked], asked


def test_nothing_of_the_other_can_be_changed(house, pair):
    who, whose = pair
    nobody = whose.without_ids()
    before = house.owned(whose)
    for method, template, action, body in changes(who, whose):
        if template == "/api/profiles/sign-out":
            continue                                   # ends one's own session: last, below
        response = request(house, who, whose, method, template, action, body)
        label = (who.name, method, template, action, body if not callable(body) else "", response.text[:300])
        assert response.status_code < 500 and response.status_code != 422, label
        assert house.owned(whose) == before, label
        names_something = filled(template, whose) != filled(template, nobody) or template == "/api/follows/undo"
        if names_something:
            # Whether the other has such a thing at all is private too: both answers are the same.
            unknown = request(house, who, nobody, method, template, action, body)
            assert neutral(response, whose) == neutral(unknown, whose), label
    other_browser = TestClient(house.app, client=("127.0.0.1", 50002))
    other_browser.portal = who.browser.portal
    ok(other_browser.post(f"/api/profiles/{who.id}/select", json={"password": PASSWORDS[who.name]}))
    ok(other_browser.post("/api/profiles/sign-out"))
    assert house.owned(whose) == before


def test_what_is_for_managers_is_closed_to_sara_and_everything_to_who_did_not_choose_an_account(house):
    sara = house.people["Sara"]
    stranger = TestClient(house.app, client=("127.0.0.1", 50003))
    stranger.portal = sara.browser.portal
    for (method, template), rule in ROUTES.items():
        path = filled(template, sara).replace("{action}", "x")
        if rule.access == "manager":
            refused = sara.browser.request(method, path)
            assert (refused.status_code, refused.json()["error"]["code"]) == (403, "MANAGER_REQUIRED"), (method, path)
        if rule.access != "public":
            refused = stranger.request(method, path)
            assert (refused.status_code, refused.json()["error"]["code"]) == (401, "PROFILE_REQUIRED"), (method, path)


def test_sara_reads_a_file_omar_downloaded_and_removes_the_work_from_her_shelf_without_deleting_it(house):
    omar, sara = house.people["Omar"], house.people["Sara"]
    ok(sara.browser.post(f"/api/shelf/{omar.work}"))
    # The same bytes for both, from the copy that is already here.
    pages = [who.browser.get(f"/api/reader/units/{omar.unit}/pages/1") for who in (omar, sara)]
    assert pages[0].status_code == pages[1].status_code == 200 and pages[0].content == pages[1].content
    # Saving the file to a device goes through the download list, and that is for who asked.
    assert omar.browser.get(f"/api/downloads/jobs/{omar.job}/file").status_code == 200
    assert sara.browser.get(f"/api/downloads/jobs/{omar.job}/file").status_code == 404
    kept = house.rows("SELECT * FROM assets ORDER BY id")
    # Before he deletes the file for everybody Omar is told that somebody else has the work; she is told nothing.
    assert ok(omar.browser.get(f"/api/shelf/{omar.work}/removal-summary"))["others_with_it"] == 1
    assert ok(sara.browser.get(f"/api/shelf/{omar.work}/removal-summary"))["others_with_it"] is None
    refused = sara.browser.delete(f"/api/shelf/{omar.work}", params={"delete_files": "true"})
    assert (refused.status_code, refused.json()["error"]["code"]) == (403, "MANAGER_REQUIRED")
    ok(sara.browser.delete(f"/api/shelf/{omar.work}"))
    assert omar.work not in json.dumps(ok(sara.browser.get("/api/shelf")))
    assert omar.work in json.dumps(ok(omar.browser.get("/api/shelf")))
    assert house.rows("SELECT * FROM assets ORDER BY id") == kept
    assert sara.browser.get(f"/api/reader/units/{omar.unit}/pages/1").status_code == 200


def found(person: Person, query: str, listing_key: str) -> tuple[dict, dict]:
    """A search result and one listing of it, as the interface has them."""
    last = person.browser.get("/api/search", params={"q": query}).text.strip().splitlines()[-1]
    return next((result, listing) for result in json.loads(last.removeprefix("data: "))["results"]
                for listing in result["provenance"] if listing["listing_key"] == listing_key)


@pytest.mark.parametrize("route", ["open", "download", "bind"])
def test_a_search_result_opens_the_work_it_is_in_and_a_member_cannot_move_it(house, route):
    omar, sara = house.people["Omar"], house.people["Sara"]
    result, listing = found(sara, "Chronicle", omar.listing_key)
    assert result["work_id"] == omar.work
    sent = {"source_id": TS, "listing_key": listing["listing_key"], "title": listing["title"], "url": listing["url"],
            "language": listing["language"], "content_type": result["content_type"]}
    # As the search says; as somebody who did not search; and with the id of another Work, old or made up by hand.
    for work in ({"work_id": result["work_id"]}, {}, {"work_id": sara.work}):
        opened = ok(sara.browser.post(f"/api/listings/{route}", json={**sent, **work}))
        assert (opened["work_id"], opened["listing_id"], opened["track_id"]) == (omar.work, omar.listing, omar.track)
    assert ok(omar.browser.get(f"/api/tracks/{omar.track}/catalog"))["trusted"] is not None
    assert house.rows("SELECT listing_id, availability FROM source_tracks WHERE id = ?", omar.track) == [
        (omar.listing, "available")]


def test_a_member_sees_their_own_downloads_and_a_manager_everybodys(house):
    omar, sara = house.people["Omar"], house.people["Sara"]

    def listed(person, **params):
        return ok(person.browser.get("/api/downloads", params=params))["batches"]

    assert {sara.batch, omar.batch} <= {b["batch_id"] for b in listed(omar)}
    theirs = house.rows("SELECT id FROM download_batches WHERE profile_id = ?", sara.id)
    assert {b["batch_id"] for b in listed(sara, limit=200)} == {row[0] for row in theirs}
    assert all(b["mine"] and b["may_change"] for b in listed(sara))
    # Newer downloads of somebody else do not push hers out of a short list.
    ok(omar.browser.post("/api/downloads", json={"unit_ids": [omar.unit]}))
    assert len(listed(sara, limit=1)) == 1
    asks = [("GET", "/api/downloads/{b}", None), ("POST", "/api/downloads/{b}/cancel", None),
            ("POST", "/api/downloads/{b}/reorder", {"job_ids": ["x"]}), ("POST", "/api/downloads/jobs/{j}/retry", {}),
            ("GET", "/api/downloads/jobs/{j}/file", None)]
    for method, path, body in asks:
        real, made_up = (sara.browser.request(method, path.format(b=batch, j=job), json=body)
                         for batch, job in ((omar.batch, omar.job), (NOBODYS, NOBODYS)))
        assert real.status_code == 404 and real.json() == made_up.json(), path
    # The Work's page still says which chapter is here and which is on its way, whoever asked for it.
    with closing(sqlite3.connect(house.database)) as conn, conn:            # paused, so that it stays on its way
        conn.execute("INSERT INTO reading_units (id, track_id, source_order, source_unit_key, first_seen_at)"
                     " VALUES ('waiting', ?, 999, 'waiting', '2026-12-01')", (omar.track,))
        conn.execute("INSERT INTO download_batches (id, profile_id, paused, created_at, updated_at)"
                     " VALUES ('waiting', ?, 1, '2026-12-01', '2026-12-01')", (omar.id,))
        conn.execute("INSERT INTO download_jobs (id, batch_id, reading_unit_id, state, queue_position, attempts,"
                     " created_at, updated_at)"
                     " VALUES ('waiting', 'waiting', 'waiting', 'QUEUED', 1, 0, '2026-12-01', '2026-12-01')")
    try:
        units = {u["id"]: u for u in ok(sara.browser.get(f"/api/works/{omar.work}"))["units"]}
        assert units[omar.unit]["downloaded"] is True and units["waiting"]["download_state"] == "queued"
        assert "waiting" not in {b["batch_id"] for b in listed(sara, limit=200)}
    finally:
        with closing(sqlite3.connect(house.database)) as conn, conn:
            for table in ("download_jobs", "download_batches", "reading_units"):
                conn.execute(f"DELETE FROM {table} WHERE id = 'waiting'")


def test_the_event_stream_of_each_carries_only_their_own_and_the_households(house):
    people = list(house.people.values())
    frames = {person.name: [] for person in people}

    async def listen(person: Person, leave: asyncio.Event, opened: asyncio.Event):
        async def receive():
            await leave.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.start":
                assert message["status"] == 200
            elif message.get("body"):
                frames[person.name].append(message["body"].decode())
                opened.set()

        cookie = f"{COOKIE_NAME}={person.browser.cookies[COOKIE_NAME]}".encode()
        await house.app({"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET",
                         "scheme": "http", "path": "/api/events", "raw_path": b"/api/events", "query_string": b"",
                         "root_path": "", "headers": [(b"host", b"testserver"), (b"cookie", cookie)],
                         "client": ("127.0.0.1", 50009), "server": ("testserver", 80), "state": {}}, receive, send)

    async def scenario():
        leave, doors = asyncio.Event(), [asyncio.Event() for _ in people]
        streams = [asyncio.create_task(listen(person, leave, door))
                   for person, door in zip(people, doors, strict=True)]
        await asyncio.wait_for(asyncio.gather(*(door.wait() for door in doors)), 10)
        services = house.app.state.services
        for person in people:
            services.shelf.set_pinned(person.work, False, profile_id=person.id)
            services.shelf.set_pinned(person.work, True, profile_id=person.id)
        # Sara opens a search result: its details arrive a moment later, and only her screen waits for them.
        transport = httpx2.ASGITransport(app=house.app, client=("127.0.0.1", 50001))
        async with httpx2.AsyncClient(transport=transport, base_url="http://testserver",
                                     cookies=dict(people[1].browser.cookies)) as sara_here:
            opened = await sara_here.post("/api/listings/open", json={
                "source_id": TS, "listing_key": people[1].listing_key, "title": "Paged Archive", "language": "en",
                "defer": True})
        assert opened.json()["details"] == "pending", opened.text
        deadline = time.time() + 20
        while "work.changed" not in "".join(frames["Sara"]):
            assert time.time() < deadline, frames
            await asyncio.sleep(0.01)
        house.app.state.bus.publish("download.progress", {"for": "everybody"}, profile_id=None)
        deadline = time.time() + 10
        while not all("everybody" in "".join(said) for said in frames.values()):
            assert time.time() < deadline, frames
            await asyncio.sleep(0.01)
        leave.set()
        house.app.state.bus.publish("download.progress", {"wake": "up"}, profile_id=None)
        await asyncio.wait_for(asyncio.gather(*streams), 20)

    people[0].browser.portal.call(scenario)
    omar, sara = house.people["Omar"], house.people["Sara"]
    assert "work.changed" not in "".join(frames["Omar"])
    for person, other in ((omar, sara), (sara, omar)):
        said = "".join(frames[person.name])
        assert said.count("shelf.changed") == 2 and person.work in said
        assert other.work not in said and other.id not in said and "everybody" in said


def test_correcting_the_library_loses_nothing_anybody_made(house):
    """Runs last: merging, separating and retyping Works moves rows to another Work, and only that."""
    moved = ("work_id", "track_id", "reading_unit_id", "updated_at", "listing_id")

    def made() -> Counter:
        return Counter((person.name, table, repr({k: v for k, v in row.items() if k not in moved}))
                       for person in house.people.values() for table, rows in house.owned(person).items()
                       if table != "download_batches" for row in rows)

    spare = house.rows("SELECT work_id FROM source_listings WHERE source_listing_key = 'manual'")[0][0]
    omar, sara = house.people["Omar"], house.people["Sara"]
    for whose in (omar, sara):
        for (method, template), body in CORRECTIONS.items():
            before = made()
            refused = sara.browser.request(method, template, json=body(whose, spare))
            assert refused.status_code == 403 and refused.json()["error"]["code"] == "MANAGER_REQUIRED"
            assert made() == before, template
            response = omar.browser.request(method, template, json=body(whose, spare))
            assert response.status_code == 200 or (template.endswith("/merge") and whose is sara), response.text
            # Separating adds the new Work to the shelf of who was reading it there; nothing may be missing.
            assert before - made() == Counter(), (whose.name, template)
