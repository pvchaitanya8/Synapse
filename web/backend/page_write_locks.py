"""Shared parent-before-child lock order for page editing and restoration."""
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Block, Page, PageVersion


async def lock_page(
    db: AsyncSession, page_id: UUID, *, allow_deleted: bool = False, vault_id: UUID | None = None,
) -> Page:
    query = select(Page).where(Page.id == page_id)
    if vault_id is not None:
        query = query.where(Page.vault_id == vault_id)
    page = (await db.execute(query.with_for_update()
        .execution_options(populate_existing=True))).scalar_one_or_none()
    if page is None or page.is_deleted and not allow_deleted:
        raise HTTPException(404, 'Page is unavailable. Restore it through Trash before editing.')
    return page


async def lock_block(
    db: AsyncSession, block_id: UUID, *, deleting: bool = False, vault_id: UUID | None = None,
) -> Block:
    parent_id = (await db.execute(select(Block.page_id).where(Block.id == block_id))).scalar_one_or_none()
    if parent_id is None:
        raise HTTPException(404, 'Block not found.')
    await lock_page(db, parent_id, allow_deleted=deleting, vault_id=vault_id)
    block = (await db.execute(select(Block).where(Block.id == block_id, Block.is_deleted.is_(False))
        .with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if block is None:
        raise HTTPException(404, 'Block not found.')
    return block


async def lock_sync_page_parents(db: AsyncSession, items, models, normalize, parse_payload) -> None:
    parents: set[UUID] = set()
    children: dict[type, set[UUID]] = {}
    for item in items:
        model = models.get(normalize(item.entity_type))
        if model not in {Page, Block, PageVersion}:
            continue
        try:
            entity_id = UUID(item.entity_id)
            payload = parse_payload(item.payload)
        except (ValueError, TypeError, HTTPException):
            continue
        if model is Page:
            parents.add(entity_id)
        else:
            children.setdefault(model, set()).add(entity_id)
            try:
                if payload.get('page_id'):
                    parents.add(UUID(str(payload['page_id'])))
            except (ValueError, TypeError):
                pass
    for model, entity_ids in children.items():
        parents.update((await db.execute(select(model.page_id).where(model.id.in_(entity_ids)))).scalars().all())
    # Sorting protects reverse-order multi-page batches from parent lock cycles.
    if parents:
        await db.execute(select(Page.id).where(Page.id.in_(parents)).order_by(Page.id).with_for_update())
