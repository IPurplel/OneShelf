"""ADR 0006: closed by default. Nothing under /api answers before an account is decided, unless it is listed."""
import asyncio

import pytest

from oneshelf.api.app import AppConfig, create_app
from oneshelf.profiles.boundary import ProfileBoundaryMiddleware
from oneshelf.profiles.current import CurrentProfile, require_profile
from oneshelf.profiles.registry import ROUTES, rule_for
from oneshelf.profiles.sessions import COOKIE_NAME, ProfileSession
from tests.unit.test_route_order import routes


class Accounts:
    """Both collaborators of the boundary: one signed-in browser per token."""

    def __init__(self, signed_in=(), alone=None):
        self.signed_in = dict(signed_in)
        self.alone = alone
        self.noted = 0

    def find(self, token):
        profile = self.signed_in.get(token)
        return ProfileSession("s", profile.id, profile.is_manager, profile.needs_password, "", False, "", "", "") if profile else None

    def without_choosing(self):
        return self.alone

    def note_activity(self, _session):
        self.noted += 1


MEMBER, MANAGER = CurrentProfile("amal", False), CurrentProfile("first", True)


async def call(accounts, method, path, *, token=None, headers=(), query=b"", app=None, kind="http", recheck=0.02):
    reached, sent = [], []

    async def handler(scope, _receive, send):
        reached.append(scope.get("state", {}).get("profile"))
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    async def send(message):
        sent.append(message)

    async def receive():
        await asyncio.Event().wait()

    cookies = [(b"cookie", f"a=1; {COOKIE_NAME}={token}; b=2".encode())] if token else []
    scope = {"type": kind, "method": method, "path": path, "query_string": query, "headers": [*cookies, *headers],
             "state": {}}
    boundary = ProfileBoundaryMiddleware(app or handler, accounts=lambda _scope: (accounts, accounts) if accounts else None,
                                         recheck_seconds=recheck)
    await boundary(scope, receive, send)
    return reached, sent


def status(accounts, method, path, **kwargs):
    reached, sent = asyncio.run(call(accounts, method, path, **kwargs))
    assert bool(reached) == (sent[0]["status"] == 200)
    return sent[0]["status"]


NOBODY = Accounts()
HOUSE = Accounts({"m": MEMBER, "b": MANAGER})


def test_outside_the_api_the_application_serves_only_the_interface(tmp_path):
    """The boundary leaves everything outside /api alone, so nothing else may ever be served from there."""
    (tmp_path / "index.html").write_text("<!doctype html>")
    app = create_app(AppConfig.from_env({"ONESHELF_DATA_DIR": str(tmp_path), "ONESHELF_WEB_ROOT": str(tmp_path)}))
    outside = {entry.path for entry in app.routes if getattr(entry, "path", None) and not entry.path.startswith("/api")}
    assert outside == {"/assets", "/{path:path}"}


def example(path):
    return "/".join("x1" if part.startswith("{") else part for part in path.split("/"))


def test_without_an_account_only_the_listed_routes_answer():
    opened = {(method, path) for path, methods in routes() for method in methods if path.startswith("/api")
              and status(NOBODY, method, example(path)) == 200}
    assert opened == {
        ("GET", "/api/health"), ("GET", "/api/ready"), ("GET", "/api/profiles"), ("POST", "/api/profiles"),
        ("POST", "/api/profiles/setup"), ("POST", "/api/profiles/{profile_id}/select"), ("GET", "/api/auth/state"),
        ("POST", "/api/auth/sign-in/options"), ("POST", "/api/auth/sign-in"), ("POST", "/api/auth/sign-out"),
        ("POST", "/api/auth/lan-recovery")}


