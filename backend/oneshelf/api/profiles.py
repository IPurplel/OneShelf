"""Accounts over HTTP (ADR 0006): choosing one, signing in and out, and looking after them.

The boundary (`profiles/boundary.py`) has already decided who asks. Before an account is chosen only the list,
creating one, the first setup and signing in answer. Passwords arrive in the body only, are never logged, and never
appear in an answer: bodies are read by hand because a validation error of the framework would repeat its input.
"""
from __future__ import annotations

import json
from dataclasses import asdict

from fastapi import APIRouter, Depends, Request, Response
from fastapi.routing import APIRoute

from oneshelf.api.auth import access, is_https
from oneshelf.api.rate_limit import seconds_to_wait
from oneshelf.auth.sessions import cookie_attributes
from oneshelf.notifications.service import IMPORTANT
from oneshelf.profiles.current import CurrentProfile, require_profile
from oneshelf.profiles.service import (LIMIT, Profile, ProfileError, ProfileService, manager_required, not_found,
                                       require_manager, too_many_attempts)
from oneshelf.profiles.sessions import COOKIE_NAME, IssuedSession, ProfileSession, ProfileSessions, browser_label

MAX_BODY_BYTES = 16 * 1024


def answer(content: dict, status: int = 200) -> Response:
    return Response(content=json.dumps(content, ensure_ascii=False).encode("utf-8", "replace"), status_code=status,
                    media_type="application/json", headers={"Cache-Control": "no-store"})


class _ProfileRoute(APIRoute):
    """Every refusal of the service leaves in the same shape."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request) -> Response:
            try:
                return await handler(request)
            except ProfileError as exc:
                response = answer({"error": {"code": exc.code, "message": exc.message, **exc.details}}, exc.status)
                if "retry_after" in exc.details:
                    response.headers["Retry-After"] = str(exc.details["retry_after"])
                return response

        return handle


router = APIRouter(prefix="/api/profiles", route_class=_ProfileRoute)


def accounts(request: Request) -> ProfileService:
    return request.app.state.services.profiles


def sessions(request: Request) -> ProfileSessions:
    return request.app.state.services.profile_sessions


def _current(request: Request) -> CurrentProfile | None:
    return request.scope["state"]["profile"]


def _session(request: Request) -> ProfileSession | None:
    return request.scope["state"]["profile_session"]


async def _body(request: Request) -> dict:
    raw = bytearray()
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > MAX_BODY_BYTES:
            raise ProfileError(422, "INVALID_PROFILE", "This request is too large.")
    if not raw:
        return {}
    try:
        body = json.loads(raw)
    except (ValueError, RecursionError):
        body = None
    if not isinstance(body, dict):
        raise ProfileError(422, "INVALID_PROFILE", "This request could not be read.")
    return body


def _flag(body: dict, name: str) -> bool:
    value = body.get(name)
    if value is not None and not isinstance(value, bool):
        raise ProfileError(422, "INVALID_PROFILE", f"{name} must be true or false.")
    return bool(value)


def _count_attempt(request: Request) -> None:
    wait = seconds_to_wait(request)
    if wait is not None:
        raise too_many_attempts(wait)


def _at_home(request: Request) -> bool:
    return access(request).kind in ("loopback", "lan")


def _may_create(request: Request) -> bool:
    current = _current(request)
    return bool(current and current.is_manager) or (_at_home(request) and accounts(request).open_sign_up())


def _set_cookie(request: Request, response: Response, token: str, max_age: int | None) -> None:
    response.set_cookie(COOKIE_NAME, token, max_age=max_age, **cookie_attributes(secure=is_https(request)))


def _sign_in(request: Request, response: Response, profile_id: str, *, remember: bool) -> Response:
    """Always a new token, and the browser's old session ends: a cookie planted beforehand opens nothing."""
    issued: IssuedSession | None = sessions(request).create(
        profile_id, label=browser_label(request.headers.get("user-agent", "")), remembered=remember,
        replaces=request.cookies.get(COOKIE_NAME))
    if issued is None:
        raise not_found()                     # deleted while its password was being checked
    _set_cookie(request, response, issued.token, issued.max_age)
    return response


def _profile(profile: Profile) -> dict:
    return {"profile": asdict(profile)}


# -- who is here, and signing in ---------------------------------------------------------------------

@router.get("")
async def list_profiles(request: Request):
    service, current, session = accounts(request), _current(request), _session(request)
    setup_required = service.setup_required()
    response = answer({"profiles": [asdict(profile) for profile in service.all()],
                       "current": current.id if current else None,
                       "setup_required": setup_required,
                       "can_create": service.room_left() and _may_create(request),
                       "manager_password_required": not setup_required and service.open_manager(),
                       "limit": LIMIT})
    if session is not None and sessions(request).prolong(session):
        _set_cookie(request, response, request.cookies[COOKIE_NAME], IssuedSession("", True).max_age)
    return response


