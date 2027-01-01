"""Merging, splitting and repairing change the household's library. What each person made of a work stays theirs.

Until accounts, a merge kept the second work's chapters and dropped its notes, tags, collections, favourite, pin
and Completed with the work itself (finding 5 of the accounts study).
"""
import pytest

from oneshelf.domain.clock import utcnow_iso
from oneshelf.library.reclassify import _merge
from oneshelf.library.shelf import ShelfService
from oneshelf.search.mapping import MappingService

from ...fixtures.people import FIRST, add_person

NOW = utcnow_iso()
A, B = FIRST, "sara"


def q(db, sql, *values):
    return [tuple(row) for row in db.execute(sql, values)]


@pytest.fixture
def two_works(db):
    """Two records of the same book, each with a source edition of its own, in a household of two."""
    add_person(db, B)
    for work in ("keep", "other"):
        db.execute("INSERT INTO works (id, display_title, created_at, updated_at) VALUES (?,?,?,?)",
                   (work, work.title(), NOW, NOW))
        db.execute("INSERT INTO source_listings (id, source_id, source_listing_key, raw_title, work_id,"
                   " mapping_decided_by, created_at, last_seen_at) VALUES (?, 'src', ?, ?, ?, 'user', ?, ?)",
                   (f"L-{work}", work, work, work, NOW, NOW))
        db.execute("INSERT INTO source_tracks (id, work_id, source_id, language, kind, listing_id, created_at)"
                   " VALUES (?,?, 'src', 'en', 'source', ?, ?)", (f"T-{work}", work, f"L-{work}", NOW))
        for number in (1, 2):
            db.execute("INSERT INTO reading_units (id, track_id, source_unit_key, unit_type, source_order,"
                       " first_seen_at) VALUES (?,?,?, 'chapter', ?, ?)",
                       (f"u-{work}-{number}", f"T-{work}", f"k{number}", number, NOW))
    return db


def shelve(db, who, work, *, at=NOW, favorite=0, pinned=0, completed=None):
    db.execute("INSERT INTO shelf_entries (profile_id, work_id, added_at, is_favorite, is_pinned, completed_at)"
               " VALUES (?,?,?,?,?,?)", (who, work, at, favorite, pinned, completed))


def note(db, who, work, rating, text):
    db.execute("INSERT INTO work_notes (profile_id, work_id, rating, note, created_at, updated_at)"
               " VALUES (?,?,?,?,?,?)", (who, work, rating, text, NOW, NOW))


def tag(db, who, name, *works):
    db.execute("INSERT INTO tags (id, profile_id, name, created_at) VALUES (?,?,?,?)", (f"{who}-{name}", who, name, NOW))
    for work in works:
        db.execute("INSERT INTO work_tags (work_id, tag_id, created_at) VALUES (?,?,?)", (work, f"{who}-{name}", NOW))


def collect(db, who, name, *works):
    db.execute("INSERT INTO collections (id, profile_id, name, created_at, updated_at) VALUES (?,?,?,?,?)",
               (f"{who}-{name}", who, name, NOW, NOW))
    for work in works:
        db.execute("INSERT INTO collection_works (collection_id, work_id, added_at) VALUES (?,?,?)",
                   (f"{who}-{name}", work, NOW))


def follow(db, follow_id, who, work, language="en", track=None):
    db.execute("INSERT INTO follows (id, profile_id, work_id, language, preferred_source_id, track_id, created_at)"
               " VALUES (?,?,?,?, 'src', ?, ?)", (follow_id, who, work, language, track or f"T-{work}", NOW))


def release(db, event_id, follow_id, work, unit):
    db.execute("INSERT INTO release_events (id, follow_id, work_id, track_id, unit_key, reading_unit_id, kind,"
               " detected_at) VALUES (?,?,?,?,?,?, 'NEW_RELEASE', ?)",
               (event_id, follow_id, work, f"T-{work}", unit, unit, "2027-01-02T00:00:00+00:00"))


