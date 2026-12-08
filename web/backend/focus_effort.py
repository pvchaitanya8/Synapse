"""Explicit private contribution of completed Focus minutes to a linked Quest."""
import hashlib
import hmac
import json
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.config import settings
from backend.db.models import BrowserOperationReceipt, ConfirmedFocusEffort, FocusSession, Quest, utc_now
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority, hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault


router = APIRouter(prefix="/vaults/{vault_id}/focus-sessions/{session_id}/quest-effort",
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
REVISION = r"^\d{13}:\d{6}:[^:\s]{1,128}$"


class EffortSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    quest_id: UUID
    focus_revision: str = Field(pattern=REVISION)
    quest_revision: str = Field(pattern=REVISION)
    minutes: int = Field(ge=1, le=180, strict=True)


class ConfirmEffort(EffortSelection):
    preview_digest: str = Field(pattern=r"^[0-9a-f]{64}$")


class EffortReceipt(BaseModel):
    operation_id: UUID
    focus_session_id: UUID
    quest_id: UUID
    minutes: int


class EffortPreview(EffortReceipt):
    quest_title: str
    maximum_minutes: int
    preview_digest: str


def review_digest(actor: UUID, vault_id: UUID, session_id: UUID, body: EffortSelection) -> str:
    canonical = json.dumps([str(actor), str(vault_id), str(session_id), body.model_dump(mode="json", exclude={"preview_digest"})],
                           sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hmac.new(settings.jwt_secret_key.encode(), b"synapse:focus-effort:v1\0" + canonical.encode(), hashlib.sha256).hexdigest()


def confirmation_fingerprint(actor: UUID, vault_id: UUID, session_id: UUID, body: ConfirmEffort) -> str:
    # Bind the original preview proof as sent. A committed replay can outlive its signing key.
    canonical = json.dumps([str(actor), str(vault_id), str(session_id), body.model_dump(mode="json")],
                           sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(b"synapse:focus-effort:confirmation:v1\0" + canonical.encode()).hexdigest()


async def owner_access(db: AsyncSession, vault_id: UUID, actor: UUID, *, write: bool) -> None:
    if not has_browser_authority(db):
        raise HTTPException(403, "Open the ordinary unlocked browser workspace to review Focus effort.")
    access = await require_web_vault(db, vault_id, actor, "manage" if write else "read", stable_read=not write)
    if access.role != "owner":
        raise HTTPException(403, "Focus effort is private to its Vault Owner.")


async def review_sources(db: AsyncSession, vault_id: UUID, session_id: UUID, actor: UUID,
                         body: EffortSelection) -> EffortPreview:
    focus = (await db.execute(select(FocusSession).where(
        FocusSession.id == session_id, FocusSession.user_id == actor, FocusSession.vault_id == vault_id,
        FocusSession.mode == "work", FocusSession.is_deleted.is_(False),
    ))).scalar_one_or_none()
    if focus is None or focus.quest_id != body.quest_id:
        raise HTTPException(404, "This completed Focus session has no available linked Quest.")
    quest = (await db.execute(select(Quest).where(Quest.id == body.quest_id, Quest.vault_id == vault_id,
        Quest.is_deleted.is_(False)).with_for_update(read=True))).scalar_one_or_none()
    await hold_browser_authority(db)
    if quest is None:
        raise HTTPException(404, "This completed Focus session has no available linked Quest.")
    if quest.status == "done" or quest.hlc_timestamp != body.quest_revision or focus.hlc_timestamp != body.focus_revision:
        raise HTTPException(409, "The Focus session or Quest changed. Open the latest saved record and review again.")
    if await db.get(ConfirmedFocusEffort, session_id) is not None:
        raise HTTPException(409, "This Focus session already contributed effort.")
    maximum = focus.elapsed_seconds // 60
    if body.minutes > maximum:
        raise HTTPException(422, "Choose no more minutes than this completed Focus session records.")
    return EffortPreview(operation_id=body.operation_id, focus_session_id=session_id, quest_id=quest.id,
        quest_title=quest.title, minutes=body.minutes, maximum_minutes=maximum,
        preview_digest=review_digest(actor, vault_id, session_id, body))


@router.post("/preview", response_model=EffortPreview)
async def preview_effort(vault_id: UUID, session_id: UUID, body: EffortSelection,
                         db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    await owner_access(db, vault_id, actor, write=False)
    return await review_sources(db, vault_id, session_id, actor, body)


@router.post("/confirm", response_model=EffortReceipt)
async def confirm_effort(vault_id: UUID, session_id: UUID, body: ConfirmEffort,
                         db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    await owner_access(db, vault_id, actor, write=True)
    key = f"focus-effort:{body.operation_id}"
    previous = await existing_operation(db, actor, key)
    await hold_browser_authority(db)
    fingerprint = confirmation_fingerprint(actor, vault_id, session_id, body)
    if previous is not None:
        if not hmac.compare_digest(previous.request_hash, fingerprint) or not previous.response_json:
            raise HTTPException(409, "This original effort operation has different input.")
        return EffortReceipt.model_validate_json(previous.response_json)
    if not hmac.compare_digest(review_digest(actor, vault_id, session_id, body), body.preview_digest):
        raise HTTPException(409, "Review this exact amount of effort before confirming.")
    preview = await review_sources(db, vault_id, session_id, actor, body)
    receipt = EffortReceipt(operation_id=body.operation_id, focus_session_id=session_id,
        quest_id=preview.quest_id, minutes=preview.minutes)
    db.add(ConfirmedFocusEffort(focus_session_id=session_id, user_id=actor, vault_id=vault_id,
        quest_id=preview.quest_id, focus_revision=body.focus_revision, quest_revision=body.quest_revision,
        minutes=preview.minutes, operation_id=body.operation_id, confirmed_at=utc_now()))
    db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=fingerprint,
                                   response_json=receipt.model_dump_json()))
    try:
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The effort outcome is uncertain. Keep and retry the original request.") from None
    return receipt
