"""Whether this runs in a container of Docker or Podman. Its paths are then not those of the computer around it."""
from pathlib import Path

MARKS = (Path("/.dockerenv"), Path("/run/.containerenv"))


def in_container() -> bool:
    return any(mark.exists() for mark in MARKS)
