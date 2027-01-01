"""Reading goals API: a yearly book goal and the daily reading streak, in the reader's own days."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field

from oneshelf.api.sources import error, services
from oneshelf.goals.service import MAX_BOOKS_GOAL, GoalsService
from oneshelf.profiles.current import CurrentProfile, require_profile

router = APIRouter(prefix="/api")


class GoalBody(BaseModel):
    books_per_year: int | None = Field(default=None)


async def _goals(request: Request, who: CurrentProfile = Depends(require_profile)) -> GoalsService:
    return GoalsService(services(request).conn, profile_id=who.id)


@router.get("/goals")
async def goals(offset: int = Query(default=0, ge=-840, le=840), goals: GoalsService = Depends(_goals)):
    """`offset` is the page's getTimezoneOffset() in minutes, so "today" is the reader's today."""
    return goals.summary(offset_minutes=offset)


@router.put("/goals")
async def set_goals(body: GoalBody, offset: int = Query(default=0, ge=-840, le=840),
                    goals: GoalsService = Depends(_goals)):
    try:
        goals.set_books_goal(body.books_per_year)
    except ValueError:
        return error(422, "INVALID_GOAL", f"A yearly goal is between 1 and {MAX_BOOKS_GOAL} books.")
    return goals.summary(offset_minutes=offset)
