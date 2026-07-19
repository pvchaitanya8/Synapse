"""18.3 — Analytics event ingest endpoint.

Opt-in only — the frontend hard-gates all calls behind isOptedIn=true.
Events are append-only; no updates, no deletes (analytics data is immutable).
PII prohibition: properties must contain only structural metadata, never
user-generated content (titles, names, note text, emails, IDs).
"""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import AnalyticsEvent
from backend.db.session import get_db
from backend.rate_limiter import limiter
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context

ALLOWED_EVENT_TYPES = frozenset({
    "page_created",
    "canvas_node_added",
    "quest_completed",
    "habit_checked_in",
    "synix_query_sent",
    "voice_mode_started",
    "capture_created",
    "export_completed",
    "help_viewed",
    "mcp_server_started",
    "theme_changed",
})

router = APIRouter(
    prefix="/analytics",
    tags=["analytics"],
    dependencies=[Depends(set_rls_context)],
)


class AnalyticsEventCreate(BaseModel):
    event_type: str = Field(max_length=64)
    properties: str | None = Field(default=None, max_length=1024)
    app_version: str | None = Field(default=None, max_length=32)
    platform: str = Field(max_length=20)

    @field_validator("event_type")
    @classmethod
    def validate_event_type(cls, v: str) -> str:
        if v not in ALLOWED_EVENT_TYPES:
            raise ValueError(f"Unknown event type: {v!r}")
        return v


class EventBatch(BaseModel):
    events: list[AnalyticsEventCreate] = Field(max_length=50)


@limiter.limit("30/minute")
@router.post("/events", status_code=204)
async def ingest_events(
    request: Request,
    batch: EventBatch,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> None:
    """Ingest a batch of analytics events for the authenticated user."""
    for event in batch.events:
        if event.properties and len(event.properties) > 1024:
            raise HTTPException(status_code=422, detail="properties exceeds 1 KB")
        db.add(AnalyticsEvent(
            user_id=user_id,
            event_type=event.event_type,
            properties=event.properties,
            app_version=event.app_version,
            platform=event.platform,
        ))
    await db.commit()
