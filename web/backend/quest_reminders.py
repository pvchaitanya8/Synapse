"""Quest reminder configuration and scheduler projection share a transaction."""
import json
import logging
import math
from datetime import datetime, timezone
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import and_, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import NotificationEvent, Quest, QuestReminder, Vault, utc_now
from backend.sync_utils import generate_server_hlc, stamp_sync_record

logger = logging.getLogger(__name__)


def reminder_instant(value: str) -> datetime:
    if not isinstance(value, str):
        raise HTTPException(400, 'remind_at must be an ISO 8601 datetime with a timezone.')
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            raise ValueError('Missing timezone')
        return parsed.astimezone(timezone.utc).replace(tzinfo=None)
    except (ValueError, OverflowError) as exc:
        raise HTTPException(400, 'remind_at must be an ISO 8601 datetime with a timezone.') from exc


def validate_reminder_type(value: str, *, allow_legacy: bool = False) -> None:
    if not isinstance(value, str):
        raise HTTPException(400, 'Invalid reminder_type. Choose notification.')
    if value == 'email' and not allow_legacy:
        raise HTTPException(422, 'Email reminders are unavailable. Choose a notification reminder.')
    if value not in {'notification', 'email'}:
        raise HTTPException(400, 'Invalid reminder_type. Choose notification.')


async def validate_synced_reminder(db: AsyncSession, existing: QuestReminder | None, payload: dict) -> None:
    values = {**(existing.model_dump() if existing else {}), **payload}
    try:
        quest_id = UUID(str(values.get('quest_id')))
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, 'Invalid reminder quest_id.') from exc
    if existing is not None and quest_id != existing.quest_id:
        raise HTTPException(400, 'A reminder cannot be reassigned to another Quest.')
    quest = (await db.execute(select(Quest).where(Quest.id == quest_id).with_for_update())).scalar_one_or_none()
    if quest is None or (quest.is_deleted or quest.status == 'done') and values.get('is_deleted') is not True:
        raise HTTPException(404, 'Active Quest is unavailable for reminders.')
    vault = await db.get(Vault, quest.vault_id)
    if vault is None or vault.is_deleted or vault.vault_type != 'cloud':
        raise HTTPException(404, 'Cloud vault is unavailable for reminders.')
    for field in ('is_triggered', 'is_deleted'):
        if field in values and type(values[field]) is not bool:
            raise HTTPException(400, f'{field} must be a boolean.')
    deleting = values.get('is_deleted') is True
    if not deleting and values.get('is_triggered', False) != (existing.is_triggered if existing else False):
        raise HTTPException(400, 'Reminder trigger state is managed by the scheduler.')
    if deleting and existing is not None:
        payload['is_triggered'] = existing.is_triggered
    unchanged = existing is not None and all(values.get(field) == getattr(existing, field)
        for field in ('remind_at', 'reminder_type', 'is_deleted'))
    validate_reminder_type(values.get('reminder_type', 'notification'),
        allow_legacy=values.get('is_deleted') is True or unchanged)
    if not unchanged and values.get('is_deleted') is not True:
        reminder_instant(values.get('remind_at'))
    if existing is None:
        reminder_instant(values.get('remind_at'))
    if existing and existing.is_deleted and values.get('is_deleted') is not True:
        raise HTTPException(400, 'Deleted reminders cannot be implicitly restored. Create a new reminder.')
    payload['quest_id'] = quest_id


async def adopt_legacy_reminders(db: AsyncSession, quest: Quest) -> None:
    """Retain REST-era IDs, fired history and cancellation without resurrection."""
    from backend.api.v1.quests import _datetime_to_response
    jobs = (await db.execute(select(NotificationEvent).where(
        NotificationEvent.source_module == 'quests', NotificationEvent.source_entity_id == quest.id,
    ))).scalars().all()
    for job in jobs:
        configuration = await db.get(QuestReminder, job.id)
        if configuration is not None:
            if configuration.quest_id != quest.id:
                raise HTTPException(400, 'Reminder identity conflicts with another Quest.')
            continue
        try:
            payload = json.loads(job.payload)
        except (ValueError, TypeError):
            payload = {}
        reminder_type = payload.get('reminder_type') if isinstance(payload, dict) else None
        if reminder_type not in {'notification', 'email'}:
            # REST previously encoded email only as low priority. Preserve it, never send push.
            reminder_type = 'email' if job.priority == 'low' else 'notification'
        db.add(QuestReminder(id=job.id, quest_id=quest.id, remind_at=_datetime_to_response(job.fire_at),
            reminder_type=reminder_type, is_triggered=job.status == 'fired',
            is_deleted=job.is_deleted or job.status == 'cancelled' or quest.is_deleted or quest.status == 'done',
            hlc_timestamp=generate_server_hlc(), created_at=job.created_at, updated_at=utc_now()))
    await db.flush()


