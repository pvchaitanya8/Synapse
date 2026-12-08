from collections import Counter
from datetime import date, datetime, timedelta, timezone
import json
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dateutil.tz import gettz
from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Habit, HabitCompletion, NotificationEvent, utc_now
from backend.db.session import get_db
from backend.schemas.habits import (
    CreateHabitRequest,
    CompleteHabitRequest,
    HabitCompletionResponse,
    HabitResponse,
    StreakResponse,
    UpdateHabitRequest,
)
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc, stamp_sync_record

router = APIRouter(
    tags=["habits"],
    dependencies=[Depends(set_rls_context)],
)

VALID_FREQUENCIES = {"daily", "weekly", "monthly", "custom"}
VALID_RRULE_FREQUENCIES = {"DAILY", "WEEKLY", "MONTHLY"}
VALID_REMINDER_TYPES = {"notification", "email"}
HABIT_SOURCE_MODULE = "habits"
HABIT_ENTITY_TYPE = "habit"


class HabitReminderRequest(BaseModel):
    remind_at: str | None = None
    reminder_type: str = "notification"


class HabitReminderResponse(BaseModel):
    id: str
    habit_id: str
    remind_at: str
    reminder_type: str
    is_triggered: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


def _aware_utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_uuid_field(value: str, field_name: str) -> UUID:
    try:
        return UUID(value)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be a valid UUID.",
        ) from exc


def _parse_timezone(value: str | None) -> str:
    timezone_name = (value or "UTC").strip() or "UTC"
    if _timezone_info(timezone_name) is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"timezone must be a valid IANA timezone, got {timezone_name!r}.",
        )
    return timezone_name


def _timezone_info(timezone_name: str):
    try:
        return ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError:
        return gettz(timezone_name)


def _parse_completed_at(value: str | None) -> datetime:
    if value is None:
        return _aware_utc_now().replace(tzinfo=None)
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="completed_at must be a valid ISO 8601 datetime.",
        ) from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).replace(tzinfo=None)


def _parse_fire_at(value: str | None, field_name: str) -> datetime | None:
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be a valid ISO 8601 datetime.",
        ) from exc
    if parsed.tzinfo is None:
        return parsed
    return parsed.astimezone(timezone.utc).replace(tzinfo=None)


def _datetime_to_response(value: datetime) -> str:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _validate_reminder_type(value: str) -> None:
    if value not in VALID_REMINDER_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="reminder_type must be notification or email.",
        )


def _to_aware_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _local_date_for(value: datetime, timezone_name: str) -> date:
    tzinfo = _timezone_info(timezone_name)
    if tzinfo is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"timezone must be a valid IANA timezone, got {timezone_name!r}.",
        )
    return _to_aware_utc(value).astimezone(tzinfo).date()


def _parse_rrule_frequency(rrule: str | None) -> str | None:
    if not rrule:
        return None
    parts = {}
    for item in rrule.split(";"):
        if "=" not in item:
            continue
        key, value = item.split("=", 1)
        parts[key.strip().upper()] = value.strip().upper()
    return parts.get("FREQ")


def _validate_habit_contract(
    target_frequency: str | None,
    target_count: int | None,
    recurrence_rule: str | None,
    timezone_name: str | None,
) -> tuple[str, int, str | None, str]:
    if target_frequency is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="target_frequency cannot be null.",
        )
    if target_count is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="target_count cannot be null.",
        )
    frequency = target_frequency.strip().lower()
    if frequency not in VALID_FREQUENCIES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="target_frequency must be one of daily, weekly, monthly, or custom.",
        )
    if target_count < 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="target_count must be greater than zero.",
        )

    parsed_rrule_frequency = _parse_rrule_frequency(recurrence_rule)
    if recurrence_rule is not None and parsed_rrule_frequency not in VALID_RRULE_FREQUENCIES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="recurrence_rule must include FREQ=DAILY, FREQ=WEEKLY, or FREQ=MONTHLY.",
        )
    if frequency == "custom" and parsed_rrule_frequency is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="custom habits require a recurrence_rule with a supported FREQ.",
        )

    return frequency, target_count, recurrence_rule, _parse_timezone(timezone_name)


