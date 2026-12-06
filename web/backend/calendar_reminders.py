"""Calendar reminder configuration and scheduler projection share one transaction."""
import json
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CalendarEvent, CalendarEventReminder, NotificationEvent, Vault, utc_now
from backend.sync_utils import generate_server_hlc, stamp_sync_record as _stamp


async def validate_synced_reminder(db: AsyncSession, existing: CalendarEventReminder | None, payload: dict) -> None:
    from backend.api.v1.calendar_events import _parse_utc_response, _validate_reminder_type

    values = {**(existing.model_dump() if existing else {}), **payload}
    try:
        event_id = UUID(str(values.get('event_id')))
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, 'Invalid reminder event_id.') from exc
    if existing is not None and event_id != existing.event_id:
        raise HTTPException(400, 'A reminder cannot be reassigned to another event.')
    event = (await db.execute(select(CalendarEvent).where(CalendarEvent.id == event_id).with_for_update())).scalar_one_or_none()
    if event is None or (event.is_deleted and values.get('is_deleted') is not True):
        raise HTTPException(404, 'Calendar event is unavailable for reminders.')
    vault = await db.get(Vault, event.vault_id)
    if vault is None or vault.is_deleted or vault.vault_type != 'cloud':
        raise HTTPException(404, 'Cloud vault is unavailable for reminders.')
    offset = values.get('offset_minutes')
    if type(offset) is not int or not 0 <= offset <= 2_147_483_647:
        raise HTTPException(400, 'offset_minutes must be a nonnegative integer.')
    reminder_type = values.get('reminder_type', 'notification')
    if not isinstance(reminder_type, str):
        raise HTTPException(400, 'Invalid reminder_type.')
    comparable = {**values, 'event_id': event_id}
    unchanged_legacy = existing is not None and all(comparable.get(field) == getattr(existing, field)
        for field in ('event_id', 'offset_minutes', 'reminder_type', 'remind_at', 'is_deleted'))
    # Old clients may preserve or tombstone unsupported records, never create/rearm them.
    _validate_reminder_type(reminder_type, allow_legacy=values.get('is_deleted') is True or unchanged_legacy)
    remind_at = values.get('remind_at')
    if not isinstance(remind_at, str):
        raise HTTPException(400, 'remind_at must be a UTC timestamp.')
    _parse_utc_response(remind_at, 'remind_at')
    from backend.api.v1.calendar_events import _compute_remind_at
    _compute_remind_at(event.start_time, offset)
    for field in ('is_triggered', 'is_deleted'):
        if field in values and type(values[field]) is not bool:
            raise HTTPException(400, f'{field} must be a boolean.')
    if values.get('is_triggered', False) != (existing.is_triggered if existing else False):
        raise HTTPException(400, 'Reminder trigger state is managed by the scheduler.')
    if existing and existing.is_deleted and values.get('is_deleted') is not True:
        raise HTTPException(400, 'Deleted reminders cannot be implicitly restored. Create a new reminder.')


async def adopt_legacy_reminders(db: AsyncSession, event: CalendarEvent) -> None:
    """Retain REST-era IDs and cancellation state without resurrecting tombstones."""
    from backend.api.v1.calendar_events import _calendar_notification_metadata, _notification_datetime_response

    jobs = (await db.execute(select(NotificationEvent).where(
        NotificationEvent.source_module == 'calendar', NotificationEvent.source_entity_id == event.id,
    ))).scalars().all()
    existing_ids = set((await db.execute(select(CalendarEventReminder.id).where(
        CalendarEventReminder.event_id == event.id,
    ))).scalars().all())
    for job in jobs:
        if job.id in existing_ids:
            continue
        offset, reminder_type = _calendar_notification_metadata(job)
        if type(offset) is not int or offset < 0:
            continue
        db.add(CalendarEventReminder(id=job.id, event_id=event.id,
            remind_at=_notification_datetime_response(job.fire_at), offset_minutes=offset,
            reminder_type=reminder_type, is_triggered=job.status == 'fired',
            is_deleted=job.is_deleted or event.is_deleted or job.status == 'cancelled',
            hlc_timestamp=generate_server_hlc(), created_at=job.created_at, updated_at=utc_now()))
    await db.flush()


async def next_reminder_start(db: AsyncSession, event: CalendarEvent, after: datetime | None = None) -> datetime | None:
    from backend.api.v1.calendar_events import _iter_series_starts, _parse_utc_response, _occurrence_start_key

    start = _parse_utc_response(event.start_time, 'event.start_time')
    if not event.recurrence_rule:
        return start if after is None or start > after else None
    # Match Calendar: exception records (including cancellations) replace root slots.
    prefix = f'recurrence-exception:{event.id}:'
    external_ids = (await db.execute(select(CalendarEvent.external_id).where(
        CalendarEvent.vault_id == event.vault_id, CalendarEvent.external_id.like(f'{prefix}%'),
    ))).scalars().all()
    excluded = {external_id[len(prefix):] for external_id in external_ids}
    for candidate in _iter_series_starts(event):
        if (after is None or candidate > after) and _occurrence_start_key(candidate) not in excluded:
            return candidate
    return None


