"""Who a request acts for. The boundary decides it once; handlers only ask, and never guess."""
from __future__ import annotations

from dataclasses import dataclass

from fastapi import Request


@dataclass(frozen=True)
class CurrentProfile:
    id: str
    is_manager: bool


def require_profile(request: Request) -> CurrentProfile:
    """The account this request acts for. Services take its id as a required `profile_id=` keyword."""
    profile = request.scope.get("state", {}).get("profile")
    if profile is None:
        # The boundary refuses such a request before any handler runs. Falling back to somebody here would
        # quietly show one person's library to another.
        raise RuntimeError("no account was decided for this request")
    return profile
