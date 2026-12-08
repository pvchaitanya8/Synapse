"""Review and commit one Smart Memo proposal at a time."""

import hashlib
import hmac
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from backend.ai.synix_contract import EventPayload, MemoPageFields, QuestPayload
from backend.api.v1.calendar_events import stage_calendar_event
from backend.api.v1.quests import stage_quest
from backend.api.v1.synix_connected import (
    ConnectedMemoAnswer, ConnectedQuestion, admitted_memo_turn, fingerprint, operation_row, question_fingerprint, stable_json,
)
from backend.api.v1.synix_scope import Actor, Db, owned_web_scope
from backend.browser_operations import existing_operation
from backend.config import settings
from backend.db.models import BrowserOperationReceipt
from backend.page_authoring import stage_page
from backend.schemas.calendar import CreateCalendarEventRequest
from backend.schemas.quests import CreateQuestRequest
from backend.security.browser_session import hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context

router = APIRouter(prefix="/vaults/{vault_id}/smart-memo/turns/{turn_id}/items", tags=["smart-memo-review"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
ItemNumber = Annotated[int, Path(ge=1, le=3)]


class PageEdit(MemoPageFields):
    type: Literal["create_page"]


class QuestEdit(QuestPayload):
    model_config = ConfigDict(strict=False, extra="forbid", allow_inf_nan=False)
    type: Literal["create_quest"]


class CalendarEdit(EventPayload):
    model_config = ConfigDict(strict=False, extra="forbid", allow_inf_nan=False)
    type: Literal["create_calendar_event"]


EditedFields = Annotated[PageEdit | QuestEdit | CalendarEdit, Field(discriminator="type")]


class MemoReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original_question: ConnectedQuestion
    fields: EditedFields
    decision: Literal["approve", "dismiss"]


class MemoReview(BaseModel):
    turn_id: UUID
    number: int
    source_id: UUID
    fields: EditedFields
    expires_at: datetime
    decision: Literal["approve", "dismiss"]
    review_digest: str


class MemoDecision(MemoReviewRequest):
    decision_id: UUID
    review_digest: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class MemoDecisionReceipt(BaseModel):
    turn_id: UUID
    number: int
    source_id: UUID
    decision_id: UUID
    decision: Literal["approve", "dismiss"]
    entity_type: Literal["page", "quest", "calendar_event"]
    entity_id: UUID | None = None


async def original_memo(db: Db, actor: UUID, vault_id: UUID, turn_id: UUID, question: ConnectedQuestion):
    if question.intent != "smart_memo" or question.operation_id != turn_id:
        raise HTTPException(409, "Choose the original Smart Memo request.")
    row = await operation_row(db, actor, vault_id, turn_id)
    if row is None or row.status != "complete" or row.result is None:
        raise HTTPException(404, "The original Smart Memo is unavailable.")
    if row.request_hash != question_fingerprint(question):
        raise HTTPException(409, "The original Smart Memo request does not match.")
    return row


async def exact_review(db: Db, actor: UUID, vault_id: UUID, turn_id: UUID, number: int,
                       payload: MemoReviewRequest) -> MemoReview:
    row = await original_memo(db, actor, vault_id, turn_id, payload.original_question)
    _, source, scope = await admitted_memo_turn(db, actor, vault_id, payload.original_question)
    if row.authority_hash != scope:
        raise HTTPException(409, "The original Capture or its authorization changed.")
    answer = ConnectedMemoAnswer.model_validate_json(row.result)
    proposal = next((item for item in answer.memo_proposals if item.number == number), None)
    if proposal is None or proposal.action.type != payload.fields.type:
        raise HTTPException(404, "This item does not belong to the original memo.")
    if datetime.now(timezone.utc) >= answer.expires_at:
        raise HTTPException(409, "This review expired. Request a new preview.")
    fields = payload.fields.model_dump(mode="json")
    for value in fields.values():
        if isinstance(value, str):
            try:
                value.encode("utf-8")
            except UnicodeError:
                raise HTTPException(422, "Check the proposal text.") from None
            if "\x00" in value:
                raise HTTPException(422, "Check the proposal text.")
    signature = hmac.new(settings.jwt_secret_key.encode(), stable_json({
        "domain": "smart-memo-item-v1", "actor": str(actor), "vault": str(vault_id), "turn": str(turn_id),
        "number": number, "scope": scope, "fields": fields, "decision": payload.decision,
    }).encode(), hashlib.sha256).hexdigest()
    return MemoReview(turn_id=turn_id, number=number, source_id=source.id, fields=payload.fields,
                      expires_at=answer.expires_at, decision=payload.decision, review_digest=signature)


@router.post("/{number}/preview", response_model=MemoReview)
async def preview_memo_item(vault_id: UUID, turn_id: UUID, number: ItemNumber, payload: MemoReviewRequest,
                            actor: Actor, db: Db) -> MemoReview:
    await owned_web_scope(db, vault_id, actor, write=False, calendar_context=isinstance(payload.fields, CalendarEdit))
    review = await exact_review(db, actor, vault_id, turn_id, number, payload)
    await hold_browser_authority(db)
    return review


async def stage_output(db: Db, vault_id: UUID, fields: EditedFields) -> UUID:
    if isinstance(fields, PageEdit):
        page = await stage_page(db, vault_id=vault_id, title=fields.title.strip(), body=fields.body)
        return page.id
    if isinstance(fields, QuestEdit):
        quest = await stage_quest(vault_id, CreateQuestRequest(
            title=fields.title.strip(), description=fields.description if fields.description is not None else fields.notes,
            due_date=fields.due_date.isoformat() if fields.due_date is not None else None,
            priority=fields.priority, category=fields.category,
        ), db)
        return quest.id
    event = await stage_calendar_event(vault_id, CreateCalendarEventRequest(
        title=fields.title.strip(), description=fields.description, location=fields.location,
        start_time=fields.start_time.astimezone(timezone.utc).isoformat(),
        end_time=fields.end_time.astimezone(timezone.utc).isoformat(), timezone="UTC",
    ), db)
    # Derived event content cannot enter a different Synix grant implicitly.
    event.exclude_from_ai = True
    return event.id


async def record_memo_item(db: Db, actor: UUID, vault_id: UUID, turn_id: UUID, number: int, payload: MemoDecision,
                           *, recover_only: bool) -> MemoDecisionReceipt:
    try:
        calendar_write = not recover_only and payload.decision == "approve" and isinstance(payload.fields, CalendarEdit)
        await owned_web_scope(db, vault_id, actor, write=not recover_only, calendar_context=calendar_write)
        await original_memo(db, actor, vault_id, turn_id, payload.original_question)
        key = f"smart-memo-item:{turn_id}:{number}"
        prior = await existing_operation(db, actor, key)
        exact = fingerprint(payload.model_dump(mode="json"))
        await hold_browser_authority(db)
        if prior is not None:
            if not prior.response_json or not hmac.compare_digest(prior.request_hash, exact):
                raise HTTPException(409, "This item already has a different recorded decision.")
            return MemoDecisionReceipt.model_validate_json(prior.response_json)
        if recover_only:
            raise HTTPException(404, "No receipt exists for this exact decision.")
        reviewed = await exact_review(db, actor, vault_id, turn_id, number, payload)
        if not hmac.compare_digest(reviewed.review_digest, payload.review_digest):
            raise HTTPException(409, "Review these exact fields before applying the decision.")
        entity = await stage_output(db, vault_id, reviewed.fields) if payload.decision == "approve" else None
        entity_type = {"create_page": "page", "create_quest": "quest", "create_calendar_event": "calendar_event"}[reviewed.fields.type]
        receipt = MemoDecisionReceipt(turn_id=turn_id, number=number, source_id=reviewed.source_id,
            decision_id=payload.decision_id, decision=payload.decision, entity_type=entity_type, entity_id=entity)
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=exact,
                                       response_json=receipt.model_dump_json()))
        await db.commit()
        return receipt
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "This decision could not be verified. Check its original receipt.") from None


