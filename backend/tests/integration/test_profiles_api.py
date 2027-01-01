"""ADR 0006 over HTTP: accounts, signing in, and what each person may do to the others."""
import json
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from starlette.testclient import TestClient

from oneshelf.__main__ import run
from oneshelf.api.app import AppConfig, create_app
from oneshelf.api.rate_limit import RateLimiter
from oneshelf.auth.sessions import COOKIE_NAME as PASSKEY_COOKIE
from oneshelf.db.connection import open_database, transaction
from oneshelf.profiles.registry import ROUTES
from oneshelf.profiles.sessions import COOKIE_NAME

LAN, PHONE, REMOTE, PROXY = (("192.168.1.10", 5000), ("192.168.1.11", 5000), ("203.0.113.9", 5000),
                             ("127.0.0.2", 5000))
LOOK = {"icon": "cat", "color": "rose"}
SECRET = "my secret 1"


@pytest.fixture(autouse=True)
def limiter(monkeypatch):
    """The per-client budget has tests of its own; the others sign in more often than a person does."""
    limiter = RateLimiter(window_seconds=60, max_requests=10_000)
    monkeypatch.setattr("oneshelf.api.rate_limit._auth_limiter", limiter)
    return limiter


@pytest.fixture
def config(tmp_path):
    return AppConfig.from_env({
        "ONESHELF_DATA_DIR": str(tmp_path / "data"),
        "ONESHELF_ALLOWED_HOSTS": "testserver",
        "ONESHELF_TRUSTED_NETWORKS": "192.168.1.0/24",
        "ONESHELF_TRUSTED_PROXIES": "127.0.0.2/32",
        "ONESHELF_SESSION_KEY_FILE": str(tmp_path / "keys" / "session.key"),
    })


@pytest.fixture
def app(config):
    app = create_app(config)
    with TestClient(app, client=LAN) as running:
        app.state.test_portal = running.portal
        yield app


@pytest.fixture
def browser(app):
    """Another browser on the running application, with its own cookies. All share its one event loop, as they do
    in the real server; a client of its own would start another loop for every request."""
    def open_browser(peer=LAN, **kwargs):
        client = TestClient(app, client=peer, **kwargs)
        client.portal = app.state.test_portal
        return client

    return open_browser


@pytest.fixture
def parent(browser):
    """The owner, signed in and protected."""
    client = browser()
    assert client.post("/api/profiles/setup", json={"name": "Mona", **LOOK, "password": SECRET}).status_code == 200
    return client


