"""Master §21 (capability health) and §30/§35/§44 (notifications, Needs Attention)."""
from datetime import UTC, datetime, timedelta

import pytest


from oneshelf.domain.clock import utcnow_iso
from oneshelf.domain.ids import new_id
from oneshelf.health.service import HealthService
from oneshelf.profiles.settings import ProfileSettings
from oneshelf.notifications.service import NotificationService
from oneshelf.sources.health import record_signal

from ...fixtures.people import FIRST, add_person

NOW = utcnow_iso()


@pytest.fixture
def health(db):
    return HealthService(db)


def signals(db, source, capability, outcomes, *, version="1.0.0"):
    for outcome, category in outcomes:
        record_signal(db, source, capability, outcome, category, version)


# -- §21 capability health ---------------------------------------------------------------------------

def test_a_single_failure_does_not_degrade_a_source(db, health):
    signals(db, "mangadex", "search", [("success", None), ("failure", "timeout")])
    assert health.evaluate("mangadex")["search"].state == "healthy"


def test_repeated_failures_degrade_then_become_unavailable(db, health):
    signals(db, "mangadex", "search", [("failure", "timeout")] * 3)
    assert health.evaluate("mangadex")["search"].state == "degraded"
    signals(db, "mangadex", "search", [("failure", "timeout")] * 3)
    assert health.evaluate("mangadex")["search"].state == "unavailable"


def test_recovery_requires_repeated_success_to_avoid_flapping(db, health):
    signals(db, "mangadex", "catalog", [("failure", "parser_failure")] * 3)
    assert health.evaluate("mangadex")["catalog"].state == "degraded"
    signals(db, "mangadex", "catalog", [("success", None)])
    assert health.evaluate("mangadex")["catalog"].state == "degraded"   # one success is not recovery
    signals(db, "mangadex", "catalog", [("success", None)])
    assert health.evaluate("mangadex")["catalog"].state == "healthy"


def test_rate_limit_and_auth_are_their_own_states(db, health):
    signals(db, "mangadex", "reader", [("failure", "rate_limit")] * 3)
    assert health.evaluate("mangadex")["reader"].state == "rate_limited"
    signals(db, "3asq", "catalog", [("failure", "auth_failure")])
    assert health.evaluate("3asq")["catalog"].state == "reconnect_required"


def test_missing_content_never_degrades_a_source(db, health):
    signals(db, "mangadex", "reader", [("content_missing", "not_found")] * 6)
    assert health.evaluate("mangadex")["reader"].state == "healthy"


def test_one_question_for_all_sources_gives_the_word_each_source_gives_alone(db, health):
    fail, good = ("failure", "timeout"), ("success", None)
    stories = {"works": [good, good], "once": [fail, good], "slow": [fail] * 3, "down": [fail] * 7, "back": [good, good],
               "pause": [("failure", "rate_limit")], "login": [("failure", "auth_failure")], "gone": [("content_missing", "not_found")] * 6,
               "odd": [("failure", "catalog_validation_failure")], "long": [fail] * 30}
    for source, story in stories.items():
        signals(db, source, "search", story)
    signals(db, "slow", "reader", [good])                            # the worst of its capabilities speaks for a source
    signals(db, "recovering", "search", [fail] * 6)
    health.evaluate("recovering")
    signals(db, "recovering", "search", [good])                      # one success: what was written down still holds
    written = db.execute("SELECT * FROM source_health_state").fetchall()
    changes, questions = db.total_changes, []
    db.set_trace_callback(questions.append)
    together = health.overview()
    db.set_trace_callback(None)
    assert len(questions) == 1 and db.total_changes == changes
    assert [tuple(row) for row in db.execute("SELECT * FROM source_health_state")] == [tuple(row) for row in written]
    assert together["slow"] == "degraded" and together["recovering"] == "unavailable" and "never" not in together
    assert together == {source: health.overall(source) for source in [*stories, "recovering"]}
    assert health.overall("never") == "unknown"