def _effective_frequency(habit: Habit) -> str:
    frequency = habit.target_frequency.strip().lower()
    if frequency == "custom":
        rrule_frequency = _parse_rrule_frequency(habit.recurrence_rule)
        if rrule_frequency == "WEEKLY":
            return "weekly"
        if rrule_frequency == "MONTHLY":
            return "monthly"
        return "daily"
    if frequency in {"daily", "weekly", "monthly"}:
        return frequency
    return "daily"


Period = date | tuple[int, int]


def _period_for_day(day: date, frequency: str) -> Period:
    if frequency == "weekly":
        iso_year, iso_week, _ = day.isocalendar()
        return (iso_year, iso_week)
    if frequency == "monthly":
        return (day.year, day.month)
    return day


def _period_key_for_day(day: date, frequency: str) -> str:
    period = _period_for_day(day, frequency)
    if isinstance(period, date):
        return period.isoformat()
    if frequency == "weekly":
        return f"{period[0]:04d}-W{period[1]:02d}"
    return f"{period[0]:04d}-{period[1]:02d}"


def _period_start(period: Period, frequency: str) -> date:
    if isinstance(period, date):
        return period
    if frequency == "weekly":
        return date.fromisocalendar(period[0], period[1], 1)
    return date(period[0], period[1], 1)


def _shift_month(period: tuple[int, int], delta: int) -> tuple[int, int]:
    absolute_month = period[0] * 12 + (period[1] - 1) + delta
    return absolute_month // 12, absolute_month % 12 + 1


def _previous_period(period: Period, frequency: str) -> Period:
    if isinstance(period, date):
        return period - timedelta(days=1)
    if frequency == "weekly":
        previous_week = date.fromisocalendar(period[0], period[1], 1) - timedelta(days=7)
        iso_year, iso_week, _ = previous_week.isocalendar()
        return (iso_year, iso_week)
    return _shift_month(period, -1)


def _next_period(period: Period, frequency: str) -> Period:
    if isinstance(period, date):
        return period + timedelta(days=1)
    if frequency == "weekly":
        next_week = date.fromisocalendar(period[0], period[1], 1) + timedelta(days=7)
        iso_year, iso_week, _ = next_week.isocalendar()
        return (iso_year, iso_week)
    return _shift_month(period, 1)


def _successful_periods(habit: Habit, completed_dates: set[date]) -> set[Period]:
    frequency = _effective_frequency(habit)
    if frequency == "daily":
        return set(completed_dates)
    period_counts = Counter(_period_for_day(day, frequency) for day in completed_dates)
    return {period for period, count in period_counts.items() if count >= habit.target_count}


def _current_streak(habit: Habit, completed_dates: set[date], as_of_day: date) -> int:
    frequency = _effective_frequency(habit)
    successful = _successful_periods(habit, completed_dates)
    current_period = _period_for_day(as_of_day, frequency)
    if current_period in successful:
        anchor = current_period
    else:
        previous = _previous_period(current_period, frequency)
        if previous not in successful:
            return 0
        anchor = previous

    streak = 0
    check_period: Period = anchor
    while check_period in successful:
        streak += 1
        check_period = _previous_period(check_period, frequency)
    return streak


def _longest_streak(habit: Habit, completed_dates: set[date]) -> int:
    frequency = _effective_frequency(habit)
    successful = sorted(
        _successful_periods(habit, completed_dates),
        key=lambda period: _period_start(period, frequency),
    )
    longest = 0
    current = 0
    previous: Period | None = None
    for period in successful:
        if previous is not None and _next_period(previous, frequency) == period:
            current += 1
        else:
            current = 1
        longest = max(longest, current)
        previous = period
    return longest