def read(db, who, unit, state, fraction):
    db.execute("INSERT INTO reading_state (profile_id, reading_unit_id, read_state, fraction, updated_at)"
               " VALUES (?,?,?,?,?)", (who, unit, state, fraction, NOW))


def test_a_merge_keeps_the_second_works_notes_tags_collections_and_marks(two_works):
    db = two_works
    shelve(db, A, "other", at="2026-01-01T00:00:00+00:00", favorite=1, pinned=1, completed="2026-02-02T00:00:00+00:00")
    note(db, A, "other", 9, "Read it twice.")
    tag(db, A, "slow", "other")
    collect(db, A, "Summer", "other")
    MappingService(db).merge("keep", "other")
    assert q(db, "SELECT profile_id, work_id, added_at, is_favorite, is_pinned, completed_at FROM shelf_entries") == [
        (A, "keep", "2026-01-01T00:00:00+00:00", 1, 1, "2026-02-02T00:00:00+00:00")]
    assert q(db, "SELECT profile_id, work_id, rating, note FROM work_notes") == [(A, "keep", 9, "Read it twice.")]
    assert q(db, "SELECT work_id, tag_id FROM work_tags") == [("keep", f"{A}-slow")]
    assert q(db, "SELECT collection_id, work_id FROM collection_works") == [(f"{A}-Summer", "keep")]


def test_a_merge_joins_what_one_person_made_of_both(two_works):
    db = two_works
    shelve(db, A, "keep", at="2026-05-05T00:00:00+00:00", pinned=1)
    shelve(db, A, "other", at="2026-01-01T00:00:00+00:00", favorite=1, completed="2026-02-02T00:00:00+00:00")
    note(db, A, "keep", 7, "First thoughts.")
    note(db, A, "other", 9, "Second thoughts.")
    tag(db, A, "slow", "keep", "other")
    collect(db, A, "Summer", "keep", "other")
    MappingService(db).merge("keep", "other")
    assert q(db, "SELECT added_at, is_favorite, is_pinned, completed_at FROM shelf_entries") == [
        ("2026-01-01T00:00:00+00:00", 1, 1, "2026-02-02T00:00:00+00:00")]
    # One rating can stand, so the kept work's does; no written word is dropped.
    assert q(db, "SELECT rating, note FROM work_notes") == [(7, "First thoughts.\n\nSecond thoughts.")]
    assert q(db, "SELECT work_id FROM work_tags") == [("keep",)]
    assert q(db, "SELECT work_id FROM collection_works") == [("keep",)]


def test_a_merge_gives_nobody_what_another_person_made(two_works):
    db = two_works
    shelve(db, A, "keep")
    shelve(db, B, "other", favorite=1)
    note(db, A, "keep", 7, "Mine.")
    note(db, B, "other", 2, "Sara's.")
    follow(db, "fa", A, "keep")
    follow(db, "fb", B, "other")
    release(db, "eb", "fb", "other", "u-other-2")
    MappingService(db).merge("keep", "other")
    assert q(db, "SELECT profile_id, work_id, is_favorite FROM shelf_entries ORDER BY profile_id") == [
        (A, "keep", 0), (B, "keep", 1)]
    assert q(db, "SELECT profile_id, rating, note FROM work_notes ORDER BY profile_id") == [
        (A, 7, "Mine."), (B, 2, "Sara's.")]
    assert q(db, "SELECT profile_id, work_id, track_id FROM follows ORDER BY profile_id") == [
        (A, "keep", "T-keep"), (B, "keep", "T-other")]
    assert q(db, "SELECT follow_id, work_id FROM release_events") == [("fb", "keep")]


def test_new_releases_after_completion_survive_a_merge(two_works):
    """My Shelf counts them by the Work, so the event has to name the one that is left."""
    db = two_works
    shelve(db, A, "other", completed="2026-02-02T00:00:00+00:00")
    follow(db, "fa", A, "other")
    release(db, "e1", "fa", "other", "u-other-2")
    MappingService(db).merge("keep", "other")
    assert ShelfService(db).get("keep", profile_id=A).releases_since_completion == 1