@router.post("/setup")
async def set_up(request: Request):
    current = _current(request)
    if not (_at_home(request) or (current and current.is_manager)):
        raise manager_required("Set OneShelf up from a device on your own network.")
    body = await _body(request)
    _count_attempt(request)
    profile = await accounts(request).set_up_first(current, name=body.get("name"), icon=body.get("icon"),
                                                   color=body.get("color"), password=body.get("password"))
    return _sign_in(request, answer(_profile(profile)), profile.id, remember=_flag(body, "remember"))


@router.post("")
async def create_profile(request: Request):
    body = await _body(request)
    current, stay, remember = _current(request), _flag(body, "stay"), _flag(body, "remember")
    if current is not None and current.needs_password:
        require_manager(current)
    if not _may_create(request):
        raise ProfileError(403, "SIGN_UP_CLOSED", "A manager has to make new accounts on this OneShelf.")
    if stay and not (current and current.is_manager):
        raise manager_required()
    _count_attempt(request)
    profile = await accounts(request).create(name=body.get("name"), icon=body.get("icon"), color=body.get("color"),
                                             password=body.get("password"))
    response = answer(_profile(profile), 201)
    return response if stay else _sign_in(request, response, profile.id, remember=remember)


@router.post("/{profile_id}/select")
async def select_profile(request: Request, profile_id: str):
    body = await _body(request)
    remember, password = _flag(body, "remember"), body.get("password")
    if password:
        _count_attempt(request)
    profile = await accounts(request).open(profile_id, password)
    return _sign_in(request, answer(_profile(profile)), profile.id, remember=remember)


@router.post("/sign-out", dependencies=[Depends(require_profile)])
async def sign_out(request: Request):
    sessions(request).end(request.cookies.get(COOKIE_NAME))
    response = answer({"signed_out": True})
    response.delete_cookie(COOKIE_NAME, path="/")
    return response


# -- this account's browsers -------------------------------------------------------------------------

@router.get("/sessions")
async def list_sessions(request: Request, actor: CurrentProfile = Depends(require_profile)):
    here = _session(request)
    return answer({"sessions": [
        {"id": s.id, "label": s.label, "created_at": s.created_at, "last_active_at": s.last_active_at,
         "current": here is not None and s.id == here.id}
        for s in sessions(request).of_profile(actor.id)]})


@router.delete("/sessions/{session_id}")
async def end_session(request: Request, session_id: str, actor: CurrentProfile = Depends(require_profile)):
    return answer({"revoked": sessions(request).end_one(session_id, profile_id=actor.id)})


# -- household settings ------------------------------------------------------------------------------

@router.get("/settings", dependencies=[Depends(require_profile)])
async def read_settings(request: Request):
    return answer({"open_sign_up": accounts(request).open_sign_up()})


@router.put("/settings", dependencies=[Depends(require_profile)])
async def change_settings(request: Request):
    body = await _body(request)
    return answer({"open_sign_up": accounts(request).set_open_sign_up(body.get("open_sign_up"))})


# -- one account -------------------------------------------------------------------------------------

@router.patch("/{profile_id}")
async def edit_profile(request: Request, profile_id: str,
                       actor: CurrentProfile = Depends(require_profile)):
    return answer(_profile(accounts(request).edit(actor, profile_id, await _body(request))))


@router.put("/{profile_id}/password")
async def set_password(request: Request, profile_id: str,
                       actor: CurrentProfile = Depends(require_profile)):
    body, session = await _body(request), _session(request)
    _count_attempt(request)
    profile = await accounts(request).set_password(actor, profile_id, current_password=body.get("current_password"),
                                                   new_password=body.get("new_password"))
    response = answer(_profile(profile))
    if actor.id == profile_id:
        return _sign_in(request, response, profile_id, remember=session is not None and session.remembered)
    # A new password the owner of the account did not choose is something they must be able to see.
    manager = accounts(request).get(actor.id)
    request.app.state.services.notifications.notify(
        IMPORTANT, profile_id=profile_id, dedupe_key="account-password", title="A new password was set for you",
        summary=f"{manager.name} set a new password for your account.", data={"by": manager.name})
    return response


@router.delete("/{profile_id}/password")
async def clear_password(request: Request, profile_id: str,
                         actor: CurrentProfile = Depends(require_profile)):
    body = await _body(request)
    _count_attempt(request)
    return answer(_profile(await accounts(request).clear_password(
        actor, profile_id, current_password=body.get("current_password"))))


@router.get("/{profile_id}/deletion-summary")
async def deletion_summary(request: Request, profile_id: str,
                           actor: CurrentProfile = Depends(require_profile)):
    return answer(accounts(request).deletion_summary(actor, profile_id))


@router.delete("/{profile_id}")
async def delete_profile(request: Request, profile_id: str,
                         actor: CurrentProfile = Depends(require_profile)):
    body = await _body(request)
    _count_attempt(request)
    await accounts(request).delete(actor, profile_id, current_password=body.get("current_password"))
    response = answer({"deleted": True})
    if actor.id == profile_id:
        response.delete_cookie(COOKIE_NAME, path="/")
    return response
