import logging
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.services.workspace_provisioning import provision_welcome_page

logger = logging.getLogger(__name__)

router = APIRouter(
    tags=["onboarding"],
    dependencies=[Depends(set_rls_context)],
)

class OnboardingStatusResponse(BaseModel):
    completed: bool
    completed_at: str | None = None

class OnboardingCompleteResponse(BaseModel):
    completed: bool
    welcome_page_id: str | None = None

@router.get("/onboarding/status", response_model=OnboardingStatusResponse)
async def get_onboarding_status(
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> OnboardingStatusResponse:
    stmt = text("SELECT completed_at FROM user_onboarding WHERE user_id = :user_id")
    result = await db.execute(stmt, {"user_id": user_id})
    row = result.fetchone()
    if row is not None:
        return OnboardingStatusResponse(
            completed=True,
            completed_at=row[0].isoformat() if row[0] else None
        )
    return OnboardingStatusResponse(completed=False)

@router.post("/onboarding/complete", response_model=OnboardingCompleteResponse)
async def complete_onboarding(
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> OnboardingCompleteResponse:
    stmt = text("""
        INSERT INTO user_onboarding (user_id, completed_at)
        VALUES (:user_id, NOW())
        ON CONFLICT (user_id) DO UPDATE SET completed_at = EXCLUDED.completed_at
    """)
    await db.execute(stmt, {"user_id": user_id})
    await db.commit()

    # Provision Welcome page — errors are logged but never fail onboarding.
    welcome_page_id: str | None = None
    try:
        page = await provision_welcome_page(user_id, db)
        if page is not None:
            welcome_page_id = str(page.id)
    except Exception:
        logger.exception(
            "Failed to provision welcome page for user %s — onboarding continues.",
            user_id,
        )

    return OnboardingCompleteResponse(completed=True, welcome_page_id=welcome_page_id)


class ExitSurveyRequest(BaseModel):
    reason: str
    elaboration: str = ""

class ExitSurveyResponse(BaseModel):
    ok: bool

@router.post("/onboarding/exit-survey", response_model=ExitSurveyResponse)
async def submit_exit_survey(
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    payload: ExitSurveyRequest = ...,
) -> ExitSurveyResponse:
    from backend.db.models import UserExitSurvey
    survey = UserExitSurvey(
        user_id=user_id,
        reason=payload.reason,
        elaboration=payload.elaboration,
    )
    db.add(survey)
    await db.commit()
    return ExitSurveyResponse(ok=True)