async def project_reminder(db: AsyncSession, event: CalendarEvent, reminder: CalendarEventReminder, *, rearm: bool = False) -> None:
    from backend.api.v1.calendar_events import _calendar_notification_payload, _to_utc_response

    now = utc_now()
    job = await db.get(NotificationEvent, reminder.id)
    if job is not None and (job.source_module != 'calendar' or job.source_entity_id != event.id):
        raise HTTPException(400, 'Reminder identity conflicts with another notification.')
    if event.is_deleted or reminder.is_deleted:
        from backend.push_delivery import cancel_unsent_deliveries
        await cancel_unsent_deliveries(db, reminder.id, now)
        if job is not None and job.status == 'scheduled':
            job.status = 'cancelled'
            _stamp(job, now)
        return
    payload = json.loads(_calendar_notification_payload(event, reminder.offset_minutes, reminder.reminder_type))
    schedule = {'start_time': event.start_time, 'recurrence_rule': event.recurrence_rule, 'timezone': event.timezone,
        'offset_minutes': reminder.offset_minutes, 'reminder_type': reminder.reminder_type}
    payload['schedule'] = schedule
    payload['reminder_id'] = str(reminder.id)
    try:
        previous = json.loads(job.payload) if job else {}
    except (ValueError, TypeError):
        previous = {}
    schedule_changed = previous.get('schedule') not in (None, schedule)
    if job is not None and (rearm or schedule_changed):
        from backend.push_delivery import cancel_unsent_deliveries
        await cancel_unsent_deliveries(db, reminder.id, now)
    if job is None or rearm or schedule_changed:
        start = await next_reminder_start(db, event)
    elif job.status == 'scheduled':
        current_start = (job.fire_at + timedelta(minutes=reminder.offset_minutes)).replace(tzinfo=timezone.utc)
        start = await next_reminder_start(db, event, current_start - timedelta(microseconds=1))
    else:
        start = None
    if start is None and job is None:
        if not reminder.is_triggered:
            reminder.is_triggered = True
            _stamp(reminder, now)
        return
    if job is None:
        job = NotificationEvent(id=reminder.id, vault_id=event.vault_id, source_module='calendar', source_entity_id=event.id,
            fire_at=(start - timedelta(minutes=reminder.offset_minutes)).replace(tzinfo=None),
            status='scheduled', payload='{}', hlc_timestamp=generate_server_hlc())
        db.add(job)
    if start is not None:
        fire_at = (start - timedelta(minutes=reminder.offset_minutes)).replace(tzinfo=None)
        if fire_at != job.fire_at or rearm or schedule_changed:
            job.fire_at = fire_at
            job.status = 'scheduled'
            job.is_read = False
            job.is_dismissed = False
            reminder.is_triggered = False
        remind_at = _to_utc_response(fire_at.replace(tzinfo=timezone.utc))
        if reminder.remind_at != remind_at:
            reminder.remind_at = remind_at
            _stamp(reminder, now)
    elif job.status == 'scheduled':
        job.status = 'cancelled'
    encoded = json.dumps(payload, separators=(',', ':'), sort_keys=True)
    priority = 'normal' if reminder.reminder_type == 'notification' else 'low'
    if job.payload != encoded or job.priority != priority or job in db.dirty:
        job.payload = encoded
        job.priority = priority
        _stamp(job, now)


async def refresh_event_reminders(db: AsyncSession, event: CalendarEvent, *, rearm_ids: set[UUID] | None = None) -> None:
    await adopt_legacy_reminders(db, event)
    reminders = (await db.execute(select(CalendarEventReminder).where(CalendarEventReminder.event_id == event.id))).scalars().all()
    for reminder in reminders:
        await project_reminder(db, event, reminder, rearm=reminder.id in (rearm_ids or set()))


async def reconcile_calendar_reminders(db: AsyncSession) -> None:
    """Authorized per-account reconciliation repairs already-synced and legacy records."""
    event_ids = set((await db.execute(select(CalendarEventReminder.event_id).where(
        CalendarEventReminder.is_deleted.is_(False), CalendarEventReminder.is_triggered.is_(False),
        ~select(NotificationEvent.id).where(NotificationEvent.id == CalendarEventReminder.id).exists(),
    ))).scalars().all())
    event_ids.update((await db.execute(select(NotificationEvent.source_entity_id).where(
        NotificationEvent.source_module == 'calendar',
        ~select(CalendarEventReminder.id).where(CalendarEventReminder.id == NotificationEvent.id).exists(),
    ))).scalars().all())
    for event_id in sorted(event_ids, key=str):
        event = (await db.execute(select(CalendarEvent).where(CalendarEvent.id == event_id).with_for_update())).scalar_one_or_none()
        if event is not None:
            await refresh_event_reminders(db, event)


async def find_reminder(db: AsyncSession, reminder_id: UUID) -> CalendarEventReminder:
    reminder = await db.get(CalendarEventReminder, reminder_id)
    if reminder is None:
        job = await db.get(NotificationEvent, reminder_id)
        if job is not None and job.source_module == 'calendar':
            event = (await db.execute(select(CalendarEvent).where(CalendarEvent.id == job.source_entity_id).with_for_update())).scalar_one_or_none()
            if event is not None:
                await adopt_legacy_reminders(db, event)
                reminder = await db.get(CalendarEventReminder, reminder_id)
    if reminder is None or reminder.is_deleted:
        raise HTTPException(404, 'Event reminder not found.')
    return reminder