def test_parser_failures_are_diagnosed_with_the_plugin_version(db, health):
    signals(db, "mangadex", "catalog", [("failure", "parser_failure")] * 3, version="2.3.1")
    capability = health.evaluate("mangadex")["catalog"]
    assert capability.category == "parser_failure" and capability.plugin_version == "2.3.1"
    assert capability.hint == "plugin_update_may_be_needed"


def test_overall_state_is_the_worst_capability_and_persists(db, health):
    signals(db, "mangadex", "search", [("success", None)] * 2)
    signals(db, "mangadex", "catalog", [("failure", "parser_failure")] * 3)
    assert health.overall("mangadex") == "degraded"
    stored = db.execute("SELECT capability, state FROM source_health_state WHERE source_id = 'mangadex'").fetchall()
    assert {r["capability"]: r["state"] for r in stored} == {"search": "healthy", "catalog": "degraded"}


def test_health_never_rewrites_methods_sources_or_languages(db, health):
    signals(db, "mangadex", "catalog", [("failure", "parser_failure")] * 6)
    health.evaluate("mangadex")
    assert db.execute("SELECT count(*) FROM settings").fetchone()[0] == 0
    assert db.execute("SELECT count(*) FROM download_jobs").fetchone()[0] == 0


def test_active_checks_are_explicit_low_priority_and_never_use_the_browser(db, health):
    calls = []

    class Runner:
        async def run(self, plugin_id, capability, inputs, *, priority):
            calls.append((plugin_id, capability, priority))
            return None

    import asyncio

    from oneshelf.net.governor import Priority

    asyncio.run(health.active_check("mangadex", "health", Runner(), browser_capabilities={"reader"}))
    assert calls == [("mangadex", "health", Priority.HEALTH)]
    with pytest.raises(ValueError):
        asyncio.run(health.active_check("mangadex", "reader", Runner(), browser_capabilities={"reader"}))
    assert len(calls) == 1   # browser probes are never started for health


# -- §30 notifications -------------------------------------------------------------------------------

@pytest.fixture
def notifications(db):
    return NotificationService(db)


def test_repeated_problems_update_one_notification(db, notifications):
    for work in range(20):
        notifications.reconnect_required("3asq", detail=f"work-{work}")
    active = notifications.active(profile_id=FIRST)
    assert len(active) == 1 and active[0].count == 20
    assert active[0].dedupe_key == "source-auth:3asq"


def test_low_storage_is_deduplicated_per_root(db, notifications):
    notifications.low_storage("root-a", free_bytes=1000)
    notifications.low_storage("root-a", free_bytes=900)
    notifications.low_storage("root-b", free_bytes=500)
    assert {n.dedupe_key for n in notifications.active(profile_id=FIRST)} == {"storage-low:root-a", "storage-low:root-b"}


def test_new_releases_are_grouped_per_work_with_safe_numbering(db, notifications):
    work = new_id()
    notifications.new_releases(work, "Solo Leveling", [{"number": "209"}, {"number": "210"}, {"number": "211"}], profile_id=FIRST)
    [numeric] = notifications.active(profile_id=FIRST)
    assert numeric.summary == "3 new releases · Ch. 209–211"
    notifications.new_releases(work, "Solo Leveling", [{"number": "209"}, {"number": None, "title": "Special"},
                                                       {"number": None, "title": "Extra Story"}], profile_id=FIRST)
    [mixed] = notifications.active(profile_id=FIRST)   # one notification per Work
    assert mixed.summary == "3 new releases · Chapter 209, Special, Extra Story"


def test_seen_state_is_independent_from_reading_state(db, notifications):
    work = new_id()
    notifications.new_releases(work, "Solo Leveling", [{"number": "1"}], profile_id=FIRST)
    notifications.mark_all_seen(profile_id=FIRST)
    assert all(n.seen for n in notifications.active(profile_id=FIRST))
    assert db.execute("SELECT count(*) FROM reading_state").fetchone()[0] == 0   # INV-22


def test_clear_seen_keeps_unseen_and_underlying_state(db, notifications):
    notifications.download_failed("unit-1", "Chapter 1", category="media_invalid", profile_id=FIRST)
    notifications.mark_all_seen(profile_id=FIRST)
    notifications.reconnect_required("3asq")
    removed = notifications.clear_seen(profile_id=FIRST)
    keys = {n.dedupe_key for n in notifications.active(profile_id=FIRST)}
    assert removed == 1 and keys == {"source-auth:3asq"}


