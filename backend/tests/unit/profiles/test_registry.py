"""The registers of ADR 0006 are complete: no table without an owner, no route without an answer to "for whom"."""
import pytest

from oneshelf.api.app import AppConfig, create_app
from oneshelf.profiles.registry import ROUTES, TABLE_OWNERSHIP, rule_for

# Listed ahead of the code that serves them. Once the first of each exists, all of them have to.
ACCOUNT_TABLES = {"profile_sessions", "profile_secrets"}
ACCOUNT_ROUTES = {route for route in ROUTES if route[1].startswith("/api/profiles")}


@pytest.fixture(scope="module")
def served(tmp_path_factory):
    """Every API route the application really serves, with its handler's route object."""
    tmp = tmp_path_factory.mktemp("registry")
    app = create_app(AppConfig.from_env({"ONESHELF_DATA_DIR": str(tmp),
                                         "ONESHELF_SESSION_KEY_FILE": str(tmp / "session.key")}))
    found = {}

    def walk(items):
        for item in items:
            path, methods = getattr(item, "path", None), getattr(item, "methods", None)
            if path and methods and path.startswith("/api"):
                for method in methods - {"HEAD"}:
                    found[(method, path)] = item
            inner = getattr(item, "original_router", None)
            if inner is not None:
                walk(inner.routes)

    walk(app.routes)
    assert len(found) > 150, "the route walk found almost nothing, so it is proving nothing (I-14)"
    return found


def test_every_table_says_whose_its_rows_are(db):
    tables = {row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        " AND name NOT LIKE 'search_index_%'")}
    assert tables - set(TABLE_OWNERSHIP) == set(), "say in profiles/registry.py whose these are"
    ahead = set() if tables & ACCOUNT_TABLES else ACCOUNT_TABLES
    assert set(TABLE_OWNERSHIP) - tables == ahead


def test_the_register_and_the_schema_agree_on_profile_id(db):
    for table, owner in TABLE_OWNERSHIP.items():
        columns = {c["name"]: c for c in db.execute(f"PRAGMA table_info({table})")}
        if not columns:
            continue
        if owner.kind == "personal":
            assert columns["profile_id"]["notnull"] == 1 and columns["profile_id"]["dflt_value"] is None, table
        elif owner.kind == "mixed":
            assert columns["profile_id"]["notnull"] == 0, table
        elif owner.kind == "through":
            keys = {(k["from"], k["table"]) for k in db.execute(f"PRAGMA foreign_key_list({table})")}
            assert (owner.column, owner.parent) in keys, table
            assert TABLE_OWNERSHIP[owner.parent].kind in ("personal", "through"), table
            assert "profile_id" not in columns, f"{table} would have two owners that can disagree"
        elif owner.kind == "shared":
            assert "profile_id" not in columns, f"{table} has an owner and is called shared"


def test_every_route_is_classified(served):
    assert set(served) - set(ROUTES) == set(), "say in profiles/registry.py who these are for"
    ahead = set() if set(served) & ACCOUNT_ROUTES else ACCOUNT_ROUTES
    assert set(ROUTES) - set(served) == ahead


def test_a_request_finds_the_rule_of_the_route_that_answers_it():
    for (method, template), rule in ROUTES.items():
        path = "/".join("x1" if part.startswith("{") else part for part in template.split("/"))
        assert rule_for(method, path) is rule, (method, template)


def test_a_fixed_path_wins_over_one_with_a_parameter_in_its_place():
    assert rule_for("DELETE", "/api/downloads/history").access == "manager"
    assert rule_for("GET", "/api/profiles/settings").access == "manager"
    assert rule_for("GET", "/api/downloads/abc").access == "account"


@pytest.mark.parametrize("method, path", [
    ("GET", "/api/nothing"), ("GET", "/api/shelf/extra/deep/path"), ("PUT", "/api/shelf"), ("HEAD", "/api/shelf"),
    ("GET", "/api/shelf/"), ("GET", "//api/shelf"), ("GET", "/API/shelf"), ("GET", "/")])
def test_what_nobody_classified_has_no_rule(method, path):
    assert rule_for(method, path) is None


def test_what_answers_before_an_account_is_chosen_is_exactly_the_contracts_list():
    """Adding to this list opens something to whoever can reach OneShelf without choosing an account."""
    assert {route for route, rule in ROUTES.items() if rule.access == "public"} == {
        ("GET", "/api/health"), ("GET", "/api/ready"), ("GET", "/api/profiles"), ("POST", "/api/profiles"),
        ("POST", "/api/profiles/setup"), ("POST", "/api/profiles/{profile_id}/select"), ("GET", "/api/auth/state"),
        ("POST", "/api/auth/sign-in/options"), ("POST", "/api/auth/sign-in"), ("POST", "/api/auth/sign-out"),
        ("POST", "/api/auth/lan-recovery")}