async def project_reminder(db: AsyncSession, quest: Quest, reminder: QuestReminder) -> None:
    from backend.api.v1.quests import _quest_notification_payload
    from backend.push_delivery import cancel_unsent_deliveries
    now = utc_now()
    job = await db.get(NotificationEvent, reminder.id)
    if job is not None and (job.source_module != 'quests' or job.source_entity_id != quest.id):
        raise HTTPException(400, 'Reminder identity conflicts with another notification.')
    cancelled = quest.is_deleted or quest.status == 'done' or reminder.is_deleted
    unsupported = reminder.reminder_type != 'notification'
    if cancelled or unsupported:
        await cancel_unsent_deliveries(db, reminder.id, now)
        if cancelled and not reminder.is_deleted:
            reminder.is_deleted = True
            stamp_sync_record(reminder, now)
        if job is not None and job.status == 'fired' and not reminder.is_triggered:
            reminder.is_triggered = True
            stamp_sync_record(reminder, now)
        if job is not None and job.status == 'scheduled':
            job.status = 'cancelled'
            stamp_sync_record(job, now)
        return
    try:
        fire_at = reminder_instant(reminder.remind_at)
    except HTTPException:
        # Preserve malformed legacy data for explicit correction/deletion; never dispatch it.
        await cancel_unsent_deliveries(db, reminder.id, now)
        if job is not None and job.status == 'scheduled':
            job.status = 'cancelled'
            stamp_sync_record(job, now)
        logger.warning('Quest reminder %s has an invalid legacy schedule; scheduling is disabled.', reminder.id)
        return
    payload = json.loads(_quest_notification_payload(quest))
    payload.update({'reminder_id': str(reminder.id), 'reminder_type': reminder.reminder_type})
    schedule_changed = job is not None and (fire_at != job.fire_at or job.priority != 'normal')
    try:
        previous = json.loads(job.payload) if job else {}
    except (ValueError, TypeError):
        previous = {}
    previous = previous if isinstance(previous, dict) else {}
    offset = previous.get('reminder_offset_seconds')
    from backend.api.v1.quests import _parse_datetime
    same_due = previous.get('quest_due_date') == quest.due_date
    if not same_due and isinstance(previous.get('quest_due_date'), str) and isinstance(quest.due_date, str):
        try:
            same_due = _parse_datetime(previous['quest_due_date'], 'due_date') == _parse_datetime(quest.due_date, 'due_date')
        except HTTPException:
            same_due = False
    if not (not schedule_changed and same_due
            and type(offset) in (int, float) and math.isfinite(offset)):
        try:
            offset = (fire_at - _parse_datetime(quest.due_date, 'due_date')).total_seconds() if quest.due_date else None
        except HTTPException:
            offset = None
    anchor = previous.get('recurrence_anchor') if not schedule_changed else None
    if quest.due_date:
        anchor = quest.due_date
    elif job is None or schedule_changed:
        anchor = reminder.remind_at
    payload.update({'quest_due_date': quest.due_date, 'reminder_offset_seconds': offset,
        'recurrence_anchor': anchor})
    encoded = json.dumps(payload, separators=(',', ':'), sort_keys=True)
    if job is None:
        db.add(NotificationEvent(id=reminder.id, vault_id=quest.vault_id, source_module='quests', source_entity_id=quest.id,
            fire_at=fire_at, status='fired' if reminder.is_triggered else 'scheduled', payload=encoded,
            hlc_timestamp=generate_server_hlc(), updated_at=now))
        return
    if schedule_changed:
        await cancel_unsent_deliveries(db, reminder.id, now)
        job.fire_at = fire_at
        job.status = 'scheduled'
        job.is_read = False
        job.is_dismissed = False
        if reminder.is_triggered:
            reminder.is_triggered = False
            stamp_sync_record(reminder, now)
    elif job.status == 'fired' and not reminder.is_triggered:
        reminder.is_triggered = True
        stamp_sync_record(reminder, now)
    elif job.status == 'cancelled' and not reminder.is_deleted:
        reminder.is_deleted = True
        stamp_sync_record(reminder, now)
    elif job.status == 'scheduled' and reminder.is_triggered:
        await cancel_unsent_deliveries(db, reminder.id, now)
        job.status = 'fired'
        stamp_sync_record(job, now)
    # Identical metadata refreshes never rearm fired/cancelled/dismissed jobs.
    if schedule_changed or job.payload != encoded:
        job.payload = encoded
        job.priority = 'normal'
        stamp_sync_record(job, now)


