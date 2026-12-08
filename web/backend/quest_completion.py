"""Revision-checked, retryable completion of a cloud quest and its recurrence."""
import hashlib
import json
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, Quest, QuestReminder, QuestCompletionEffect, utc_now
from backend.db.session import get_db
from backend.recovery import cloud_vault_for, editable_fields, validate_recovery_write
from backend.schemas.quests import UpdateQuestRequest
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import stamp_sync_record
from backend.quest_collections_lifecycle import lock_entity_collection_lifecycle
from backend.quest_completion_effects import RewardBasis, active_effect, progression_summary, record_effect, retained_successor, successor_footprint
from backend.security.browser_session import hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute

router = APIRouter(tags=['quests'], route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])


class CompletionChanges(UpdateQuestRequest):
    model_config = ConfigDict(extra='forbid')
    status: Literal['done'] = 'done'


class CompletionRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    operation_id: UUID
    expected_revision: str = Field(min_length=1, max_length=200)
    expected_reminders: dict[UUID, str] = Field(max_length=1000)
    changes: CompletionChanges
    reward: RewardBasis | None = None


class CompletionAcknowledgment(BaseModel):
    operation_id: UUID
    quest_id: UUID
    completed_revision: str
    next_quest_id: UUID | None
    next_reminder_ids: list[UUID]


@router.get('/quests/{quest_id}/completion-review/{operation_id}')
async def completion_review_snapshot(quest_id: UUID, operation_id: UUID, response: Response,
    db: AsyncSession = Depends(get_db), user_id: UUID = Depends(get_current_user_id)) -> dict:
    """Authorized current data, never historical receipt data, for native reconciliation."""
    # Use the same receipt-before-parent lock order as completion writes.
    await authorized_quest(db, quest_id, user_id)
    await lock_entity_collection_lifecycle(db, Quest, quest_id)
    receipt = await existing_operation(db, user_id, f'quest-complete:{operation_id}')
    quest = await authorized_quest(db, quest_id, user_id, lock=True)
    acknowledgment = CompletionAcknowledgment.model_validate_json(receipt.response_json) if receipt else None
    if acknowledgment and acknowledgment.quest_id != quest_id:
        raise HTTPException(409, 'This operation belongs to a different quest.')
    quests = [quest]
    if acknowledgment and acknowledgment.next_quest_id:
        following = await authorized_quest(db, acknowledgment.next_quest_id, user_id, lock=True)
        if following.vault_id != quest.vault_id:
            raise HTTPException(409, 'The following quest belongs to another vault.')
        quests.append(following)
    reminders = (await db.execute(select(QuestReminder).where(
        QuestReminder.quest_id.in_([row.id for row in quests]),
    ).order_by(QuestReminder.id).with_for_update())).scalars().all()
    response.headers['Cache-Control'] = 'no-store'
    await hold_browser_authority(db)
    return {'quests': [row.model_dump(mode='json') for row in quests],
        'reminders': [row.model_dump(mode='json') for row in reminders],
        'acknowledgment': acknowledgment.model_dump(mode='json') if acknowledgment else None,
        'editable_fields': [field for field in editable_fields(Quest, quest) if field != 'status']}


