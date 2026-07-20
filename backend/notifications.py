import asyncio
import json
import logging
from calendar import monthrange
from datetime import datetime, timedelta, timezone
from uuid import UUID

import httpx
from dateutil.tz import gettz
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CalendarEvent, Habit, NotificationEvent, PushToken, Quest, Vault
from backend.db.session import AsyncSessionLocal
from backend.sync_utils import generate_server_hlc

logger = logging.getLogger(__name__)

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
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
RECURRENCE_EXCEPTION_PREFIX = "recurrence-exception"


ExpoPushMessage = dict[str, str]


def _expo_messages(tokens: list[str], title: str, body: str) -> list[ExpoPushMessage]:
    return [
        {
            "to": token,
            "sound": "default",
            "title": title,
            "body": body,
        }
        for token in tokens
    ]


async def _send_expo_push(messages: list[ExpoPushMessage]) -> None:
    if not messages:
        return

    try:
        async with httpx.AsyncClient() as client:
            response = await client.post(
                EXPO_PUSH_URL,
                json=messages,
                headers={"Content-Type": "application/json"},
                timeout=10.0,
            )
            if response.status_code != 200:
                logger.warning("Expo push failed: %s %s", response.status_code, response.text)
            else:
                logger.info("Expo push batch sent with %d message(s)", len(messages))
    except Exception:
        logger.exception("Failed to send Expo push notification")


async def _set_rls_user(db: AsyncSession, user_id: UUID) -> None:
    await db.execute(
        text("SELECT set_config('app.current_user_id', :uid, false)"),
        {"uid": str(user_id)},
    )


