"""ASGI boundary: decide once who a request acts for, or answer without doing anything (ADR 0006).

It runs inside the access boundary (`api/middleware.py`): a remote client has shown its passkey before this asks
which account it is. Closed by default: a route answers without an account only if the register
(`profiles/registry.py`) says so, and one the register does not know is refused to everyone but managers.
"""
from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from contextlib import suppress
from urllib.parse import parse_qs

from starlette.requests import cookie_parser

from oneshelf.profiles.current import CurrentProfile
from oneshelf.profiles.registry import RouteRule, rule_for
from oneshelf.profiles.service import ProfileError, ProfileService, manager_required
from oneshelf.profiles.sessions import COOKIE_NAME, ProfileSession, ProfileSessions

PROFILE_HEADER = b"x-oneshelf-profile"
EVENTS_PATH = "/api/events"

# Probes of the container and its scripts. They ask about the machine, not for a person, and must answer even when
# the accounts cannot be read.
PROBES = ("/api/health", "/api/ready")


def sign_in_first() -> ProfileError:
    return ProfileError(401, "PROFILE_REQUIRED", "Sign in to your account first.")


def session_token(scope: dict) -> str | None:
    for name, value in scope.get("headers", ()):
        if name == b"cookie" and COOKIE_NAME.encode() in value:
            return cookie_parser(value.decode("latin-1")).get(COOKIE_NAME)
    return None


def _loaded_for(scope: dict) -> set[str]:
    """The account the page says it was loaded for. It can only stop a request, never let one through."""
    stated = {value.decode("latin-1").strip() for name, value in scope.get("headers", ()) if name == PROFILE_HEADER}
    if scope["path"] == EVENTS_PATH:                # an EventSource cannot send a header
        stated.update(parse_qs(scope.get("query_string", b"").decode("latin-1")).get("profile", ()))
    return stated - {""}


class ProfileBoundaryMiddleware:
    def __init__(self, app, *, accounts: Callable[[dict], tuple[ProfileService, ProfileSessions] | None],
                 recheck_seconds: float = 2.0) -> None:
        self.app = app
        self.accounts = accounts
        self.recheck_seconds = recheck_seconds

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        if scope["type"] == "websocket":            # OneShelf has none, so nothing here decided who may open one
            return await send({"type": "websocket.close", "code": 4401})
        path = scope["path"]
        if path != "/api" and not path.startswith("/api/"):
            return await self.app(scope, receive, send)      # the interface itself: the same files for everyone
        if path in PROBES:
            return await self.app(scope, receive, send)
        try:
            self._admit(scope, rule_for(scope["method"], path))
        except ProfileError as refusal:
            return await _answer(send, refusal)
        if path == EVENTS_PATH:
            return await self._while_signed_in(scope, receive, send)
        return await self.app(scope, receive, send)

    def _decide(self, scope) -> tuple[CurrentProfile | None, ProfileSession | None]:
        accounts = self.accounts(scope)
        if accounts is None:
            return None, None
        service, sessions = accounts
        session = sessions.find(session_token(scope))
        if session is not None:
            return CurrentProfile(session.profile_id, session.is_manager), session
        return service.without_choosing(), None

    def _admit(self, scope, rule: RouteRule | None) -> None:
        profile, session = self._decide(scope)
        if profile is not None and _loaded_for(scope) - {profile.id}:
            raise ProfileError(409, "PROFILE_CHANGED", "This browser is now signed in to another account.")
        access = rule.access if rule is not None else "manager"
        if access != "public" and profile is None:
            raise sign_in_first()
        if access == "manager" and not profile.is_manager:
            raise manager_required()
        if session is not None:
            self.accounts(scope)[1].note_activity(session)
        scope.setdefault("state", {}).update(profile=profile, profile_session=session)

    async def _while_signed_in(self, scope, receive, send) -> None:
        """An event stream is one request that lasts for hours, so who may hear it is asked again and again."""
        profile = scope["state"]["profile"]
        answering = False

        async def forward(message) -> None:
            nonlocal answering
            answering = True
            await send(message)

        stream = asyncio.ensure_future(self.app(scope, receive, forward))
        try:
            while not (await asyncio.wait({stream}, timeout=self.recheck_seconds))[0]:
                current, _session = self._decide(scope)
                if current is None or current.id != profile.id:
                    stream.cancel()
                    with suppress(asyncio.CancelledError):
                        await stream
                    if not answering:
                        return await _answer(send, sign_in_first())
                    # A proper end, so the browser asks again and is told to sign in.
                    return await send({"type": "http.response.body", "body": b"", "more_body": False})
            await stream
        finally:
            stream.cancel()


async def _answer(send, refusal: ProfileError) -> None:
    body = json.dumps({"error": {"code": refusal.code, "message": refusal.message, **refusal.details}}).encode()
    await send({"type": "http.response.start", "status": refusal.status,
                "headers": [(b"content-type", b"application/json"), (b"cache-control", b"no-store")]})
    await send({"type": "http.response.body", "body": body})