def test_resolved_notifications_linger_then_disappear(db):
    clock = {"now": datetime(2026, 9, 17, 12, 0, tzinfo=UTC)}
    service = NotificationService(db, clock=lambda: clock["now"])
    service.reconnect_required("3asq")
    service.resolve("source-auth:3asq")
    assert [n.state for n in service.active(profile_id=FIRST)] == ["resolved"]
    clock["now"] += timedelta(hours=2)
    assert service.active(profile_id=FIRST) == []


def test_needs_attention_lists_only_unresolved_actionable_problems(db, notifications):
    work = new_id()
    notifications.new_releases(work, "Solo Leveling", [{"number": "1"}], profile_id=FIRST)      # informational inbox item
    notifications.plugin_update_available("mangadex", "2.0.0")
    notifications.reconnect_required("3asq")
    notifications.low_storage("root-a", free_bytes=10)
    notifications.download_failed("unit-1", "Chapter 1", category="media_invalid", profile_id=FIRST)
    notifications.catalog_suspicious("mangadex", "Solo Leveling", profile_id=FIRST)
    attention = notifications.needs_attention(profile_id=FIRST)
    assert {n.dedupe_key for n in attention} == {"source-auth:3asq", "storage-low:root-a", "download-failed:unit-1",
                                                 "catalog-suspicious:mangadex"}
    assert all(len(n.actions) <= 2 for n in notifications.active(profile_id=FIRST))
    notifications.resolve("source-auth:3asq")
    assert "source-auth:3asq" not in {n.dedupe_key for n in notifications.needs_attention(profile_id=FIRST)}


def test_retention_is_bounded_by_age_and_count(db):
    clock = {"now": datetime(2026, 1, 1, tzinfo=UTC)}
    service = NotificationService(db, clock=lambda: clock["now"])
    for index in range(520):
        service.notify("informational", dedupe_key=f"plugin-update:{index}", title=f"Update {index}",
                       summary="update available", profile_id=FIRST)
    service.cleanup(profile_id=FIRST)
    assert len(service.all(profile_id=FIRST)) == 500
    clock["now"] += timedelta(days=40)
    service.notify("informational", dedupe_key="plugin-update:new", title="Fresh", summary="update available", profile_id=FIRST)
    service.cleanup(profile_id=FIRST)
    assert [n.dedupe_key for n in service.all(profile_id=FIRST)] == ["plugin-update:new"]


def test_background_noise_is_never_notified(db, notifications):
    assert notifications.should_notify("retry_succeeded") is False
    assert notifications.should_notify("health_probe") is False
    assert notifications.should_notify("cache_cleanup") is False
    assert notifications.should_notify("page_repaired") is False
    assert notifications.should_notify("download_failed") is True


def test_domain_changes_reach_every_connected_client(db):
    """Master §36: one internal event channel, multiple clients (no cloud service)."""
    import asyncio

    from oneshelf.catalog.trust import CatalogTrust
    from oneshelf.events.bus import EventBus
    from oneshelf.follow.service import FollowService
    from oneshelf.library.shelf import ShelfService

    async def scenario():
        bus = EventBus()
        first, second = bus.subscribe(profile_id=FIRST), bus.subscribe(profile_id=FIRST)
        work_id = new_id()
        db.execute("INSERT INTO works (id, display_title, created_at, updated_at) VALUES (?,?,?,?)",
                   (work_id, "Solo Leveling", NOW, NOW))
        track_id = new_id()
        db.execute("INSERT INTO source_tracks (id, work_id, source_id, language, kind, created_at)"
                   " VALUES (?,?,?,?,?,?)", (track_id, work_id, "mangadex", "en", "source", NOW))
        ShelfService(db, events=bus).add(work_id, profile_id=FIRST)
        FollowService(db, CatalogTrust(db), events=bus).follow(work_id, language="en", source_id="mangadex",
                                                               track_id=track_id, profile_id=FIRST)
        NotificationService(db, events=bus).reconnect_required("mangadex")
        received = []
        for subscriber in (first, second):
            events = []
            while not subscriber.queue.empty():
                events.append((await subscriber.get()).type)
            received.append(events)
        return received

    first_events, second_events = asyncio.run(scenario())
    assert first_events == second_events == ["shelf.changed", "follow.changed", "notifications.changed"]


