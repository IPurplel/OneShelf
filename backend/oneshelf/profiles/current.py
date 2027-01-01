"""Who a request acts for. The boundary decides it once; handlers only ask, and never guess."""
from __future__ import annotations

from dataclasses import dataclass

from fastapi import Request

from oneshelf.profiles import FIRST_PROFILE_ID


@dataclass(frozen=True)
class CurrentProfile:
    id: str
    is_manager: bool


def require_profile(request: Request) -> CurrentProfile:
    """The account this request acts for. Services take its id as a required `profile_id=` keyword."""
    return request.scope.get("state", {}).get("profile") or CurrentProfile(FIRST_PROFILE_ID, True)