def test_the_managers_list_of_the_contract():
    refused = {f"{method} {path}" for path, methods in routes() for method in methods if path.startswith("/api")
               and status(HOUSE, method, example(path), token="m") == 403}
    for route in ("GET /api/backups", "POST /api/backups", "POST /api/restore", "POST /api/restore/preflight",
                  "GET /api/storage/browse", "POST /api/storage/roots", "POST /api/storage/roots/{root_id}/migrate",
                  "POST /api/storage/scan", "POST /api/sources/install", "POST /api/sources/{plugin_id}/approve",
                  "POST /api/sources/{plugin_id}/enable", "POST /api/sources/{plugin_id}/disable",
                  "POST /api/sources/{plugin_id}/rollback", "DELETE /api/sources/{plugin_id}",
                  "POST /api/sources/{plugin_id}/login", "POST /api/registry/install", "POST /api/generator/drafts",
                  "GET /api/diagnostics", "DELETE /api/diagnostics", "POST /api/export", "GET /api/export/{job_id}",
                  "DELETE /api/works/{work_id}/files", "DELETE /api/units/{unit_id}/files",
                  "DELETE /api/downloads/history", "POST /api/auth/hostname", "POST /api/auth/networks",
                  "POST /api/auth/passkeys/register", "POST /api/auth/passkeys/register/options",
                  "DELETE /api/auth/passkeys/{credential_id}", "POST /api/auth/recovery/regenerate",
                  "GET /api/auth/sessions", "DELETE /api/auth/sessions/{session_id}", "GET /api/first-run",
                  "POST /api/first-run/finish", "GET /api/profiles/settings", "PUT /api/profiles/settings"):
        assert route in refused, route
    for route in ("GET /api/search", "GET /api/home", "GET /api/works/{work_id}", "GET /api/covers", "GET /api/events",
                  "GET /api/reader/units/{unit_id}/pages/{index}", "POST /api/downloads", "GET /api/downloads",
                  "POST /api/downloads/{batch_id}/{action}", "GET /api/shelf", "POST /api/profiles/sign-out"):
        assert route not in refused, route
    assert all(status(HOUSE, *route.split(" ")[:1], example(route.split(" ")[1]), token="b") == 200 for route in refused)


def test_a_manager_without_a_password_in_a_house_of_several_reaches_no_managers_route():
    house = Accounts({"m": MEMBER, "open": CurrentProfile("first", False, needs_password=True)})
    checked = 0
    for path, methods in routes():
        for method in methods if path.startswith("/api") else ():
            as_member = status(house, method, example(path), token="m")
            assert status(house, method, example(path), token="open") == {403: 409}.get(as_member, as_member), path
            checked += as_member == 403
    assert checked > 40
    assert status(house, "GET", "/api/brand-new", token="open") == 409


def test_a_route_nobody_classified_is_closed():
    assert status(NOBODY, "GET", "/api/brand-new") == 401
    assert status(HOUSE, "GET", "/api/brand-new", token="m") == 403
    assert status(HOUSE, "HEAD", "/api/home") == 401


@pytest.mark.parametrize("path", ["/api", "/api/", "/api//home", "/api/home/", "/api/./health", "/api/health/../home",
                                  "/api/profiles/x/y/select"])
def test_an_unusual_spelling_of_a_path_opens_nothing(path):
    assert status(NOBODY, "GET", path) == 401 and status(NOBODY, "POST", path) == 401


def test_no_path_is_judged_by_the_rule_of_another_route():
    """Two templates can both fit one path. The rule must be that of the route the application really runs, or a
    manager's route could be reached under the name of an open one."""
    served = [(method, path.split("/")) for path, methods in routes() for method in methods if path.startswith("/api")]
    compared = 0
    for method, one in served:
        for other_method, other in served:
            if method != other_method or len(one) != len(other):
                continue
            path = [b if a.startswith("{") else a for a, b in zip(one, other)]
            if any(not b.startswith("{") and a != b for a, b in zip(path, other)):
                continue                                         # no single path fits both
            path = ["x1" if part.startswith("{") else part for part in path]
            runs = next(t for m, t in served if m == method and len(t) == len(path)
                        and all(want.startswith("{") or want == part for want, part in zip(t, path)))
            assert rule_for(method, "/".join(path)) == ROUTES[(method, "/".join(runs))], path
            compared += 1
    assert compared > 200


def test_who_it_is_reaches_the_handler_and_is_decided_by_the_cookie_alone():
    reached, _ = asyncio.run(call(HOUSE, "GET", "/api/home", token="m"))
    assert reached == [MEMBER]
    for forged in ([(b"x-oneshelf-profile", b"first")], [(b"authorization", b"Bearer b")]):
        assert status(HOUSE, "GET", "/api/home", headers=forged) == 401
    assert status(HOUSE, "GET", "/api/events", query=b"profile=first") == 401
    assert status(HOUSE, "GET", "/api/home", token="unknown") == 401


