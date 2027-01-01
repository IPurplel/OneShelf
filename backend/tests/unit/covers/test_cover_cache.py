"""The cover cache: sizes that never make a picture worse, and files that never outgrow their cap."""
import io
import os

from PIL import Image

from oneshelf.covers.cache import CoverCache, resized

DAY = 24 * 3600


def picture(width=1000, height=1500, fmt="JPEG", mode="RGB", **save) -> bytes:
    image = Image.effect_noise((width, height), 40).convert(mode)
    out = io.BytesIO()
    image.save(out, fmt, **save)
    return out.getvalue()


def opened(data: bytes) -> Image.Image:
    return Image.open(io.BytesIO(data))


class Clock:
    def __init__(self, now=2_000_000_000.0):
        self.now = now

    def __call__(self):
        return self.now


# -- sizes -------------------------------------------------------------------------------------------------------

def test_a_large_cover_becomes_a_small_one_of_the_same_shape():
    source = picture()
    small = resized(source, 240)
    assert opened(small).size == (240, 360) and opened(small).format == "WEBP"
    assert len(small) < len(source) / 10


def test_a_cover_is_never_enlarged_nor_made_heavier():
    assert opened(resized(picture(100, 150), 240)).size == (100, 150)
    light = picture(200, 300, "WEBP", quality=5)
    assert resized(light, 240) == light


def test_an_animated_cover_keeps_moving():
    frames = [Image.new("RGB", (600, 900), colour) for colour in ("red", "green")]
    out = io.BytesIO()
    frames[0].save(out, "WEBP", save_all=True, append_images=frames[1:])
    assert resized(out.getvalue(), 240) == out.getvalue()


def test_a_transparent_cover_stays_transparent():
    image = opened(picture(fmt="PNG", mode="RGBA"))
    image.putalpha(Image.linear_gradient("L").resize(image.size))
    out = io.BytesIO()
    image.save(out, "PNG")
    small = opened(resized(out.getvalue(), 240))
    assert small.mode == "RGBA" and small.getchannel("A").getextrema()[0] < 20


def test_a_cover_stored_on_its_side_is_turned_upright():
    exif = Image.Exif()
    exif[0x0112] = 6                                     # "rotate 90 degrees to show"
    assert opened(resized(picture(1500, 1000, exif=exif), 240)).size == (240, 360)


# -- files -------------------------------------------------------------------------------------------------------

def test_what_was_put_comes_back_with_a_steady_tag(tmp_path):
    cache = CoverCache(tmp_path)
    key = cache.key("a.source", "http://cdn.example/a.jpg")
    assert cache.get(key) is None
    cache.put(key, b"original")
    cache.put(key, b"small", 240)
    assert cache.get(key).body == b"original" and cache.get(key, 240).body == b"small"
    assert cache.get(key).etag == CoverCache(tmp_path).get(key).etag != cache.get(key, 240).etag
    cache.forget_sizes(key)
    assert cache.get(key).body == b"original" and cache.get(key, 240) is None


def test_two_sources_never_share_a_cover(tmp_path):
    assert CoverCache.key("a.one", "http://cdn.example/a.jpg") != CoverCache.key("a.two", "http://cdn.example/a.jpg")


def test_the_files_do_not_say_what_was_looked_at(tmp_path):
    cache = CoverCache(tmp_path)
    cache.put(cache.key("a.source", "http://cdn.example/secret-title.jpg"), b"x")
    assert not [p for p in tmp_path.rglob("*") if "secret" in p.name or "source" in p.name]


def test_an_old_cover_is_marked_expired_but_still_there(tmp_path):
    clock = Clock()
    cache = CoverCache(tmp_path, ttl_seconds=DAY, clock=clock)
    cache.put("aa", b"x")
    assert cache.get("aa").expired is False
    clock.now += DAY + 1
    assert cache.get("aa").expired is True and cache.get("aa").body == b"x"


def test_the_cap_removes_what_was_used_longest_ago(tmp_path):
    clock = Clock()
    cache = CoverCache(tmp_path, cap_bytes=1000, clock=clock)
    for name in ("aa", "bb", "cc"):
        cache.put(name, b"x" * 300)
        clock.now += 2 * DAY
    assert cache.get("aa")                               # used again: "bb" is now the oldest
    cache.put("dd", b"x" * 300)
    assert cache.get("bb") is None
    assert all(cache.get(name) for name in ("aa", "cc", "dd"))
    assert cache.total_bytes() <= 1000


def test_a_restart_still_counts_what_is_already_there(tmp_path):
    CoverCache(tmp_path).put("aa", b"x" * 900)
    cache = CoverCache(tmp_path, cap_bytes=1000)
    cache.put("bb", b"x" * 900)
    assert cache.total_bytes() <= 1000


def test_a_file_cut_short_is_a_miss_not_a_cover(tmp_path):
    cache = CoverCache(tmp_path)
    cache.put("aa", b"x")
    (tmp_path / "aa" / "aa").write_bytes(b"")
    assert cache.get("aa") is None and not cache.has("aa")


def test_a_disk_that_refuses_costs_only_the_caching(tmp_path, monkeypatch):
    cache = CoverCache(tmp_path)

    def full(*_):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, "replace", full)
    cache.put("aa", b"x")
    assert cache.get("aa") is None and not list(tmp_path.rglob("*.part"))
