"""Where one person is in a Work, and which chapters are new to them: what home and the shelf put on a card."""
import asyncio
import json

import pytest

from oneshelf.discovery.home import HomeService
from oneshelf.follow.service import FollowService, fresh_works
from oneshelf.catalog.trust import CatalogTrust
from oneshelf.library.places import Place, readings_of
from oneshelf.library.shelf import ShelfService

from ...fixtures.people import FIRST, add_person

NOW = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def add(db):
    """A Work with one track of `count` chapters, numbered from 1; returns the ids of its chapters."""
    def make(work, count=3, *, track=None, unit_type="chapter", content_type="manga"):
        track = track or f"t-{work}"
        db.execute("INSERT INTO works (id, display_title, content_type, created_at, updated_at) VALUES (?,?,?,?,?)"
                   " ON CONFLICT (id) DO NOTHING", (work, work.title(), content_type, NOW, NOW))
        db.execute("INSERT INTO source_tracks (id, work_id, source_id, language, kind, created_at)"
                   " VALUES (?,?,?,'en','source',?)", (track, work, f"source-{track}", NOW))
        units = [f"{track}-{n}" for n in range(1, count + 1)]
        for n, unit in enumerate(units, 1):
            db.execute("INSERT INTO reading_units (id, track_id, source_unit_key, raw_title, unit_type, source_number,"
                       " source_order, availability, first_seen_at) VALUES (?,?,?,?,?,?,?,'available',?)",
                       (unit, track, unit, f"Chapter {n}", unit_type, str(n), n, NOW))
        return units
    return make


@pytest.fixture
def read(db):
    def set_state(unit, state="read", *, day=1, fraction=1.0, locator=None, who=FIRST):
        db.execute("INSERT INTO reading_state (profile_id, reading_unit_id, read_state, fraction, locator_json, updated_at)"
                   " VALUES (?,?,?,?,?,?)", (who, unit, state, fraction, json.dumps(locator) if locator else None,
                                             f"2026-01-{day:02}T00:00:00+00:00"))
    return set_state


def place(db, work, who=FIRST):
    return readings_of(db, [work], profile_id=who)[work].place


def test_a_chapter_in_progress_is_the_place_with_its_page_and_how_many_there_are(db, add, read):
    units = add("dune")
    read(units[0])
    read(units[1], "partial", day=2, fraction=8 / 20, locator={"page": 8})
    assert place(db, "dune") == Place(units[1], "t-dune", "chapter", "2", "Chapter 2", None, page=8, pages=20)


