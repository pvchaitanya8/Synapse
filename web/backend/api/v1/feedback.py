from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from slowapi.util import get_remote_address
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.dialects.postgresql import insert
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
)


class FeedbackCreate(BaseModel):
    id: UUID | None = None
    severity: str
    title: str = Field(max_length=200)
    body: str | None = None
    screen: str | None = Field(default=None, max_length=100)
    app_version: str | None = Field(default=None, max_length=50)
    platform: str | None = Field(default=None, max_length=20)

    @field_validator("title")
    @classmethod
    def nonblank_title(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Enter a feedback title.")
        return value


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


@router.post('/')
@limiter.limit('10/minute', key_func=get_remote_address)
async def submit_feedback(request: Request) -> JSONResponse:
    # Keep historical records and authorized reads. Do not parse a legacy body,
    # obtain credentials or write anything until the required notice is qualified.
    return JSONResponse({'detail': 'Remote feedback is unavailable pending privacy qualification.'},
                        status_code=410, headers={'Cache-Control': 'no-store'})


async def persist_qualified_feedback(payload: FeedbackCreate, user_id: UUID, db: AsyncSession) -> FeedbackRead:
    """Storage primitive retained for a future qualified service, not a public route."""
    values = dict(
        user_id=user_id,
        severity=payload.severity,
        title=payload.title,
        body=payload.body,
        screen=payload.screen,
        app_version=payload.app_version,
        platform=payload.platform,
        resolved=False,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    if payload.id is None:
        item = FeedbackItem(**values)
        db.add(item)
    else:
        # Primary-key contention serializes retries without overwriting any row.
        # The authorized read fences other accounts and soft-deleted reports.
        await db.execute(insert(FeedbackItem).values(id=payload.id, **values)
                         .on_conflict_do_nothing(index_elements=["id"]))
        item = (await db.execute(select(FeedbackItem).where(
            FeedbackItem.id == payload.id, FeedbackItem.user_id == user_id,
            FeedbackItem.is_deleted.is_(False),
        ))).scalar_one_or_none()
        fields = ("severity", "title", "body", "screen", "app_version", "platform")
        if item is None or any(getattr(item, field) != getattr(payload, field) for field in fields):
            raise HTTPException(status_code=409, detail="This report identity cannot be reused for different feedback.")
    await db.commit()
    await db.refresh(item)
    return _to_read(item)


@router.get("/", response_model=list[FeedbackRead], dependencies=[Depends(set_rls_context)])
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
