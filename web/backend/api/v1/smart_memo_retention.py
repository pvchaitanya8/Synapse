"""Retain or reversibly archive the original Capture separately from its proposals."""

import hmac
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from backend.api.v1.capture import sync_capture_archive_reminder
from backend.api.v1.synix_connected import ConnectedMemoAnswer, ConnectedQuestion, admitted_memo_turn, fingerprint
from backend.api.v1.synix_scope import Actor, Db, owned_web_scope
from backend.api.v1.synix_smart_memo_review import MemoDecisionReceipt, original_memo
from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, CaptureItem, SmartMemoOrigin, utc_now
from backend.security.browser_session import hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.sync_utils import stamp_sync_record

router = APIRouter(prefix="/vaults/{vault_id}/smart-memo", tags=["smart-memo-retention"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])


class RetentionChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    original_question: ConnectedQuestion
    choice: Literal["keep", "archive"]


class RestoreSource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    expected_revision: Annotated[str, Field(min_length=1, max_length=128)]


class SourceDisposition(BaseModel):
    operation_id: UUID
    capture_id: UUID
    revision: str
    archived: bool


class ArchivedSource(BaseModel):
    capture_id: UUID
    title: str
    revision: str
    archived_at: datetime


def owned_archives(vault_id: UUID, actor: UUID):
    return select(CaptureItem).join(SmartMemoOrigin, SmartMemoOrigin.capture_id == CaptureItem.id).where(
        CaptureItem.user_id == actor, CaptureItem.vault_id == vault_id, CaptureItem.is_deleted.is_(False),
        CaptureItem.archived_at.is_not(None), SmartMemoOrigin.user_id == actor, SmartMemoOrigin.vault_id == vault_id,
    )


@router.get("/sources/archived", response_model=list[ArchivedSource])
async def read_archived_sources(vault_id: UUID, actor: Actor, db: Db) -> list[ArchivedSource]:
    await owned_web_scope(db, vault_id, actor, write=False)
    saved = (await db.execute(owned_archives(vault_id, actor)
        .order_by(CaptureItem.archived_at.desc(), CaptureItem.id).limit(30))).scalars()
    await hold_browser_authority(db)
    return [ArchivedSource(capture_id=row.id, title=row.title, revision=row.hlc_timestamp,
                           archived_at=row.archived_at) for row in saved]


async def saved_disposition(db: Db, actor: UUID, key: str, digest: str) -> SourceDisposition | None:
    receipt = await existing_operation(db, actor, key)
    await hold_browser_authority(db)
    if receipt is None:
        return None
    if receipt.response_json is None or not hmac.compare_digest(receipt.request_hash, digest):
        raise HTTPException(409, "This operation already has an exact recorded choice.")
    return SourceDisposition.model_validate_json(receipt.response_json)


async def record_disposition(db: Db, actor: UUID, key: str, digest: str, operation_id: UUID,
                             capture: CaptureItem) -> SourceDisposition:
    receipt = SourceDisposition(operation_id=operation_id, capture_id=capture.id, revision=capture.hlc_timestamp,
                                archived=capture.archived_at is not None)
    db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=digest,
                                   response_json=receipt.model_dump_json()))
    await db.commit()
    return receipt


async def all_outputs_resolved(db: Db, actor: UUID, turn_id: UUID, answer: ConnectedMemoAnswer) -> bool:
    keys = [f"smart-memo-item:{turn_id}:{proposal.number}" for proposal in answer.memo_proposals]
    if not keys:
        return False
    receipts = (await db.execute(select(BrowserOperationReceipt.response_json).where(
        BrowserOperationReceipt.user_id == actor, BrowserOperationReceipt.operation_id.in_(keys),
    ))).scalars().all()
    if len(receipts) != len(keys) or any(receipt is None for receipt in receipts):
        return False
    return any(MemoDecisionReceipt.model_validate_json(receipt).entity_id is not None for receipt in receipts)


@router.post("/turns/{turn_id}/source-choice", response_model=SourceDisposition)
async def choose_source_disposition(vault_id: UUID, turn_id: UUID, payload: RetentionChoice,
                                    actor: Actor, db: Db) -> SourceDisposition:
    try:
        await owned_web_scope(db, vault_id, actor, write=True)
        row = await original_memo(db, actor, vault_id, turn_id, payload.original_question)
        digest = fingerprint({"vault": str(vault_id), **payload.model_dump(mode="json")})
        key = f"smart-memo-source-choice:{turn_id}"
        if (saved := await saved_disposition(db, actor, key, digest)) is not None:
            return saved
        archive = payload.choice == "archive"
        _, source, exact_scope = await admitted_memo_turn(db, actor, vault_id, payload.original_question, source_write=archive)
        if row.authority_hash != exact_scope:
            raise HTTPException(409, "The original Capture or its authorization changed.")
        capture = await db.get(CaptureItem, source.id, populate_existing=True)
        if archive:
            answer = ConnectedMemoAnswer.model_validate_json(row.result)
            if not await all_outputs_resolved(db, actor, turn_id, answer):
                raise HTTPException(409, "The original remains in Capture until the proposals are individually resolved.")
            now = utc_now()
            capture.archived_at = now
            stamp_sync_record(capture, now)
            await sync_capture_archive_reminder(db, capture, now)
        return await record_disposition(db, actor, key, digest, payload.operation_id, capture)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The source choice could not be verified. Check the original response.") from None


@router.post("/sources/{capture_id}/restore", response_model=SourceDisposition)
async def restore_archived_source(vault_id: UUID, capture_id: UUID, payload: RestoreSource,
                                  actor: Actor, db: Db) -> SourceDisposition:
    try:
        await owned_web_scope(db, vault_id, actor, write=True)
        digest = fingerprint({"vault": str(vault_id), "capture": str(capture_id), **payload.model_dump(mode="json")})
        key = f"smart-memo-source-restore:{payload.operation_id}"
        if (saved := await saved_disposition(db, actor, key, digest)) is not None:
            return saved
        capture = (await db.execute(owned_archives(vault_id, actor).where(CaptureItem.id == capture_id)
            .with_for_update(of=CaptureItem).execution_options(populate_existing=True))).scalar_one_or_none()
        if capture is None:
            raise HTTPException(404, "The archived source is unavailable.")
        if capture.hlc_timestamp != payload.expected_revision:
            raise HTTPException(409, "Review the current archived source before restoring.")
        capture.archived_at = None
        now = utc_now()
        stamp_sync_record(capture, now)
        await sync_capture_archive_reminder(db, capture, now)
        return await record_disposition(db, actor, key, digest, payload.operation_id, capture)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The restore could not be verified. Check the original response.") from None
