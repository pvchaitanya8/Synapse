"""Review one manual private time-block change under current browser authority."""
from datetime import datetime, timezone
import hashlib
import hmac
import json
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.api.v1.time_blocks import stage_time_block
from backend.browser_operations import existing_operation
from backend.config import settings
from backend.db.models import BrowserOperationReceipt, TimeBlock, utc_now
from backend.db.session import get_db
from backend.schemas.calendar import CreateTimeBlockRequest
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority, hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import stamp_sync_record

router = APIRouter(prefix="/vaults/{vault_id}/time-blocks/{block_id}/reviewed",
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]+$")]
Revision = Annotated[str, Field(pattern=r"^\d{13}:\d{6}:[^:\s]{1,128}$")]
Db = Annotated[AsyncSession, Depends(get_db)]
Actor = Annotated[UUID, Depends(get_current_user_id)]


class BlockSchedule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    expected_revision: Revision | None
    title: Title
    start_time: AwareDatetime
    end_time: AwareDatetime

    @field_validator("start_time", "end_time", mode="before")
    @classmethod
    def explicit_instant(cls, value):
        if not isinstance(value, str) or "T" not in value or len(value) > 48:
            raise ValueError("Enter an explicit time with a UTC offset.")
        return value

    @model_validator(mode="after")
    def valid_interval(self):
        try:
            starts = self.start_time.astimezone(timezone.utc)
            ends = self.end_time.astimezone(timezone.utc)
        except (ValueError, OverflowError) as exc:
            raise ValueError("Choose times within the supported calendar range.") from exc
        if ends <= starts:
            raise ValueError("End must be after start.")
        return self


class ConfirmBlock(BlockSchedule):
    preview_digest: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class ScheduleValues(BaseModel):
    title: str
    start_time: str
    end_time: str


class BlockPreview(BaseModel):
    id: UUID
    operation_id: UUID
    expected_revision: Revision | None
    previous: ScheduleValues | None
    schedule: ScheduleValues
    preview_digest: str


class BlockReceipt(BaseModel):
    id: UUID
    operation_id: UUID
    revision: str


class BlockOutcome(BaseModel):
    state: Literal["recorded", "unrecorded", "rejected"]
    receipt: BlockReceipt | None = None


