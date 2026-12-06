"""Durable, immutable AI drafts and transaction-scoped domain approval."""
import json
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import String, cast
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import (
    Block, CalendarEvent, CaptureItem, KnowledgeGraphEdge, Page, Quest,
    BrowserOperationReceipt, SynixReviewActionRow, Vault,
)
from backend.ai.calendar_privacy import calendar_ai_eligible
from backend.calendar_lineage import lock_calendar_event
from backend.ai.calendar_schedule import CalendarContextWindow, read_calendar_context


class SynixReviewActionResponse(BaseModel):
    id: str
    type: str
    label: str
    rationale: str
    confidence: float
    payload: dict[str, object]
    status: str
    created_at: str
    vault_id: str = ""
    revision: str = ""
    created_entity_id: str | None = None
    blocked_reason: str | None = None


class SynixReviewDecisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["accepted", "dismissed"]
    expected_revision: str = Field(min_length=1, max_length=128)


async def entity_eligible(db: AsyncSession, kind: str, entity_id: UUID, vault_id: UUID, *, lock: bool = False) -> bool:
    if kind == "calendar_event" and lock:
        try:
            locked = await lock_calendar_event(db, entity_id, vault_id=vault_id)
        except HTTPException as error:
            if error.status_code == 409:
                return False
            raise
        if locked is None or locked.vault_id != vault_id:
            return False
    if kind == "block":
        stmt = select(Block).join(Page, Page.id == Block.page_id).where(
            Block.id == entity_id, Block.is_deleted.is_(False), Page.vault_id == vault_id,
            Page.is_deleted.is_(False), Page.exclude_from_ai.is_(False),
        )
    else:
        model = {"page": Page, "quest": Quest, "q_card": CaptureItem,
                 "calendar_event": CalendarEvent, "knowledge_graph_edge": KnowledgeGraphEdge}.get(kind)
        if model is None:
            return False
        stmt = select(model).where(model.id == entity_id, model.vault_id == vault_id, model.is_deleted.is_(False))
        if hasattr(model, "exclude_from_ai"):
            stmt = stmt.where(model.exclude_from_ai.is_(False))
        if kind == "calendar_event":
            stmt = stmt.where(calendar_ai_eligible(vault_id=vault_id))
    if lock:
        stmt = stmt.with_for_update()
    row = (await db.execute(stmt.execution_options(populate_existing=True))).scalar_one_or_none()
    if row is None:
        return False
    if isinstance(row, KnowledgeGraphEdge):
        for endpoint_kind, endpoint_id in sorted(((row.source_entity_type, row.source_entity_id),
                                                  (row.target_entity_type, row.target_entity_id)), key=lambda value: str(value[1])):
            if not await entity_eligible(db, endpoint_kind, endpoint_id, vault_id, lock=lock):
                return False
    return True


async def review_available(db: AsyncSession, row: SynixReviewActionRow, *, lock: bool = False) -> bool:
    vault = (await db.execute(select(Vault).where(Vault.id == row.vault_id, Vault.is_deleted.is_(False),
                                                 Vault.vault_type == "cloud"))).scalar_one_or_none()
    if vault is None:
        return False
    try:
        refs = json.loads(row.context_json)
        if not isinstance(refs, list):
            return False
        for ref in sorted(refs, key=lambda value: str(value.get("entity_id", ""))):
            if ref["kind"] == "calendar_window":
                if set(ref) != {"kind", "window", "snapshot_revision"}:
                    return False
                window = CalendarContextWindow.model_validate(ref["window"])
                ignored = await reviewed_calendar_creations(db, row.message_id, row.user_id, row.vault_id)
                current = await read_calendar_context(db, row.vault_id, window, omit_event_ids=ignored)
                if current.snapshot_revision != ref["snapshot_revision"]:
                    return False
                continue
            if not await entity_eligible(db, ref["kind"], UUID(ref["entity_id"]), row.vault_id, lock=lock):
                return False
    except (ValueError, TypeError, KeyError, AttributeError, HTTPException):
        return False
    return True