async def _load_completion_dates(db: AsyncSession, habit: Habit) -> set[date]:
    completions_stmt = select(HabitCompletion.completed_date).where(
        HabitCompletion.habit_id == habit.id,
        HabitCompletion.user_id == habit.user_id,
        HabitCompletion.is_deleted.is_(False),
    )
    completions = (await db.execute(completions_stmt)).scalars().all()
    parsed_dates: set[date] = set()
    for completed_date in completions:
        try:
            parsed_dates.add(date.fromisoformat(completed_date))
        except ValueError:
            continue
    return parsed_dates


async def _refresh_habit_streaks(db: AsyncSession, habit: Habit, as_of_day: date, *, preserve_revision: bool = False) -> None:
    if habit.history_version == 2:
        return  # Retained legacy counters are not the versioned session projection.
    completed_dates = await _load_completion_dates(db, habit)
    habit.current_streak = _current_streak(habit, completed_dates, as_of_day)
    habit.longest_streak = _longest_streak(habit, completed_dates)
    habit.total_completions = len(completed_dates)
    if not preserve_revision:
        stamp_sync_record(habit, utc_now())


def _to_habit_response(habit: Habit) -> HabitResponse:
    return HabitResponse(
        id=str(habit.id),
        user_id=str(habit.user_id),
        vault_id=str(habit.vault_id) if habit.vault_id else None,
        name=habit.name,
        icon_emoji=habit.icon_emoji,
        target_frequency=habit.target_frequency,
        target_count=habit.target_count,
        recurrence_rule=habit.recurrence_rule,
        timezone=habit.timezone,
        history_version=habit.history_version,
        current_streak=habit.current_streak,
        longest_streak=habit.longest_streak,
        total_completions=habit.total_completions,
        color=habit.color,
        hlc_timestamp=habit.hlc_timestamp,
        is_deleted=habit.is_deleted,
        created_at=habit.created_at.isoformat(),
        updated_at=habit.updated_at.isoformat(),
    )


def _to_completion_response(completion: HabitCompletion) -> HabitCompletionResponse:
    return HabitCompletionResponse(
        id=str(completion.id),
        habit_id=str(completion.habit_id),
        user_id=str(completion.user_id),
        completed_date=completion.completed_date,
        completed_at=completion.completed_at.isoformat(),
        timezone=completion.timezone,
        period_key=completion.period_key,
        hlc_timestamp=completion.hlc_timestamp,
        is_deleted=completion.is_deleted,
        created_at=completion.created_at.isoformat(),
        updated_at=completion.updated_at.isoformat(),
    )


def _habit_notification_payload(habit: Habit) -> str:
    return json.dumps(
        {
            "title": habit.name,
            "body": f"{habit.target_count} {habit.target_frequency} habit target",
            "action": "open_entity",
            "entity_type": HABIT_ENTITY_TYPE,
        },
        separators=(",", ":"),
        sort_keys=True,
    )


