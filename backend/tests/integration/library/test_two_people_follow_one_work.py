"""ADR 0006: a source is asked once for a track, however many people follow it, and each of them hears about it."""
import asyncio
from types import SimpleNamespace

import pytest

from oneshelf.catalog.trust import CatalogTrust
from oneshelf.follow.runner import FollowRunner
from oneshelf.notifications.service import NotificationService
from oneshelf.plugins.runtime import CapabilityError

from ...fixtures.people import FIRST, add_person
from .test_shelf_and_follow import follow, library, units  # noqa: F401

SARA = "sara"


class Source:
    """Answers with the catalogue it holds, and counts how often it was asked."""

    def __init__(self, *keys):
        self.keys, self.asked, self.failure, self.meanwhile = list(keys), 0, None, lambda: None

    async def run(self, source_id, capability, inputs, *, priority):
        self.asked += 1
        await asyncio.sleep(0)
        self.meanwhile()
        if self.failure:
            raise self.failure
        return units(*self.keys)


class Downloads:
    def __init__(self):
        self.asked = []

    def enqueue(self, unit_ids, *, profile_id, label):
        self.asked.append((profile_id, label, len(unit_ids)))


@pytest.fixture
def both(db, library, follow):  # noqa: F811
    work, track = library()
    db.execute("INSERT INTO source_listings (id, source_id, source_listing_key, raw_title, work_id, created_at)"
               " VALUES ('L', 'mangadex', 'solo', 'Solo Leveling', ?, '2027-01-01')", (work,))
    db.execute("UPDATE source_tracks SET listing_id = 'L' WHERE id = ?", (track,))
    add_person(db, SARA)
    CatalogTrust(db).refresh(track, units("u1"), plugin_version="1.0.0")
    for who in (FIRST, SARA):
        follow.follow(work, language="en", source_id="mangadex", track_id=track, profile_id=who)
    source, downloads, notices = Source("u1", "u2"), Downloads(), NotificationService(db)
    runner = FollowRunner(db, follow, source, SimpleNamespace(load_active=lambda _id: SimpleNamespace(version="1.0.0")),
                          CatalogTrust(db), notices, downloads=downloads)
    return SimpleNamespace(db=db, work=work, track=track, source=source, downloads=downloads, notices=notices,
                           runner=runner, follow=follow)


def overdue(db):
    db.execute("UPDATE follows SET next_check_at = '2020-01-01T00:00:00+00:00'")


def notices_of(both, who):
    return [n.summary for n in both.notices.active(profile_id=who)]


def test_one_fetch_and_a_notice_for_each(both):
    overdue(both.db)
    results = asyncio.run(both.runner.check_all())
    assert both.source.asked == 1
    assert [len(r["new_units"]) for r in results] == [1, 1]
    assert len(notices_of(both, FIRST)) == len(notices_of(both, SARA)) == 1
    assert both.follow.due_tracks() == []                      # and the next pass leaves both alone
    assert both.downloads.asked == []                          # INV-09: nobody turned it on


def test_only_who_turned_it_on_gets_the_download(both):
    both.follow.set_auto_download(both.work, language="en", enabled=True, profile_id=SARA)
    overdue(both.db)
    asyncio.run(both.runner.check_all())
    assert both.downloads.asked == [(SARA, "Solo Leveling", 1)]


def test_checking_ones_own_answers_with_ones_own_and_still_serves_the_other(both):
    results = asyncio.run(both.runner.check_mine(profile_id=SARA))
    assert both.source.asked == 1 and [r["work_id"] for r in results] == [both.work]
    assert len(notices_of(both, FIRST)) == 1
    both.source.keys.append("u3")
    assert len(asyncio.run(both.runner.check_work(both.work, profile_id=FIRST))["new_units"]) == 1


def test_seeing_a_release_or_clearing_its_notice_changes_nothing_for_the_other(both):
    asyncio.run(both.runner.check_mine(profile_id=FIRST))
    both.follow.mark_releases_seen(both.work, profile_id=FIRST)
    both.notices.mark_all_seen(profile_id=FIRST)
    assert both.notices.clear_seen(profile_id=FIRST) == 1
    assert notices_of(both, FIRST) == [] and len(notices_of(both, SARA)) == 1
    unseen = [tuple(r) for r in both.db.execute("SELECT f.profile_id FROM release_events r JOIN follows f"
                                                " ON f.id = r.follow_id WHERE r.seen = 0")]
    assert unseen == [(SARA,)]


def test_a_failed_check_is_on_both_records(both, caplog):
    both.source.failure = CapabilityError("transport", "no connection")
    overdue(both.db)
    assert [r["state"] for r in asyncio.run(both.runner.check_all())] == ["degraded", "degraded"]
    # A manager reads the log, and may not be one of the two: it names the source, not what they follow.
    assert "follow check via" in caplog.text and both.work not in caplog.text
    assert both.source.asked == 1
    for who in (FIRST, SARA):
        assert both.follow.status(both.work, profile_id=who).state == "degraded"


def test_someone_who_stops_while_the_source_answers_hears_nothing_more(both):
    both.source.meanwhile = lambda: both.follow.unfollow(both.work, profile_id=SARA)
    overdue(both.db)
    assert len(asyncio.run(both.runner.check_all())) == 1
    assert notices_of(both, SARA) == [] and len(notices_of(both, FIRST)) == 1


def test_an_undo_works_only_for_who_stopped_following(both):
    token = both.follow.unfollow(both.work, profile_id=SARA)
    with pytest.raises(ValueError):
        both.follow.undo_unfollow(token, profile_id=FIRST)
    both.follow.undo_unfollow(token, profile_id=SARA)
    assert both.follow.status(both.work, profile_id=SARA) is not None
