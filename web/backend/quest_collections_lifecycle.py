"""Vault-scoped collection lifecycle locks, acquired before receipts and entity rows."""
import hashlib
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Quest, QuestCollection, QuestCollectionDetachment, Vault, utc_now
from backend.sync_utils import hlc_compare, stamp_sync_record


async def lock_collection_lifecycle(db: AsyncSession, vault_id: UUID, *, deleting=False) -> None:
    # Shared writers remain concurrent. An exclusive collection deletion cannot
    # overtake validated assignments or produce a collection/quest lock inversion.
    key = int.from_bytes(hashlib.sha256(f'quest-collection-lifecycle:{vault_id}'.encode()).digest()[:8], 'big', signed=True)
    function = 'pg_advisory_xact_lock' if deleting else 'pg_advisory_xact_lock_shared'
    await db.execute(text(f'SELECT {function}(:key)'), {'key': key})


async def lock_entity_collection_lifecycle(db: AsyncSession, model, entity_id: UUID, *, deleting=False) -> None:
    vault_id = (await db.execute(select(model.vault_id).where(model.id == entity_id))).scalar_one_or_none()
    if vault_id is None:
        raise HTTPException(404, 'Quest or collection is unavailable.')
    await lock_collection_lifecycle(db, vault_id, deleting=deleting)


async def lock_sync_collection_lifecycles(db: AsyncSession, items, models, normalize, parse_payload) -> None:
    """Resolve authorized scopes before *any* batch receipt or row lock.

    Resolve both saved and proposed scopes; sorting avoids cross-vault batch
    inversions, and choosing the strongest mode avoids shared-lock upgrades.
    """
    scopes: dict[UUID, bool] = {}
    for item in items:
        model = models.get(normalize(item.entity_type))
        if model not in {Quest, QuestCollection}:
            continue
        try:
            entity_id = UUID(item.entity_id)
            payload = parse_payload(item.payload)
        except (ValueError, TypeError, HTTPException):
            continue  # Normal item validation supplies the rejection, not preflight.
        deleting = model is QuestCollection and (item.operation.upper() == 'DELETE' or payload.get('is_deleted') is True)
        saved_vault = (await db.execute(select(model.vault_id).where(model.id == entity_id))).scalar_one_or_none()
        candidates = {saved_vault} if saved_vault else set()
        try:
            if payload.get('vault_id'):
                candidates.add(UUID(str(payload['vault_id'])))
        except (ValueError, TypeError):
            pass
        for vault_id in candidates:
            # Forced RLS prevents a guessed identity from locking another account.
            authorized = (await db.execute(select(Vault.id).where(Vault.id == vault_id))).scalar_one_or_none()
            if authorized is not None:
                scopes[vault_id] = scopes.get(vault_id, False) or deleting
    for vault_id in sorted(scopes, key=str):
        await lock_collection_lifecycle(db, vault_id, deleting=scopes[vault_id])


async def detach_deleted_collections(db: AsyncSession, collection_ids: set[UUID]) -> None:
    """Detach active and trashed tasks; never resurrect tasks or erase their fields."""
    if not collection_ids:
        return
    collections = (await db.execute(select(QuestCollection).where(
        QuestCollection.id.in_(collection_ids), QuestCollection.is_deleted.is_(True),
    ))).scalars().all()
    revisions = {row.id: row.hlc_timestamp for row in collections}
    if not revisions:
        return
    quests = (await db.execute(select(Quest).where(Quest.collection_id.in_(revisions))
        .order_by(Quest.id).with_for_update().execution_options(populate_existing=True))).scalars().all()
    now = utc_now()
    by_id = {row.id: row for row in collections}
    for quest in quests:
        collection = by_id[quest.collection_id]
        if hlc_compare(quest.hlc_timestamp, collection.hlc_timestamp) > 0:
            collection.hlc_timestamp = quest.hlc_timestamp
    # Both the tombstone and its projection must be visible after a client's
    # latest affected-task cursor, including supported ahead-of-server clocks.
    affected = {quest.collection_id for quest in quests}
    for collection_id in affected:
        stamp_sync_record(by_id[collection_id], now)
    for quest in quests:
        collection = by_id[quest.collection_id]
        collection_revision = collection.hlc_timestamp
        if hlc_compare(collection_revision, quest.hlc_timestamp) > 0:
            quest.hlc_timestamp = collection_revision
        quest.collection_id = None
        stamp_sync_record(quest, now)
        if collection.deletion_batch_id is not None:
            # One transaction contains the tombstone, detach and evidence. Do
            # not store a title/status/order snapshot that restore could replay.
            db.add(QuestCollectionDetachment(collection_id=collection.id,
                deletion_batch_id=collection.deletion_batch_id, quest_id=quest.id,
                vault_id=collection.vault_id, detached_revision=quest.hlc_timestamp, created_at=now))
