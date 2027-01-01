"""What a person has read of one Work is looked up from the Work's chapters, never by going through everything they
have ever read (ADR 0006).

Every personal key starts with the person, and SQLite takes "this person's rows" for a small set. It then starts
there, once per Work of the shelf: on a library of 300 Works the "reading" shelf took 490 ms instead of 8.
"""
import pytest

from oneshelf.discovery.home import HomeService
from oneshelf.library.shelf import ShelfService

from ...fixtures.people import FIRST
from .test_shelf_and_follow import library, shelf  # noqa: F401


def plans(db, question) -> list[str]:
    """How SQLite finds reading states for every statement that `question` runs."""
    said = []
    db.set_trace_callback(said.append)
    question()
    db.set_trace_callback(None)
    return [step[3] for sql in said if sql.lstrip().startswith("SELECT")
            for step in db.execute(f"EXPLAIN QUERY PLAN {sql}") if " rs " in f"{step[3]} "]


@pytest.mark.parametrize("question", [
    lambda db, work: ShelfService(db).view("reading", profile_id=FIRST),
    lambda db, work: ShelfService(db).view("saved", profile_id=FIRST),
    lambda db, work: ShelfService(db).view("all", profile_id=FIRST),
    lambda db, work: ShelfService(db).removal_summary(work, profile_id=FIRST),
    lambda db, work: HomeService(db, None, None)._reading_place(work, FIRST),
], ids=["reading", "saved", "all", "removal", "place on home"])
def test_reading_states_are_found_by_chapter(db, library, question):  # noqa: F811
    work, _ = library()
    ShelfService(db).add(work, profile_id=FIRST)
    steps = plans(db, lambda: question(db, work))
    assert steps and all("profile_id=? AND reading_unit_id=?" in step for step in steps), steps