async def refresh_quest_reminders(db: AsyncSession, quest: Quest) -> None:
    await adopt_legacy_reminders(db, quest)
    reminders = (await db.execute(select(QuestReminder).where(QuestReminder.quest_id == quest.id))).scalars().all()
    for reminder in reminders:
        await project_reminder(db, quest, reminder)


async def reconcile_quest_reminders(db: AsyncSession) -> None:
    """Repair authorized legacy and previously synced configurations before scheduling."""
    ids = set((await db.execute(select(QuestReminder.quest_id).where(
        QuestReminder.is_deleted.is_(False), QuestReminder.reminder_type == 'notification',
        ~select(NotificationEvent.id).where(NotificationEvent.id == QuestReminder.id).exists(),
    ))).scalars().all())
    ids.update((await db.execute(select(NotificationEvent.source_entity_id).where(
        NotificationEvent.source_module == 'quests',
        ~select(QuestReminder.id).where(QuestReminder.id == NotificationEvent.id).exists(),
    ))).scalars().all())
    ids.update((await db.execute(select(QuestReminder.quest_id).join(
        NotificationEvent, NotificationEvent.id == QuestReminder.id,
    ).where(NotificationEvent.source_module == 'quests', or_(
        and_(NotificationEvent.status == 'cancelled', QuestReminder.is_deleted.is_(False)),
        and_(NotificationEvent.status == 'fired', QuestReminder.is_triggered.is_(False)),
        and_(NotificationEvent.status == 'scheduled', QuestReminder.is_deleted.is_(True)),
        and_(NotificationEvent.status == 'scheduled', QuestReminder.is_triggered.is_(True)),
        and_(NotificationEvent.status == 'scheduled', QuestReminder.reminder_type != 'notification'),
    )))).scalars().all())
    ids.update((await db.execute(select(QuestReminder.quest_id).join(Quest, Quest.id == QuestReminder.quest_id).where(
        QuestReminder.is_deleted.is_(False), or_(Quest.is_deleted.is_(True), Quest.status == 'done'),
    ))).scalars().all())
    for quest_id in sorted(ids, key=str):
        quest = (await db.execute(select(Quest).where(Quest.id == quest_id).with_for_update())).scalar_one_or_none()
        if quest is not None:
            await refresh_quest_reminders(db, quest)


async def find_reminder(db: AsyncSession, reminder_id: UUID) -> tuple[Quest, QuestReminder]:
    quest_id = (await db.execute(select(QuestReminder.quest_id).where(QuestReminder.id == reminder_id))).scalar_one_or_none()
    if quest_id is None:
        quest_id = (await db.execute(select(NotificationEvent.source_entity_id).where(
            NotificationEvent.id == reminder_id, NotificationEvent.source_module == 'quests',
        ))).scalar_one_or_none()
    quest = (await db.execute(select(Quest).where(Quest.id == quest_id).with_for_update())).scalar_one_or_none()
    if quest is None or quest.is_deleted:
        raise HTTPException(404, 'Quest reminder not found.')
    await adopt_legacy_reminders(db, quest)
    reminder = await db.get(QuestReminder, reminder_id)
    if reminder is None or reminder.is_deleted:
        raise HTTPException(404, 'Quest reminder not found.')
    return quest, reminder
