"""Master §26.20, §42: what the Reader Cache keeps, forgets and says about a page."""
import sqlite3

import pytest

from oneshelf.reader.cache import ReaderCache

SOURCE = "source"


@pytest.fixture
def make(tmp_path):
    made = []

    def factory(**kwargs):
        made.append(ReaderCache(tmp_path / "blobs", tmp_path / "cache.db", **kwargs))
        return made[-1]

    yield factory
    for cache in made:
        cache.close()


def test_the_size_it_carries_along_is_the_size_it_keeps(make):
    cache = make(cap_bytes=1000)
    for index in range(5):
        cache.put(SOURCE, "a", f"/{index}", b"x" * 100)
    cache.put(SOURCE, "a", "/0", b"x" * 300)                 # the same page again, larger
    assert cache.total_bytes() == 700
    assert make(cap_bytes=1000).total_bytes() == 700         # a restart counts the same
    cache.clear()
    assert cache.total_bytes() == 0


def test_at_the_cap_the_oldest_go_and_a_little_room_is_left(make):
    now = [0.0]
    cache = make(cap_bytes=1000, clock=lambda: now[0])
    for index in range(11):
        now[0] += 1
        cache.put(SOURCE, "a", f"/{index}", b"x" * 100)
    # 1100 bytes: one page would do, but then the very next page would have to look for another one.
    assert cache.total_bytes() == 900
    assert cache.get(SOURCE, "a", "/0") is None and cache.get(SOURCE, "a", "/1") is None
    assert cache.get(SOURCE, "a", "/2") is not None


def test_protection_names_the_source_as_well_as_the_unit(make):
    cache = make(cap_bytes=1)
    cache.protect([(SOURCE, "same-key")])
    cache.put(SOURCE, "same-key", "/1", b"kept")
    cache.put("another", "same-key", "/1", b"gone")
    assert cache.get(SOURCE, "same-key", "/1") == b"kept" and cache.get("another", "same-key", "/1") is None


def test_a_file_cut_short_is_not_the_page(make, tmp_path):
    cache = make()
    cache.put(SOURCE, "a", "/1", b"a whole page")
    blob = next(p for p in (tmp_path / "blobs").rglob("*") if p.is_file())
    blob.write_bytes(b"a wh")
    assert cache.get(SOURCE, "a", "/1") is None and cache.count() == 0 and cache.total_bytes() == 0


def test_a_page_is_known_by_its_content_whatever_its_link(make):
    cache = make()
    first = cache.put(SOURCE, "a", "/1?signed=1", b"page")
    assert cache.put(SOURCE, "a", "/1?signed=2", b"page") == first
    assert cache.holds(SOURCE, "a", "/1?signed=1", {"other", first}) == first
    assert cache.holds(SOURCE, "a", "/1?signed=1", {"other"}) is None
    assert cache.holds(SOURCE, "a", "/2", {first}) is None


def test_a_cache_from_before_etags_opens_and_learns_them(tmp_path, make):
    cache = make()
    etag = cache.put(SOURCE, "a", "/1", b"page")
    cache.close()
    with sqlite3.connect(tmp_path / "cache.db") as old:
        old.execute("ALTER TABLE reader_cache DROP COLUMN etag")
    old.close()
    again = make()
    assert again.read(SOURCE, "a", "/1") == (b"page", etag)
    assert again.holds(SOURCE, "a", "/1", {etag}) == etag