def test_a_work_made_by_an_import_can_be_merged(two_works):
    """`imports` points at the Work it made, which used to end the merge in a foreign-key failure."""
    db = two_works
    db.execute("INSERT INTO imports (id, original_filename, mode, state, work_id, created_at, updated_at)"
               " VALUES ('i1', 'book.epub', 'copy', 'completed', 'other', ?, ?)", (NOW, NOW))
    MappingService(db).merge("keep", "other")
    assert q(db, "SELECT work_id FROM imports") == [("keep",)]


def test_a_split_takes_along_the_follows_of_the_edition_that_left(two_works):
    db = two_works
    MappingService(db).merge("keep", "other")
    for who in (A, B):
        shelve(db, who, "keep")
    follow(db, "fa", A, "keep", track="T-other")
    follow(db, "fb", B, "keep", track="T-keep")
    release(db, "ea", "fa", "keep", "u-other-2")
    new = MappingService(db).split("L-other")
    assert q(db, "SELECT profile_id, work_id FROM follows ORDER BY profile_id") == [(A, new), (B, "keep")]
    assert q(db, "SELECT work_id FROM release_events") == [(new,)]


def test_a_split_keeps_the_part_someone_was_reading_on_their_shelf(two_works):
    """One person's correction must not take the book another is in the middle of off their shelf."""
    db = two_works
    MappingService(db).merge("keep", "other")
    for who in (A, B):
        shelve(db, who, "keep")
    read(db, B, "u-other-1", "partial", 0.4)
    read(db, A, "u-keep-1", "partial", 0.4)
    new = MappingService(db).split("L-other")
    assert q(db, "SELECT profile_id FROM shelf_entries WHERE work_id = ?", new) == [(B,)]
    assert q(db, "SELECT profile_id FROM shelf_entries WHERE work_id = 'keep' ORDER BY profile_id") == [(A,), (B,)]


def test_joining_twin_tracks_keeps_each_persons_own_progress_and_follow(two_works):
    """The classification repair: the same chapters under two tracks of one work, both people on both."""
    db = two_works
    db.execute("INSERT INTO source_tracks (id, work_id, source_id, language, kind, listing_id, created_at)"
               " VALUES ('T-twin', 'keep', 'src', 'und', 'source', 'L-keep', ?)", (NOW,))
    for number in (1, 2):
        db.execute("INSERT INTO reading_units (id, track_id, source_unit_key, unit_type, source_order, first_seen_at)"
                   " VALUES (?, 'T-twin', ?, 'chapter', ?, ?)", (f"u-twin-{number}", f"k{number}", number, NOW))
    read(db, A, "u-twin-1", "partial", 0.9)
    read(db, A, "u-keep-1", "partial", 0.1)
    read(db, B, "u-twin-1", "partial", 0.2)
    read(db, B, "u-keep-1", "partial", 0.5)
    read(db, B, "u-twin-2", "read", 1.0)
    for who in (A, B):
        db.execute("INSERT INTO reading_bookmarks (id, profile_id, reading_unit_id, locator_json, locator_key,"
                   " created_at) VALUES (?,?, 'u-twin-1', '{}', '{}', ?)", (f"b-{who}", who, NOW))
    follow(db, "fa", A, "keep", language="und", track="T-twin")
    follow(db, "fb-twin", B, "keep", language="und", track="T-twin")
    follow(db, "fb", B, "keep")
    _merge(db, "T-twin", "T-keep", "en")
    assert q(db, "SELECT profile_id, reading_unit_id, fraction FROM reading_state ORDER BY 1, 2") == [
        (A, "u-keep-1", 0.9), (B, "u-keep-1", 0.5), (B, "u-keep-2", 1.0)]
    assert q(db, "SELECT profile_id, reading_unit_id FROM reading_bookmarks ORDER BY 1") == [
        (A, "u-keep-1"), (B, "u-keep-1")]
    assert q(db, "SELECT id, profile_id, language, track_id FROM follows ORDER BY id") == [
        ("fa", A, "en", "T-keep"), ("fb", B, "en", "T-keep")]