def test_a_page_loaded_for_someone_else_does_nothing():
    header = [(b"x-oneshelf-profile", b"first")]
    assert status(HOUSE, "POST", "/api/shelf/x1", token="m", headers=header) == 409
    assert status(HOUSE, "POST", "/api/profiles/first/select", token="m", headers=header) == 409
    assert status(HOUSE, "GET", "/api/events", token="m", query=b"profile=first") == 409
    assert status(HOUSE, "GET", "/api/home", token="m", headers=[(b"x-oneshelf-profile", b"amal")]) == 200
    assert status(HOUSE, "GET", "/api/home", token="m", headers=[(b"x-oneshelf-profile", b"amal"), *header]) == 409
    assert status(Accounts(alone=MANAGER), "GET", "/api/home", headers=[(b"x-oneshelf-profile", b"amal")]) == 409


def test_one_open_account_is_used_without_a_cookie():
    assert asyncio.run(call(Accounts(alone=MANAGER), "GET", "/api/home"))[0] == [MANAGER]


def test_the_interface_itself_is_public_and_a_websocket_is_not():
    assert status(NOBODY, "GET", "/") == 200 and status(NOBODY, "GET", "/work/abc") == 200
    _, sent = asyncio.run(call(HOUSE, "GET", "/api/anything", token="b", kind="websocket"))
    assert sent == [{"type": "websocket.close", "code": 4401}]


def test_before_the_application_is_ready_nothing_is_open():
    assert status(None, "GET", "/api/home") == 401


def test_a_handler_without_a_decision_fails_rather_than_guesses():
    class Request:
        scope = {"type": "http", "state": {}}

    with pytest.raises(RuntimeError):
        asyncio.run(require_profile(Request()))


async def endless(_scope, _receive, send):
    await send({"type": "http.response.start", "status": 200, "headers": []})
    while True:
        await send({"type": "http.response.body", "body": b": keepalive\n\n", "more_body": True})
        await asyncio.sleep(0.005)


@pytest.mark.parametrize("what_happens", [
    lambda house: house.signed_in.clear(),
    lambda house: house.signed_in.update(m=MANAGER),
])
def test_an_open_event_stream_ends_once_its_session_is_gone(what_happens):
    async def scenario():
        house = Accounts({"m": MEMBER})
        listening = asyncio.create_task(call(house, "GET", "/api/events", token="m", app=endless))
        await asyncio.sleep(0.1)
        assert not listening.done()
        what_happens(house)
        _, sent = await asyncio.wait_for(listening, timeout=1)
        return sent

    sent = asyncio.run(scenario())
    assert sent[0]["status"] == 200 and sent[-1] == {"type": "http.response.body", "body": b"", "more_body": False}


def test_a_stream_that_never_began_is_told_to_sign_in():
    async def silent(_scope, _receive, _send):
        await asyncio.Event().wait()

    async def scenario():
        house = Accounts({"m": MEMBER})
        listening = asyncio.create_task(call(house, "GET", "/api/events", token="m", app=silent))
        await asyncio.sleep(0.05)
        house.signed_in.clear()
        return (await asyncio.wait_for(listening, timeout=1))[1]

    assert asyncio.run(scenario())[0]["status"] == 401


def test_a_browser_that_leaves_takes_its_stream_along():
    ended = []

    async def stream(_scope, _receive, _send):
        try:
            await asyncio.Event().wait()
        finally:
            ended.append(True)

    async def scenario():
        listening = asyncio.create_task(call(HOUSE, "GET", "/api/events", token="m", app=stream))
        await asyncio.sleep(0.05)
        listening.cancel()
        with pytest.raises(asyncio.CancelledError):
            await listening
        await asyncio.sleep(0)

    asyncio.run(scenario())
    assert ended == [True]


def test_what_a_stream_hears_is_not_activity():
    async def scenario():
        house = Accounts({"m": MEMBER})
        listening = asyncio.create_task(call(house, "GET", "/api/events", token="m", app=endless))
        await asyncio.sleep(0.15)
        listening.cancel()
        return house.noted

    assert asyncio.run(scenario()) == 1