async def _get_habit_notification_event(db: AsyncSession, habit_id: UUID) -> NotificationEvent | None:
    stmt = select(NotificationEvent).where(
        NotificationEvent.source_module == HABIT_SOURCE_MODULE,
        NotificationEvent.source_entity_id == habit_id,
        NotificationEvent.is_deleted.is_(False),
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def _cancel_habit_notification_event(db: AsyncSession, habit_id: UUID, now: datetime) -> None:
    event = await _get_habit_notification_event(db, habit_id)
    if event is None:
        return

    event.status = "cancelled"
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = now


async def _refresh_habit_notification_payload(db: AsyncSession, habit: Habit, now: datetime) -> None:
    event = await _get_habit_notification_event(db, habit.id)
    if event is None or event.status == "cancelled":
        return
    if habit.vault_id is None or habit.is_deleted:
        await _cancel_habit_notification_event(db, habit.id, now)
        return

    event.vault_id = habit.vault_id
    event.payload = _habit_notification_payload(habit)
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = now


async def _sync_habit_notification_event(
    db: AsyncSession,
    habit: Habit,
    remind_at: str | None,
    reminder_type: str,
    now: datetime,
) -> NotificationEvent | None:
    _validate_reminder_type(reminder_type)
    if remind_at is None or habit.is_deleted:
        await _cancel_habit_notification_event(db, habit.id, now)
        return None
    if habit.vault_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="vault_id is required when setting a habit reminder.",
        )

    fire_at = _parse_fire_at(remind_at, "remind_at")
    if fire_at is None:
        await _cancel_habit_notification_event(db, habit.id, now)
        return None

    event = await _get_habit_notification_event(db, habit.id)
    if event is None:
        event = NotificationEvent(
            vault_id=habit.vault_id,
            source_module=HABIT_SOURCE_MODULE,
            source_entity_id=habit.id,
            fire_at=fire_at,
            priority="normal" if reminder_type == "notification" else "low",
            status="scheduled",
            payload=_habit_notification_payload(habit),
            hlc_timestamp=generate_server_hlc(),
            updated_at=now,
        )
        db.add(event)
        await db.flush()
        return event

    event.vault_id = habit.vault_id
    event.fire_at = fire_at
    event.priority = "normal" if reminder_type == "notification" else "low"
    event.status = "scheduled"
    event.payload = _habit_notification_payload(habit)
    event.is_read = False
    event.is_dismissed = False
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = now
    return event


def _to_habit_reminder_response(reminder: NotificationEvent) -> HabitReminderResponse:
    return HabitReminderResponse(
        id=str(reminder.id),
        habit_id=str(reminder.source_entity_id),
        remind_at=_datetime_to_response(reminder.fire_at),
        reminder_type="notification" if reminder.priority == "normal" else "email",
        is_triggered=reminder.status == "fired",
        hlc_timestamp=reminder.hlc_timestamp,
        is_deleted=reminder.is_deleted,
        created_at=reminder.created_at.isoformat(),
        updated_at=reminder.updated_at.isoformat(),
    )