@pytest.mark.parametrize("total", [1, 3, 7, 14, 97, 240, 1999])
def test_the_number_of_pages_is_exact_for_every_page_of_any_length(db, add, read, total):
    unit = add("dune", 1)[0]
    for page in {1, total // 2 or 1, total}:
        db.execute("DELETE FROM reading_state")
        read(unit, "partial", fraction=page / total, locator={"page": page})
        found = place(db, "dune")
        assert (found.page, found.pages) == (page, total)


def test_pages_come_from_the_file_when_the_stored_fraction_does_not_say(db, add, read, tmp_path):
    unit = add("dune", 1)[0]
    read(unit, "partial", fraction=0.43, locator={"page": 6})
    assert (place(db, "dune").page, place(db, "dune").pages) == (6, None)       # not guessed
    db.execute("INSERT INTO storage_roots (id, name, path, created_at, updated_at) VALUES ('r','L',?,?,?)",
               (str(tmp_path), NOW, NOW))
    db.execute("INSERT INTO assets (id, reading_unit_id, format, storage_root_id, relative_path, size_bytes, sha256,"
               " page_count, integrity, created_at, updated_at) VALUES ('a',?,'cbz','r','a.cbz',1,?,14,'ok',?,?)",
               (unit, "0" * 64, NOW, NOW))
    assert (place(db, "dune").page, place(db, "dune").pages) == (6, 14)


@pytest.mark.parametrize("locator", [None, {"chapter": 3}, {"page": 0}, {"page": "8"}, {"page": True}, [8], 8])
def test_a_place_without_a_page_says_no_page(db, add, read, locator):
    read(add("dune", 1)[0], "partial", fraction=0.4, locator=locator)
    assert (place(db, "dune").page, place(db, "dune").pages) == (None, None)


def test_after_a_finished_chapter_the_place_is_the_next_one_unopened(db, add, read):
    units = add("dune", 4)
    read(units[0])
    read(units[1], day=2, locator={"page": 9})
    read(units[2], "unread", day=3, fraction=0)
    assert place(db, "dune") == Place(units[2], "t-dune", "chapter", "3", "Chapter 3", None, page=None, pages=None)
    assert readings_of(db, ["dune"], profile_id=FIRST)["dune"].fraction == 0.5


def test_a_chapter_the_source_took_away_is_neither_next_nor_counted(db, add, read):
    units = add("dune", 3)
    read(units[0])
    db.execute("UPDATE reading_units SET availability = 'unavailable' WHERE id = ?", (units[1],))
    reading = readings_of(db, ["dune"], profile_id=FIRST)["dune"]
    assert (reading.place.unit_id, reading.fraction) == (units[2], 0.5)


def test_a_work_read_to_its_end_has_progress_and_no_place(db, add, read):
    for unit in add("dune", 2):
        read(unit)
    reading = readings_of(db, ["dune"], profile_id=FIRST)["dune"]
    assert (reading.place, reading.fraction) == (None, 1.0)


def test_the_track_last_read_is_the_one_that_counts(db, add, read):
    add("dune", 10, track="english")
    arabic = add("dune", 2, track="arabic")
    read("english-1", day=1)
    read(arabic[0], day=2)
    reading = readings_of(db, ["dune"], profile_id=FIRST)["dune"]
    assert (reading.place.unit_id, reading.fraction, reading.last_read_at) == (arabic[1], 0.5, "2026-01-02T00:00:00+00:00")


def test_places_are_one_persons_own(db, add, read):
    units = add("dune")
    add_person(db, "amal")
    read(units[0], "partial", fraction=0.5, locator={"page": 1}, who="amal")
    assert readings_of(db, ["dune"], profile_id=FIRST)["dune"].place is None
    assert place(db, "dune", "amal").unit_id == units[0]


def test_a_users_own_number_and_title_are_what_the_place_says(db, add, read):
    unit = add("dune", 1)[0]
    db.execute("UPDATE reading_units SET user_number = '12.5', display_title = 'The storm', volume = '3' WHERE id = ?", (unit,))
    read(unit, "partial", fraction=0.5)
    found = place(db, "dune")
    assert (found.number, found.title, found.volume) == ("12.5", "The storm", "3")


def test_home_and_the_shelf_say_the_same_place(db, add, read):
    units = add("dune", 4)
    read(units[0])
    read(units[1], "partial", day=2, fraction=0.5, locator={"page": 7})
    ShelfService(db).add("dune", profile_id=FIRST)
    home = HomeService(db, None, None).continue_reading(profile_id=FIRST)[0]
    shelf = ShelfService(db).view(profile_id=FIRST)[0]
    assert home.place == shelf.place == Place(units[1], "t-dune", "chapter", "2", "Chapter 2", None, page=7, pages=14)
    assert home.next_unit_id == units[1] and home.fraction == shelf.read_fraction == 0.375


# -- chapters that are new to somebody -----------------------------------------------------------------------------

@pytest.fixture
def release(db):
    """Follows the Work's track, and reports chapters as released on the given days."""
    def report(work, units, days, *, who=FIRST, language="en"):
        follow = f"f-{work}-{who}-{language}"
        db.execute("INSERT INTO follows (id, profile_id, work_id, language, preferred_source_id, track_id, created_at)"
                   " VALUES (?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING",
                   (follow, who, work, language, "s", f"t-{work}", NOW))
        for unit, day in zip(units, days, strict=True):
            db.execute("INSERT INTO release_events (id, follow_id, work_id, track_id, unit_key, reading_unit_id, kind,"
                       " detected_at) VALUES (?,?,?,?,?,?,'NEW_RELEASE',?)",
                       (f"e-{follow}-{unit}", follow, work, f"t-{work}", unit, unit, f"2026-02-{day:02}T00:00:00+00:00"))
    return report


def test_works_with_new_chapters_the_newest_first(db, add, release):
    release("dune", add("dune")[1:], [3, 4])
    release("kingdom", add("kingdom")[2:], [9])
    add("quiet")
    assert [(w.work_id, w.count, w.newest_at[:10]) for w in fresh_works(db, profile_id=FIRST)] == [
        ("kingdom", 1, "2026-02-09"), ("dune", 2, "2026-02-04")]


def test_a_new_chapter_stops_being_new_once_it_is_seen_or_opened(db, add, read, release):
    """Nothing but the seen mark used to end it, and no screen ever set that: "new" only grew."""
    units = add("dune")
    release("dune", units[1:], [3, 4])
    follows = FollowService(db, CatalogTrust(db))
    assert follows.status("dune", profile_id=FIRST).unseen_releases == 2
    read(units[1], "partial", fraction=0.1)
    assert [w.count for w in fresh_works(db, profile_id=FIRST)] == [1]
    assert follows.status("dune", profile_id=FIRST).unseen_releases == 1
    follows.mark_releases_seen("dune", profile_id=FIRST)
    assert fresh_works(db, profile_id=FIRST) == [] and follows.status("dune", profile_id=FIRST).unseen_releases == 0


def test_what_somebody_else_opened_is_still_new_to_me(db, add, read, release):
    units = add("dune")
    add_person(db, "amal")
    release("dune", units[1:], [3, 4])
    release("dune", units[1:], [3, 4], who="amal")
    read(units[1], who="amal")
    assert [w.count for w in fresh_works(db, profile_id=FIRST)] == [2]
    assert [w.count for w in fresh_works(db, profile_id="amal")] == [1]


def test_one_chapter_followed_in_two_languages_is_one_work_on_the_row(db, add, release):
    units = add("dune")
    release("dune", units[2:], [3])
    release("dune", units[1:2], [5], language="ar")
    assert [(w.work_id, w.count, w.newest_at[:10]) for w in fresh_works(db, profile_id=FIRST)] == [("dune", 2, "2026-02-05")]


def test_home_shows_new_chapters_and_the_shelf_counts_the_same(db, add, release):
    release("dune", add("dune")[1:], [3, 4])
    ShelfService(db).add("dune", profile_id=FIRST)
    item = HomeService(db, None, None).new_chapters(profile_id=FIRST)[0]
    entry = ShelfService(db).view(profile_id=FIRST)[0]
    assert (item.work_id, item.title, item.content_type, item.count) == ("dune", "Dune", "manga", 2)
    assert (entry.new_chapters, entry.newest_chapter_at) == (item.count, item.newest_at)


def test_home_without_feeds_asks_no_source_and_waits_for_none(db, add, read):
    class Untouchable:
        def sources_with_capability(self, kind):
            raise AssertionError("home asked for a feed nobody wanted")

    read(add("dune")[0])
    sections = asyncio.run(HomeService(db, Untouchable(), None).sections(profile_id=FIRST, feeds=False))
    assert [i.work_id for i in sections.continue_reading] == ["dune"]
    assert sections.trending == [] and sections.latest == []


def test_a_shelf_entry_says_which_of_my_tags_it_has(db, add):
    add_person(db, "amal")
    add("dune")
    ShelfService(db).add("dune", profile_id=FIRST)
    for tag, who in (("mine", FIRST), ("hers", "amal"), ("unused", FIRST)):
        db.execute("INSERT INTO tags (id, profile_id, name, created_at) VALUES (?,?,?,?)", (tag, who, tag, NOW))
    for tag in ("mine", "hers"):
        db.execute("INSERT INTO work_tags (work_id, tag_id, created_at) VALUES ('dune', ?, ?)", (tag, NOW))
    assert ShelfService(db).view(profile_id=FIRST)[0].tag_ids == ["mine"]
