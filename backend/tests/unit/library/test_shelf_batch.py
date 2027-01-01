"""The shelf reads every Work at once; each entry must still say exactly what reading that Work alone says."""
from oneshelf.library.shelf import ShelfService

from ...fixtures.people import FIRST

NOW = "2026-01-01T00:00:00Z"


def add_work(db, work, units):
    """`units`: one (read_state, integrity) per unit, either of them None when there is no such row."""
    db.execute("INSERT INTO works (id, display_title, created_at, updated_at) VALUES (?, ?, ?, ?)",
               (work, work, NOW, NOW))
    db.execute("INSERT INTO source_listings (id, source_id, source_listing_key, raw_title, work_id, created_at)"
               " VALUES (?, 'a.source', ?, ?, ?, ?)", (f"l-{work}", work, work, work, NOW))
    db.execute("INSERT INTO source_tracks (id, work_id, source_id, language, kind, listing_id, created_at)"
               " VALUES (?, ?, 'a.source', 'en', 'source', ?, ?)", (f"t-{work}", work, f"l-{work}", NOW))
    db.execute("INSERT INTO shelf_entries (profile_id, work_id, added_at) VALUES ('first', ?, ?)", (work, NOW))
    for n, (read_state, integrity) in enumerate(units):
        unit = f"{work}-{n}"
        db.execute("INSERT INTO reading_units (id, track_id, source_unit_key, raw_title, unit_type, source_order,"
                   " availability, first_seen_at) VALUES (?, ?, ?, ?, 'chapter', ?, 'available', ?)",
                   (unit, f"t-{work}", str(n), unit, n, NOW))
        if read_state:
            db.execute("INSERT INTO reading_state (profile_id, reading_unit_id, read_state, fraction, updated_at)"
                       " VALUES ('first', ?, ?, 0.5, ?)", (unit, read_state, f"2026-01-0{n + 1}T00:00:00Z"))
        if integrity:
            db.execute("INSERT INTO assets (id, reading_unit_id, format, storage_root_id, relative_path, size_bytes,"
                       " sha256, integrity, created_at, updated_at) VALUES (?, ?, 'cbz', 'r', ?, 100, ?, ?, ?, ?)",
                       (f"a-{unit}", unit, f"{unit}.cbz", "0" * 64, integrity, NOW, NOW))


def test_the_whole_shelf_says_what_each_work_says_alone(db, tmp_path):
    db.execute("INSERT INTO storage_roots (id, name, path, created_at, updated_at) VALUES ('r', 'L', ?, ?, ?)",
               (str(tmp_path), NOW, NOW))
    add_work(db, "empty", [])
    add_work(db, "untouched", [(None, None), (None, None)])
    add_work(db, "mixed", [("read", "ok"), ("partial", "corrupt"), ("unread", None), (None, "ok")])
    add_work(db, "unread-again", [("unread", "corrupt")])
    shelf = ShelfService(db)
    entries = {entry.work_id: entry for entry in shelf.view(profile_id=FIRST)}
    assert entries == {work: shelf.get(work, profile_id=FIRST) for work in ("empty", "untouched", "mixed", "unread-again")}
    mixed = entries["mixed"]
    # One of four chapters read and half of another: the same share home shows for this Work.
    assert (mixed.read_fraction, mixed.total_bytes, mixed.last_read_at) == (0.375, 300, "2026-01-02T00:00:00Z")
    assert entries["unread-again"].last_read_at is None
