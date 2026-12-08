"""Browser-only tag assignment on an owned Cloud Capture."""
from hashlib import sha256
import hmac
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.capture_tags import lock_tag_capture
from backend.db.models import BrowserOperationReceipt, EntityTag, Tag, utc_now
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import generate_server_hlc, stamp_sync_cohort, stamp_sync_record
from backend.tag_taxonomy import vault_tag_name_exists

router = APIRouter(prefix="/vaults/{vault_id}/captures/{capture_id}/tags", tags=["capture-tags"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])


class AssignTag(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["assign"]
    tag_id: UUID


class CreateTag(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["create"]
    name: Annotated[str, Field(min_length=1, max_length=60)]
    color: Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")]


class RemoveTag(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["remove"]
    link_id: UUID


TagChange = Annotated[AssignTag | CreateTag | RemoveTag, Field(discriminator="action")]


class CaptureTagReceipt(BaseModel):
    operation_id: UUID
    vault_id: UUID
    capture_id: UUID
    action: Literal["assign", "create", "remove"]


async def authorize(db: AsyncSession, vault_id: UUID, actor: UUID, *, write: bool) -> None:
    if not has_browser_authority(db):
        raise HTTPException(404, "Capture tags are unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    access = await require_web_vault(db, vault_id, actor, "manage" if write else "read", stable_read=True)
    if access.role != "owner":
        raise HTTPException(404, "Capture tags are unavailable.")


@router.get("/{operation_id}", response_model=CaptureTagReceipt)
async def read_capture_tag_receipt(vault_id: UUID, capture_id: UUID, operation_id: UUID,
                                   actor: Annotated[UUID, Depends(get_current_user_id)],
                                   db: Annotated[AsyncSession, Depends(get_db)]) -> CaptureTagReceipt:
    try:
        await authorize(db, vault_id, actor, write=False)
        record = await existing_operation(db, actor, f"capture-tag:{operation_id}")
        if record is None:
            raise HTTPException(404, "No receipt exists for this Capture tag change.")
        if record.response_json is not None:
            receipt = CaptureTagReceipt.model_validate_json(record.response_json)
            if (receipt.vault_id, receipt.capture_id, receipt.operation_id) == (vault_id, capture_id, operation_id):
                return receipt
        raise HTTPException(404, "Capture tags are unavailable.")
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Capture tag receipt could not be checked.") from None


@router.put("/{operation_id}", status_code=204)
async def change_capture_tags(vault_id: UUID, capture_id: UUID, operation_id: UUID, payload: TagChange,
                              actor: Annotated[UUID, Depends(get_current_user_id)],
                              db: Annotated[AsyncSession, Depends(get_db)]) -> Response:
    try:
        await authorize(db, vault_id, actor, write=True)
        key = f"capture-tag:{operation_id}"
        digest = sha256(f"{vault_id}:{capture_id}:{payload.model_dump_json()}".encode()).hexdigest()
        prior = await existing_operation(db, actor, key)
        if prior is not None:
            if not hmac.compare_digest(prior.request_hash, digest):
                raise HTTPException(409, "This tag operation already has a different choice.")
            return Response(status_code=204)
        await lock_tag_capture(db, actor, capture_id, vault_id)
        tags = select(Tag).where(Tag.vault_id == vault_id, Tag.is_deleted.is_(False))
        links = select(EntityTag).where(EntityTag.entity_type == "q_card", EntityTag.entity_id == capture_id,
                                        EntityTag.is_deleted.is_(False))
        if isinstance(payload, RemoveTag):
            link = (await db.execute(links.join(Tag).where(
                EntityTag.id == payload.link_id, Tag.vault_id == vault_id,
            ))).scalar_one_or_none()
            if link is None:
                raise HTTPException(404, "This tag is no longer applied to the Capture.")
            link.is_deleted = True
            stamp_sync_record(link, utc_now())
        else:
            new_tag = isinstance(payload, CreateTag)
            if isinstance(payload, AssignTag):
                tag = (await db.execute(tags.where(Tag.id == payload.tag_id))).scalar_one_or_none()
                if tag is None:
                    raise HTTPException(404, "This tag is unavailable in the Capture's Vault.")
            else:
                name = " ".join(payload.name.split())
                if not name or any(ord(char) < 32 or ord(char) == 127 for char in name):
                    raise HTTPException(422, "Enter a single-line tag name.")
                if await vault_tag_name_exists(db, vault_id, name):
                    raise HTTPException(409, "This tag name already exists. Apply the existing tag.")
                tag = Tag(vault_id=vault_id, name=name, color=payload.color, hlc_timestamp=generate_server_hlc())
            if new_tag or (await db.execute(links.where(EntityTag.tag_id == tag.id).limit(1))).scalar_one_or_none() is None:
                link = EntityTag(tag_id=tag.id, entity_type="q_card", entity_id=capture_id,
                                 hlc_timestamp=generate_server_hlc())
                if new_tag:
                    stamp_sync_cohort([tag, link], utc_now())
                    db.add(tag)
                    await db.flush()
                db.add(link)
        receipt = CaptureTagReceipt(operation_id=operation_id, vault_id=vault_id, capture_id=capture_id, action=payload.action)
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=digest,
                                       response_json=receipt.model_dump_json()))
        await db.commit()
        return Response(status_code=204)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The tag change could not be confirmed. Reopen Capture to check its tags.") from None
