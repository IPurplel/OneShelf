"""`python -m oneshelf` starts the server; `python -m oneshelf profile …` is the way in when nobody can sign in.

The command works on the database directly, so it needs access to this machine rather than a password. It may run
while OneShelf does: the next request already sees the change.
"""
from __future__ import annotations

import argparse
import os
import sys
from collections.abc import Sequence

from oneshelf.api.app import AppConfig, main
from oneshelf.db.connection import open_database, transaction
from oneshelf.db.migrate import current_version
from oneshelf.db.schema import MIGRATIONS
from oneshelf.domain.clock import utcnow_iso
from oneshelf.profiles.service import ProfileService, forget_password


def _arguments(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="python -m oneshelf", description="Run OneShelf, or look after its accounts.")
    commands = parser.add_subparsers(dest="command")
    profile = commands.add_parser("profile", help="accounts: list them, or help someone who is locked out")
    actions = profile.add_subparsers(dest="action", required=True)
    actions.add_parser("list", help="every account, its id, and whether it is a manager or has a password")
    clear = actions.add_parser("clear-password", help="remove a forgotten password and sign that account out everywhere")
    clear.add_argument("id")
    manager = actions.add_parser("make-manager", help="let an account manage this OneShelf")
    manager.add_argument("id")
    return parser.parse_args(argv)


def _profile_command(action: str, profile_id: str | None) -> int:
    path = AppConfig.from_env(os.environ).db_path
    if not path.is_file():
        print(f"No OneShelf library at {path}. Set ONESHELF_DATA_DIR to its data folder.", file=sys.stderr)
        return 1
    if current_version(path) != len(MIGRATIONS):
        print("This library belongs to another version of OneShelf. Start OneShelf once, then try again.",
              file=sys.stderr)
        return 1
    with open_database(path) as conn:
        service = ProfileService(conn)
        if action == "list":
            for profile in service.all():
                notes = [note for note, holds in (("manager", profile.is_manager), ("password", profile.is_protected))
                         if holds]
                print("\t".join((profile.id, profile.name or "(no name yet)", ", ".join(notes))))
            return 0
        profile = service.find(profile_id)
        if profile is None:
            print(f"No account has the id {profile_id}. See: python -m oneshelf profile list", file=sys.stderr)
            return 1
        name = profile.name or profile.id
        if action == "clear-password":
            with transaction(conn):
                forget_password(conn, profile.id)
                conn.execute("DELETE FROM profile_sessions WHERE profile_id = ?", (profile.id,))
            print(f"{name} has no password now, so anyone at home can open it. Set a new one in OneShelf right away.")
        else:
            with transaction(conn):
                conn.execute("UPDATE profiles SET is_manager = 1, updated_at = ? WHERE id = ?",
                             (utcnow_iso(), profile.id))
            if service.rights(profile.id).needs_password:
                print(f"{name} is a manager once the account has a password. Set one in OneShelf right away.")
            else:
                print(f"{name} is a manager now.")
    return 0


def run(argv: Sequence[str]) -> int:
    arguments = _arguments(argv)
    if arguments.command == "profile":
        return _profile_command(arguments.action, getattr(arguments, "id", None))
    main()
    return 0


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
