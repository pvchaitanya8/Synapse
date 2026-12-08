"""Review one private time-block suggestion from bounded Calendar context."""
import hashlib
import hmac
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import SQLAlchemyError

from backend.ai.synix_contract import SchedulePayload
from backend.api.v1.synix_connected import (
    ConnectedQuestion, ConnectedScheduleAnswer, admitted_schedule_turn, fingerprint,
    operation_row, question_fingerprint, stable_json,
)
from backend.api.v1.synix_scope import Actor, Db, owned_web_scope
from backend.api.v1.time_blocks import stage_time_block
from backend.browser_operations import existing_operation
from backend.config import settings
from backend.db.models import BrowserOperationReceipt
from backend.schemas.calendar import CreateTimeBlockRequest
from backend.security.browser_session import hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context

router = APIRouter(
    prefix="/vaults/{vault_id}/synix/connected-turns/{turn_id}/schedule-proposals",
    tags=["synix-connected-schedule-review"], route_class=PrivateScopedVaultRoute,
    dependencies=[Depends(set_rls_context)],
)
Number = Annotated[int, Path(ge=1, le=2)]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class ReviewedSchedule(SchedulePayload):
    model_config = ConfigDict(strict=False, extra="forbid", allow_inf_nan=False)


class ScheduleReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original_question: ConnectedQuestion
    fields: ReviewedSchedule


class ScheduleReview(BaseModel):
    turn_id: UUID
    number: int
    fields: ReviewedSchedule
    calendar_revision: str
    eligible_coverage: Literal["complete_for_eligible_calendar", "limited"]
    expires_at: datetime
    digest: Digest


class ScheduleDecision(ScheduleReviewRequest):
    decision_id: UUID
    decision: Literal["approve", "dismiss"]
    review_digest: Digest


class ScheduleReceipt(BaseModel):
    turn_id: UUID
    number: int
    decision_id: UUID
    decision: Literal["approve", "dismiss"]
    time_block_id: UUID | None = None


async def original_schedule(db: Db, actor: UUID, vault: UUID, turn: UUID, question: ConnectedQuestion):
    if question.operation_id != turn or question.intent != "schedule_preview":
        raise HTTPException(409, "Select the original scheduling proposal.")
    row = await operation_row(db, actor, vault, turn)
    if row is None or row.status != "complete" or row.result is None:
        raise HTTPException(404, "The original scheduling proposal is unavailable.")
    if row.request_hash != question_fingerprint(question):
        raise HTTPException(409, "The original scheduling request no longer matches.")
    return row


async def exact_schedule(vault: UUID, actor: UUID, turn: UUID, number: int,
                         payload: ScheduleReviewRequest, db: Db) -> ScheduleReview:
    row = await original_schedule(db, actor, vault, turn, payload.original_question)
    _, calendar, authority = await admitted_schedule_turn(db, actor, vault, payload.original_question)
    if row.authority_hash != authority:
        raise HTTPException(409, "The Calendar context or authorization changed. Request a new proposal.")
    answer = ConnectedScheduleAnswer.model_validate_json(row.result)
    if not any(proposal.number == number for proposal in answer.schedule_proposals):
        raise HTTPException(404, "The scheduling proposal is unavailable.")
    if datetime.now(timezone.utc) >= answer.expires_at:
        raise HTTPException(409, "The scheduling proposal expired. Request a new proposal.")
    fields = payload.fields
    if not calendar.window.start_time <= fields.start_time < fields.end_time <= calendar.window.end_time:
        raise HTTPException(422, "Keep the time block inside the reviewed Calendar window.")
    protected = stable_json({
        "domain": "synix-time-block-v1", "actor": str(actor), "vault": str(vault), "turn": str(turn),
        "number": number, "authority": authority, "fields": fields.model_dump(mode="json"),
    })
    signature = hmac.new(settings.jwt_secret_key.encode(), protected.encode(), hashlib.sha256).hexdigest()
    return ScheduleReview(turn_id=turn, number=number, fields=fields,
        calendar_revision=calendar.snapshot_revision, eligible_coverage=answer.eligible_coverage,
        expires_at=answer.expires_at, digest=signature)


@router.post("/{number}/preview", response_model=ScheduleReview)
async def preview_schedule(vault_id: UUID, turn_id: UUID, number: Number, payload: ScheduleReviewRequest,
                           actor: Actor, db: Db) -> ScheduleReview:
    await owned_web_scope(db, vault_id, actor, write=False, calendar_context=True)
    return await exact_schedule(vault_id, actor, turn_id, number, payload, db)


async def record_schedule(vault: UUID, turn: UUID, number: int, payload: ScheduleDecision,
                          actor: Actor, db: Db, *, recover_only: bool) -> ScheduleReceipt:
    try:
        await owned_web_scope(db, vault, actor, write=not recover_only, calendar_context=not recover_only)
        await original_schedule(db, actor, vault, turn, payload.original_question)
        key = f"synix-connected-time-block:{turn}:{number}"
        prior = await existing_operation(db, actor, key)
        digest = fingerprint(payload.model_dump(mode="json"))
        await hold_browser_authority(db)
        if prior is not None:
            if prior.response_json is None or not hmac.compare_digest(prior.request_hash, digest):
                raise HTTPException(409, "This proposal already has a different recorded decision.")
            return ScheduleReceipt.model_validate_json(prior.response_json)
        if recover_only:
            raise HTTPException(404, "No receipt exists for this decision.")
        review = await exact_schedule(vault, actor, turn, number, payload, db)
        if not hmac.compare_digest(review.digest, payload.review_digest):
            raise HTTPException(409, "Review these exact time-block details before saving.")
        block_id = None
        if payload.decision == "approve":
            fields = review.fields
            block = await stage_time_block(vault, CreateTimeBlockRequest(title=fields.title,
                start_time=fields.start_time.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
                end_time=fields.end_time.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")), db)
            block_id = block.id
        receipt = ScheduleReceipt(turn_id=turn, number=number, decision_id=payload.decision_id,
                                  decision=payload.decision, time_block_id=block_id)
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=digest,
                                       response_json=receipt.model_dump_json()))
        await db.commit()
        return receipt
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The scheduling decision could not be verified. Check its original receipt.") from None


@router.post("/{number}/decision", response_model=ScheduleReceipt)
async def decide_schedule(vault_id: UUID, turn_id: UUID, number: Number, payload: ScheduleDecision,
                          actor: Actor, db: Db) -> ScheduleReceipt:
    return await record_schedule(vault_id, turn_id, number, payload, actor, db, recover_only=False)


@router.post("/{number}/receipt", response_model=ScheduleReceipt)
async def recover_schedule(vault_id: UUID, turn_id: UUID, number: Number, payload: ScheduleDecision,
                           actor: Actor, db: Db) -> ScheduleReceipt:
    return await record_schedule(vault_id, turn_id, number, payload, actor, db, recover_only=True)