@router.get("/habits", response_model=list[HabitResponse])
async def list_habits(
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> list[HabitResponse]:
    stmt = (
        select(Habit)
        .where(Habit.user_id == user_id, Habit.is_deleted.is_(False))
        .order_by(Habit.created_at.desc())
    )
    items = (await db.execute(stmt)).scalars().all()
    return [_to_habit_response(h) for h in items]


@router.post(
    "/habits",
    response_model=HabitResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_habit(
    payload: CreateHabitRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> HabitResponse:
    vault_uuid: UUID | None = None
    if payload.vault_id is not None:
        vault_uuid = _parse_uuid_field(payload.vault_id, "vault_id")
    frequency, target_count, recurrence_rule, timezone_name = _validate_habit_contract(
        payload.target_frequency,
        payload.target_count,
        payload.recurrence_rule,
        payload.timezone,
    )

    habit = Habit(
        user_id=user_id,
        vault_id=vault_uuid,
        name=payload.name.strip(),
        icon_emoji=payload.icon_emoji,
        target_frequency=frequency,
        target_count=target_count,
        recurrence_rule=recurrence_rule,
        timezone=timezone_name,
        color=payload.color,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(habit)
    await db.commit()
    await db.refresh(habit)
    return _to_habit_response(habit)


@router.get("/habits/{habit_id}", response_model=HabitResponse)
async def get_habit(
    habit_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> HabitResponse:
    stmt = select(Habit).where(
        Habit.id == habit_id,
        Habit.user_id == user_id,
        Habit.is_deleted.is_(False),
    )
    habit = (await db.execute(stmt)).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Habit not found.")
    return _to_habit_response(habit)


@router.patch("/habits/{habit_id}", response_model=HabitResponse)
async def update_habit(
    habit_id: UUID,
    payload: UpdateHabitRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> HabitResponse:
    stmt = select(Habit).where(
        Habit.id == habit_id,
        Habit.user_id == user_id,
        Habit.is_deleted.is_(False),
    )
    habit = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Habit not found.")

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided.",
        )

    if habit.history_version == 2 and any(field in payload.model_fields_set and getattr(payload, field) != getattr(habit, field)
        for field in ('target_frequency', 'target_count', 'recurrence_rule', 'timezone')):
        raise HTTPException(409, "Review a new schedule version before changing this Habit schedule.")

    if "name" in payload.model_fields_set:
        habit.name = payload.name
    if "icon_emoji" in payload.model_fields_set:
        habit.icon_emoji = payload.icon_emoji
    next_frequency = payload.target_frequency if "target_frequency" in payload.model_fields_set else habit.target_frequency
    next_count = payload.target_count if "target_count" in payload.model_fields_set else habit.target_count
    next_rrule = payload.recurrence_rule if "recurrence_rule" in payload.model_fields_set else habit.recurrence_rule
    next_timezone = payload.timezone if "timezone" in payload.model_fields_set else habit.timezone
    frequency, target_count, recurrence_rule, timezone_name = _validate_habit_contract(
        next_frequency,
        next_count,
        next_rrule,
        next_timezone,
    )
    habit.target_frequency = frequency
    habit.target_count = target_count
    habit.recurrence_rule = recurrence_rule
    habit.timezone = timezone_name
    if "color" in payload.model_fields_set:
        habit.color = payload.color

    now = utc_now()
    as_of_day = _local_date_for(now, habit.timezone)
    await _refresh_habit_streaks(db, habit, as_of_day)
    habit.hlc_timestamp = generate_server_hlc()
    habit.updated_at = now
    await _refresh_habit_notification_payload(db, habit, now)

    await db.commit()
    await db.refresh(habit)
    return _to_habit_response(habit)


@router.delete("/habits/{habit_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_habit(
    habit_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> Response:
    stmt = select(Habit).where(
        Habit.id == habit_id,
        Habit.user_id == user_id,
        Habit.is_deleted.is_(False),
    )
    habit = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Habit not found.")

    habit.is_deleted = True
    habit.hlc_timestamp = generate_server_hlc()
    habit.updated_at = utc_now()
    await _cancel_habit_notification_event(db, habit.id, habit.updated_at)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/habits/{habit_id}/complete", response_model=HabitResponse)
async def complete_habit(
    habit_id: UUID,
    payload: CompleteHabitRequest | None = None,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> HabitResponse:
    stmt = select(Habit).where(
        Habit.id == habit_id,
        Habit.user_id == user_id,
        Habit.is_deleted.is_(False),
    )
    habit = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Habit not found.")

    if habit.history_version == 2:
        raise HTTPException(409, "This Habit uses versioned sessions. Use its reviewed session workflow.")
    payload = payload or CompleteHabitRequest()
    timezone_name = habit.timezone
    if payload.timezone is not None and _parse_timezone(payload.timezone) != habit.timezone:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="completion timezone must match the habit timezone.",
        )
    completed_at = _parse_completed_at(payload.completed_at)
    completed_day = _local_date_for(completed_at, timezone_name)
    completed_date = completed_day.isoformat()
    period_key = _period_key_for_day(completed_day, _effective_frequency(habit))

    # Duplicate completion is guarded by local calendar day in the habit timezone.
    # Weekly/custom target counts are achieved by completing on distinct days.
    existing_stmt = select(HabitCompletion).where(
        HabitCompletion.habit_id == habit_id,
        HabitCompletion.user_id == user_id,
        HabitCompletion.completed_date == completed_date,
        HabitCompletion.is_deleted.is_(False),
    )
    existing = (await db.execute(existing_stmt)).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Habit already completed today.",
        )

    completion = HabitCompletion(
        habit_id=habit_id,
        user_id=user_id,
        completed_date=completed_date,
        completed_at=completed_at,
        timezone=timezone_name,
        period_key=period_key,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(completion)

    await db.flush()
    as_of_day = _local_date_for(_aware_utc_now().replace(tzinfo=None), timezone_name)
    await _refresh_habit_streaks(db, habit, as_of_day)

    await db.commit()
    await db.refresh(habit)
    return _to_habit_response(habit)


@router.post("/habits/{habit_id}/reminder", response_model=HabitReminderResponse)
async def upsert_habit_reminder(
    habit_id: UUID,
    payload: HabitReminderRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> HabitReminderResponse:
    stmt = select(Habit).where(
        Habit.id == habit_id,
        Habit.user_id == user_id,
        Habit.is_deleted.is_(False),
    )
    habit = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Habit not found.")

    now = utc_now()
    reminder = await _sync_habit_notification_event(
        db,
        habit,
        payload.remind_at,
        payload.reminder_type,
        now,
    )
    if reminder is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="remind_at is required.")

    await db.commit()
    await db.refresh(reminder)
    return _to_habit_reminder_response(reminder)


@router.delete("/habits/{habit_id}/reminder", status_code=status.HTTP_204_NO_CONTENT)
async def delete_habit_reminder(
    habit_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> Response:
    stmt = select(Habit).where(
        Habit.id == habit_id,
        Habit.user_id == user_id,
        Habit.is_deleted.is_(False),
    )
    habit = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Habit not found.")

    await _cancel_habit_notification_event(db, habit.id, utc_now())
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/habits/{habit_id}/completions", response_model=list[HabitCompletionResponse])
async def list_habit_completions(
    habit_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> list[HabitCompletionResponse]:
    stmt = select(Habit).where(
        Habit.id == habit_id,
        Habit.user_id == user_id,
        Habit.is_deleted.is_(False),
    )
    habit = (await db.execute(stmt)).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Habit not found.")

    completions_stmt = (
        select(HabitCompletion)
        .where(
            HabitCompletion.habit_id == habit_id,
            HabitCompletion.user_id == user_id,
            HabitCompletion.is_deleted.is_(False),
        )
        .order_by(HabitCompletion.completed_date.desc(), HabitCompletion.created_at.desc())
    )
    completions = (await db.execute(completions_stmt)).scalars().all()
    return [_to_completion_response(completion) for completion in completions]


@router.get("/habits/{habit_id}/streaks", response_model=StreakResponse)
async def get_habit_streaks(
    habit_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> StreakResponse:
    stmt = select(Habit).where(
        Habit.id == habit_id,
        Habit.user_id == user_id,
        Habit.is_deleted.is_(False),
    )
    habit = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if habit is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Habit not found.")

    if habit.history_version == 2:
        raise HTTPException(409, "Inspect versioned session periods. Retained legacy counters are not current session streaks.")
    as_of_day = _local_date_for(_aware_utc_now().replace(tzinfo=None), habit.timezone)
    await _refresh_habit_streaks(db, habit, as_of_day)
    await db.commit()
    await db.refresh(habit)

    last_stmt = (
        select(HabitCompletion.completed_date)
        .where(
            HabitCompletion.habit_id == habit_id,
            HabitCompletion.user_id == user_id,
            HabitCompletion.is_deleted.is_(False),
        )
        .order_by(HabitCompletion.completed_date.desc())
        .limit(1)
    )
    last_completed = (await db.execute(last_stmt)).scalar_one_or_none()

    return StreakResponse(
        habit_id=str(habit.id),
        current_streak=habit.current_streak,
        longest_streak=habit.longest_streak,
        total_completions=habit.total_completions,
        last_completed_date=last_completed,
        timezone=habit.timezone,
    )
