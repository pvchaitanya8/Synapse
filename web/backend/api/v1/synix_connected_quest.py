"""Individually review one simulated, source-bound private Quest proposal."""
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from backend.ai.synix_contract import QuestPayload
from backend.api.v1.quest_attachments import LINK_MIME_TYPE, LINK_STORAGE_PREFIX, LINK_UPLOAD_STATUS
from backend.api.v1.quests import stage_quest
from backend.api.v1.synix_connected import (
    ConnectedQuestAnswer, ConnectedQuestion, QuestDecisionReceipt, QuestProposal, admitted_context, fingerprint,
    operation_row, quest_decision_key, question_fingerprint,
)
from backend.api.v1.synix_scope import Actor, Db, owned_web_scope
from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, QuestAttachment
from backend.quest_collections_lifecycle import lock_collection_lifecycle
from backend.schemas.quests import CreateQuestRequest
from backend.security.browser_session import hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context

router = APIRouter(
    prefix="/vaults/{vault_id}/synix/connected-turns/{turn_id}/quest-proposals",
    tags=["synix-connected-quest-review"], route_class=PrivateScopedVaultRoute,
    dependencies=[Depends(set_rls_context)],
)
ProposalNumber = Annotated[int, Path(ge=1, le=2)]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class ReviewedFields(QuestPayload):
    model_config = ConfigDict(strict=False, extra="forbid", allow_inf_nan=False)


class ReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original_question: ConnectedQuestion
    fields: ReviewedFields


class QuestReview(BaseModel):
    turn_id: UUID
    number: int
    fields: ReviewedFields
    source_id: UUID
    source_revision: str
    expires_at: datetime
    digest: Digest


class QuestDecision(ReviewRequest):
    decision_id: UUID
    decision: Literal["approve", "dismiss"]
    review_digest: Digest


async def original_proposal(
    db: Db, actor: UUID, vault_id: UUID, turn_id: UUID, number: int,
    question: ConnectedQuestion,
) -> tuple[ConnectedQuestAnswer, QuestProposal, str]:
    if question.operation_id != turn_id or question.intent != "quest_preview":
        raise HTTPException(409, "Select the original Quest proposal.")
    row = await operation_row(db, actor, vault_id, turn_id)
    if row is None or row.status != "complete" or row.result is None:
        raise HTTPException(404, "The original proposal is unavailable.")
    if row.request_hash != question_fingerprint(question):
        raise HTTPException(409, "The original request no longer matches.")
    answer = ConnectedQuestAnswer.model_validate_json(row.result)
    proposal = next((action for action in answer.proposals if action.number == number), None)
    if proposal is None:
        raise HTTPException(404, "The Quest proposal is unavailable.")
    return answer, proposal, row.authority_hash


async def require_current_proposal(
    db: Db, actor: UUID, vault_id: UUID, question: ConnectedQuestion, expected_authority: str,
) -> None:
    _, _, current_authority = await admitted_context(db, actor, vault_id, question)
    if current_authority != expected_authority:
        raise HTTPException(409, "The proposal source or authorization changed.")


def review_digest(vault_id: UUID, turn_id: UUID, proposal: QuestProposal,
                  fields: ReviewedFields, authority: str) -> str:
    return fingerprint({
        "vault": str(vault_id), "turn": str(turn_id), "number": proposal.number, "authority": authority,
        "fields": fields.model_dump(mode="json"),
    })


def check_expiry(answer: ConnectedQuestAnswer) -> None:
    if datetime.now(timezone.utc) >= answer.expires_at:
        raise HTTPException(409, "This review expired. Request a new proposal.")