def test_source_recovered_is_silent_unless_it_is_turned_on(db, notifications):
    """§30.10: a source coming back is good news, not an interruption — optional, and off by default."""
    notifications.source_recovered("mangadex")
    assert db.execute("SELECT count(*) FROM notifications").fetchone()[0] == 0

    add_person(db, "sara")
    ProfileSettings(db, profile_id="sara").set("notifications.source_recovered", True)
    notifications.source_recovered("mangadex")
    assert [n.dedupe_key for n in notifications.active(profile_id="sara")] == ["source-recovered:mangadex"]
    assert notifications.active(profile_id=FIRST) == []           # only for who asked to be told


# -- what only a manager can put right ------------------------------------------------------------------

def follows(db, person: str, source: str) -> None:
    work, track = new_id(), new_id()
    db.execute("INSERT INTO works (id, display_title, created_at, updated_at) VALUES (?,?,?,?)", (work, "Solo", NOW, NOW))
    db.execute("INSERT INTO source_tracks (id, work_id, source_id, language, kind, created_at) VALUES (?,?,?,?,?,?)",
               (track, work, source, "en", "source", NOW))
    db.execute("INSERT INTO follows (id, profile_id, work_id, language, preferred_source_id, track_id, created_at)"
               " VALUES (?,?,?,?,?,?,?)", (new_id(), person, work, "en", source, track, NOW))


def keys(notices) -> set[str]:
    return {n.dedupe_key for n in notices}


def test_what_only_a_manager_can_put_right_is_told_to_managers_only(db, notifications):
    add_person(db, "lina")
    add_person(db, "omar", manager=True)
    notifications.reconnect_required("3asq")
    notifications.plugin_update_available("mangadex", "2.0.0")
    notifications.low_storage("root-a", free_bytes=10)
    notifications.storage_unavailable("root-b")
    notifications.bundled_source_failed("flame", "no reason")
    notifications.download_failed("unit-1", "Chapter 1", category="transport", profile_id=None)   # of a deleted account
    notifications.download_failed("unit-2", "Chapter 2", category="transport", profile_id="lina")
    for manager in (FIRST, "omar"):
        assert len(notifications.active(profile_id=manager)) == 6
    assert keys(notifications.active(profile_id="lina")) == keys(notifications.needs_attention(profile_id="lina")) == {
        "download-failed:unit-2"}


def test_who_follows_something_that_waits_for_a_sign_in_is_told_but_not_asked_to_act(db, notifications):
    add_person(db, "lina")
    add_person(db, "noor")
    follows(db, "lina", "3asq")
    notifications.reconnect_required("3asq")
    notifications.reconnect_required("mangadex")
    assert keys(notifications.active(profile_id="lina")) == {"source-auth:3asq"}
    assert notifications.needs_attention(profile_id="lina") == [] == notifications.active(profile_id="noor")
    notifications.mark_all_seen(profile_id="lina")
    assert [n.seen for n in notifications.active(profile_id="lina")] == [True]
    # Nothing was marked that they were not shown: should they become a manager, it is new to them.
    db.execute("UPDATE profiles SET is_manager = 1 WHERE id = 'lina'")
    assert {n.dedupe_key: n.seen for n in notifications.active(profile_id="lina")} == {
        "source-auth:3asq": True, "source-auth:mangadex": False}


def test_a_household_notice_goes_once_no_manager_has_it_in_their_list(db, notifications):
    add_person(db, "lina")
    add_person(db, "omar", manager=True)
    notifications.reconnect_required("3asq")
    for manager, left in ((FIRST, 1), ("omar", 0)):
        notifications.mark_all_seen(profile_id=manager)
        notifications.clear_seen(profile_id=manager)
        assert db.execute("SELECT count(*) FROM notifications").fetchone()[0] == left
