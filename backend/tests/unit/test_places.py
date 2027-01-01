"""Choosing a folder begins at places a person recognises, not at bin, boot and dev."""
from pathlib import Path

from oneshelf.storage import places as module
from oneshelf.storage.places import places
from oneshelf.storage.roots import register_root


def test_it_begins_with_what_is_in_use_then_disks_then_home_then_everything(db, tmp_path, monkeypatch):
    monkeypatch.setattr(module, "SYSTEM", module.SYSTEM - {tmp_path.parts[1]})       # the test's own folder is under /tmp
    for name in ("books", "Big disk", "closed", ".hidden", "data/backups", "keys", "sara"):
        (tmp_path / name).mkdir(parents=True)
    (tmp_path / "closed").chmod(0o555)
    (tmp_path / "a file").write_text("")
    register_root(db, "Library", str(tmp_path / "books"))
    points = ["/", "/usr", "/var/log", "/boot", "/gone", *(f"{tmp_path}/{name}" for name in (
        "books", "Big\\040disk", "closed", ".hidden", "data/backups", "keys", "a\\040file"))]
    mounts = tmp_path / "mounts"
    mounts.write_text("".join(f"/dev/sda1 {point} ext4 rw 0 0\n" for point in points))
    found = places(db, own=[tmp_path / "data", tmp_path / "keys"], mounts=mounts, home=tmp_path / "sara")
    assert [(each["kind"], each["name"]) for each in found] == [
        ("storage", "Library"), ("disk", "Big disk"), ("home", "sara"), ("all", "/")]
    assert found[0]["path"] == str(tmp_path / "books")


def test_a_computer_that_says_nothing_about_its_disks_still_has_a_beginning(db, tmp_path):
    assert [each["kind"] for each in places(db, own=[], mounts=tmp_path / "none", home=Path("/"))] == ["all"]
    (tmp_path / "data" / "home").mkdir(parents=True)
    assert [each["kind"] for each in places(db, own=[tmp_path / "data"], mounts=tmp_path / "none",
                                            home=tmp_path / "data" / "home")] == ["all"]
