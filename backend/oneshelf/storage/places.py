"""Where choosing a folder begins: places a person recognises, and not bin, boot and dev."""
from __future__ import annotations

import os
import sqlite3
from pathlib import Path

from oneshelf.storage.roots import list_roots

MOUNTS = Path("/proc/self/mounts")
# The system's own. A disk somebody put into a computer, or a folder a container was given, is never under one of these.
SYSTEM = {"bin", "boot", "dev", "efi", "etc", "home", "lib", "lib32", "lib64", "nix", "opt", "proc", "root", "run", "sbin",
          "snap", "sys", "tmp", "usr", "var"}


def _mounted(mounts: Path) -> list[Path]:
    try:
        written = [line.split()[1] for line in mounts.read_text(encoding="utf-8", errors="replace").splitlines() if line]
    except (OSError, IndexError):
        return []
    # The kernel writes a space in a name as \040.
    points = [Path(point.replace("\\040", " ")) for point in written]
    return [point for point in points if point.is_absolute() and len(point.parts) > 1
            and (point.parts[1] not in SYSTEM or point.parts[1:3] == ("run", "media"))]


def places(conn: sqlite3.Connection, *, own: list[Path], mounts: Path = MOUNTS, home: Path | None = None) -> list[dict]:
    """`kind` says what each is: a place files are kept already, a disk or folder that is connected, the home folder of
    whoever runs OneShelf, or everything there is. `own` are the folders OneShelf keeps for itself: not for books."""
    home = home or Path.home()
    found: dict[str, dict] = {}

    def is_own(path: Path) -> bool:
        return any(path.is_relative_to(each) for each in own)

    def add(kind: str, path: Path, name: str) -> None:
        if str(path) not in found and os.access(path, os.R_OK | os.X_OK) and path.is_dir():
            found[str(path)] = {"kind": kind, "name": name, "path": str(path)}

    for root in list_roots(conn):
        add("storage", Path(root.path), root.name)
    for point in sorted(_mounted(mounts)):
        if not (point.name.startswith(".") or is_own(point)) and os.access(point, os.W_OK):
            add("disk", point, point.name)
    if home != Path(home.anchor) and not is_own(home):
        add("home", home, home.name)
    add("all", Path("/"), "/")
    return list(found.values())