async def authorized_quest(db: AsyncSession, quest_id: UUID, user_id: UUID, *, lock=False) -> Quest:
    statement = select(Quest).where(Quest.id == quest_id)
    if lock:
        statement = statement.with_for_update().execution_options(populate_existing=True)
    quest = (await db.execute(statement)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(404, 'Quest is unavailable.')
    await cloud_vault_for(db, quest, user_id)
    return quest


async def reminder_revisions(db: AsyncSession, quest_id: UUID) -> dict[str, str]:
    reminders = (await db.execute(select(QuestReminder).where(
        QuestReminder.quest_id == quest_id, QuestReminder.is_deleted.is_(False),
    ))).scalars().all()
    return {str(reminder.id): reminder.hlc_timestamp for reminder in reminders}


@router.get('/quests/{quest_id}/completion/{operation_id}')
async def inspect_completion(quest_id: UUID, operation_id: UUID, response: Response,
    db: AsyncSession = Depends(get_db), user_id: UUID = Depends(get_current_user_id)) -> dict:
    quest = await authorized_quest(db, quest_id, user_id)
    receipt = await existing_operation(db, user_id, f'quest-complete:{operation_id}')
    response.headers['Cache-Control'] = 'no-store'
    await hold_browser_authority(db)
    if receipt is not None:
        await hold_browser_authority(db)
        acknowledgment = CompletionAcknowledgment.model_validate_json(receipt.response_json)
        if acknowledgment.quest_id != quest_id:
            raise HTTPException(409, 'This operation belongs to a different quest.')
        return {'state': 'acknowledged', 'acknowledgment': acknowledgment.model_dump(mode='json')}
    return {'state': 'deleted' if quest.is_deleted else 'completed' if quest.status == 'done' else 'available',
        'revision': quest.hlc_timestamp, 'quest': quest.model_dump(mode='json'),
        'reminders': await reminder_revisions(db, quest_id)}


@router.post('/quests/{quest_id}/complete', response_model=CompletionAcknowledgment)
async def complete_quest(quest_id: UUID, payload: CompletionRequest,
    db: AsyncSession = Depends(get_db), user_id: UUID = Depends(get_current_user_id)) -> CompletionAcknowledgment:
    # Receipt lookup precedes lifecycle checks: an acknowledged retry cannot resurrect
    # a task deleted later. Reauthorization still runs on every request.
    await authorized_quest(db, quest_id, user_id)
    await lock_entity_collection_lifecycle(db, Quest, quest_id)
    operation_id = f'quest-complete:{payload.operation_id}'
    # Keep hashes of pre-ledger immutable pending requests byte-for-byte
    # compatible with the old validated request shape.
    hash_payload = payload.model_dump(mode='json', exclude={'reward'})
    if 'reward' in payload.model_fields_set:
        hash_payload['reward'] = payload.reward.model_dump(mode='json') if payload.reward else None
    digest = hashlib.sha256(json.dumps({'quest_id': str(quest_id),
        'request': hash_payload}, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    receipt = await existing_operation(db, user_id, operation_id)
    if receipt is not None:
        await hold_browser_authority(db)
        if receipt.request_hash != digest:
            raise HTTPException(409, 'Completion operation reused with different content.')
        return CompletionAcknowledgment.model_validate_json(receipt.response_json)
    quest = await authorized_quest(db, quest_id, user_id, lock=True)
    if quest.is_deleted or quest.status == 'done' or quest.hlc_timestamp != payload.expected_revision:
        raise HTTPException(409, 'Quest changed. Review the saved version before completing it.')
    from backend.quest_reminders import adopt_legacy_reminders
    from backend.api.v1.quests import _create_next_recurring_quest, _refresh_quest_notification_payload, _parse_datetime
    await adopt_legacy_reminders(db, quest)
    expected = {str(key): revision for key, revision in payload.expected_reminders.items()}
    if await reminder_revisions(db, quest_id) != expected:
        raise HTTPException(409, 'Reminders changed. Review them before completing this quest.')
    changes = payload.changes.model_dump(exclude_unset=True)
    changes['status'] = 'done'
    try:
        values = await validate_recovery_write(db, Quest, quest, changes, user_id)
    except ValidationError as exc:
        raise HTTPException(422, 'Quest fields are invalid.') from exc
    for key in ('start_date', 'due_date'):
        if values.get(key) is not None:
            _parse_datetime(values[key], key)
    now = utc_now()
    previous_status = quest.status
    try:
        for key, value in values.items():
            setattr(quest, key, value)
        stamp_sync_record(quest, now)
        following = await retained_successor(db, quest)
        created_successor = following is None
        if following is None:
            following = await _create_next_recurring_quest(db, quest, now)
        await _refresh_quest_notification_payload(db, quest, now)
        await db.flush()
        await record_effect(db, user_id, payload.operation_id, quest, previous_status, following, payload.reward or RewardBasis(),
                            created_successor=created_successor)
        next_reminders = await reminder_revisions(db, following.id) if following else {}
        acknowledgment = CompletionAcknowledgment(operation_id=payload.operation_id, quest_id=quest.id,
            completed_revision=quest.hlc_timestamp, next_quest_id=following.id if following else None,
            next_reminder_ids=[UUID(key) for key in next_reminders])
        db.add(BrowserOperationReceipt(user_id=user_id, operation_id=operation_id,
            request_hash=digest, response_json=acknowledgment.model_dump_json()))
        await db.commit()
        return acknowledgment
    except SQLAlchemyError as exc:
        await db.rollback()
        raise HTTPException(503, 'Completion could not be saved. Keep the original operation for retry.') from exc


class UndoCompletionRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    operation_id: UUID
    transition_id: UUID
    expected_revision: str = Field(min_length=1, max_length=200)
    successor_revision: str | None = Field(default=None, max_length=200)
    successor_action: Literal['remove_unchanged', 'keep'] = 'remove_unchanged'


async def locked_effect_context(db, quest_id, actor):
    quest = await authorized_quest(db, quest_id, actor)
    from backend.api.v1.page_quests import private_vault
    await private_vault(db, quest.vault_id, actor, write=True)
    await lock_entity_collection_lifecycle(db, Quest, quest_id, deleting=True)
    quest = await authorized_quest(db, quest_id, actor, lock=True)
    effect = await active_effect(db, quest_id)
    return quest, effect


async def effect_successor(db, effect):
    saved = json.loads(effect.effects_json)
    if saved['successor_id'] is None:
        return None, False
    following = (await db.execute(select(Quest).where(Quest.id == UUID(saved['successor_id']),
        Quest.vault_id == effect.vault_id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    changed = (following is None or following.is_deleted or following.status == 'done' or not saved['owns_successor']
        or await successor_footprint(db, following) != saved['successor'])
    return following, changed


@router.get('/quests/{quest_id}/completion-undo/review')
async def undo_review(quest_id: UUID, response: Response, db: AsyncSession = Depends(get_db),
                      actor: UUID = Depends(get_current_user_id)):
    quest, effect = await locked_effect_context(db, quest_id, actor)
    response.headers['Cache-Control'] = 'private, no-store'
    if effect is None or quest.is_deleted or quest.status != 'done' or quest.completed_at != effect.completed_at:
        await hold_browser_authority(db)
        return {'state': 'unavailable', 'reason': 'No matching recorded completion. Historical awards are not guessed.'}
    following, changed = await effect_successor(db, effect)
    await hold_browser_authority(db)
    return {'state': 'available', 'transition_id': effect.id, 'quest_id': quest.id,
        'revision': quest.hlc_timestamp, 'restore_status': effect.previous_status,
        'reward': json.loads(effect.rule_snapshot),
        'successor': {'id': following.id, 'title': following.title, 'revision': following.hlc_timestamp,
            'changed': changed, 'is_deleted': following.is_deleted} if following else None,
        'successor_missing': bool(json.loads(effect.effects_json)['successor_id']) and following is None,
        'reminder_notice': 'Cancelled or delivered reminders stay cancelled; undo does not send alerts again.'}


@router.post('/quests/{quest_id}/completion-undo')
async def undo_completion(quest_id: UUID, payload: UndoCompletionRequest,
                          db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    # Match the completion transaction's lifecycle→receipt→Quest row order.
    quest = await authorized_quest(db, quest_id, actor)
    from backend.api.v1.page_quests import private_vault
    await private_vault(db, quest.vault_id, actor, write=True)
    await lock_entity_collection_lifecycle(db, Quest, quest_id, deleting=True)
    digest = hashlib.sha256(json.dumps([str(quest_id), payload.model_dump(mode='json')],
        sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    operation = f'quest-undo:{payload.operation_id}'
    receipt = await existing_operation(db, actor, operation)
    quest = await authorized_quest(db, quest_id, actor, lock=True)
    if receipt is not None:
        await hold_browser_authority(db)
        if receipt.request_hash != digest or receipt.response_json is None:
            raise HTTPException(409, 'This undo operation was used for different changes.')
        return json.loads(receipt.response_json)
    effect = await active_effect(db, quest_id)
    if effect is None or effect.id != payload.transition_id or effect.user_id != actor \
            or quest.is_deleted or quest.status != 'done' or quest.completed_at != effect.completed_at \
            or quest.hlc_timestamp != payload.expected_revision:
        raise HTTPException(409, 'This completion changed. Review it again before undoing.')
    following, changed = await effect_successor(db, effect)
    if (following.hlc_timestamp if following else None) != payload.successor_revision:
        raise HTTPException(409, 'The next occurrence changed. Review it again.')
    if changed and payload.successor_action != 'keep':
        raise HTTPException(409, 'The next occurrence or its related work changed. Keep it explicitly to preserve that work.')
    await hold_browser_authority(db)
    try:
        now = utc_now()
        removed = None
        if following is not None and not following.is_deleted and payload.successor_action == 'remove_unchanged':
            from backend.api.v1.quests import sync_quest_trash_relations
            following.is_deleted = True
            stamp_sync_record(following, now)
            await sync_quest_trash_relations(db, following)
            removed = str(following.id)
        quest.status = effect.previous_status
        quest.completed_at = None
        stamp_sync_record(quest, now)
        effect.reversed_at = now
        effect.undo_operation_id = payload.operation_id
        effect.retained_successor = following is not None and not following.is_deleted and payload.successor_action == 'keep'
        result = {'operation_id': str(payload.operation_id), 'quest_id': str(quest.id),
            'transition_id': str(effect.id), 'revision': quest.hlc_timestamp,
            'reversed_xp': str(effect.award), 'removed_successor_id': removed}
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=operation, request_hash=digest,
            response_json=json.dumps(result, sort_keys=True)))
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, 'Undo could not be confirmed. Keep the original request for retry.') from None
    return result


@router.get('/progression/summary')
async def read_progression(response: Response, db: AsyncSession = Depends(get_db),
                           actor: UUID = Depends(get_current_user_id)):
    result = await progression_summary(db, actor)
    await hold_browser_authority(db)
    response.headers['Cache-Control'] = 'private, no-store'
    return result
