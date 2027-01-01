"""What a request may do is asked again when it writes: it may have waited while somebody else changed the accounts."""
import asyncio

import pytest

from oneshelf.db.connection import open_database, transaction
from oneshelf.db.migrate import migrate
from oneshelf.db.schema import MIGRATIONS
from oneshelf.profiles.current import CurrentProfile
from oneshelf.profiles.service import ProfileError, ProfileService, forget_password

LOOK = {"icon": "cat", "color": "rose"}
# The manager of a moment ago, as the boundary saw them before the request began to wait.
MANAGER = CurrentProfile("first", True)


@pytest.fixture
def house(tmp_path):
    migrate(tmp_path / "a.db", MIGRATIONS, snapshot_dir=tmp_path)
    conn = open_database(tmp_path / "a.db")
    service = ProfileService(conn)
    asyncio.run(service.set_up_first(None, name="Mona", **LOOK, password="mona mona"))
    service.sami = asyncio.run(service.create(name="Sami", **LOOK, password="sami sami")).id
    yield service
    conn.close()


def changes(service):
    """Every way in which a manager changes another account."""
    return (lambda: service.edit(MANAGER, service.sami, {"name": "X"}),
            lambda: service.edit(MANAGER, service.sami, {"is_manager": True}),
            lambda: asyncio.run(service.set_password(MANAGER, service.sami, current_password="mona mona",
                                                     new_password="stolen it")),
            lambda: asyncio.run(service.delete(MANAGER, service.sami, current_password="mona mona")))


def refusals(service):
    codes = []
    for change in changes(service):
        with pytest.raises(ProfileError) as refused:
            change()
        codes.append(refused.value.code)
    assert service.get(service.sami).name == "Sami"
    return set(codes)


def test_a_manager_opened_meanwhile_changes_nobody(house):
    with transaction(house.conn):
        forget_password(house.conn, "first")
    assert refusals(house) == {"MANAGER_PASSWORD_REQUIRED"}


def test_a_manager_demoted_meanwhile_changes_nobody(house):
    house.conn.execute("UPDATE profiles SET is_manager = (id != 'first')")
    assert refusals(house) == {"MANAGER_REQUIRED"}


def test_a_manager_deleted_meanwhile_changes_nobody(house):
    house.conn.execute("DELETE FROM profiles WHERE id = 'first'")
    assert refusals(house) == {"PROFILE_REQUIRED"}


@pytest.mark.parametrize("change", ["set_password", "delete"])
def test_a_manager_opened_while_the_password_was_checked_changes_nobody(house, monkeypatch, change):
    check = house.check_password

    async def then_the_host_command(*arguments):
        checked = await check(*arguments)
        with transaction(house.conn):
            forget_password(house.conn, "first")
        return checked

    monkeypatch.setattr(house, "check_password", then_the_host_command)
    more = {"new_password": "stolen it"} if change == "set_password" else {}
    with pytest.raises(ProfileError) as refused:
        asyncio.run(getattr(house, change)(MANAGER, house.sami, current_password="mona mona", **more))
    assert refused.value.code == "MANAGER_PASSWORD_REQUIRED" and house.get(house.sami).is_protected
