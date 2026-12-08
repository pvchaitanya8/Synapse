"""Revision-checked browser management of an owned Cloud Vault's tags."""
from hashlib import sha256
from hmac import compare_digest
from typing import Annotated, Literal
from unicodedata import category
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, Tag, utc_now
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import generate_server_hlc, stamp_sync_record
from backend.tag_taxonomy import vault_tag_name_exists

Actor = Annotated[UUID, Depends(get_current_user_id)]
Db = Annotated[AsyncSession, Depends(get_db)]
Action = Literal["create", "rename", "delete"]
router = APIRouter(prefix="/vaults/{vault_id}/tags/operations", tags=["vault-tags"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])


class Change(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Action
    tag_id: UUID | None = None
    name: Annotated[str, Field(max_length=60)] | None = None
    expected_revision: Annotated[str, Field(min_length=1, max_length=128)] | None

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str | None) -> str | None:
        if value is None:
            return value
        if any(category(character) in {"Cc", "Zl", "Zp"} for character in value):
            raise ValueError("Use a single-line tag name.")
        name = " ".join(value.split())
        if not name:
            raise ValueError("Enter a tag name.")
        return name

    @model_validator(mode="after")
    def validate_choice(self) -> "Change":
        if (self.action == "delete") != (self.name is None):
            raise ValueError("Choose the name for a create or rename.")
        if (self.action == "create") != (self.tag_id is None) or (self.action == "create") != (self.expected_revision is None):
            raise ValueError("Use the displayed tag revision for changes.")
        return self


class Receipt(BaseModel):
    operation_id: UUID
    vault_id: UUID
    tag_id: UUID
    action: Action
    revision: str


async def authorize(db: AsyncSession, vault_id: UUID, actor: UUID, *, write: bool) -> None:
    if not has_browser_authority(db):
        raise HTTPException(404, "Vault tag management is unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    access = await require_web_vault(db, vault_id, actor, "manage" if write else "read", stable_read=True)
    if access.role != "owner":
        raise HTTPException(404, "Vault tag management is unavailable.")


def read_receipt(row: BrowserOperationReceipt, vault_id: UUID, operation_id: UUID) -> Receipt:
    if row.response_json is not None:
        receipt = Receipt.model_validate_json(row.response_json)
        if (receipt.vault_id, receipt.operation_id) == (vault_id, operation_id):
            return receipt
    raise HTTPException(404, "Vault tag management is unavailable.")


@router.get("/{operation_id}", response_model=Receipt)
async def check_tag_operation(vault_id: UUID, operation_id: UUID, actor: Actor, db: Db) -> Receipt:
    try:
        await authorize(db, vault_id, actor, write=False)
        prior = await existing_operation(db, actor, f"vault-tag:{operation_id}")
        if prior is None:
            raise HTTPException(404, "No receipt exists for this Vault tag change.")
        return read_receipt(prior, vault_id, operation_id)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Vault tag receipt could not be checked.") from None


@router.put("/{operation_id}", response_model=Receipt)
async def change_vault_tag(vault_id: UUID, operation_id: UUID, payload: Change,
                           actor: Actor, db: Db) -> Receipt:
    try:
        await authorize(db, vault_id, actor, write=True)
        key = f"vault-tag:{operation_id}"
        digest = sha256(f"{vault_id}:{payload.model_dump_json()}".encode()).hexdigest()
        prior = await existing_operation(db, actor, key)
        if prior is not None:
            receipt = read_receipt(prior, vault_id, operation_id)
            if not compare_digest(prior.request_hash, digest):
                raise HTTPException(409, "This tag operation already has a different choice.")
            return receipt
        # Keep the Vault lock through the name check and Capture's concurrent
        # create-and-apply path. Updates and legacy native sync share the tag row.
        tag = None
        if payload.tag_id is not None:
            tag = (await db.execute(select(Tag).where(Tag.id == payload.tag_id, Tag.vault_id == vault_id)
                                   .with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
            if tag is None or tag.is_deleted:
                raise HTTPException(404, "This tag is unavailable in the current Vault.")
            if tag.hlc_timestamp != payload.expected_revision:
                raise HTTPException(409, "This tag changed. Reload it before saving.")
        if payload.name is not None and await vault_tag_name_exists(db, vault_id, payload.name, except_id=payload.tag_id):
            raise HTTPException(409, "A tag with this name already exists in this Vault.")
        if tag is None:
            tag = Tag(vault_id=vault_id, name=payload.name, hlc_timestamp=generate_server_hlc())
            db.add(tag)
        elif payload.name is not None and tag.name != payload.name:
            tag.name = payload.name
            stamp_sync_record(tag, utc_now())
        elif payload.action == "delete":
            # Keep the stable tag identity and its links. Live-tag lookups retire
            # them from searches and filters without altering the linked records.
            tag.is_deleted = True
            stamp_sync_record(tag, utc_now())
        receipt = Receipt(operation_id=operation_id, vault_id=vault_id, tag_id=tag.id,
                          action=payload.action, revision=tag.hlc_timestamp)
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=digest,
                                       response_json=receipt.model_dump_json()))
        await db.commit()
        return receipt
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Vault tag change could not be confirmed. Check its original receipt.") from None
