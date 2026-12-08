"""Create private work from an exact Cloud Page without changing the Page."""
import hashlib
import json
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.api.v1.quest_attachments import LINK_MIME_TYPE, LINK_STORAGE_PREFIX, LINK_UPLOAD_STATUS
from backend.api.v1.quests import _ensure_collection_in_vault, _next_quest_ordering_index
from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, Page, Quest, QuestAttachment, QuestSubtask, Vault, utc_now
from backend.db.session import get_db
from backend.quest_collections_lifecycle import lock_collection_lifecycle
from backend.quest_ordering import next_quest_rank
from backend.schemas.page_quests import CreatePageQuest, PageQuestReceipt, PageQuestSource
from backend.security.auth import get_current_user_id
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import generate_server_hlc


router = APIRouter(prefix="/vaults/{vault_id}/page-quests", tags=["private-page-quests"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
Db = Annotated[AsyncSession, Depends(get_db)]
Actor = Annotated[UUID, Depends(get_current_user_id)]


async def private_vault(db: AsyncSession, vault_id: UUID, actor: UUID, *, write=False):
    # Shared grants never grant access to another account's personal work.
    owned = (await db.execute(select(Vault.id).where(
        Vault.id == vault_id, Vault.user_id == actor, Vault.vault_type == "cloud", Vault.is_deleted.is_(False),
    ))).scalar_one_or_none()
    if owned is None:
        raise HTTPException(404, "Private Cloud workspace is unavailable.")
    return await require_web_vault(db, vault_id, actor, "manage" if write else "read", stable_read=not write)


async def source_page(db: AsyncSession, vault_id: UUID, page_id: UUID) -> Page:
    # The current owner has update RLS; the shared row lock also orders ordinary
    # Page PATCH/Trash routes that do not participate in Vault advisory ordering.
    page = (await db.execute(select(Page).where(
        Page.id == page_id, Page.vault_id == vault_id, Page.is_deleted.is_(False),
    ).with_for_update(read=True))).scalar_one_or_none()
    if page is None:
        raise HTTPException(404, "The source Page is unavailable.")
    return page


@router.get("/sources/{page_id}", response_model=PageQuestSource)
async def get_source(vault_id: UUID, page_id: UUID, db: Db, actor: Actor) -> PageQuestSource:
    await private_vault(db, vault_id, actor)
    page = await source_page(db, vault_id, page_id)
    return PageQuestSource(id=page.id, vault_id=vault_id, title=page.title,
                           revision=page.hlc_timestamp, exclude_from_ai=page.exclude_from_ai)


@router.put("/{quest_id}", response_model=PageQuestReceipt)
async def create_from_page(vault_id: UUID, quest_id: UUID, payload: CreatePageQuest,
                           db: Db, actor: Actor) -> PageQuestReceipt:
    await private_vault(db, vault_id, actor, write=True)
    # Existing collection deletion/restore and sync use this order before receipts.
    await lock_collection_lifecycle(db, vault_id)
    operation_id = f"page-quest:{payload.operation_id}"
    fingerprint = hashlib.sha256(json.dumps(
        [str(vault_id), str(quest_id), payload.model_dump(mode="json", exclude={"operation_id"})],
        sort_keys=True, separators=(",", ":"), allow_nan=False,
    ).encode()).hexdigest()
    previous = await existing_operation(db, actor, operation_id)
    if previous is not None:
        if previous.request_hash != fingerprint or previous.response_json is None:
            raise HTTPException(409, "This operation was already used for different changes.")
        # Resolving an acknowledged original operation must remain possible if
        # the source was subsequently trashed. No Page contents are in receipts.
        return PageQuestReceipt.model_validate_json(previous.response_json)
    if quest_id in {payload.source_page_id, payload.operation_id, payload.link_id, *[step.id for step in payload.steps]}:
        raise HTTPException(422, "Use a distinct new Quest identity.")
    page = await source_page(db, vault_id, payload.source_page_id)
    if page.hlc_timestamp != payload.expected_source_revision:
        raise HTTPException(409, "The source Page changed. Refresh the preview before saving.")
    if payload.collection_id is not None:
        await _ensure_collection_in_vault(db, payload.collection_id, vault_id)
    revision, now = generate_server_hlc(), utc_now()
    quest = Quest(id=quest_id, vault_id=vault_id, collection_id=payload.collection_id,
                  title=payload.title, description=payload.description, priority=payload.priority,
                  due_date=payload.due_date, my_day_date=payload.my_day_date, status="todo",
                  exclude_from_ai=page.exclude_from_ai, hlc_timestamp=revision, created_at=now, updated_at=now,
                  ordering_index=await _next_quest_ordering_index(db, vault_id, payload.collection_id))
    receipt = PageQuestReceipt(id=quest_id, revision=revision, link_id=payload.link_id,
                               step_ids=[step.id for step in payload.steps])
    try:
        db.add(quest)
        await db.flush()
        rank = None
        for step in payload.steps:
            rank = next_quest_rank(rank)
            db.add(QuestSubtask(id=step.id, quest_id=quest_id, title=step.title, ordering_index=rank,
                                hlc_timestamp=revision, created_at=now, updated_at=now))
        db.add(QuestAttachment(id=payload.link_id, quest_id=quest_id, user_id=actor,
                               filename=page.title, mime_type=LINK_MIME_TYPE, size_bytes=0,
                               storage_key=f"{LINK_STORAGE_PREFIX}page/{page.id}", upload_status=LINK_UPLOAD_STATUS,
                               hlc_timestamp=revision, created_at=now, updated_at=now))
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=operation_id, request_hash=fingerprint,
                                       response_json=receipt.model_dump_json()))
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "An identity is already in use. Resolve the original save before starting another.") from None
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Quest save could not be confirmed. Keep the original request for retry.") from None
    return receipt
