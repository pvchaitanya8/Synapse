from uuid import UUID

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import FeedbackItem, utc_now
from backend.db.session import get_db
from backend.rate_limiter import limiter
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    prefix="/feedback",
    tags=["feedback"],
    dependencies=[Depends(set_rls_context)],
)


class FeedbackCreate(BaseModel):
    severity: str
    title: str = Field(max_length=200)
    body: str | None = None
    screen: str | None = None
    app_version: str | None = None
    platform: str | None = None


class FeedbackRead(BaseModel):
    id: str
    user_id: str
    severity: str
    title: str
    body: str | None
    screen: str | None
    app_version: str | None
    platform: str | None
    resolved: bool
    created_at: str


def _to_read(item: FeedbackItem) -> FeedbackRead:
    return FeedbackRead(
        id=str(item.id),
        user_id=str(item.user_id),
        severity=item.severity,
        title=item.title,
        body=item.body,
        screen=item.screen,
        app_version=item.app_version,
        platform=item.platform,
        resolved=item.resolved,
        created_at=item.created_at.isoformat(),
    )


@router.post("/", status_code=status.HTTP_201_CREATED, response_model=FeedbackRead)
@limiter.limit("10/minute")
async def submit_feedback(
    request: Request,
    payload: FeedbackCreate,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FeedbackRead:
    item = FeedbackItem(
        user_id=user_id,
        severity=payload.severity,
        title=payload.title[:200],
        body=payload.body,
        screen=payload.screen,
        app_version=payload.app_version,
        platform=payload.platform,
        resolved=False,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(item)
    await db.commit()
    await db.refresh(item)
    return _to_read(item)


@router.get("/", response_model=list[FeedbackRead])
async def list_feedback(
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> list[FeedbackRead]:
    stmt = (
        select(FeedbackItem)
        .where(FeedbackItem.user_id == user_id, FeedbackItem.is_deleted.is_(False))
        .order_by(FeedbackItem.created_at.desc())
    )
    items = (await db.execute(stmt)).scalars().all()
    return [_to_read(item) for item in items]