@router.post("/{number}/decision", response_model=MemoDecisionReceipt)
async def decide_memo_item(vault_id: UUID, turn_id: UUID, number: ItemNumber, payload: MemoDecision,
                           actor: Actor, db: Db) -> MemoDecisionReceipt:
    return await record_memo_item(db, actor, vault_id, turn_id, number, payload, recover_only=False)


@router.post("/{number}/receipt", response_model=MemoDecisionReceipt)
async def recover_memo_item(vault_id: UUID, turn_id: UUID, number: ItemNumber, payload: MemoDecision,
                            actor: Actor, db: Db) -> MemoDecisionReceipt:
    return await record_memo_item(db, actor, vault_id, turn_id, number, payload, recover_only=True)


@router.post("/receipts", response_model=list[MemoDecisionReceipt])
async def list_memo_receipts(vault_id: UUID, turn_id: UUID, question: ConnectedQuestion,
                            actor: Actor, db: Db) -> list[MemoDecisionReceipt]:
    await owned_web_scope(db, vault_id, actor, write=False)
    await original_memo(db, actor, vault_id, turn_id, question)
    keys = [f"smart-memo-item:{turn_id}:{number}" for number in range(1, 4)]
    rows = (await db.execute(select(BrowserOperationReceipt.response_json).where(
        BrowserOperationReceipt.user_id == actor, BrowserOperationReceipt.operation_id.in_(keys),
    ))).scalars().all()
    await hold_browser_authority(db)
    return sorted((MemoDecisionReceipt.model_validate_json(row) for row in rows if row), key=lambda item: item.number)