def utc_text(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def request_bytes(actor: UUID, vault_id: UUID, block_id: UUID, body: BlockSchedule, *, preview: bool) -> bytes:
    values = body.model_dump(mode="json", exclude={"preview_digest"} if preview else None)
    return json.dumps([str(actor), str(vault_id), str(block_id), values],
                      sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def proof(actor: UUID, vault_id: UUID, block_id: UUID, body: BlockSchedule) -> str:
    payload = b"synapse:manual-time-block:review:v1\0" + request_bytes(actor, vault_id, block_id, body, preview=True)
    return hmac.new(settings.jwt_secret_key.encode(), payload, hashlib.sha256).hexdigest()


def confirmation_hash(actor: UUID, vault_id: UUID, block_id: UUID, body: ConfirmBlock) -> str:
    return hashlib.sha256(b"synapse:manual-time-block:confirmation:v1\0" +
                          request_bytes(actor, vault_id, block_id, body, preview=False)).hexdigest()


async def owner_scope(db: AsyncSession, vault_id: UUID, actor: UUID, *, write: bool) -> None:
    if not has_browser_authority(db):
        raise HTTPException(404, "Private time-block review is unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    access = await require_web_vault(db, vault_id, actor, "manage" if write else "read", stable_read=not write)
    if access.role != "owner":
        raise HTTPException(404, "Private time-block review is unavailable.")


async def save_target(db: AsyncSession, vault_id: UUID, block_id: UUID, expected: str | None, *, write: bool):
    query = select(TimeBlock).where(TimeBlock.vault_id == vault_id, TimeBlock.id == block_id)
    current = (await db.execute(query.with_for_update(read=not write))).scalar_one_or_none()
    await hold_browser_authority(db)
    if expected is None and current is None:
        return None
    if current is None or current.is_deleted or current.hlc_timestamp != expected:
        raise HTTPException(409, "The saved time block changed or is unavailable. Review the current schedule.")
    return current


@router.post("/preview", response_model=BlockPreview)
async def preview_block(vault_id: UUID, block_id: UUID, body: BlockSchedule, db: Db, actor: Actor) -> BlockPreview:
    try:
        await owner_scope(db, vault_id, actor, write=False)
        current = await save_target(db, vault_id, block_id, body.expected_revision, write=False)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Time-block review is temporarily unavailable. Try again.") from None
    previous = ScheduleValues(title=current.title, start_time=current.start_time, end_time=current.end_time) if current else None
    proposed = ScheduleValues(title=body.title, start_time=utc_text(body.start_time), end_time=utc_text(body.end_time))
    return BlockPreview(id=block_id, operation_id=body.operation_id, expected_revision=body.expected_revision,
                        previous=previous, schedule=proposed, preview_digest=proof(actor, vault_id, block_id, body))


@router.post("/confirm", response_model=BlockReceipt)
async def confirm_block(vault_id: UUID, block_id: UUID, body: ConfirmBlock, db: Db, actor: Actor) -> BlockReceipt:
    key = f"time-block:reviewed:{body.operation_id}"
    fingerprint = confirmation_hash(actor, vault_id, block_id, body)
    try:
        await owner_scope(db, vault_id, actor, write=True)
        previous = await existing_operation(db, actor, key)
        await hold_browser_authority(db)
        if previous is not None:
            if not previous.response_json or not hmac.compare_digest(previous.request_hash, fingerprint):
                raise HTTPException(409, "The original time-block request has different input.")
            return BlockReceipt.model_validate_json(previous.response_json)
        if not hmac.compare_digest(proof(actor, vault_id, block_id, body), body.preview_digest):
            raise HTTPException(409, "Review these exact schedule details before saving.")
        block = await save_target(db, vault_id, block_id, body.expected_revision, write=True)
        start, end = utc_text(body.start_time), utc_text(body.end_time)
        if block is None:
            block = await stage_time_block(vault_id, CreateTimeBlockRequest(
                title=body.title, start_time=start, end_time=end,
            ), db, block_id=block_id)
        else:
            block.title, block.start_time, block.end_time = body.title, start, end
            stamp_sync_record(block, utc_now())
        receipt = BlockReceipt(id=block_id, operation_id=body.operation_id, revision=block.hlc_timestamp)
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=fingerprint,
                                       response_json=receipt.model_dump_json()))
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "The time-block identity is unavailable. Review the current schedule.") from None
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The time-block save could not be confirmed. Keep the original request to retry.") from None
    return receipt


@router.post("/receipt", response_model=BlockOutcome)
async def check_block(vault_id: UUID, block_id: UUID, body: ConfirmBlock, db: Db, actor: Actor) -> BlockOutcome:
    try:
        await owner_scope(db, vault_id, actor, write=False)
        previous = await existing_operation(db, actor, f"time-block:reviewed:{body.operation_id}")
        await hold_browser_authority(db)
        if previous is not None:
            if not previous.response_json or not hmac.compare_digest(
                previous.request_hash, confirmation_hash(actor, vault_id, block_id, body)
            ):
                return BlockOutcome(state="rejected")
            return BlockOutcome(state="recorded", receipt=BlockReceipt.model_validate_json(previous.response_json))
        if not hmac.compare_digest(proof(actor, vault_id, block_id, body), body.preview_digest):
            return BlockOutcome(state="rejected")
        try:
            await save_target(db, vault_id, block_id, body.expected_revision, write=False)
        except HTTPException as failure:
            if failure.status_code != 409:
                raise
            return BlockOutcome(state="rejected")
        return BlockOutcome(state="unrecorded")
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The original time-block outcome could not be verified.") from None
