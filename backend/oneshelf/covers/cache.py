"""Cover Cache: covers already fetched, kept on disk with the smaller sizes the interface shows.

Every source limits how often it may be asked, and a cover waits in that same queue. Keeping each one means a
source is asked for it once, not once per browser. The files are the whole cache: rebuildable, bounded, and
named only by a hash, so what was searched for never becomes a history (§7, C15). There is no index to keep
in step, and a hit writes nothing to a database.
"""
from __future__ import annotations

import hashlib
import io
import logging
import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps

from oneshelf.settings.defaults import DEFAULTS

logger = logging.getLogger(__name__)

# What the interface asks for: a card, a card on a dense screen, and the wide artwork behind the hero.
WIDTHS = (240, 480, 1080)
WEBP_QUALITY = 80
# "Used recently" needs no more precision than this, so most hits do not touch the disk to say so.
TOUCH_INTERVAL_SECONDS = 24 * 3600


def resized(data: bytes, width: int) -> bytes:
    """The image no wider than `width`, as WebP; the original bytes whenever that would not be smaller."""
    with Image.open(io.BytesIO(data)) as image:
        if getattr(image, "is_animated", False):
            return data
        image.draft("RGB", (width * 2, 1))              # JPEG only: skip decoding detail nobody will see
        profile = image.info.get("icc_profile")
        upright = ImageOps.exif_transpose(image)
        if upright.mode not in ("RGB", "RGBA"):
            transparent = "A" in upright.getbands() or "transparency" in upright.info
            upright = upright.convert("RGBA" if transparent else "RGB")
        if upright.width > width:
            height = max(1, round(upright.height * width / upright.width))
            upright = upright.resize((width, height), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        upright.save(out, "WEBP", quality=WEBP_QUALITY, method=4, icc_profile=profile)
    return out.getvalue() if out.tell() < len(data) else data


@dataclass(frozen=True)
class CachedCover:
    body: bytes
    etag: str
    expired: bool


class CoverCache:
    def __init__(self, directory: str | Path, *, ttl_seconds: float | None = None, cap_bytes: int | None = None,
                 clock: Callable[[], float] = time.time) -> None:
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.ttl = ttl_seconds if ttl_seconds is not None else DEFAULTS.cover_cache.ttl.total_seconds()
        self.cap_bytes = cap_bytes if cap_bytes is not None else DEFAULTS.cover_cache.cap_bytes
        self.clock = clock
        self._lock = threading.Lock()
        self._total: int | None = None                   # measured on the first write, then kept in step

    @staticmethod
    def key(source_id: str, url: str) -> str:
        return hashlib.sha256(f"{source_id}|{url}".encode("utf-8")).hexdigest()

    @staticmethod
    def etag(body: bytes) -> str:
        return f'"{hashlib.sha256(body).hexdigest()[:24]}"'

    def _path(self, key: str, width: int | None) -> Path:
        return self.directory / key[:2] / (f"{key}.{width}" if width else key)

    def has(self, key: str, width: int | None = None) -> bool:
        return self._path(key, width).is_file()

    def get(self, key: str, width: int | None = None) -> CachedCover | None:
        path = self._path(key, width)
        try:
            body, stat = path.read_bytes(), path.stat()
        except OSError:
            return None
        if not body:                                     # a write cut short by a power loss
            path.unlink(missing_ok=True)
            return None
        now = self.clock()
        # mtime is when it was fetched; atime is when it was last used, set here because a mount may not keep it.
        if now - stat.st_atime > TOUCH_INTERVAL_SECONDS:
            try:
                os.utime(path, (now, stat.st_mtime))
            except OSError:
                pass
        return CachedCover(body, self.etag(body), now - stat.st_mtime > self.ttl)

    def put(self, key: str, body: bytes, width: int | None = None) -> None:
        """Best effort: a full or read-only disk costs the caching, never the cover."""
        path = self._path(key, width)
        staged = path.with_name(f"{path.name}.{threading.get_ident()}.part")
        now = self.clock()
        try:
            path.parent.mkdir(exist_ok=True)
            with self._lock:
                previous = path.stat().st_size if path.is_file() else 0
                staged.write_bytes(body)
                os.utime(staged, (now, now))
                os.replace(staged, path)
                if self._total is None:
                    self._total = sum(size for _, size, _ in self._files())
                else:
                    self._total += len(body) - previous
                if self._total > self.cap_bytes:
                    self._evict()
        except OSError as exc:
            staged.unlink(missing_ok=True)
            logger.warning("a cover could not be cached: %s", type(exc).__name__)

    def forget_sizes(self, key: str) -> None:
        """The original changed: its smaller sizes are made again from the new one."""
        for width in WIDTHS:
            self._path(key, width).unlink(missing_ok=True)

    def _files(self) -> list[tuple[float, int, Path]]:
        found = []
        for path in self.directory.glob("*/*"):
            try:
                stat = path.stat()
            except OSError:
                continue
            found.append((stat.st_atime, stat.st_size, path))
        return found

    def _evict(self) -> None:
        """Least recently used first, down to nine tenths of the cap so the next write does not evict again."""
        files = sorted(self._files())
        total = sum(size for _, size, _ in files)
        for _, size, path in files:
            if total <= self.cap_bytes * 0.9:
                break
            path.unlink(missing_ok=True)
            total -= size
        self._total = total

    def total_bytes(self) -> int:
        return sum(size for _, size, _ in self._files())