@pytest.fixture
def host(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("ONESHELF_DATA_DIR", str(tmp_path / "data"))

    def command(*arguments):
        code = run(["profile", *arguments])
        printed = capsys.readouterr()
        return code, printed.out, printed.err

    return command


def create(client, name, **body):
    response = client.post("/api/profiles", json={"name": name, **LOOK, **body})
    assert response.status_code == 201, response.text
    return response.json()["profile"]


@pytest.fixture
def child(browser, parent):
    client = browser(PHONE)
    client.profile = create(client, "Sami", password="sami sami")
    return client


def select(client, profile_id, password=None, **body):
    return client.post(f"/api/profiles/{profile_id}/select",
                       json={**({"password": password} if password is not None else {}), **body})


def refused(response, status, code):
    assert (response.status_code, response.json()["error"]["code"]) == (status, code), response.text
    assert response.headers["cache-control"] == "no-store" and response.json()["error"]["message"]
    return response.json()["error"]


def current(client):
    return client.get("/api/profiles").json()["current"]


# A route every account may use, and one for managers. Neither reads personal rows.
OPEN, MANAGERS = "/api/sources", "/api/backups"


# -- OneShelf for one person ---------------------------------------------------------------------------

def test_a_library_from_before_accounts_works_as_it_did(browser):
    anyone = browser()
    assert anyone.get(OPEN).status_code == 200 and anyone.get(MANAGERS).status_code == 200
    answer = anyone.get("/api/profiles")
    assert answer.json() == {"current": "first", "setup_required": True, "can_create": True, "limit": 12,
                             "manager_password_required": False, "profiles": [
        {"id": "first", "name": "", "icon": "book", "color": "pine", "is_manager": True, "is_protected": False}]}
    assert answer.headers["cache-control"] == "no-store" and "set-cookie" not in answer.headers


def test_naming_the_only_account_keeps_every_browser_in(browser):
    phone, laptop = browser(PHONE), browser()
    named = laptop.post("/api/profiles/setup", json={"name": "Mona", **LOOK})
    assert named.json() == {"profile": {"id": "first", "name": "Mona", "icon": "cat", "color": "rose",
                                        "is_manager": True, "is_protected": False}}
    assert phone.get(OPEN).status_code == 200 and not phone.get("/api/profiles").json()["setup_required"]


def test_a_password_on_the_only_account_closes_every_other_browser(browser, parent):
    stranger = browser(PHONE)
    for path in (OPEN, "/api/home", "/api/covers?work_id=x", "/api/reader/units/x/pages/0", "/api/events",
                 "/api/downloads/jobs/x/file", "/api/nothing-here"):
        refused(stranger.get(path), 401, "PROFILE_REQUIRED")
    listed = stranger.get("/api/profiles").json()
    assert listed["current"] is None and listed["profiles"][0]["is_protected"]
    assert parent.get(OPEN).status_code == 200
    assert stranger.get("/api/health").status_code == 200 and stranger.get("/api/ready").json()["ready"]


def test_the_first_setup_happens_once_even_when_two_people_try_together(browser):
    def attempt(name):
        return browser().post("/api/profiles/setup", json={"name": name, **LOOK, "password": "abcdef " + name})

    with ThreadPoolExecutor(4) as pool:
        answers = list(pool.map(attempt, ["a", "b", "c", "d"]))
    assert sorted(a.status_code for a in answers) == [200, 409, 409, 409]
    winner = next(a for a in answers if a.status_code == 200).json()["profile"]["name"]
    for answer in answers:
        if answer.status_code != 200:
            refused(answer, 409, "ALREADY_SET_UP")
            assert "set-cookie" not in answer.headers
    assert select(browser(), "first", "abcdef " + winner).status_code == 200


# -- the cookie ----------------------------------------------------------------------------------------

def test_the_cookie_cannot_be_read_by_scripts_and_is_secure_on_https(browser, parent):
    plain = select(browser(), "first", SECRET).headers["set-cookie"]
    assert plain.startswith(f"{COOKIE_NAME}=")
    assert "HttpOnly" in plain and "SameSite=lax" in plain and "Path=/" in plain
    assert "Secure" not in plain and "Max-Age" not in plain and "expires" not in plain.lower()
    kept = select(browser(base_url="https://testserver"), "first", SECRET, remember=True).headers["set-cookie"]
    assert "Secure" in kept and f"Max-Age={90 * 86400}" in kept
    proxied = browser(PROXY, headers={"X-Forwarded-For": "192.168.1.10", "X-Forwarded-Proto": "https"})
    assert "Secure" in select(proxied, "first", SECRET).headers["set-cookie"]


def test_a_cookie_planted_before_signing_in_opens_nothing_afterwards(browser, parent):
    """Session fixation: the server never adopts a token it is given."""
    planted = {"Cookie": f"{COOKIE_NAME}=planted-by-somebody"}
    signed_in = browser(PHONE).post("/api/profiles/first/select", json={"password": SECRET}, headers=planted)
    assert signed_in.status_code == 200 and "planted-by-somebody" not in signed_in.headers["set-cookie"]
    refused(browser().get(OPEN, headers=planted), 401, "PROFILE_REQUIRED")


def test_switching_and_signing_out_end_the_session_on_the_server(browser, parent, child):
    def replay(token):
        return browser().get(OPEN, headers={"Cookie": f"{COOKIE_NAME}={token}"})

    first = parent.cookies[COOKIE_NAME]
    assert replay(first).status_code == 200
    assert select(parent, child.profile["id"], "sami sami").status_code == 200
    assert current(parent) == child.profile["id"]
    refused(replay(first), 401, "PROFILE_REQUIRED")
    second = parent.cookies[COOKIE_NAME]
    assert parent.post("/api/profiles/sign-out").json() == {"signed_out": True}
    assert COOKIE_NAME not in parent.cookies
    refused(replay(second), 401, "PROFILE_REQUIRED")


def test_a_remembered_browser_gets_its_cookie_again_as_the_session_slides(app, browser, parent):
    phone = browser(PHONE)
    select(phone, "first", SECRET, remember=True)
    assert "set-cookie" not in phone.get("/api/profiles").headers
    app.state.services.profile_sessions.clock = lambda: datetime.now(UTC) + timedelta(days=30)
    again = phone.get("/api/profiles").headers["set-cookie"]
    assert f"Max-Age={90 * 86400}" in again and phone.cookies[COOKIE_NAME] in again and "HttpOnly" in again
    app.state.services.profile_sessions.clock = lambda: datetime.now(UTC) + timedelta(days=119)
    assert phone.get(OPEN).status_code == 200
    refused(parent.get(OPEN), 401, "PROFILE_REQUIRED")            # not remembered, so long gone


def test_two_tabs_an_old_page_does_nothing_in_the_new_account(browser, parent, child):
    old_page = {"X-OneShelf-Profile": "first"}
    assert parent.get(OPEN, headers=old_page).status_code == 200
    select(parent, child.profile["id"], "sami sami")
    refused(parent.post("/api/tags", json={"name": "mine"}, headers=old_page), 409, "PROFILE_CHANGED")
    refused(parent.get("/api/events?profile=first"), 409, "PROFILE_CHANGED")
    refused(parent.get("/api/search?q=sun&profile=first"), 409, "PROFILE_CHANGED")
    assert parent.get(f"/api/search?q=sun&profile={child.profile['id']}").status_code == 200
    refused(browser().get(OPEN, headers=old_page), 401, "PROFILE_REQUIRED")     # the header grants nothing


# -- passwords -----------------------------------------------------------------------------------------

@pytest.mark.parametrize("password", [None, "", "wrong one", SECRET.upper(), SECRET + " ", 5, ["x"], "x" * 5000,
                                      "\ud800\ud800\ud800"])
def test_a_protected_account_opens_with_its_password_only(browser, parent, password):
    other = browser(PHONE)
    response = other.post("/api/profiles/first/select", content=json.dumps({"password": password}))
    refused(response, 401, "WRONG_PASSWORD")
    assert "set-cookie" not in response.headers and (password in (None, "", 5) or str(password) not in response.text)
    assert select(other, "first", SECRET).json()["profile"]["name"] == "Mona"


def test_an_account_without_a_password_opens_without_one(browser, parent):
    guest = create(browser(PHONE), "Guest")
    assert guest == {"id": guest["id"], "name": "Guest", **LOOK, "is_manager": False, "is_protected": False}
    assert select(browser(), guest["id"]).status_code == 200


def test_an_account_that_does_not_exist_takes_the_same_work_and_answers_in_the_same_shape(app, browser, parent, monkeypatch):
    hashed, passwords = [], app.state.services.profiles.passwords
    original = passwords.hash
    monkeypatch.setattr(passwords, "hash", lambda password: hashed.append(1) or original(password))
    missing = refused(select(browser(), "nobody", "some password"), 404, "PROFILE_NOT_FOUND")
    wrong = refused(select(browser(), "first", "some password"), 401, "WRONG_PASSWORD")
    assert hashed == [1] and set(missing) == set(wrong) == {"code", "message"}


def test_guessing_gets_slower_and_a_restart_does_not_help(app, browser, parent, config):
    guesser, service = browser(PHONE), app.state.services.profiles
    now = datetime.now(UTC)
    service.clock = lambda: now
    for _ in range(5):
        refused(select(guesser, "first", "guess guess"), 401, "WRONG_PASSWORD")
    waits = []
    for _ in range(7):
        blocked = select(guesser, "first", SECRET)               # even the right one has to wait
        error = refused(blocked, 429, "TOO_MANY_ATTEMPTS")
        assert blocked.headers["retry-after"] == str(error["retry_after"])
        waits.append(error["retry_after"])
        now += timedelta(seconds=error["retry_after"])
        refused(select(guesser, "first", "guess guess"), 401, "WRONG_PASSWORD")
    assert waits == [30, 60, 120, 240, 480, 900, 900]
    assert parent.get(OPEN).status_code == 200                   # whoever is signed in stays so
    with TestClient(create_app(config), client=PHONE) as restarted:
        restarted.app.state.services.profiles.clock = lambda: now
        assert refused(select(restarted, "first", SECRET), 429, "TOO_MANY_ATTEMPTS")["retry_after"] == 900
    now += timedelta(minutes=15)
    assert select(guesser, "first", SECRET).status_code == 200
    refused(select(guesser, "first", "guess guess"), 401, "WRONG_PASSWORD")
    assert select(guesser, "first", SECRET).status_code == 200   # a success clears the count


def test_guesses_made_at_the_same_moment_are_all_counted(browser, parent):
    with ThreadPoolExecutor(12) as pool:
        answers = list(pool.map(lambda _: select(browser(PHONE), "first", "guess guess").status_code, range(12)))
    assert sorted(answers) == [401] * 5 + [429] * 7


def test_an_unlocked_browser_is_no_way_to_guess_the_password_either(child):
    path = f"/api/profiles/{child.profile['id']}"
    attempts = [lambda: child.put(f"{path}/password", json={"current_password": "guess guess", "new_password": "abcdef"}),
                lambda: child.request("DELETE", f"{path}/password", json={"current_password": "guess guess"})]
    for number in range(5):
        refused(attempts[number % 2](), 401, "WRONG_PASSWORD")
    for attempt in (*attempts, lambda: child.request("DELETE", path, json={"current_password": "guess guess"})):
        refused(attempt(), 429, "TOO_MANY_ATTEMPTS")


def test_one_client_has_a_budget_whoever_it_tries(browser, parent, child, limiter):
    limiter.max_requests = 10
    limiter._hits.clear()
    guesser = browser(PHONE)
    for number in range(10):
        assert select(guesser, ["first", child.profile["id"], "nobody"][number % 3], "guess guess").status_code != 429
    error = refused(select(guesser, "nobody", "guess guess"), 429, "TOO_MANY_ATTEMPTS")
    assert 0 < error["retry_after"] <= 61
    refused(guesser.post("/api/profiles", json={"name": "x", **LOOK}), 429, "TOO_MANY_ATTEMPTS")
    assert select(browser(), child.profile["id"], "sami sami").status_code == 200      # another device is not held back


def test_changing_the_password_ends_the_other_browsers_and_keeps_this_one(browser, child):
    path, tablet = f"/api/profiles/{child.profile['id']}/password", browser()
    select(tablet, child.profile["id"], "sami sami")
    before = child.cookies[COOKIE_NAME]
    refused(child.put(path, json={"new_password": "abcdef"}), 401, "WRONG_PASSWORD")
    refused(child.put(path, json={"current_password": "sami sami", "new_password": "abc"}), 422, "INVALID_PASSWORD")
    changed = child.put(path, json={"current_password": "sami sami", "new_password": "new words"})
    assert changed.status_code == 200 and changed.json()["profile"]["is_protected"]
    assert child.get(OPEN).status_code == 200 and child.cookies[COOKIE_NAME] != before
    refused(tablet.get(OPEN), 401, "PROFILE_REQUIRED")
    refused(select(tablet, child.profile["id"], "sami sami"), 401, "WRONG_PASSWORD")
    assert select(tablet, child.profile["id"], "new words").status_code == 200


def test_setting_a_first_password_keeps_the_browser_that_needed_no_session(browser):
    owner = browser()
    assert owner.put("/api/profiles/first/password", json={"new_password": SECRET}).status_code == 200
    assert owner.get(OPEN).status_code == 200
    refused(browser(PHONE).get(OPEN), 401, "PROFILE_REQUIRED")


def test_removing_ones_own_password(browser, parent, child):
    path = f"/api/profiles/{child.profile['id']}/password"
    refused(parent.request("DELETE", path, json={"current_password": SECRET}), 403, "MANAGER_REQUIRED")
    refused(child.request("DELETE", path, json={}), 401, "WRONG_PASSWORD")
    removed = child.request("DELETE", path, json={"current_password": "sami sami"})
    assert not removed.json()["profile"]["is_protected"] and child.get(OPEN).status_code == 200
    assert select(browser(), child.profile["id"]).status_code == 200


def test_a_manager_resets_a_forgotten_password_with_their_own(parent, child):
    path = f"/api/profiles/{child.profile['id']}/password"
    for wrong in ({}, {"current_password": "sami sami"}):
        refused(parent.put(path, json={**wrong, "new_password": "fresh start"}), 401, "WRONG_PASSWORD")
    assert parent.put(path, json={"current_password": SECRET, "new_password": "fresh start"}).status_code == 200
    assert current(parent) == "first"
    refused(child.get(OPEN), 401, "PROFILE_REQUIRED")
    assert select(child, child.profile["id"], "fresh start").status_code == 200


def test_a_reset_by_a_manager_is_told_to_the_account_and_to_nobody_else(parent, child):
    def notices(client):
        return [n for n in client.get("/api/notifications").json()["notifications"]
                if n["dedupe_key"] == "account-password"]

    path = f"/api/profiles/{child.profile['id']}/password"
    child.put(path, json={"current_password": "sami sami", "new_password": "my own choice"})
    assert notices(child) == []
    parent.put(path, json={"current_password": SECRET, "new_password": "fresh start"})
    select(child, child.profile["id"], "fresh start")
    [notice] = notices(child)
    assert "Mona" in notice["summary"] and "fresh start" not in str(notice)
    assert notices(parent) == []


def test_the_host_command_opens_an_account_that_a_restore_brought_back(browser, parent, host):
    sami = create(parent, "Sami", stay=True)
    backup = parent.post("/api/backups", json={"kind": "library"}).json()["id"]
    parent.request("DELETE", f"/api/profiles/{sami['id']}", json={"current_password": SECRET})
    assert parent.post("/api/restore", json={"backup_id": backup, "mode": "merge"}).json()["accounts"]["locked"] == [
        {"id": sami["id"], "name": "Sami"}]
    assert refused(select(browser(), sami["id"]), 401, "WRONG_PASSWORD")
    assert host("clear-password", sami["id"])[0] == 0
    assert select(browser(), sami["id"]).status_code == 200


def password_notice(client):
    found = [n for n in client.get("/api/notifications").json()["notifications"] if n["dedupe_key"] == "account-password"]
    return found[0] if found else None


def put_away(client):
    for action in ("mark-all-seen", "clear-seen", "cleanup"):
        assert client.post(f"/api/notifications/{action}").status_code == 200


def test_the_notice_says_when_the_account_was_opened_with_a_managers_password(app, browser, parent, child):
    path = f"/api/profiles/{child.profile['id']}/password"
    parent.put(path, json={"current_password": SECRET, "new_password": "fresh start"})
    for _ in range(2):
        inside = browser()
        assert select(inside, child.profile["id"], "fresh start").status_code == 200
        put_away(inside)
    data = password_notice(inside)["payload"]
    assert data["by"] == "Mona" and data["held"] is True and len(data["opened_at"]) == 2
    assert data["opened_at"] == sorted(data["opened_at"]) and datetime.fromisoformat(data["opened_at"][0]).tzinfo
    # A wrong guess opens nothing, and another new password does not wipe what happened with the one before.
    select(browser(), child.profile["id"], "a wrong guess")
    parent.put(path, json={"current_password": SECRET, "new_password": "once again"})
    assert select(child, child.profile["id"], "once again").status_code == 200
    assert password_notice(child)["payload"]["opened_at"][:2] == data["opened_at"]
    assert len(password_notice(child)["payload"]["opened_at"]) == 3 and password_notice(child)["seen"] is False


def test_a_held_notice_outlives_the_history_limits(app, parent, child):
    parent.put(f"/api/profiles/{child.profile['id']}/password",
               json={"current_password": SECRET, "new_password": "fresh start"})
    select(child, child.profile["id"], "fresh start")
    app.state.services.conn.execute("UPDATE notifications SET updated_at = '2020-01-01T00:00:00+00:00'")
    put_away(child)
    assert password_notice(child) is not None


def test_the_notice_can_be_put_away_once_the_account_has_a_password_of_its_own(parent, child):
    path = f"/api/profiles/{child.profile['id']}/password"
    parent.put(path, json={"current_password": SECRET, "new_password": "fresh start"})
    select(child, child.profile["id"], "fresh start")
    assert child.put(path, json={"current_password": "fresh start", "new_password": "my own choice"}).status_code == 200
    data = password_notice(child)["payload"]
    assert data["held"] is False and len(data["opened_at"]) == 1
    select(child, child.profile["id"], "my own choice")          # no longer the manager's password: nothing to tell
    assert password_notice(child)["payload"] == data
    put_away(child)
    assert password_notice(child) is None


def test_an_account_restored_from_a_backup_stays_closed_until_a_manager_acts(app, browser, parent, child):
    """Backups carry that there was a password, never the password."""
    app.state.services.conn.execute("DELETE FROM profile_secrets WHERE profile_id = ?", (child.profile["id"],))
    assert refused(select(browser(), child.profile["id"], "sami sami"), 401, "WRONG_PASSWORD")["locked"] is True
    parent.put(f"/api/profiles/{child.profile['id']}/password",
               json={"current_password": SECRET, "new_password": "fresh start"})
    assert select(browser(), child.profile["id"], "fresh start").status_code == 200


def test_a_stored_password_holds_even_when_the_flag_is_lost(app, browser, parent):
    app.state.services.conn.execute("UPDATE profiles SET is_protected = 0")
    refused(browser(PHONE).get(OPEN), 401, "PROFILE_REQUIRED")
    refused(select(browser(PHONE), "first"), 401, "WRONG_PASSWORD")
    assert browser(PHONE).get("/api/profiles").json()["profiles"][0]["is_protected"]


def test_no_password_is_ever_logged(browser, caplog, parent):
    caplog.set_level("DEBUG")
    other = browser(PHONE)
    select(other, "first", "a wrong guess")
    select(other, "first", SECRET)
    other.put("/api/profiles/first/password", json={"current_password": SECRET, "new_password": "brand new words"})
    other.post("/api/profiles", content=b'{"name": "x", "password": "half a bod')
    assert not any(word in caplog.text for word in ("a wrong guess", SECRET, "brand new words", "half a bod"))


# -- a manager has a password as soon as there is a second account ------------------------------------

@pytest.fixture
def opened(browser, parent, child, host):
    """A stranger at home inside the manager's account, which the host command has just opened."""
    assert host("clear-password", "first")[0] == 0
    stranger = browser(("192.168.1.66", 5000))
    assert select(stranger, "first").status_code == 200
    return stranger


def state_of(app):
    """All that a takeover would change."""
    conn = app.state.services.conn
    return ([tuple(row) for row in conn.execute("SELECT id, name, icon, is_manager, is_protected FROM profiles ORDER BY id")],
            [tuple(row) for row in conn.execute("SELECT profile_id, phc FROM profile_secrets ORDER BY profile_id")])


def test_an_open_manager_is_no_way_into_a_protected_account(app, browser, child, opened):
    """Attack 1: enter the open manager's account, then try every route that could reach the member."""
    accomplice = create_directly(app, "Eve", password=True)
    before = state_of(app)
    member = f"/api/profiles/{child.profile['id']}"
    for method, path, body in (
            ("PUT", f"{member}/password", {"new_password": "stolen it"}),
            ("PUT", f"{member}/password", {"current_password": "stolen it", "new_password": "stolen it"}),
            ("PATCH", member, {"is_manager": True}), ("PATCH", member, {"name": "Gone"}),
            ("PATCH", f"/api/profiles/{accomplice}", {"is_manager": True}),      # promote an account of one's own
            ("PATCH", "/api/profiles/first", {"is_manager": False}),
            ("GET", f"{member}/deletion-summary", None), ("DELETE", member, {}),
            ("DELETE", member, {"current_password": "stolen it"}), ("DELETE", "/api/profiles/first", {}),
            ("POST", "/api/profiles", {"name": "Helper", **LOOK}),
            ("POST", "/api/profiles", {"name": "Helper", **LOOK, "stay": True}),
            ("GET", "/api/profiles/settings", None), ("PUT", "/api/profiles/settings", {"open_sign_up": False}),
            ("GET", "/api/backups", None), ("POST", "/api/restore", {}), ("POST", "/api/auth/networks", {})):
        refused(opened.request(method, path, json=body), 409, "MANAGER_PASSWORD_REQUIRED")
    refused(opened.request("DELETE", f"{member}/password", json={"current_password": "x"}), 403, "MANAGER_REQUIRED")
    refused(opened.post("/api/profiles/setup", json={"name": "Me", **LOOK, "password": "stolen it"}), 409, "ALREADY_SET_UP")
    refused(select(opened, child.profile["id"]), 401, "WRONG_PASSWORD")
    assert state_of(app) == before
    assert child.get(OPEN).status_code == 200
    assert "passkeys" not in opened.get("/api/auth/state").json()


def create_directly(app, name, *, password=False):
    """An account from a state the API no longer lets anybody reach, as a restore may leave behind."""
    with transaction(app.state.services.conn) as conn:
        conn.execute("INSERT INTO profiles (id, name, icon, color, is_protected, created_at, updated_at)"
                     " VALUES (?, ?, 'cat', 'sea', ?, '2027-01-01', '2027-01-01')", (name.lower(), name, int(password)))
    return name.lower()


def test_after_the_host_command_the_account_sets_its_password_and_then_everything_works(browser, child, opened):
    """Attack 4, and the way back for the owner."""
    owner = browser()
    listed = owner.get("/api/profiles").json()
    assert listed["current"] is None and listed["manager_password_required"] is True
    assert select(owner, "first").status_code == 200
    assert owner.get(OPEN).status_code == 200
    refused(owner.get(MANAGERS), 409, "MANAGER_PASSWORD_REQUIRED")
    assert owner.patch("/api/profiles/first", json={"icon": "star"}).status_code == 200      # one's own look is no matter
    assert owner.put("/api/profiles/first/password", json={"new_password": "a new one"}).status_code == 200
    assert owner.get(MANAGERS).status_code == 200
    assert owner.get("/api/profiles").json()["manager_password_required"] is False
    refused(opened.get(OPEN), 401, "PROFILE_REQUIRED")                                       # whoever else was inside is out
    assert owner.put(f"/api/profiles/{child.profile['id']}/password",
                     json={"current_password": "a new one", "new_password": "fresh start"}).status_code == 200
    create(owner, "Noor", stay=True)


def test_a_member_made_manager_on_the_host_needs_a_password_first(browser, parent, host):
    guest = browser(PHONE)
    made = create(guest, "Guest")
    code, out, _ = host("make-manager", made["id"])
    assert code == 0 and "password" in out
    refused(guest.get(MANAGERS), 409, "MANAGER_PASSWORD_REQUIRED")
    refused(parent.post("/api/profiles", json={"name": "New", **LOOK}), 409, "MANAGER_PASSWORD_REQUIRED")
    assert parent.get(MANAGERS).status_code == 200                # a manager with a password is not held up by another
    guest.put(f"/api/profiles/{made['id']}/password", json={"new_password": "guest guest"})
    assert guest.get(MANAGERS).status_code == 200


def test_nobody_joins_before_the_first_account_is_named_and_protected(browser):
    """Attack 2: be the second account of a house whose first one is still open."""
    owner, stranger = browser(), browser(PHONE)
    for client in (owner, stranger):
        refused(client.post("/api/profiles", json={"name": "Eve", **LOOK, "password": "eve eve"}), 409, "SETUP_FIRST")
    owner.post("/api/profiles/setup", json={"name": "Mona", **LOOK})
    assert stranger.get("/api/profiles").json()["manager_password_required"] is True
    for client in (owner, stranger):
        refused(client.post("/api/profiles", json={"name": "Eve", **LOOK, "password": "eve eve"}),
                409, "MANAGER_PASSWORD_REQUIRED")
    assert len(owner.get("/api/profiles").json()["profiles"]) == 1
    owner.put("/api/profiles/first/password", json={"new_password": SECRET})
    assert create(stranger, "Sami")["is_manager"] is False


def at_once(*attempts):
    with ThreadPoolExecutor(len(attempts)) as pool:
        return [answer.result() for answer in [pool.submit(attempt) for attempt in attempts]]


@pytest.mark.parametrize("_round", range(3))
def test_joining_while_the_first_account_is_being_set_up_leaves_no_open_manager(app, browser, _round):
    """Attack 2 with two requests at the same moment."""
    joining = {"name": "Eve", **LOOK, "password": "eve eve"}
    at_once(lambda: browser(PHONE).post("/api/profiles", json=joining),
            lambda: browser().post("/api/profiles/setup", json={"name": "Mona", **LOOK}),
            lambda: browser(PHONE).post("/api/profiles", json={**joining, "name": "Eva"}))
    assert [row[0] for row in state_of(app)[0]] == ["first"]


@pytest.mark.parametrize("_round", range(3))
def test_joining_while_the_manager_removes_the_password_ends_with_one_of_the_two(app, browser, parent, _round):
    removed, joined = at_once(
        lambda: parent.request("DELETE", "/api/profiles/first/password", json={"current_password": SECRET}),
        lambda: browser(PHONE).post("/api/profiles", json={"name": "Eve", **LOOK, "password": "eve eve"}))
    assert {removed.status_code, joined.status_code} in ({200, 409}, {409, 201})
    refused(removed if removed.status_code == 409 else joined, 409, "MANAGER_PASSWORD_REQUIRED")
    profiles = state_of(app)[0]
    assert len(profiles) == 1 or all(protected for _id, _name, _icon, manager, protected in profiles if manager)


def test_two_people_giving_the_open_account_its_first_password(browser):
    """Only the first one counts. The second must not replace a password that was set while theirs was waiting."""
    words = ["first words", "other words", "third words"]
    answers = at_once(*(lambda word=word: browser().put("/api/profiles/first/password", json={"new_password": word})
                        for word in words))
    assert sorted(answer.status_code for answer in answers) == [200, 401, 401]
    winner = next(word for word, answer in zip(words, answers) if answer.status_code == 200)
    assert select(browser(PHONE), "first", winner).status_code == 200


def test_a_manager_keeps_a_password_while_others_exist(app, browser, parent, child):
    """Attack 3."""
    path = "/api/profiles/first/password"
    refused(parent.request("DELETE", path, json={"current_password": "wrong one"}), 401, "WRONG_PASSWORD")
    refused(parent.request("DELETE", path, json={"current_password": SECRET}), 409, "MANAGER_PASSWORD_REQUIRED")
    refused(select(browser(), "first"), 401, "WRONG_PASSWORD")
    child.request("DELETE", f"/api/profiles/{child.profile['id']}/password", json={"current_password": "sami sami"})
    refused(parent.patch(f"/api/profiles/{child.profile['id']}", json={"is_manager": True}),
            409, "MANAGER_PASSWORD_REQUIRED")
    assert child.get("/api/profiles").json()["manager_password_required"] is False
    parent.request("DELETE", f"/api/profiles/{child.profile['id']}", json={"current_password": SECRET})
    assert parent.request("DELETE", path, json={"current_password": SECRET}).status_code == 200     # alone again
    assert browser(PHONE).get(MANAGERS).status_code == 200


def test_setting_up_cannot_replace_a_password_the_first_account_already_has(browser):
    """The password can come before the name. Setup answers without an account, so it must not open this one."""
    owner, stranger = browser(), browser(PHONE)
    owner.put("/api/profiles/first/password", json={"new_password": SECRET})
    for body in ({"password": "stolen it"}, {}):
        response = stranger.post("/api/profiles/setup", json={"name": "Eve", **LOOK, **body})
        refused(response, 401, "PROFILE_REQUIRED")
        assert "set-cookie" not in response.headers
    refused(owner.post("/api/profiles/setup", json={"name": "Mona", **LOOK, "password": "another"}), 401, "WRONG_PASSWORD")
    assert owner.post("/api/profiles/setup", json={"name": "Mona", **LOOK}).status_code == 200
    assert select(stranger, "first", SECRET).status_code == 200


def test_one_person_alone_is_asked_for_nothing_and_manages_everything(browser):
    """Attack 5 is none: OneShelf for one person stays as it was, before and after the account has a name."""
    def check(client):
        assert client.get(OPEN).status_code == 200 and client.get(MANAGERS).status_code == 200
        managers = [path for (method, path), rule in ROUTES.items()
                    if method == "GET" and rule.access == "manager" and "{" not in path]
        assert len(managers) >= 10
        for path in managers:                # some want parameters; none wants an account or a password
            assert client.get(path).status_code in (200, 422), path
        assert client.put("/api/profiles/settings", json={"open_sign_up": True}).status_code == 200
        listed = client.get("/api/profiles").json()
        assert listed["current"] == "first" and listed["profiles"][0]["is_protected"] is False
        assert client.cookies.get(COOKIE_NAME) is None

    check(browser())
    browser().post("/api/profiles/setup", json={"name": "Mona", **LOOK})
    check(browser(PHONE))


# -- making accounts -----------------------------------------------------------------------------------

def test_creating_an_account_signs_this_browser_in_unless_a_manager_stays(browser, parent):
    phone = browser(PHONE)
    made = create(phone, "Sami")
    assert current(phone) == made["id"]
    create(parent, "Noor", stay=True)
    assert current(parent) == "first"
    refused(phone.post("/api/profiles", json={"name": "Third", **LOOK, "stay": True}), 403, "MANAGER_REQUIRED")


def test_nobody_makes_themselves_a_manager(browser, parent):
    phone = browser(PHONE)
    made = create(phone, "Sami", is_manager=True, id="first", is_protected=False)
    assert not made["is_manager"] and made["id"] != "first"
    refused(phone.patch(f"/api/profiles/{made['id']}", json={"is_manager": True}), 403, "MANAGER_REQUIRED")
    refused(phone.get(MANAGERS), 403, "MANAGER_REQUIRED")


def test_sign_up_can_be_closed(browser, parent, child):
    assert parent.get("/api/profiles/settings").json() == {"open_sign_up": True}
    for response in (child.get("/api/profiles/settings"), child.put("/api/profiles/settings", json={"open_sign_up": True})):
        refused(response, 403, "MANAGER_REQUIRED")
    refused(parent.put("/api/profiles/settings", json={"open_sign_up": "no"}), 422, "INVALID_PROFILE")
    assert parent.put("/api/profiles/settings", json={"open_sign_up": False}).json() == {"open_sign_up": False}
    for outsider in (browser(PHONE), child):
        assert outsider.get("/api/profiles").json()["can_create"] is False
        refused(outsider.post("/api/profiles", json={"name": "New", **LOOK}), 403, "SIGN_UP_CLOSED")
    assert parent.get("/api/profiles").json()["can_create"] is True
    create(parent, "New", stay=True)


def test_there_is_room_for_twelve(parent):
    for number in range(11):
        create(parent, f"Reader {number}", stay=True)
    refused(parent.post("/api/profiles", json={"name": "One more", **LOOK}), 409, "PROFILE_LIMIT")
    listed = parent.get("/api/profiles").json()
    assert listed["can_create"] is False
    assert [p["name"] for p in listed["profiles"]] == ["Mona", *(f"Reader {n}" for n in range(11))]


@pytest.mark.parametrize("first, second", [
    ("Zoë", unicodedata.normalize("NFD", "zoë")), ("Sami", "  sAMI "), ("Sami", "Sa\u200bmi"), ("Sami", "Ｓａｍｉ"),
    ("أحمد", "أحمد\u200f"), ("نور", "نور\u2066"), ("A B", "a\u00a0 b"), ("Straße", "STRASSE"), ("Sami", "Sami\u3164"),
    ("❤\ufe0f x", "❤ x"),
])
def test_names_that_look_the_same_are_the_same(browser, parent, first, second):
    create(browser(PHONE), first)
    refused(browser(PHONE).post("/api/profiles", json={"name": second, **LOOK}), 409, "NAME_TAKEN")


@pytest.mark.parametrize("changes", [
    {"name": ""}, {"name": "   "}, {"name": "\u200b\u200d"}, {"name": "\u3164"}, {"name": "\u0301"}, {"name": None},
    {"name": 7}, {"name": "x" * 41}, {"icon": "skull"}, {"icon": None}, {"color": "#fff"}, {"color": ["rose"]},
    {"stay": "yes"}, {"remember": 1},
])
def test_what_cannot_be_an_account_is_refused(browser, parent, changes):
    refused(browser(PHONE).post("/api/profiles", json={"name": "Sami", **LOOK, **changes}), 422, "INVALID_PROFILE")
    assert len(parent.get("/api/profiles").json()["profiles"]) == 1


def test_a_name_is_kept_as_written_without_what_cannot_be_seen(browser, parent):
    assert create(browser(PHONE), " أبو \u202e  ليلى\n")["name"] == "أبو ليلى"
    assert create(browser(PHONE), "می\u200cخواهم 👩\u200d🚀")["name"] == "می\u200cخواهم 👩\u200d🚀"


@pytest.mark.parametrize("content", [b"{", b"[]", b'"x"', b"\xff\xfe", b"[" * 5000, b'{"name": "' + b"x" * 20000 + b'"}'])
def test_a_body_that_cannot_be_read_is_refused_without_repeating_it(browser, parent, content):
    response = browser(PHONE).post("/api/profiles", content=content)
    refused(response, 422, "INVALID_PROFILE")
    assert len(response.content) < 300


@pytest.mark.parametrize("password", ["12345", "", 123456, "a" * 201])
def test_a_password_that_breaks_the_rules_makes_no_account(browser, parent, password):
    refused(browser(PHONE).post("/api/profiles", json={"name": "Sami", **LOOK, "password": password}),
            422, "INVALID_PASSWORD")
    assert len(parent.get("/api/profiles").json()["profiles"]) == 1


# -- changing and deleting ----------------------------------------------------------------------------

def test_people_edit_themselves_and_managers_edit_anyone(parent, child):
    own, other = f"/api/profiles/{child.profile['id']}", "/api/profiles/first"
    edited = child.patch(own, json={"name": "Samir", "icon": "moon", "color": "sky"}).json()["profile"]
    assert (edited["name"], edited["icon"], edited["color"]) == ("Samir", "moon", "sky")
    assert child.patch(own, json={"name": "SAMIR"}).status_code == 200          # one's own name is not taken
    refused(child.patch(own, json={"name": "mona"}), 409, "NAME_TAKEN")
    refused(child.patch(own, json={"icon": "skull"}), 422, "INVALID_PROFILE")
    for response in (child.patch(other, json={"name": "X"}), child.patch("/api/profiles/nobody", json={}),
                     child.put(f"{other}/password", json={"new_password": "abcdef"}),
                     child.get(f"{other}/deletion-summary"), child.request("DELETE", other, json={})):
        refused(response, 403, "MANAGER_REQUIRED")
    assert parent.patch(own, json={"name": "Sami"}).json()["profile"]["name"] == "Sami"
    refused(parent.patch("/api/profiles/nobody", json={"name": "X"}), 404, "PROFILE_NOT_FOUND")


def test_a_demoted_manager_loses_the_rights_at_once_and_one_always_remains(parent, child):
    own = f"/api/profiles/{child.profile['id']}"
    refused(parent.patch("/api/profiles/first", json={"is_manager": False}), 409, "LAST_MANAGER")
    refused(parent.request("DELETE", "/api/profiles/first", json={"current_password": SECRET}), 409, "LAST_MANAGER")
    assert parent.patch(own, json={"is_manager": True}).json()["profile"]["is_manager"]
    assert child.get(MANAGERS).status_code == 200
    parent.patch(own, json={"is_manager": False})
    refused(child.get(MANAGERS), 403, "MANAGER_REQUIRED")
    assert child.get(OPEN).status_code == 200


def personal_tables(conn):
    return [name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
            if any(column[1] == "profile_id" for column in conn.execute(f"PRAGMA table_info({name})"))]


def give(conn, profile_id):
    """One of everything a deletion counts, and one row behind a tag and a shelf."""
    at, tag, shelf = "2027-01-01", f"t-{profile_id}", f"c-{profile_id}"
    for statement, values in (
            ("INSERT OR IGNORE INTO works (id, display_title, created_at, updated_at) VALUES ('w','W',?,?)", (at, at)),
            ("INSERT OR IGNORE INTO source_tracks (id, work_id, source_id, language, kind, created_at)"
             " VALUES ('tr','w','s','en','source',?)", (at,)),
            ("INSERT OR IGNORE INTO reading_units (id, track_id, source_unit_key, source_order, first_seen_at)"
             " VALUES ('u','tr','1',1,?)", (at,)),
            ("INSERT INTO shelf_entries (profile_id, work_id, added_at) VALUES (?,'w',?)", (profile_id, at)),
            ("INSERT INTO reading_state (profile_id, reading_unit_id, updated_at) VALUES (?,'u',?)", (profile_id, at)),
            ("INSERT INTO reading_highlights (id, profile_id, reading_unit_id, locator_json, text, created_at)"
             " VALUES (?,?,'u','{}','q',?)", (f"h-{profile_id}", profile_id, at)),
            ("INSERT INTO work_notes (profile_id, work_id, note, created_at, updated_at) VALUES (?,'w','n',?,?)",
             (profile_id, at, at)),
            ("INSERT INTO tags (id, profile_id, name, created_at) VALUES (?,?,'t',?)", (tag, profile_id, at)),
            ("INSERT INTO work_tags (work_id, tag_id, created_at) VALUES ('w',?,?)", (tag, at)),
            ("INSERT INTO collections (id, profile_id, name, created_at, updated_at) VALUES (?,?,'c',?,?)",
             (shelf, profile_id, at, at)),
            ("INSERT INTO collection_works (collection_id, work_id, added_at) VALUES (?,'w',?)", (shelf, at))):
        conn.execute(statement, values)


def test_deleting_an_account_takes_what_is_personal_and_nothing_else(app, parent, child):
    conn, own = app.state.services.conn, f"/api/profiles/{child.profile['id']}"
    give(conn, "first")
    give(conn, child.profile["id"])
    counts = {"works": 1, "quotes": 1, "notes": 1, "shelves": 1}
    assert child.get(f"{own}/deletion-summary").json() == counts == parent.get(f"{own}/deletion-summary").json()
    refused(child.request("DELETE", own), 401, "WRONG_PASSWORD")
    refused(parent.request("DELETE", own, json={"current_password": "sami sami"}), 401, "WRONG_PASSWORD")
    cookie = child.cookies[COOKIE_NAME]
    assert child.request("DELETE", own, json={"current_password": "sami sami"}).json() == {"deleted": True}
    assert COOKIE_NAME not in child.cookies
    refused(child.get(OPEN, headers={"Cookie": f"{COOKIE_NAME}={cookie}"}), 401, "PROFILE_REQUIRED")
    tables = personal_tables(conn)
    assert {"shelf_entries", "reading_state", "collections", "profile_sessions", "profile_secrets"} <= set(tables)
    for table in tables:
        assert conn.execute(f"SELECT count(*) FROM {table} WHERE profile_id = ?",
                            (child.profile["id"],)).fetchone()[0] == 0, table
    for table in ("works", "reading_units", "shelf_entries", "reading_state", "work_tags", "collection_works"):
        assert conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 1, table
    assert parent.get(OPEN).status_code == 200


def test_a_manager_deletes_an_account_with_their_own_password(parent, child):
    own = f"/api/profiles/{child.profile['id']}"
    assert parent.request("DELETE", own, json={"current_password": SECRET}).status_code == 200
    refused(parent.request("DELETE", own, json={"current_password": SECRET}), 404, "PROFILE_NOT_FOUND")
    refused(child.get(OPEN), 401, "PROFILE_REQUIRED")
    assert current(parent) == "first"


# -- this account's browsers --------------------------------------------------------------------------

def test_people_see_and_end_only_their_own_sessions(browser, parent, child):
    tablet = browser(headers={"User-Agent": "Mozilla/5.0 (iPad; CPU OS 18_0) Version/18.0 Safari/604.1"})
    select(tablet, child.profile["id"], "sami sami")
    listed = child.get("/api/profiles/sessions").json()["sessions"]
    assert [set(s) for s in listed] == [{"id", "label", "created_at", "last_active_at", "current"}] * 2
    assert [s["current"] for s in listed] == [True, False] and listed[1]["label"] == "Safari · iPad"
    assert parent.delete(f"/api/profiles/sessions/{listed[1]['id']}").json() == {"revoked": False}
    assert tablet.get(OPEN).status_code == 200
    assert child.delete(f"/api/profiles/sessions/{listed[1]['id']}").json() == {"revoked": True}
    refused(tablet.get(OPEN), 401, "PROFILE_REQUIRED")
    assert child.get(OPEN).status_code == 200


# -- other websites and remote devices -----------------------------------------------------------------

def test_another_website_cannot_sign_a_browser_in_or_out(parent):
    evil = {"Origin": "http://evil.example"}
    for response in (parent.post("/api/profiles/sign-out", headers=evil),
                     parent.post("/api/profiles/first/select", content=b"{}", headers=evil)):
        assert response.status_code == 403 and response.json()["error"]["code"] == "CROSS_ORIGIN_REQUEST"
    assert parent.get(OPEN).status_code == 200


def test_a_remote_device_needs_its_passkey_before_any_account(app, browser, parent, child):
    def passkey():
        return app.state.services.remote_auth.sessions.create(label="Phone").token

    signed_in = {"Cookie": f"{COOKIE_NAME}={parent.cookies[COOKIE_NAME]}"}
    for method, path in (("GET", "/api/profiles"), ("GET", OPEN), ("POST", "/api/profiles/first/select")):
        refused(browser(REMOTE).request(method, path, headers=signed_in), 401, "REMOTE_AUTH_REQUIRED")

    away = browser(REMOTE)
    away.cookies.set(PASSKEY_COOKIE, passkey())
    listed = away.get("/api/profiles").json()
    assert listed["current"] is None and listed["can_create"] is False
    refused(away.get(OPEN), 401, "PROFILE_REQUIRED")
    refused(away.post("/api/profiles", json={"name": "Away", **LOOK}), 403, "SIGN_UP_CLOSED")
    refused(away.post("/api/profiles/setup", json={"name": "Away", **LOOK}), 403, "MANAGER_REQUIRED")
    assert select(away, "first", SECRET).status_code == 200
    assert away.get(OPEN).status_code == 200 and away.get("/api/profiles").json()["can_create"] is True
    create(away, "From afar", stay=True)

    account = away.cookies[COOKIE_NAME]
    away.post("/api/auth/sign-out")                              # closing the outer door closes the account too
    cookies = {"Cookie": f"{PASSKEY_COOKIE}={passkey()}; {COOKIE_NAME}={account}"}
    assert browser(REMOTE).get("/api/profiles", headers=cookies).json()["current"] is None


def test_the_state_of_remote_access_is_reduced_for_everyone_but_managers(browser, parent, child):
    reduced = {"canonical_hostname", "remote_enabled", "access", "session_lifetimes"}
    assert set(browser().get("/api/auth/state").json()) == reduced == set(child.get("/api/auth/state").json())
    assert set(parent.get("/api/auth/state").json()) == reduced | {"passkeys", "recovery", "sessions", "network"}


# -- the command on the host ---------------------------------------------------------------------------

def test_the_host_command_lets_a_locked_out_owner_in_while_oneshelf_runs(browser, parent, child, host):
    child_id = child.profile["id"]
    assert host("list") == (0, f"first\tMona\tmanager, password\n{child_id}\tSami\tpassword\n", "")
    for _ in range(5):
        select(browser(PHONE), "first", "guess guess")
    code, out, _ = host("clear-password", "first")
    assert code == 0 and "Mona has no password now" in out
    refused(parent.get(OPEN), 401, "PROFILE_REQUIRED")           # signed out everywhere
    assert select(parent, "first").status_code == 200
    assert host("make-manager", child_id)[0] == 0
    assert child.get(MANAGERS).status_code == 200


def test_the_host_command_opens_a_manager_whose_password_stayed_behind_in_a_restore(app, browser, parent, host):
    app.state.services.conn.execute("DELETE FROM profile_secrets")
    assert refused(select(browser(PHONE), "first", SECRET), 401, "WRONG_PASSWORD")["locked"] is True
    assert host("clear-password", "first")[0] == 0
    assert select(browser(PHONE), "first").status_code == 200


def test_the_host_command_says_what_is_wrong(parent, host, monkeypatch, tmp_path, config):
    code, out, err = host("clear-password", "nobody")
    assert code == 1 and not out and "No account has the id nobody" in err
    with open_database(config.db_path) as conn:
        conn.execute("INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'x', 'x')")
    assert host("list")[0] == 1
    monkeypatch.setenv("ONESHELF_DATA_DIR", str(tmp_path / "elsewhere"))
    code, _, err = host("list")
    assert code == 1 and "No OneShelf library" in err and not (tmp_path / "elsewhere").exists()


def test_without_arguments_the_module_still_starts_the_server(monkeypatch):
    started = []
    monkeypatch.setattr("oneshelf.__main__.main", lambda: started.append(True))
    assert run([]) == 0 and started == [True]
