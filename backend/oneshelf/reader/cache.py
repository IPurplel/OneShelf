"""Temporary Reader Cache (Master §26.20, §42).

A cache entry is never a permanent download. Identity is source + Reading Unit identity + resource
identity/validator, never a title or display number. Eviction is LRU within the cap and never evicts
the units the Reader is currently showing, nor the ones before and after them.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import time
from collections.abc import Callable, Iterable
from pathlib import Path

from oneshelf.settings.defaults import DEFAULTS

# What eviction frees beyond the cap, as a share of it: at the cap every new page would otherwise look through
# the whole index, with every page being read waiting behind it.
EVICTION_SLACK = 50


def content_etag(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:32]


class ReaderCache:
    def __init__(self, blob_dir: str | Path, index_path: str | Path, *, ttl_seconds: float | None = None,
                 cap_bytes: int | None = None, clock: Callable[[], float] = time.time) -> None:
        self.blob_dir = Path(blob_dir)
        self.blob_dir.mkdir(parents=True, exist_ok=True)
        Path(index_path).parent.mkdir(parents=True, exist_ok=True)
        self.ttl = ttl_seconds if ttl_seconds is not None else DEFAULTS.reader_cache.ttl.total_seconds()
        self.cap_bytes = cap_bytes if cap_bytes is not None else DEFAULTS.reader_cache.cap_bytes
        self.clock = clock
        self._protected: frozenset[tuple[str, str]] = frozenset()
        self._total: int | None = None       # bytes kept, counted once and then carried along
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(str(index_path), isolation_level=None, check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode = WAL")
        # Rebuildable: a crash may lose the last few entries, never the library, so no fsync per write.
        self._conn.execute("PRAGMA synchronous = NORMAL")
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS reader_cache (key TEXT PRIMARY KEY, source_id TEXT NOT NULL,"
            " unit_key TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, created_at REAL NOT NULL,"
            " last_used_at REAL NOT NULL)")
        if "etag" not in {row[1] for row in self._conn.execute("PRAGMA table_info(reader_cache)")}:
            self._conn.execute("ALTER TABLE reader_cache ADD COLUMN etag TEXT")
        # The page list of a unit read online, so its cached pages stay readable when the source is offline,
        # disabled or uninstalled (§26.21). Rebuildable; never library state.
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS reader_descriptors (source_id TEXT NOT NULL, unit_key TEXT NOT NULL,"
            " descriptors_json TEXT NOT NULL, saved_at REAL NOT NULL, PRIMARY KEY (source_id, unit_key))")

    @staticmethod
    def key(source_id: str, unit_key: str, url: str, validator: str | None) -> str:
        digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
        return f"{source_id}|{unit_key}|{digest}|{validator or ''}"

    def put_descriptors(self, source_id: str, unit_key: str, descriptors: list[dict]) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO reader_descriptors (source_id, unit_key, descriptors_json, saved_at) VALUES (?,?,?,?)"
                " ON CONFLICT(source_id, unit_key) DO UPDATE SET descriptors_json = excluded.descriptors_json,"
                " saved_at = excluded.saved_at", (source_id, unit_key, json.dumps(descriptors), self.clock()))

    def get_descriptors(self, source_id: str, unit_key: str) -> list[dict] | None:
        with self._lock:
            row = self._conn.execute("SELECT descriptors_json, saved_at FROM reader_descriptors"
                                     " WHERE source_id = ? AND unit_key = ?", (source_id, unit_key)).fetchone()
            if row is None:
                return None
            if self.clock() - row[1] > self.ttl:
                self._conn.execute("DELETE FROM reader_descriptors WHERE source_id = ? AND unit_key = ?",
                                   (source_id, unit_key))
                return None
            return json.loads(row[0])

    def descriptors_age(self, source_id: str, unit_key: str) -> float | None:
        with self._lock:
            row = self._conn.execute("SELECT saved_at FROM reader_descriptors WHERE source_id = ? AND unit_key = ?",
                                     (source_id, unit_key)).fetchone()
        return None if row is None else self.clock() - row[0]

    def missing(self, source_id: str, unit_key: str, urls: list[str]) -> set[str]:
        """Which of these are not kept, without opening them or counting as a use."""
        keys = {self.key(source_id, unit_key, url, None): url for url in urls}
        with self._lock:
            kept = {row[0] for row in self._conn.execute(
                "SELECT key FROM reader_cache WHERE key IN (SELECT value FROM json_each(?)) AND created_at >= ?",
                (json.dumps(list(keys)), self.clock() - self.ttl))}
        return {url for key, url in keys.items() if key not in kept}

    def protect(self, units: Iterable[tuple[str, str]]) -> None:
        """Units open in the Reader and their neighbours, as (source, unit key): never evicted (§42)."""
        self._protected = frozenset(units)

    def _bytes_kept(self) -> int:
        if self._total is None:
            self._total = self._conn.execute("SELECT coalesce(sum(size), 0) FROM reader_cache").fetchone()[0]
        return self._total

    def _forget(self, key: str, path: str, size: int) -> None:
        self._total = self._bytes_kept() - size
        Path(path).unlink(missing_ok=True)
        self._conn.execute("DELETE FROM reader_cache WHERE key = ?", (key,))

    def _row(self, key: str, now: float) -> tuple | None:
        """The entry as (path, size, etag), while it is young enough and its file is there."""
        row = self._conn.execute("SELECT path, size, etag, created_at FROM reader_cache WHERE key = ?",
                                 (key,)).fetchone()
        if row is None:
            return None
        if now - row[3] > self.ttl or not Path(row[0]).is_file():
            self._forget(key, row[0], row[1])
            return None
        return row[:3]

    def get(self, source_id: str, unit_key: str, url: str, validator: str | None = None) -> bytes | None:
        entry = self.read(source_id, unit_key, url, validator)
        return None if entry is None else entry[0]

    def read(self, source_id: str, unit_key: str, url: str,
             validator: str | None = None) -> tuple[bytes, str] | None:
        """The kept bytes and what identifies them (the digest of their content)."""
        key, now = self.key(source_id, unit_key, url, validator), self.clock()
        with self._lock:
            row = self._row(key, now)
            if row is None:
                return None
            data = Path(row[0]).read_bytes()
            if len(data) != row[1]:          # cut short, by a power cut for instance: not the page that was kept
                self._forget(key, row[0], row[1])
                return None
            etag = row[2] or content_etag(data)
            self._conn.execute("UPDATE reader_cache SET last_used_at = ?, etag = ? WHERE key = ?", (now, etag, key))
        return data, etag

    def holds(self, source_id: str, unit_key: str, url: str, etags: Iterable[str]) -> str | None:
        """Which of these is the page kept here, without reading it. It counts as a use."""
        key, now = self.key(source_id, unit_key, url, None), self.clock()
        with self._lock:
            row = self._row(key, now)
            if row is None or row[2] is None or row[2] not in etags:
                return None
            self._conn.execute("UPDATE reader_cache SET last_used_at = ? WHERE key = ?", (now, key))
        return row[2]

    def put(self, source_id: str, unit_key: str, url: str, data: bytes, validator: str | None = None) -> str:
        key, now, etag = self.key(source_id, unit_key, url, validator), self.clock(), content_etag(data)
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        path = self.blob_dir / digest[:2] / digest
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        with self._lock:
            before = self._conn.execute("SELECT size FROM reader_cache WHERE key = ?", (key,)).fetchone()
            total = self._bytes_kept() - (before[0] if before is not None else 0) + len(data)
            self._conn.execute(
                "INSERT INTO reader_cache (key, source_id, unit_key, path, size, created_at, last_used_at, etag)"
                " VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET path=excluded.path, size=excluded.size,"
                " created_at=excluded.created_at, last_used_at=excluded.last_used_at, etag=excluded.etag",
                (key, source_id, unit_key, str(path), len(data), now, now, etag))
            self._total = total
        self.evict()
        return etag

    def evict(self) -> int:
        with self._lock:
            excess = self._bytes_kept() - self.cap_bytes
            if excess <= 0:
                return 0
            excess += self.cap_bytes // EVICTION_SLACK
            victims = []
            for key, source_id, unit_key, path, size in self._conn.execute(
                    "SELECT key, source_id, unit_key, path, size FROM reader_cache ORDER BY last_used_at"):
                if excess <= 0:
                    break
                if (source_id, unit_key) in self._protected:
                    continue
                victims.append((key, path, size))
                excess -= size
            for victim in victims:
                self._forget(*victim)
        return len(victims)

    def keys(self) -> list[str]:
        with self._lock:
            return [r[0] for r in self._conn.execute("SELECT key FROM reader_cache ORDER BY last_used_at")]

    def count(self) -> int:
        with self._lock:
            return self._conn.execute("SELECT count(*) FROM reader_cache").fetchone()[0]

    def total_bytes(self) -> int:
        with self._lock:
            return self._bytes_kept()

    def clear(self) -> None:
        with self._lock:
            for (path,) in self._conn.execute("SELECT path FROM reader_cache"):
                Path(path).unlink(missing_ok=True)
            self._conn.execute("DELETE FROM reader_cache")
            self._total = 0

    def close(self) -> None:
        with self._lock:
            self._conn.close()
