import asyncio
import json
import logging
import math
from calendar import monthrange
from datetime import datetime, timedelta, timezone
from uuid import UUID

from dateutil.tz import gettz
from sqlalchemy import or_, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CalendarEvent, CalendarEventReminder, CaptureItem, Habit, NotificationEvent, PushToken, Quest, QuestReminder, User, Vault
from backend.db.session import AsyncSessionLocal
from backend.security.rls import bind_rls_context
from backend.sync_utils import generate_server_hlc
from backend.push_delivery import deliver_pending_pushes, enqueue_push_deliveries

logger = logging.getLogger(__name__)

CHECK_INTERVAL_SECONDS = 60

_notification_task: asyncio.Task | None = None

WEEKDAY_INDEX = {
    "MO": 0,
    "TU": 1,
    "WE": 2,
    "TH": 3,
    "FR": 4,
    "SA": 5,
    "SU": 6,
}

CALENDAR_SOURCE_MODULE = "calendar"
Q_CARD_SOURCE_MODULE = "q_cards"


async def _set_rls_user(db: AsyncSession, user_id: UUID) -> None:
    bind_rls_context(db, user_id)
    await db.execute(
        text("SELECT set_config('app.current_user_id', :uid, true)"),
        {"uid": str(user_id)},
    )


def _parse_rrule(rrule: str | None) -> dict[str, str]:
    parts: dict[str, str] = {}
    if not rrule:
        return parts

    for raw_part in rrule.split(";"):
        if not raw_part or "=" not in raw_part:
            continue
        key, value = raw_part.split("=", 1)
        parts[key.strip().upper()] = value.strip().upper()

    return parts


