"""§49 EX-01, EX-02, as ADR 0006 left them: no cloud account, no tenant, and one way to own a row.

Until 2027-01-01 these guards held that there was no second person at all. The owner then decided that a
household shares one OneShelf through accounts, so they were rewritten on purpose. What they hold now: an
account is a row of this library and never a registration somewhere else, nothing is rented out to tenants,
and the only thing that ever says whose a row is, is `profile_id`.
"""
import re

from .conftest import code_lines, frontend_sources, python_sources

ACCOUNT_ROUTE = re.compile(r"/(account|accounts|signup|sign-up|register-account|users|tenants?|organisations?|"
                           r"subscriptions?|billing)(/|$)")
# Any other name for an owner would be a second answer to "whose is this", and two answers can disagree.
# Declared in a CREATE TABLE or added later by an ALTER — both are the same claim about ownership.
OTHER_OWNER_COLUMN = re.compile(r"(^\s*|ADD COLUMN\s+)(user_id|owner_id|account_id|tenant_id|member_id|person_id)\b",
                                re.MULTILINE | re.IGNORECASE)


def test_no_route_offers_a_cloud_account_or_a_tenant(routes):
    assert [path for path in routes if ACCOUNT_ROUTE.search(path)] == []


def test_a_row_belongs_to_a_profile_of_this_library_or_to_nobody(schema, db):
    assert OTHER_OWNER_COLUMN.findall(schema) == []
    tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
    for table in tables:
        if "profile_id" not in {column["name"] for column in db.execute(f"PRAGMA table_info({table})")}:
            continue
        keys = {(key["from"], key["table"]) for key in db.execute(f"PRAGMA foreign_key_list({table})")}
        assert ("profile_id", "profiles") in keys, f"{table}.profile_id is not a profile of this library"


def test_a_profile_says_nothing_that_could_reach_a_person_outside(db):
    """An account is a name on this machine. An address would be the first half of a cloud account."""
    columns = {column["name"] for column in db.execute("PRAGMA table_info(profiles)")}
    assert columns and not {c for c in columns if re.search(r"mail|phone|external|remote|token|provider", c)}


def test_nothing_signs_in_to_a_oneshelf_service(routes):
    """Signing in is to a *source*, or to this machine — never to OneShelf's own cloud."""
    remote = {path for path in routes if path.startswith("/api/auth/")}
    assert remote and all("passkey" in path or path.split("/")[-1] in
                          {"sign-in", "sign-out", "state", "sessions", "revoke-others", "networks", "hostname",
                           "lan-recovery", "regenerate", "options", "{session_id}", "{credential_id}"}
                          for path in remote)


def test_no_code_reaches_a_oneshelf_account_service():
    offenders = [f"{path.name}:{number}" for path, number, line in code_lines(python_sources() + frontend_sources())
                 if re.search(r"oneshelf\.(cloud|app|io)|api\.oneshelf|accounts?\.oneshelf", line, re.IGNORECASE)]
    assert offenders == []
