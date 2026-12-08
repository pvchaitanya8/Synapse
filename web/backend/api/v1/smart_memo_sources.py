"""Author and resolve one eligible Smart Memo source without inferring old lineage."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.exc import SQLAlchemyError

from backend.ai.smart_memo import content_digest
from backend.api.v1.capture import stage_capture
from backend.api.v1.synix_connected import fingerprint
from backend.api.v1.synix_scope import Actor, Db, owned_web_scope
from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, SmartMemoOrigin
from backend.schemas.capture import CreateCaptureRequest
from backend.security.browser_session import hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context

router = APIRouter(prefix="/vaults/{vault_id}/smart-memo", tags=["smart-memo"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])


class MemoSourceAuthoring(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: UUID
    title: Annotated[str, Field(strict=True, min_length=1, max_length=200)]
    body: Annotated[str, Field(strict=True, min_length=1, max_length=4_000)]
    authored_here: Literal[True]

    @field_validator("authored_here", mode="before")
    @classmethod
    def require_author_attestation(cls, value: object) -> object:
        if value is not True:
            raise ValueError("Confirm that you wrote this memo.")
        return value

    @field_validator("title", "body")
    @classmethod
    def valid_text(cls, value: str) -> str:
        if not value.strip() or "\x00" in value:
            raise ValueError("Write a title and memo.")
        value.encode("utf-8")
        return value


class MemoSourceIdentity(BaseModel):
    capture_id: UUID
    revision: str


@router.post("/sources", status_code=201, response_model=MemoSourceIdentity)
async def author_memo_source(vault_id: UUID, payload: MemoSourceAuthoring, actor: Actor, db: Db) -> MemoSourceIdentity:
    # A new text Capture is the only supported origin. Existing captures, media,
    # transfers and imported rows have no lineage proof and never gain one here.
    title = payload.title.strip()
    digest = content_digest(title, payload.body)
    request_hash = fingerprint({"vault_id": str(vault_id), "content_digest": digest})
    key = f"smart-memo-source:{payload.operation_id}"
    try:
        await owned_web_scope(db, vault_id, actor, write=True)
        receipt = await existing_operation(db, actor, key)
        await hold_browser_authority(db)
        if receipt is not None:
            if receipt.request_hash != request_hash or not receipt.response_json:
                raise HTTPException(409, "This operation already belongs to a different memo.")
            return MemoSourceIdentity.model_validate_json(receipt.response_json)
        source = await stage_capture(CreateCaptureRequest(vault_id=str(vault_id), title=title, body=payload.body), actor, db)
        exact = MemoSourceIdentity(capture_id=source.id, revision=source.hlc_timestamp)
        db.add(SmartMemoOrigin(capture_id=source.id, user_id=actor, vault_id=vault_id,
                               capture_revision=exact.revision, content_digest=digest))
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=request_hash,
                                       response_json=exact.model_dump_json()))
        await db.commit()
        return exact
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The original memo could not be verified. Check it before retrying.") from None