async def reviewed_calendar_creations(db: AsyncSession, message_id: UUID, user_id: UUID, vault_id: UUID) -> set[UUID]:
    """Ignore only this turn's acknowledged creations whose exact revision survives.

    Independent cards and uncertain decision retries must not invalidate themselves.
    A later edit cannot borrow the creation receipt to disappear from the comparison.
    """
    rows = (await db.execute(select(SynixReviewActionRow.id, CalendarEvent.id, CalendarEvent.hlc_timestamp,
        BrowserOperationReceipt.response_json).join(CalendarEvent,
            CalendarEvent.id == SynixReviewActionRow.created_entity_id).join(BrowserOperationReceipt,
            BrowserOperationReceipt.operation_id == "synix-review:" + cast(SynixReviewActionRow.id, String)).where(
                SynixReviewActionRow.message_id == message_id, SynixReviewActionRow.user_id == user_id,
                SynixReviewActionRow.vault_id == vault_id, SynixReviewActionRow.status == "accepted",
                SynixReviewActionRow.action_type == "create_calendar_event", SynixReviewActionRow.is_deleted.is_(False),
                CalendarEvent.vault_id == vault_id, CalendarEvent.is_deleted.is_(False),
                BrowserOperationReceipt.user_id == user_id))).all()
    ignored = set()
    for _, entity_id, revision, receipt in rows:
        try:
            saved = json.loads(receipt).get("schedule_creation", {})
            if saved == {"entity_id": str(entity_id), "revision": revision}:
                ignored.add(entity_id)
        except (ValueError, TypeError, AttributeError):
            continue
    return ignored


def review_response(row: SynixReviewActionRow, *, available: bool = True) -> SynixReviewActionResponse:
    return SynixReviewActionResponse(
        id=str(row.id), type=row.action_type, label=row.label if available else "Proposal unavailable",
        rationale=row.rationale if available else "Its vault or source is no longer available to AI.",
        confidence=row.confidence if available else 0, payload=json.loads(row.payload_json) if available else {},
        status=row.status, created_at=row.created_at.isoformat(), vault_id=str(row.vault_id),
        revision=row.hlc_timestamp, created_entity_id=str(row.created_entity_id) if row.created_entity_id and available else None,
        blocked_reason=None if available else "Its vault or source is no longer available to AI.",
    )


async def stage_review_entity(db: AsyncSession, row: SynixReviewActionRow) -> UUID:
    """Only the stored proposal is accepted; the decision request cannot supply fields."""
    from backend.api.v1.quests import stage_quest, _parse_datetime
    from backend.api.v1.calendar_events import stage_calendar_event
    from backend.api.v1.time_blocks import stage_time_block
    from backend.api.v1.capture import stage_capture
    from backend.api.v1.knowledge_graph import stage_graph_edge
    from backend.schemas.quests import CreateQuestRequest
    from backend.schemas.calendar import CreateCalendarEventRequest, CreateTimeBlockRequest
    from backend.schemas.capture import CreateCaptureRequest
    from backend.schemas.knowledge_graph import CreateGraphEdgeRequest

    try:
        data = json.loads(row.payload_json)
        if row.action_type == "create_quest":
            payload = CreateQuestRequest.model_validate({**data, "description": data.get("notes")})
            for date_field in ("start_date", "due_date"):
                value = getattr(payload, date_field)
                if value is not None:
                    _parse_datetime(value, date_field)
            entity = await stage_quest(row.vault_id, payload, db)
        elif row.action_type == "create_calendar_event":
            payload = CreateCalendarEventRequest.model_validate(data)
            if not payload.title.strip():
                raise HTTPException(422, "Proposal title cannot be blank.")
            entity = await stage_calendar_event(row.vault_id, payload, db)
        elif row.action_type == "create_time_block":
            payload = CreateTimeBlockRequest.model_validate(data)
            if not payload.title.strip():
                raise HTTPException(422, "Proposal title cannot be blank.")
            entity = await stage_time_block(row.vault_id, payload, db)
        elif row.action_type == "create_capture":
            entity = await stage_capture(CreateCaptureRequest.model_validate({**data, "vault_id": str(row.vault_id)}), row.user_id, db)
        elif row.action_type == "create_knowledge_graph_link":
            payload = CreateGraphEdgeRequest.model_validate(data)
            for kind, value in sorted(((payload.source_entity_type, payload.source_entity_id),
                                        (payload.target_entity_type, payload.target_entity_id)), key=lambda item: item[1]):
                if not await entity_eligible(db, kind, UUID(value), row.vault_id, lock=True):
                    raise HTTPException(409, "A proposed link target is no longer available to AI.")
            entity = await stage_graph_edge(row.vault_id, payload, db)
        else:
            raise HTTPException(422, "Unsupported reviewed action.")
    except (ValidationError, ValueError, TypeError) as exc:
        raise HTTPException(422, "The stored proposal is invalid. Dismiss it and request a corrected proposal.") from exc
    return entity.id
