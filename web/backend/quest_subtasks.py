"""Quest step validation shared by REST, sync and reviewed writes."""
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Quest, QuestSubtask, Vault


async def lock_sync_quest_parents(db: AsyncSession, items, models, normalize, parse_payload) -> None:
    from backend.db.models import QuestAttachment, QuestReminder
    parents: set[UUID] = set()
    for item in items:
        model = models.get(normalize(item.entity_type))
        if model not in {Quest, QuestSubtask, QuestReminder, QuestAttachment}:
            continue
        try:
            entity_id = UUID(item.entity_id)
            payload = parse_payload(item.payload)
        except (ValueError, TypeError, HTTPException):
            continue
        if model is Quest:
            parents.add(entity_id)
        else:
            saved_parent = (await db.execute(select(model.quest_id).where(model.id == entity_id))).scalar_one_or_none()
            if saved_parent is not None:
                parents.add(saved_parent)
            try:
                if payload.get('quest_id'):
                    parents.add(UUID(str(payload['quest_id'])))
            except (ValueError, TypeError):
                pass
    # Reverse-order batches must not lock one another's parent then child.
    if parents:
        await db.execute(select(Quest.id).where(Quest.id.in_(parents)).order_by(Quest.id).with_for_update())


async def lock_subtask_parent(db: AsyncSession, quest_id: UUID, *, deleting: bool = False) -> Quest:
    # Match parent deletion/restoration: parent first, then its child rows.
    quest = (await db.execute(select(Quest).where(Quest.id == quest_id)
        .with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if quest is None or quest.is_deleted and not deleting:
        raise HTTPException(404, 'Quest is unavailable. Restore it through Trash before editing its steps.')
    vault = (await db.execute(select(Vault.id).where(
        Vault.id == quest.vault_id, Vault.is_deleted.is_(False), Vault.vault_type == 'cloud',
    ))).scalar_one_or_none()
    if vault is None:
        raise HTTPException(404, 'The original cloud vault is unavailable.')
    return quest


async def validate_synced_subtask(db: AsyncSession, existing: QuestSubtask | None, payload: dict, *, deleting: bool = False) -> None:
    for field in ('is_deleted', 'is_completed'):
        if field in payload and type(payload[field]) is not bool:
            raise HTTPException(422, f'{field} must be a boolean.')
    saved_parent = existing.quest_id if existing is not None else None
    try:
        proposed_parent = UUID(str(payload.get('quest_id', saved_parent)))
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, 'A valid parent Quest is required.') from exc
    if saved_parent is not None and saved_parent != proposed_parent:
        raise HTTPException(422, 'Quest steps cannot move between tasks.')
    deleting = deleting or payload.get('is_deleted') is True
    await lock_subtask_parent(db, proposed_parent, deleting=deleting)
    if existing is not None and existing.is_deleted and not deleting:
        raise HTTPException(409, 'This step is deleted. Restore its Quest through Trash before editing.')
    title = payload.get('title', existing.title if existing is not None else None)
    changed_title = existing is None or title != existing.title
    if changed_title and (not isinstance(title, str) or not title.strip()):
        raise HTTPException(422, 'Step title is required.')
