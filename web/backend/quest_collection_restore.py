"""Review current memberships before restoring a private Quest Collection."""
import hashlib
import json
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.api.v1.page_quests import private_vault
from backend.api.v1.quest_collections import _to_quest_collection_response
from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, Quest, QuestCollection, QuestCollectionDetachment, utc_now
from backend.db.session import get_db
from backend.quest_collections_lifecycle import lock_collection_lifecycle
from backend.schemas.quests import QuestCollectionResponse
from backend.security.auth import get_current_user_id
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.browser_session import hold_browser_authority
from backend.sync_utils import stamp_sync_cohort

router = APIRouter(prefix="/vaults/{vault_id}/quest-collection-restores", tags=["quest-collection-restore"],
    route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
Db = Annotated[AsyncSession, Depends(get_db)]
Actor = Annotated[UUID, Depends(get_current_user_id)]


class MemberReview(BaseModel):
    quest_id: UUID
    title: str
    status: str
    revision: str
    ordering_index: str
    current_collection_id: UUID | None
    current_collection_name: str | None
    state: Literal["detached", "edited", "moved", "trashed", "already_member"]


class CollectionRestoreReview(BaseModel):
    collection: QuestCollectionResponse
    deletion_batch_id: UUID | None
    history: Literal["recorded", "legacy_unknown"]
    memberships: list[MemberReview]
    next_cursor: UUID | None


class MemberChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quest_id: UUID
    expected_revision: str = Field(min_length=1, max_length=200)
    expected_collection_id: UUID | None


class CollectionRestoreRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    expected_revision: str = Field(min_length=1, max_length=200)
    deletion_batch_id: UUID | None
    # Only deliberately selected memberships change; all others stay current.
    memberships: list[MemberChoice] = Field(max_length=1000)


class CollectionRestoreReceipt(BaseModel):
    operation_id: UUID
    collection_id: UUID
    restored_revision: str
    reattached_quest_ids: list[UUID]


async def collection_for(db: AsyncSession, vault_id: UUID, collection_id: UUID) -> QuestCollection:
    collection = (await db.execute(select(QuestCollection).where(
        QuestCollection.id == collection_id, QuestCollection.vault_id == vault_id,
    ).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if collection is None:
        raise HTTPException(404, "This private collection is unavailable.")
    return collection


def require_deleted(collection: QuestCollection) -> None:
    if not collection.is_deleted:
        raise HTTPException(409, "This collection is already active. Refresh the workspace.")


@router.get("/{collection_id}/review", response_model=CollectionRestoreReview)
async def review(vault_id: UUID, collection_id: UUID, db: Db, actor: Actor,
    after: UUID | None = None, expected_revision: str | None = Query(default=None, max_length=200)):
    await private_vault(db, vault_id, actor)
    await lock_collection_lifecycle(db, vault_id, deleting=True)
    collection = await collection_for(db, vault_id, collection_id)
    require_deleted(collection)
    if expected_revision is not None and expected_revision != collection.hlc_timestamp:
        raise HTTPException(409, "The collection changed. Reload its restore review.")
    query = select(QuestCollectionDetachment, Quest).join(Quest,
        Quest.id == QuestCollectionDetachment.quest_id).where(
        QuestCollectionDetachment.collection_id == collection_id,
        QuestCollectionDetachment.vault_id == vault_id,
        QuestCollectionDetachment.deletion_batch_id == collection.deletion_batch_id,
        Quest.vault_id == vault_id,
    ).order_by(Quest.id).limit(101)
    if after is not None:
        query = query.where(Quest.id > after)
    rows = (await db.execute(query)).all() if collection.deletion_batch_id is not None else []
    visible = rows[:100]
    destination_ids = {quest.collection_id for _, quest in visible if quest.collection_id is not None}
    destinations = (await db.execute(select(QuestCollection).where(
        QuestCollection.id.in_(destination_ids), QuestCollection.vault_id == vault_id,
        QuestCollection.is_deleted.is_(False),
    ))).scalars().all() if destination_ids else []
    names = {row.id: row.name for row in destinations}
    memberships = []
    for evidence, quest in visible:
        state = ("trashed" if quest.is_deleted else "already_member" if quest.collection_id == collection_id
            else "moved" if quest.collection_id is not None else "detached"
            if quest.hlc_timestamp == evidence.detached_revision else "edited")
        memberships.append(MemberReview(quest_id=quest.id, title=quest.title, status=quest.status,
            revision=quest.hlc_timestamp, ordering_index=quest.ordering_index,
            current_collection_id=quest.collection_id, current_collection_name=names.get(quest.collection_id), state=state))
    return CollectionRestoreReview(collection=_to_quest_collection_response(collection),
        deletion_batch_id=collection.deletion_batch_id,
        history="recorded" if collection.deletion_batch_id is not None else "legacy_unknown",
        memberships=memberships, next_cursor=visible[-1][1].id if len(rows) > 100 else None)


@router.post("/{collection_id}", response_model=CollectionRestoreReceipt)
async def restore(vault_id: UUID, collection_id: UUID, payload: CollectionRestoreRequest, db: Db, actor: Actor):
    await private_vault(db, vault_id, actor, write=True)
    # Match existing deletion/sync: Vault authority, lifecycle, receipt, parent,
    # sorted Quest rows. Replaying a receipt never reattaches a task a second time.
    await lock_collection_lifecycle(db, vault_id, deleting=True)
    fingerprint = hashlib.sha256(json.dumps([str(vault_id), str(collection_id), payload.model_dump(mode="json")],
        sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()
    operation_id = f"quest-collection-restore:{payload.operation_id}"
    previous = await existing_operation(db, actor, operation_id)
    collection = await collection_for(db, vault_id, collection_id)
    if previous is not None:
        # A historical acknowledgment still publishes protected data. The
        # write-commit guard does not run on this read-only retry path.
        await hold_browser_authority(db)
        if previous.request_hash != fingerprint or previous.response_json is None:
            raise HTTPException(409, "This restore operation was already used with different choices.")
        return CollectionRestoreReceipt.model_validate_json(previous.response_json)
    require_deleted(collection)
    if collection.hlc_timestamp != payload.expected_revision or collection.deletion_batch_id != payload.deletion_batch_id:
        raise HTTPException(409, "The collection changed. Reload its restore review.")
    choices = {row.quest_id: row for row in payload.memberships}
    if len(choices) != len(payload.memberships):
        raise HTTPException(422, "Review each selected membership only once.")
    rows = (await db.execute(select(QuestCollectionDetachment, Quest).join(Quest,
        Quest.id == QuestCollectionDetachment.quest_id).where(
        QuestCollectionDetachment.collection_id == collection_id,
        QuestCollectionDetachment.vault_id == vault_id,
        QuestCollectionDetachment.deletion_batch_id == collection.deletion_batch_id,
        Quest.id.in_(choices), Quest.vault_id == vault_id,
    ).order_by(Quest.id).with_for_update(of=Quest).execution_options(populate_existing=True))).all() if choices and collection.deletion_batch_id is not None else []
    if {quest.id for _, quest in rows} != set(choices):
        raise HTTPException(409, "A selected membership is unavailable. Reload the review.")
    for _, quest in rows:
        choice = choices[quest.id]
        if quest.is_deleted or quest.collection_id == collection_id:
            raise HTTPException(409, "A selected task cannot be moved by this restore. Reload the review.")
        if quest.hlc_timestamp != choice.expected_revision or quest.collection_id != choice.expected_collection_id:
            raise HTTPException(409, "A selected task changed. Reload the review and retain your choices.")
    await hold_browser_authority(db)
    now = utc_now()
    collection.is_deleted = False
    collection.deletion_batch_id = None
    for _, quest in rows:
        quest.collection_id = collection_id
    stamp_sync_cohort([collection, *(quest for _, quest in rows)], now)
    receipt = CollectionRestoreReceipt(operation_id=payload.operation_id, collection_id=collection_id,
        restored_revision=collection.hlc_timestamp, reattached_quest_ids=[quest.id for _, quest in rows])
    db.add(BrowserOperationReceipt(user_id=actor, operation_id=operation_id,
        request_hash=fingerprint, response_json=receipt.model_dump_json()))
    try:
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Restore could not be confirmed. Keep the original request for retry.") from None
    return receipt