@router.post("/{number}/preview", response_model=QuestReview)
async def preview_quest(
    vault_id: UUID, turn_id: UUID, number: ProposalNumber, payload: ReviewRequest, actor: Actor, db: Db,
) -> QuestReview:
    await owned_web_scope(db, vault_id, actor, write=False)
    answer, proposal, authority = await original_proposal(db, actor, vault_id, turn_id, number, payload.original_question)
    await require_current_proposal(db, actor, vault_id, payload.original_question, authority)
    check_expiry(answer)
    settled = (await db.execute(select(BrowserOperationReceipt.operation_id).where(
        BrowserOperationReceipt.user_id == actor,
        BrowserOperationReceipt.operation_id == quest_decision_key(turn_id, number),
    ))).scalar_one_or_none()
    if settled is not None:
        raise HTTPException(409, "This proposal already has a decision. Reopen the original question to see it.")
    return QuestReview(turn_id=turn_id, number=number, fields=payload.fields,
        source_id=proposal.source.id, source_revision=proposal.source.page_revision, expires_at=answer.expires_at,
        digest=review_digest(vault_id, turn_id, proposal, payload.fields, authority))


async def decide(
    vault_id: UUID, turn_id: UUID, number: int, payload: QuestDecision, actor: Actor, db: Db,
    *, recover_only: bool,
) -> QuestDecisionReceipt:
    try:
        await owned_web_scope(db, vault_id, actor, write=not recover_only)
        if not recover_only:
            await lock_collection_lifecycle(db, vault_id)
        key = quest_decision_key(turn_id, number)
        prior = await existing_operation(db, actor, key)
        answer, proposal, authority = await original_proposal(db, actor, vault_id, turn_id, number, payload.original_question)
        exact_digest = review_digest(vault_id, turn_id, proposal, payload.fields, authority)
        if exact_digest != payload.review_digest:
            raise HTTPException(409, "The fields changed. Review the exact Quest again.")
        request_hash = fingerprint({
            "review": exact_digest, "decision_id": str(payload.decision_id), "decision": payload.decision,
        })
        if prior is not None:
            if prior.request_hash != request_hash or prior.response_json is None:
                raise HTTPException(409, "This proposal already has a different decision.")
            return QuestDecisionReceipt.model_validate_json(prior.response_json)
        if recover_only:
            raise HTTPException(404, "No receipt exists for this decision.")
        await require_current_proposal(db, actor, vault_id, payload.original_question, authority)
        check_expiry(answer)
        quest_id = None
        if payload.decision == "approve":
            fields = payload.fields
            quest = await stage_quest(vault_id, CreateQuestRequest(
                title=fields.title, description=fields.description or fields.notes, priority=fields.priority,
                due_date=fields.due_date.isoformat() if fields.due_date else None, category=fields.category,
            ), db)
            # The live source is linked privately. Derived content is excluded from AI.
            quest.exclude_from_ai = True
            quest_id = quest.id
            await db.flush()
            db.add(QuestAttachment(
                quest_id=quest.id, user_id=actor, filename=proposal.source.title, mime_type=LINK_MIME_TYPE,
                size_bytes=0, storage_key=f"{LINK_STORAGE_PREFIX}page/{proposal.source.id}",
                upload_status=LINK_UPLOAD_STATUS, hlc_timestamp=quest.hlc_timestamp,
            ))
        await hold_browser_authority(db)
        receipt = QuestDecisionReceipt(turn_id=turn_id, number=number, decision_id=payload.decision_id,
                                      decision=payload.decision, quest_id=quest_id)
        db.add(BrowserOperationReceipt(
            user_id=actor, operation_id=key, request_hash=request_hash, response_json=receipt.model_dump_json(),
        ))
        await db.commit()
        return receipt
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The exact decision could not be verified. Check its receipt.") from None


@router.post("/{number}/decision", response_model=QuestDecisionReceipt)
async def decide_quest(
    vault_id: UUID, turn_id: UUID, number: ProposalNumber, payload: QuestDecision, actor: Actor, db: Db,
) -> QuestDecisionReceipt:
    return await decide(vault_id, turn_id, number, payload, actor, db, recover_only=False)


@router.post("/{number}/receipt", response_model=QuestDecisionReceipt)
async def recover_quest(
    vault_id: UUID, turn_id: UUID, number: ProposalNumber, payload: QuestDecision, actor: Actor, db: Db,
) -> QuestDecisionReceipt:
    return await decide(vault_id, turn_id, number, payload, actor, db, recover_only=True)
