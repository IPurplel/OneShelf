"""A household for tests: the first account owns what a library had before accounts, others are added."""
from oneshelf.domain.clock import utcnow_iso
from oneshelf.profiles import FIRST_PROFILE_ID

FIRST = FIRST_PROFILE_ID


def add_person(conn, profile_id: str, *, manager: bool = False) -> str:
    now = utcnow_iso()
    conn.execute("INSERT INTO profiles (id, name, is_manager, created_at, updated_at) VALUES (?,?,?,?,?)",
                 (profile_id, profile_id.title(), int(manager), now, now))
    return profile_id
