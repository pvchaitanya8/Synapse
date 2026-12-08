"""Validate offline native completion batches before the shared atomic sync owner writes."""
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlmodel import select

from backend.db.models import Quest, QuestReminder
from backend.quest_completion import authorized_quest, reminder_revisions
from backend.recovery import EDITABLE, validate_recovery_write


class CompletionMetadata(BaseModel):
    model_config = ConfigDict(extra='forbid')
    version: int = Field(ge=1, le=1)
    expected_reminders: dict[UUID, str] = Field(max_length=1000)
    next_quest_id: UUID | None
    reminder_sources: dict[UUID, UUID] = Field(max_length=1000)


async def validate_completion_batch(db, body, user_id) -> tuple[UUID, str, UUID | None, bool] | None:
    from backend.api.v1.sync import _parse_payload, _normalize_entity_type
    from backend.api.v1.quests import _parse_datetime, _next_due_date
    from backend.quest_reminders import adopt_legacy_reminders, reminder_instant
    from backend.quest_completion_effects import retained_successor

    roots = [item for item in body.items if item.operation == 'COMPLETE_QUEST']
    marked = [item for item in body.items if '_quest_completion' in _parse_payload(item.payload)]
    if not roots and not marked:
        return
    if not body.atomic or len(roots) != 1 or marked != roots or body.items[0] is not roots[0]:
        raise HTTPException(422, 'Quest completion requires one marked parent in an atomic batch.')
    root = roots[0]
    if _normalize_entity_type(root.entity_type) != 'quest' or root.recovery:
        raise HTTPException(422, 'Quest completion cannot use generic recovery.')
    payload = dict(_parse_payload(root.payload))
    try:
        metadata = CompletionMetadata.model_validate(payload.pop('_quest_completion'))
        quest_id = UUID(root.entity_id)
    except (ValidationError, ValueError, KeyError) as exc:
        raise HTTPException(422, 'Quest completion metadata is invalid.') from exc
    quest = await authorized_quest(db, quest_id, user_id, lock=True)
    if quest.is_deleted or quest.status == 'done' or quest.hlc_timestamp != root.expected_hlc:
        raise HTTPException(409, 'Quest changed. Review the saved version before completing it.')
    await adopt_legacy_reminders(db, quest)
    expected = {str(key): value for key, value in metadata.expected_reminders.items()}
    if await reminder_revisions(db, quest_id) != expected:
        raise HTTPException(409, 'Reminders changed. Review them before completing this quest.')
    allowed = EDITABLE['Quest']
    if not isinstance(payload.get('created_at'), str):
        raise HTTPException(422, 'Completion requires a valid creation timestamp.')
    if payload.get('status') != 'done' or payload.get('is_deleted') is not False \
            or str(payload.get('id')) != str(quest.id) or str(payload.get('vault_id')) != str(quest.vault_id) \
            or _parse_datetime(payload.get('created_at', ''), 'created_at') != quest.created_at:
        raise HTTPException(422, 'Completion cannot change task identity or lifecycle history.')
    values = await validate_recovery_write(db, Quest, quest, {key: value for key, value in payload.items() if key in allowed}, user_id)
    if not values['title'].strip():
        raise HTTPException(422, 'Task title cannot be blank.')
    for field in ('start_date', 'due_date', 'completed_at'):
        if payload.get(field) is not None:
            if not isinstance(payload[field], str):
                raise HTTPException(422, f'{field} must be an ISO 8601 datetime.')
            _parse_datetime(payload[field], field)
    if payload.get('completed_at') is None:
        raise HTTPException(422, 'Completion requires its completed time.')
    completed = Quest.model_validate(values)
    retained = await retained_successor(db, completed)
    next_due, next_rule = _next_due_date(completed.due_date, completed.rrule) \
        if completed.due_date and completed.rrule else (None, None)
    next_id = str(metadata.next_quest_id) if metadata.next_quest_id else None
    if retained is not None and (metadata.next_quest_id != retained.id or metadata.reminder_sources):
        # Old clients may have planned a fresh occurrence before learning about
        # Web Undo/Keep. Reject the entire batch; never silently drop its writes.
        raise HTTPException(409, 'A kept next occurrence already exists. Refresh the task before completing it.')
    if retained is None and bool(next_due and next_rule) != bool(next_id):
        raise HTTPException(422, 'The completion must contain exactly its next bounded occurrence.')
    expected_ids = {str(quest_id), *expected, *(str(key) for key in metadata.reminder_sources)}
    if next_id and retained is None:
        expected_ids.add(next_id)
    if len({item.entity_id for item in body.items}) != len(body.items) \
            or {item.entity_id for item in body.items} != expected_ids:
        raise HTTPException(422, 'Completion contains missing, duplicate or unrelated entities.')
    for item in body.items:
        if 'expected_hlc' not in item.model_fields_set or item.recovery:
            raise HTTPException(422, 'Every completion member requires its original revision.')
    rows = {item.entity_id: (item, dict(_parse_payload(item.payload))) for item in body.items}
    if next_id and retained is None:
        item, following = rows[next_id]
        if _normalize_entity_type(item.entity_type) != 'quest' or item.operation != 'UPSERT' or item.expected_hlc is not None:
            raise HTTPException(422, 'The next occurrence must be a new Quest.')
        expected_fields = {key: payload.get(key) for key in allowed}
        expected_fields.update(status='todo', start_date=None, my_day_date=None, rrule=next_rule)
        expected_fields.pop('ordering_index', None)
        expected_fields.pop('due_date', None)
        if any(following.get(key) != value for key, value in expected_fields.items()) \
                or str(following.get('id')) != next_id or str(following.get('vault_id')) != str(quest.vault_id) \
                or following.get('is_deleted') is not False or following.get('completed_at') is not None \
                or not isinstance(following.get('due_date'), str) \
                or _parse_datetime(following.get('due_date', ''), 'due_date') != _parse_datetime(next_due, 'due_date'):
            raise HTTPException(422, 'The next occurrence must preserve task fields and its authoritative schedule.')
    reminders = (await db.execute(select(QuestReminder).where(
        QuestReminder.quest_id == quest_id, QuestReminder.is_deleted.is_(False),
    ))).scalars().all()
    sources = {str(new_id): str(old_id) for new_id, old_id in metadata.reminder_sources.items()}
    eligible = {str(row.id): row for row in reminders if row.reminder_type == 'notification'} \
        if next_id and retained is None else {}
    if len(sources.values()) != len(set(sources.values())) or set(sources.values()) != set(eligible):
        raise HTTPException(422, 'Completion must preserve every independent supported reminder.')
    for old in reminders:
        item, cancelled = rows[str(old.id)]
        unchanged = old.model_dump(mode='json')
        if _normalize_entity_type(item.entity_type) != 'quest_reminder' or item.operation != 'DELETE' \
                or item.expected_hlc != old.hlc_timestamp or cancelled.get('is_deleted') is not True \
                or not isinstance(cancelled.get('created_at'), str) \
                or _parse_datetime(cancelled.get('created_at', ''), 'created_at') != old.created_at \
                or any(cancelled.get(key) != value for key, value in unchanged.items()
                    if key not in {'is_deleted', 'hlc_timestamp', 'updated_at', 'created_at'}):
            raise HTTPException(422, 'Completion cancellation cannot edit existing reminders.')
    for new_id, old_id in sources.items():
        item, following = rows[new_id]
        old = eligible[old_id]
        offset = reminder_instant(old.remind_at) - _parse_datetime(quest.due_date, 'due_date')
        target = _parse_datetime(next_due, 'due_date') + offset
        if _normalize_entity_type(item.entity_type) != 'quest_reminder' or item.operation != 'UPSERT' \
                or item.expected_hlc is not None or str(following.get('id')) != new_id or str(following.get('quest_id')) != next_id \
                or following.get('reminder_type') != 'notification' or following.get('is_deleted') is not False \
                or following.get('is_triggered') is not False or reminder_instant(following.get('remind_at')) != target:
            raise HTTPException(422, 'The next reminder must preserve its configured due-date offset.')
    return quest.id, quest.status, metadata.next_quest_id, retained is None