def _notification_copy(event: NotificationEvent) -> tuple[str, str]:
    try:
        payload = json.loads(event.payload)
    except json.JSONDecodeError:
        logger.warning("Notification %s has invalid JSON payload", event.id)
        return "Reminder", "A Synapse reminder is ready."

    title = payload.get("title")
    body = payload.get("body")
    return (
        title if isinstance(title, str) and title else "Reminder",
        body if isinstance(body, str) and body else "A Synapse reminder is ready.",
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


def _parse_utc_datetime(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _to_utc_response(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _occurrence_start_key(value: datetime) -> str:
    return _to_utc_response(value)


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


def _weekly_calendar_candidate(base_local: datetime, week_index: int, weekday: int) -> datetime:
    week_start = base_local - timedelta(days=base_local.weekday())
    candidate_date = (week_start + timedelta(weeks=week_index, days=weekday)).date()
    return datetime.combine(candidate_date, base_local.timetz())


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


def _next_quest_fire_at(event: NotificationEvent, quest: Quest) -> datetime | None:
    if not quest.rrule:
        return None
    if quest.status == "done" or quest.is_deleted:
        return None

    return _next_rrule_datetime(event.fire_at, quest.rrule)


def _notification_offset_minutes(event: NotificationEvent) -> int:
    try:
        payload = json.loads(event.payload)
    except json.JSONDecodeError:
        return 0

    offset_minutes = payload.get("offset_minutes", 0)
    if not isinstance(offset_minutes, int) or offset_minutes < 0:
        return 0
    return offset_minutes


def _rrule_until_datetime(parts: dict[str, str]) -> datetime | None:
    until_text = parts.get("UNTIL")
    if not until_text:
        return None
    try:
        return datetime.strptime(until_text, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _next_calendar_occurrence_start(
    calendar_event: CalendarEvent,
    after_utc: datetime,
) -> datetime | None:
    parts = _parse_rrule(calendar_event.recurrence_rule)
    if not parts:
        return None

    tz = gettz(calendar_event.timezone) or timezone.utc
    base_utc = _parse_utc_datetime(calendar_event.start_time)
    base_local = base_utc.astimezone(tz).replace(tzinfo=None)
    after_local = after_utc.replace(tzinfo=timezone.utc).astimezone(tz).replace(tzinfo=None)

    frequency = parts.get("FREQ")
    try:
        interval = max(1, int(parts.get("INTERVAL", "1")))
    except ValueError:
        interval = 1
    try:
        count_limit = int(parts["COUNT"]) if "COUNT" in parts else None
    except ValueError:
        count_limit = None

    until = _rrule_until_datetime(parts)
    until_local = until.astimezone(tz).replace(tzinfo=None) if until is not None else None
    generated_count = 0
    iteration = 0

    while iteration < 5000:
        candidates: list[datetime] = []
        if frequency == "DAILY":
            candidates.append(base_local + timedelta(days=iteration * interval))
        elif frequency == "WEEKLY":
            weekdays = [WEEKDAY_INDEX[day] for day in parts.get("BYDAY", "").split(",") if day in WEEKDAY_INDEX]
            if not weekdays:
                weekdays = [base_local.weekday()]
            candidates = [_weekly_calendar_candidate(base_local, iteration * interval, day) for day in weekdays]
            candidates.sort()
        elif frequency == "MONTHLY":
            candidates.append(_add_months(base_local, iteration * interval))
        else:
            return None

        for candidate_local in candidates:
            if candidate_local < base_local:
                continue
            if until_local is not None and candidate_local > until_local:
                return None
            generated_count += 1
            if count_limit is not None and generated_count > count_limit:
                return None
            if candidate_local <= after_local:
                continue

            return candidate_local.replace(tzinfo=tz).astimezone(timezone.utc)

        iteration += 1

    return None


async def _calendar_occurrence_has_exception(
    db: AsyncSession,
    calendar_event: CalendarEvent,
    occurrence_start_utc: datetime,
) -> bool:
    external_id = (
        f"{RECURRENCE_EXCEPTION_PREFIX}:"
        f"{calendar_event.id}:"
        f"{_occurrence_start_key(occurrence_start_utc)}"
    )
    exception = (
        await db.execute(
            select(CalendarEvent.id).where(
                CalendarEvent.vault_id == calendar_event.vault_id,
                CalendarEvent.external_id == external_id,
            )
        )
    ).scalar_one_or_none()
    return exception is not None


async def _next_calendar_fire_at(
    db: AsyncSession,
    event: NotificationEvent,
    calendar_event: CalendarEvent,
) -> datetime | None:
    if calendar_event.is_deleted or not calendar_event.recurrence_rule:
        return None

    offset_minutes = _notification_offset_minutes(event)
    current_occurrence_start = event.fire_at + timedelta(minutes=offset_minutes)
    next_after = current_occurrence_start.replace(tzinfo=timezone.utc)

    for _ in range(5000):
        next_occurrence_start = _next_calendar_occurrence_start(calendar_event, next_after)
        if next_occurrence_start is None:
            return None
        if await _calendar_occurrence_has_exception(db, calendar_event, next_occurrence_start):
            next_after = next_occurrence_start
            continue

        return (
            next_occurrence_start
            - timedelta(minutes=offset_minutes)
        ).astimezone(timezone.utc).replace(tzinfo=None)

    return None


async def _next_recurring_fire_at(
    db: AsyncSession,
    event: NotificationEvent,
    user_id: UUID,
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
        return _next_quest_fire_at(event, quest)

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
    if user_id is not None:
        await _set_rls_user(db, user_id)

    stmt = (
        select(NotificationEvent, Vault.user_id)
        .join(Vault, Vault.id == NotificationEvent.vault_id)
        .where(
            Vault.is_deleted.is_(False),
            NotificationEvent.status == "scheduled",
            NotificationEvent.fire_at <= now,
            NotificationEvent.is_deleted.is_(False),
        )
        .order_by(NotificationEvent.fire_at.asc(), NotificationEvent.created_at.asc())
    )
    if user_id is not None:
        stmt = stmt.where(Vault.user_id == user_id)

    event_rows = (await db.execute(stmt)).all()
    if not event_rows:
        return 0

    user_ids = sorted({row[1] for row in event_rows})
    token_stmt = select(PushToken).where(
        PushToken.user_id.in_(user_ids),
        PushToken.is_active.is_(True),
    )
    tokens_by_user: dict[UUID, list[str]] = {uid: [] for uid in user_ids}
    for token in (await db.execute(token_stmt)).scalars().all():
        tokens_by_user.setdefault(token.user_id, []).append(token.token)

    push_messages: list[ExpoPushMessage] = []
    event_now = datetime.now(timezone.utc).replace(tzinfo=None)
    fired_count = 0

    for event, owner_user_id in event_rows:
        title, body = _notification_copy(event)
        push_messages.extend(_expo_messages(tokens_by_user.get(owner_user_id, []), title, body))

        next_fire_at = await _next_recurring_fire_at(db, event, owner_user_id)
        if next_fire_at is None:
            event.status = "fired"
        else:
            event.fire_at = next_fire_at
            event.status = "scheduled"
            event.is_read = False
            event.is_dismissed = False
        event.hlc_timestamp = generate_server_hlc()
        event.updated_at = event_now
        fired_count += 1

    await _send_expo_push(push_messages)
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
