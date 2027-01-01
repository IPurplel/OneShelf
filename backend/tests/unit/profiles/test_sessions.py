"""ADR 0006: a browser's session. Looking one up is part of every request, so it must be cheap and write nothing."""
import time
from datetime import UTC, datetime, timedelta

import pytest

from oneshelf.auth.sessions import token_hash
from oneshelf.profiles.sessions import MAX_PER_PROFILE, ProfileSessions, browser_label


class Clock:
    def __init__(self):
        self.now = datetime(2027, 1, 1, tzinfo=UTC)

    def __call__(self):
        return self.now

    def forward(self, **span):
        self.now += timedelta(**span)


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def sessions(db, clock):
    return ProfileSessions(db, clock=clock)


def issue(sessions, *, remembered=False, **kwargs):
    return sessions.create("first", label="Chrome", remembered=remembered, **kwargs)


def test_only_the_hash_of_the_token_is_stored(db, sessions):
    token = issue(sessions).token
    row = dict(db.execute("SELECT * FROM profile_sessions").fetchone())
    assert token not in str(row) and row["token_hash"] == token_hash(token)
    assert len(token) >= 43                                       # 32 random bytes


@pytest.mark.parametrize("token", [None, "", "guess", "' OR 1=1 --", "first"])
def test_a_made_up_token_opens_nothing(sessions, token):
    issue(sessions)
    assert sessions.find(token) is None


def test_the_stored_hash_is_not_a_token(sessions):
    assert sessions.find(token_hash(issue(sessions).token)) is None


def test_without_keep_me_signed_in_the_server_ends_it_within_a_day(sessions, clock):
    issued = issue(sessions)
    assert issued.max_age is None                                 # the browser drops it when it closes
    clock.forward(hours=23, minutes=59)
    found = sessions.find(issued.token)
    assert found and not sessions.prolong(found)
    clock.forward(minutes=1)
    assert sessions.find(issued.token) is None


def test_a_remembered_session_slides_with_use_and_ends_without_it(sessions, clock):
    issued = issue(sessions, remembered=True)
    assert issued.max_age == 90 * 86400
    assert not sessions.prolong(sessions.find(issued.token))      # not again on the same day
    for _ in range(3):
        clock.forward(days=60)
        assert sessions.prolong(sessions.find(issued.token))
    clock.forward(days=90)
    assert sessions.find(issued.token) is None


def test_the_rights_are_todays_not_those_at_sign_in(db, sessions):
    token = issue(sessions).token
    assert sessions.find(token).is_manager
    db.execute("UPDATE profiles SET is_manager = 0")
    assert not sessions.find(token).is_manager


def test_signing_in_again_ends_the_session_this_browser_had(sessions):
    old = issue(sessions).token
    new = issue(sessions, replaces=old).token
    assert sessions.find(old) is None and sessions.find(new)


def test_a_deleted_account_takes_its_sessions_along(db, sessions):
    token = issue(sessions).token
    db.execute("DELETE FROM profiles")
    assert sessions.find(token) is None and sessions.create("first", label="x", remembered=False) is None
    assert db.execute("SELECT count(*) FROM profile_sessions").fetchone()[0] == 0


def test_finding_never_writes_and_activity_is_noted_now_and_then(db, sessions, clock):
    token = issue(sessions).token
    before = db.total_changes
    for _ in range(50):
        sessions.note_activity(sessions.find(token))
        clock.forward(seconds=10)
    assert db.total_changes == before
    clock.forward(minutes=5)
    sessions.note_activity(sessions.find(token))
    assert db.total_changes == before + 1
    assert sessions.find(token).last_active_at == clock().isoformat()


def test_a_busy_database_does_not_fail_the_page(db, sessions, clock):
    found = sessions.find(issue(sessions).token)
    clock.forward(hours=1)
    db.execute("BEGIN")                                           # another piece of work holds the connection
    sessions.note_activity(found)
    db.execute("ROLLBACK")


def test_signing_in_over_and_over_does_not_fill_the_table(db, sessions, clock):
    tokens = []
    for _ in range(MAX_PER_PROFILE + 5):
        tokens.append(issue(sessions).token)
        clock.forward(seconds=1)
    assert db.execute("SELECT count(*) FROM profile_sessions").fetchone()[0] == MAX_PER_PROFILE
    assert sessions.find(tokens[-1]) and sessions.find(tokens[0]) is None


def test_a_session_is_ended_only_by_its_own_account(db, sessions):
    found = sessions.find(issue(sessions).token)
    assert not sessions.end_one(found.id, profile_id="somebody-else")
    assert sessions.end_one(found.id, profile_id="first")


def test_looking_a_session_up_costs_well_under_a_millisecond(sessions):
    """Covers and pages go through it. The limit is generous so that a busy machine does not fail the suite."""
    for _ in range(40):
        token = issue(sessions).token
    started = time.perf_counter()
    for _ in range(1000):
        sessions.find(token)
    assert (time.perf_counter() - started) / 1000 < 0.0005


@pytest.mark.parametrize("user_agent, label", [
    ("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
     "Chrome · Android"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
     "Safari · iPhone"),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
     "Edge · Windows"),
    ("curl/8.9.1", "Browser"), ("", "Browser"),
])
def test_the_label_names_the_device_and_nothing_finer(user_agent, label):
    assert browser_label(user_agent) == label
