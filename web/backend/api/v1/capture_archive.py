"""Reversible organization of the owner's Cloud Capture, independent from filing."""

from hashlib import sha256
import hmac
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.api.v1.capture import sync_capture_archive_reminder
from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, CaptureItem, utc_now
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority, hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import stamp_sync_record

Actor = Annotated[UUID, Depends(get_current_user_id)]
Db = Annotated[AsyncSession, Depends(get_db)]
router = APIRouter(prefix="/vaults/{vault_id}/captures/{capture_id}/archive", tags=["capture-archive"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])


class ArchiveChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    archived: StrictBool
    expected_revision: Annotated[str, Field(min_length=1, max_length=128)]


class ArchiveReceipt(ArchiveChoice):
    operation_id: UUID
    vault_id: UUID
    capture_id: UUID
    revision: str


async def authorize(db: Db, vault_id: UUID, actor: UUID, *, write: bool) -> None:
    if not has_browser_authority(db):
        raise HTTPException(404, "Capture Archive is unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    access = await require_web_vault(db, vault_id, actor, "manage" if write else "read", stable_read=True)
    if access.role != "owner":
        raise HTTPException(404, "Capture Archive is unavailable.")


def original(row: BrowserOperationReceipt | None, vault_id: UUID, capture_id: UUID) -> ArchiveReceipt | None:
    if row is None or row.response_json is None:
        return None
    receipt = ArchiveReceipt.model_validate_json(row.response_json)
    return receipt if receipt.vault_id == vault_id and receipt.capture_id == capture_id else None


@router.get("/{operation_id}", response_model=ArchiveReceipt)
async def read_archive_receipt(vault_id: UUID, capture_id: UUID, operation_id: UUID, actor: Actor, db: Db) -> ArchiveReceipt:
    try:
        await authorize(db, vault_id, actor, write=False)
        row = await existing_operation(db, actor, f"capture-archive:{operation_id}")
        await hold_browser_authority(db)
        if row is not None:
            if receipt := original(row, vault_id, capture_id):
                return receipt
            raise HTTPException(404, "Capture Archive is unavailable.")
        raise HTTPException(404, "No receipt exists for this Capture Archive change.")
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Capture Archive receipt could not be checked.") from None


@router.put("/{operation_id}", response_model=ArchiveReceipt)
async def change_capture_archive(vault_id: UUID, capture_id: UUID, operation_id: UUID,
                                 payload: ArchiveChoice, actor: Actor, db: Db) -> ArchiveReceipt:
    try:
        await authorize(db, vault_id, actor, write=True)
        key = f"capture-archive:{operation_id}"
        digest = sha256(f"{vault_id}:{capture_id}:{payload.model_dump_json()}".encode()).hexdigest()
        row = await existing_operation(db, actor, key)
        await hold_browser_authority(db)
        if row is not None:
            prior = original(row, vault_id, capture_id)
            if prior is None or not hmac.compare_digest(row.request_hash, digest):
                raise HTTPException(409, "This Archive operation already has a different choice.")
            return prior
        item = (await db.execute(select(CaptureItem).where(
            CaptureItem.id == capture_id, CaptureItem.user_id == actor, CaptureItem.vault_id == vault_id,
            CaptureItem.is_deleted.is_(False),
        ).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
        await hold_browser_authority(db)
        if item is None:
            raise HTTPException(404, "This Capture is unavailable.")
        if item.hlc_timestamp != payload.expected_revision:
            raise HTTPException(409, "This Capture changed. Reopen it before changing Archive.")
        if payload.archived != (item.archived_at is not None):
            now = utc_now()
            item.archived_at = now if payload.archived else None
            stamp_sync_record(item, now)
            await sync_capture_archive_reminder(db, item, now)
        result = ArchiveReceipt(**payload.model_dump(), operation_id=operation_id, vault_id=vault_id,
                                capture_id=capture_id, revision=item.hlc_timestamp)
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=digest,
                                       response_json=result.model_dump_json()))
        await db.commit()
        return result
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Capture Archive change could not be verified. Check the original request.") from None