def _to_utc_response(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _add_months(value: datetime, months: int) -> datetime:
    month_index = value.month - 1 + months
    year = value.year + month_index // 12
    month = month_index % 12 + 1
    day = min(value.day, monthrange(year, month)[1])
    return value.replace(year=year, month=month, day=day)


def _next_weekly_byday(value: datetime, interval: int, byday: str | None) -> datetime:
    weekdays = [WEEKDAY_INDEX[day] for day in (byday or "").split(",") if day in WEEKDAY_INDEX]
    if not weekdays:
        return value + timedelta(weeks=interval)

    candidates: list[datetime] = []
    for week_offset in range(0, max(interval, 1) + 2):
        base = value + timedelta(weeks=week_offset)
        week_start = base - timedelta(days=base.weekday())
        candidates.extend(week_start + timedelta(days=day) for day in weekdays)
    future = sorted(candidate for candidate in candidates if candidate > value)
    return future[0] if future else value + timedelta(weeks=interval)


def _next_rrule_datetime(value: datetime, rrule: str | None) -> datetime | None:
    parts = _parse_rrule(rrule)
    if not parts:
        return None

    if parts.get("COUNT") == "1":
        return None

    try:
        interval = max(1, int(parts.get("INTERVAL", "1")))
    except ValueError:
        interval = 1

    freq = parts.get("FREQ")
    if freq == "DAILY":
        next_value = value + timedelta(days=interval)
    elif freq == "WEEKLY":
        next_value = _next_weekly_byday(value, interval, parts.get("BYDAY"))
    elif freq == "MONTHLY":
        next_value = _add_months(value, interval)
    else:
        return None

    until_text = parts.get("UNTIL")
    if until_text:
        try:
            until = datetime.strptime(until_text, "%Y%m%dT%H%M%SZ")
        except ValueError:
            until = None
        if until is not None and next_value > until:
            return None

    return next_value


def _habit_frequency_rrule(habit: Habit) -> str | None:
    if habit.recurrence_rule:
        return habit.recurrence_rule

    frequency = habit.target_frequency.strip().lower()
    if frequency == "weekly":
        return "FREQ=WEEKLY;INTERVAL=1"
    if frequency == "monthly":
        return "FREQ=MONTHLY;INTERVAL=1"
    if frequency == "custom":
        logger.warning("Custom habit %s has no recurrence_rule; reminder will not reschedule.", habit.id)
        return None
    return "FREQ=DAILY;INTERVAL=1"


def _next_habit_fire_at(event: NotificationEvent, habit: Habit) -> datetime | None:
    tz = gettz(habit.timezone) or timezone.utc

    local_fire_at = event.fire_at.replace(tzinfo=timezone.utc).astimezone(tz)
    rrule = _habit_frequency_rrule(habit)
    if rrule is None:
        return None

    next_local = _next_rrule_datetime(local_fire_at.replace(tzinfo=None), rrule)
    if next_local is None:
        return None

    return next_local.replace(tzinfo=tz).astimezone(timezone.utc).replace(tzinfo=None)


def _next_quest_fire_at(event: NotificationEvent, quest: Quest, after_fire: datetime | None = None) -> datetime | None:
    if not quest.rrule:
        return None
    if quest.status == "done" or quest.is_deleted:
        return None

    from backend.quest_recurrence import parse_rule, occurrence_after, utc_naive
    try:
        payload = json.loads(event.payload)
        if not isinstance(payload, dict):
            payload = {}
        offset = payload.get('reminder_offset_seconds', 0) if quest.due_date else 0
        if type(offset) not in (int, float) or not math.isfinite(offset):
            raise ValueError('Unknown recurrence offset')
        anchor = quest.due_date or payload.get('recurrence_anchor')
        if not isinstance(anchor, str):
            # An already-advanced legacy job without a due date has no provable origin.
            raise ValueError('Unknown recurrence origin')
        origin = utc_naive(datetime.fromisoformat(anchor.replace('Z', '+00:00')))
        cutoff = max(utc_naive(event.fire_at), utc_naive(after_fire)) if after_fire is not None else utc_naive(event.fire_at)
        current_due = cutoff - timedelta(seconds=offset)
        next_due = occurrence_after(origin, current_due, parse_rule(quest.rrule))
        return next_due + timedelta(seconds=offset) if next_due is not None else None
    except (ValueError, TypeError, OverflowError):
        logger.warning('Quest reminder recurrence is invalid or unverifiable; automatic rescheduling is disabled.')
        return None


def _notification_offset_minutes(event: NotificationEvent) -> int:
    try:
        payload = json.loads(event.payload)
    except (ValueError, TypeError):
        return 0

    if not isinstance(payload, dict):
        return 0
    offset_minutes = payload.get("offset_minutes", 0)
    if type(offset_minutes) is not int or offset_minutes < 0:
        return 0
    return offset_minutes


def _next_calendar_occurrence_start(
    calendar_event: CalendarEvent,
    after_utc: datetime,
) -> datetime | None:
    from backend.api.v1.calendar_events import _iter_series_starts
    after = after_utc.replace(tzinfo=timezone.utc) if after_utc.tzinfo is None else after_utc.astimezone(timezone.utc)
    for candidate in _iter_series_starts(calendar_event):
        if candidate > after:
            return candidate
    return None


async def _next_calendar_fire_at(
    db: AsyncSession,
    event: NotificationEvent,
    calendar_event: CalendarEvent,
) -> datetime | None:
    if calendar_event.is_deleted or not calendar_event.recurrence_rule:
        return None

    offset_minutes = _notification_offset_minutes(event)
    current_occurrence_start = event.fire_at + timedelta(minutes=offset_minutes)
    from backend.calendar_reminders import next_reminder_start
    start = await next_reminder_start(db, calendar_event, current_occurrence_start.replace(tzinfo=timezone.utc))
    return (start - timedelta(minutes=offset_minutes)).replace(tzinfo=None) if start else None


async def _next_recurring_fire_at(
    db: AsyncSession,
    event: NotificationEvent,
    user_id: UUID,
    *,
    now: datetime | None = None,
) -> datetime | None:
    if event.status == "cancelled" or event.is_dismissed:
        return None

    if event.source_module == "habits":
        habit = (
            await db.execute(
                select(Habit).where(
                    Habit.id == event.source_entity_id,
                    Habit.user_id == user_id,
                    Habit.is_deleted.is_(False),
                )
            )
        ).scalar_one_or_none()
        if habit is None:
            return None
        return _next_habit_fire_at(event, habit)

    if event.source_module == "quests":
        quest = (
            await db.execute(
                select(Quest).where(
                    Quest.id == event.source_entity_id,
                    Quest.is_deleted.is_(False),
                )
            )
        ).scalar_one_or_none()
        if quest is None:
            return None
        return _next_quest_fire_at(event, quest, now)

    if event.source_module == CALENDAR_SOURCE_MODULE:
        calendar_event = (
            await db.execute(
                select(CalendarEvent).where(
                    CalendarEvent.id == event.source_entity_id,
                )
            )
        ).scalar_one_or_none()
        if calendar_event is None:
            return None
        return await _next_calendar_fire_at(db, event, calendar_event)

    if event.source_module == Q_CARD_SOURCE_MODULE:
        return None

    return None


async def _transition_due_notification_events(
    db: AsyncSession,
    now: datetime,
    user_id: UUID | None = None,
) -> int:
    if user_id is None:
        # Enumerate identities only; all vault/content work uses transaction-local RLS.
        user_ids = (await db.execute(select(User.id))).scalars().all()
        await db.commit()
        fired = 0
        for owner_id in user_ids:
            try:
                async with AsyncSessionLocal() as owner_db:
                    fired += await _transition_due_notification_events(owner_db, now, owner_id)
            except Exception as exc:
                logger.warning('Notification scheduling failed for account %s (%s)', owner_id, type(exc).__name__)
            try:
                await deliver_pending_pushes(owner_id, now)
            except Exception as exc:
                logger.warning('Push queue processing failed for account %s (%s)', owner_id, type(exc).__name__)
        return fired
    await _set_rls_user(db, user_id)
    from backend.calendar_reminders import reconcile_calendar_reminders, _stamp
    await reconcile_calendar_reminders(db)
    from backend.quest_reminders import reconcile_quest_reminders, refresh_quest_reminders
    await reconcile_quest_reminders(db)
    due_quest_ids = set((await db.execute(select(NotificationEvent.source_entity_id).where(
        NotificationEvent.source_module == 'quests', NotificationEvent.status == 'scheduled',
        NotificationEvent.fire_at <= now, NotificationEvent.is_deleted.is_(False),
    ))).scalars().all())
    locked_quest_ids = []
    for quest_id in sorted(due_quest_ids, key=str):
        quest = (await db.execute(select(Quest).where(Quest.id == quest_id)
            .with_for_update(skip_locked=True))).scalar_one_or_none()
        if quest is not None:
            locked_quest_ids.append(quest.id)
            await refresh_quest_reminders(db, quest)
    due_calendar_ids = set((await db.execute(select(NotificationEvent.source_entity_id).where(
        NotificationEvent.source_module == CALENDAR_SOURCE_MODULE,
        NotificationEvent.status == 'scheduled', NotificationEvent.fire_at <= now,
        NotificationEvent.is_deleted.is_(False),
    ))).scalars().all())
    locked_calendar_ids = []
    for event_id in sorted(due_calendar_ids, key=str):
        locked = (await db.execute(select(CalendarEvent.id).where(
            CalendarEvent.id == event_id,
        ).with_for_update(skip_locked=True))).scalar_one_or_none()
        if locked is not None:
            locked_calendar_ids.append(locked)

    stmt = (
        select(NotificationEvent, Vault.user_id)
        .join(Vault, Vault.id == NotificationEvent.vault_id)
        .where(
            Vault.is_deleted.is_(False),
            Vault.vault_type == 'cloud',
            NotificationEvent.status == "scheduled",
            NotificationEvent.fire_at <= now,
            NotificationEvent.is_deleted.is_(False),
            or_(NotificationEvent.source_module != CALENDAR_SOURCE_MODULE,
                NotificationEvent.source_entity_id.in_(locked_calendar_ids)),
            or_(NotificationEvent.source_module != 'quests',
                NotificationEvent.source_entity_id.in_(locked_quest_ids)),
            or_(NotificationEvent.source_module != Q_CARD_SOURCE_MODULE, select(CaptureItem.id).where(
                CaptureItem.id == NotificationEvent.source_entity_id,
                CaptureItem.vault_id == NotificationEvent.vault_id,
                CaptureItem.is_deleted.is_(False), CaptureItem.archived_at.is_(None),
            ).exists()),
        )
        .order_by(NotificationEvent.fire_at.asc(), NotificationEvent.created_at.asc())
        .with_for_update(of=NotificationEvent, skip_locked=True)
    )
    if user_id is not None:
        stmt = stmt.where(Vault.user_id == user_id)

    event_rows = (await db.execute(stmt)).all()
    if not event_rows:
        await db.commit()
        return 0

    user_ids = sorted({row[1] for row in event_rows})
    token_stmt = select(PushToken).where(
        PushToken.user_id.in_(user_ids),
        PushToken.is_active.is_(True),
    )
    tokens_by_user: dict[UUID, list[PushToken]] = {uid: [] for uid in user_ids}
    for token in (await db.execute(token_stmt)).scalars().all():
        tokens_by_user.setdefault(token.user_id, []).append(token)

    event_now = datetime.now(timezone.utc).replace(tzinfo=None)
    fired_count = 0

    for event, owner_user_id in event_rows:
        await enqueue_push_deliveries(db, event, owner_user_id, tokens_by_user.get(owner_user_id, []), now)

        next_fire_at = await _next_recurring_fire_at(db, event, owner_user_id, now=now)
        if next_fire_at is None:
            event.status = "fired"
        else:
            event.fire_at = next_fire_at
            event.status = "scheduled"
            event.is_read = False
            event.is_dismissed = False
        event.hlc_timestamp = generate_server_hlc()
        event.updated_at = event_now
        if event.source_module == CALENDAR_SOURCE_MODULE:
            reminder = await db.get(CalendarEventReminder, event.id)
            if reminder is not None:
                reminder.is_triggered = next_fire_at is None
                reminder.remind_at = _to_utc_response(event.fire_at)
                _stamp(reminder, event_now)
        if event.source_module == 'quests':
            reminder = await db.get(QuestReminder, event.id)
            if reminder is not None:
                reminder.is_triggered = next_fire_at is None
                reminder.remind_at = _to_utc_response(event.fire_at)
                _stamp(reminder, event_now)
        fired_count += 1

    await db.commit()

    return fired_count


async def _notification_loop() -> None:
    logger.info("NotificationEvent scheduler started (interval: %ds)", CHECK_INTERVAL_SECONDS)
    while True:
        try:
            async with AsyncSessionLocal() as db:
                now = datetime.now(timezone.utc).replace(tzinfo=None)
                fired_count = await _transition_due_notification_events(db, now)
                if fired_count:
                    logger.info("NotificationEvent scheduler fired %d event(s)", fired_count)
        except Exception:
            logger.exception("Error in notification check loop")

        await asyncio.sleep(CHECK_INTERVAL_SECONDS)


def start_notification_scheduler() -> None:
    global _notification_task
    if _notification_task is None or _notification_task.done():
        _notification_task = asyncio.create_task(_notification_loop())
        logger.info("Notification scheduler task created")


async def stop_notification_scheduler() -> None:
    global _notification_task
    if _notification_task and not _notification_task.done():
        _notification_task.cancel()
        try:
            await _notification_task
        except asyncio.CancelledError:
            pass
        _notification_task = None
        logger.info("Notification scheduler stopped")
