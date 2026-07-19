import json
from calendar import monthrange
from datetime import datetime, time, timedelta, timezone
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dateutil.tz import gettz
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CalendarEvent, NotificationEvent, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.calendar import (
    CalendarEventReminderResponse,
    CalendarOccurrenceResponse,
    CalendarEventResponse,
    CalendarEventWithRemindersResponse,
    CreateCalendarEventRequest,
    CreateEventReminderRequest,
    UpdateCalendarEventRequest,
    UpdateEventReminderRequest,
)
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

VALID_REMINDER_TYPES = {"notification", "email"}
CALENDAR_SOURCE_MODULE = "calendar"
CALENDAR_ENTITY_TYPE = "calendar_event"
VALID_RRULE_FREQUENCIES = {"DAILY", "WEEKLY", "MONTHLY"}
VALID_RRULE_KEYS = {"FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL"}
VALID_RECURRENCE_EDIT_MODES = {"this", "this_and_future", "all"}
WEEKDAY_INDEX = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}
RRULE_ORDER = ["FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL"]
RECURRENCE_EXCEPTION_PREFIX = "recurrence-exception"
RECURRENCE_SPLIT_PREFIX = "recurrence-split"

router = APIRouter(
    tags=["calendar"],
    dependencies=[Depends(set_rls_context)],
)


def _timezone_info(timezone_name: str):
    try:
        return ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError:
        return gettz(timezone_name)


def _parse_timezone(value: str | None) -> str:
    timezone_name = (value or "UTC").strip() or "UTC"
    if _timezone_info(timezone_name) is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"timezone must be a valid IANA timezone, got {timezone_name!r}.",
        )
    return timezone_name


def _parse_datetime(value: str, field_name: str) -> datetime:
    normalized = value.replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be a valid ISO 8601 datetime.",
        ) from exc


def _to_utc(value: datetime, timezone_name: str) -> datetime:
    if value.tzinfo is None:
        tzinfo = _timezone_info(timezone_name)
        if tzinfo is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"timezone must be a valid IANA timezone, got {timezone_name!r}.",
            )
        value = value.replace(tzinfo=tzinfo)
    return value.astimezone(timezone.utc)


def _to_utc_response(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _date_part(value: str, field_name: str):
    parsed = _parse_datetime(value, field_name)
    return parsed.date()


def _normalize_event_window(
    start_time: str,
    end_time: str,
    timezone_name: str,
    is_all_day: bool,
) -> tuple[str, str]:
    if is_all_day:
        tzinfo = _timezone_info(timezone_name)
        if tzinfo is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"timezone must be a valid IANA timezone, got {timezone_name!r}.",
            )
        start_local = datetime.combine(_date_part(start_time, "start_time"), time.min, tzinfo=tzinfo)
        end_local = datetime.combine(_date_part(end_time, "end_time"), time.min, tzinfo=tzinfo)
        if end_local <= start_local:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="all-day end_time date must be after start_time date.",
            )
        return _to_utc_response(start_local), _to_utc_response(end_local)

    start_dt = _to_utc(_parse_datetime(start_time, "start_time"), timezone_name)
    end_dt = _to_utc(_parse_datetime(end_time, "end_time"), timezone_name)
    if end_dt <= start_dt:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="end_time must be after start_time.",
        )
    return _to_utc_response(start_dt), _to_utc_response(end_dt)


def _normalize_range_boundary(value: str, field_name: str) -> str:
    parsed = _to_utc(_parse_datetime(value, field_name), "UTC")
    return _to_utc_response(parsed)


def _parse_utc_response(value: str, field_name: str) -> datetime:
    return _to_utc(_parse_datetime(value, field_name), "UTC")


def _parse_rrule(recurrence_rule: str | None) -> dict[str, str] | None:
    if recurrence_rule is None:
        return None

    normalized_rule = recurrence_rule.strip()
    if not normalized_rule:
        return None
    if normalized_rule.upper().startswith("RRULE:"):
        normalized_rule = normalized_rule.split(":", 1)[1]

    parts: dict[str, str] = {}
    for raw_part in normalized_rule.split(";"):
        if not raw_part:
            continue
        if "=" not in raw_part:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid RRULE segment.")
        key, value = raw_part.split("=", 1)
        key = key.strip().upper()
        value = value.strip().upper()
        if key not in VALID_RRULE_KEYS:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"RRULE {key} is not supported.")
        if key in parts:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"RRULE {key} cannot be repeated.")
        if not value:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"RRULE {key} cannot be empty.")
        parts[key] = value

    freq = parts.get("FREQ")
    if freq not in VALID_RRULE_FREQUENCIES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE FREQ must be DAILY, WEEKLY, or MONTHLY.")

    if "INTERVAL" in parts:
        try:
            interval = int(parts["INTERVAL"])
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE INTERVAL must be a positive integer.") from exc
        if interval < 1:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE INTERVAL must be a positive integer.")

    if "COUNT" in parts:
        try:
            count = int(parts["COUNT"])
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE COUNT must be a positive integer.") from exc
        if count < 1:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE COUNT must be a positive integer.")

    if "BYDAY" in parts:
        days = parts["BYDAY"].split(",")
        if not days or any(day not in WEEKDAY_INDEX for day in days):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE BYDAY contains an unsupported weekday.")

    if "UNTIL" in parts:
        try:
            datetime.strptime(parts["UNTIL"], "%Y%m%dT%H%M%SZ")
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE UNTIL must use YYYYMMDDTHHMMSSZ.") from exc

    return parts


def _serialize_rrule(parts: dict[str, str] | None) -> str | None:
    if parts is None:
        return None
    return ";".join(f"{key}={parts[key]}" for key in RRULE_ORDER if key in parts)


def _validate_rrule(recurrence_rule: str | None) -> str | None:
    return _serialize_rrule(_parse_rrule(recurrence_rule))


def _rrule_until_datetime(parts: dict[str, str]) -> datetime | None:
    until_value = parts.get("UNTIL")
    if until_value is None:
        return None
    return datetime.strptime(until_value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)


def _format_rrule_until(value: datetime) -> str:
    return value.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def _add_months(value: datetime, months: int) -> datetime | None:
    month_index = value.month - 1 + months
    year = value.year + month_index // 12
    month = month_index % 12 + 1
    if value.day > monthrange(year, month)[1]:
        return None
    return value.replace(year=year, month=month)


def _event_duration(event: CalendarEvent) -> timedelta:
    return _parse_utc_response(event.end_time, "event.end_time") - _parse_utc_response(event.start_time, "event.start_time")


def _occurrence_start_key(value: datetime) -> str:
    return _to_utc_response(value)


def _occurrence_from_event(
    event: CalendarEvent,
    root_event_id: UUID,
    is_override: bool = False,
) -> CalendarOccurrenceResponse:
    return CalendarOccurrenceResponse(
        event_id=str(event.id),
        root_event_id=str(root_event_id),
        title=event.title,
        start_time=event.start_time,
        end_time=event.end_time,
        occurrence_start=event.start_time,
        occurrence_end=event.end_time,
        timezone=event.timezone,
        is_all_day=event.is_all_day,
        is_override=is_override,
    )


def _occurrence_overlaps(occurrence_start: datetime, occurrence_end: datetime, range_start: datetime, range_end: datetime) -> bool:
    return occurrence_end > range_start and occurrence_start < range_end


def _weekly_candidate(base_local: datetime, week_index: int, weekday: int) -> datetime:
    week_start = base_local - timedelta(days=base_local.weekday())
    candidate_date = (week_start + timedelta(weeks=week_index, days=weekday)).date()
    return datetime.combine(candidate_date, base_local.timetz())


def _expand_event_occurrences(
    event: CalendarEvent,
    range_start: datetime,
    range_end: datetime,
    excluded_starts: set[str] | None = None,
) -> list[CalendarOccurrenceResponse]:
    duration = _event_duration(event)
    excluded = excluded_starts or set()
    parts = _parse_rrule(event.recurrence_rule)
    event_start_utc = _parse_utc_response(event.start_time, "event.start_time")
    event_end_utc = _parse_utc_response(event.end_time, "event.end_time")

    if parts is None:
        if _occurrence_overlaps(event_start_utc, event_end_utc, range_start, range_end):
            return [_occurrence_from_event(event, event.id)]
        return []

    tzinfo = _timezone_info(event.timezone)
    if tzinfo is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"timezone must be a valid IANA timezone, got {event.timezone!r}.",
        )

    base_local = event_start_utc.astimezone(tzinfo)
    frequency = parts["FREQ"]
    interval = int(parts.get("INTERVAL", "1"))
    count_limit = int(parts["COUNT"]) if "COUNT" in parts else None
    until = _rrule_until_datetime(parts)
    until_local = until.astimezone(tzinfo) if until is not None else None
    range_end_local = range_end.astimezone(tzinfo)

    results: list[CalendarOccurrenceResponse] = []
    generated_count = 0
    iteration = 0
    max_iterations = 5000

    while iteration < max_iterations:
        candidates: list[datetime] = []
        if frequency == "DAILY":
            candidates.append(base_local + timedelta(days=iteration * interval))
        elif frequency == "WEEKLY":
            weekdays = [WEEKDAY_INDEX[day] for day in parts.get("BYDAY", "").split(",") if day]
            if not weekdays:
                weekdays = [base_local.weekday()]
            candidates = [_weekly_candidate(base_local, iteration * interval, weekday) for weekday in weekdays]
            candidates.sort()
        elif frequency == "MONTHLY":
            candidate = _add_months(base_local, iteration * interval)
            if candidate is not None:
                candidates.append(candidate)

        should_stop = False
        for candidate_local in candidates:
            if candidate_local < base_local:
                continue
            if until_local is not None and candidate_local > until_local:
                should_stop = True
                continue

            generated_count += 1
            if count_limit is not None and generated_count > count_limit:
                should_stop = True
                break

            occurrence_start = candidate_local.astimezone(timezone.utc)
            occurrence_end = occurrence_start + duration
            if occurrence_start > range_end:
                should_stop = True
                break
            if _occurrence_start_key(occurrence_start) in excluded:
                continue
            if _occurrence_overlaps(occurrence_start, occurrence_end, range_start, range_end):
                results.append(
                    CalendarOccurrenceResponse(
                        event_id=str(event.id),
                        root_event_id=str(event.id),
                        title=event.title,
                        start_time=event.start_time,
                        end_time=event.end_time,
                        occurrence_start=_to_utc_response(occurrence_start),
                        occurrence_end=_to_utc_response(occurrence_end),
                        timezone=event.timezone,
                        is_all_day=event.is_all_day,
                        is_override=False,
                    )
                )

        if should_stop:
            break
        if candidates and candidates[-1] > range_end_local and frequency != "WEEKLY":
            break
        iteration += 1

    return results


def _validate_reminder_type(value: str, field_name: str = "reminder_type") -> None:
    if value not in VALID_REMINDER_TYPES:
        options = ", ".join(sorted(VALID_REMINDER_TYPES))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {field_name}. Must be one of: {options}.",
        )


def _compute_remind_at(start_time: str, offset_minutes: int) -> str:
    start_dt = _to_utc(_parse_datetime(start_time, "event.start_time"), "UTC")
    return _to_utc_response(start_dt - timedelta(minutes=offset_minutes))


def _notification_datetime_response(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return _to_utc_response(value)


def _calendar_notification_payload(
    event: CalendarEvent,
    offset_minutes: int,
    reminder_type: str,
) -> str:
    body_parts = []
    if event.description:
        body_parts.append(event.description)
    if event.location:
        body_parts.append(event.location)
    return json.dumps(
        {
            "title": event.title,
            "body": " - ".join(body_parts),
            "action": "open_entity",
            "entity_type": CALENDAR_ENTITY_TYPE,
            "offset_minutes": offset_minutes,
            "reminder_type": reminder_type,
        },
        separators=(",", ":"),
        sort_keys=True,
    )


def _calendar_notification_metadata(reminder: NotificationEvent) -> tuple[int, str]:
    try:
        payload = json.loads(reminder.payload)
    except json.JSONDecodeError:
        return 0, "notification" if reminder.priority == "normal" else "email"

    offset_minutes = payload.get("offset_minutes", 0)
    reminder_type = payload.get("reminder_type")
    if not isinstance(offset_minutes, int):
        offset_minutes = 0
    if reminder_type not in VALID_REMINDER_TYPES:
        reminder_type = "notification" if reminder.priority == "normal" else "email"
    return offset_minutes, reminder_type


def _to_calendar_event_response(event: CalendarEvent) -> CalendarEventResponse:
    return CalendarEventResponse(
        id=str(event.id),
        vault_id=str(event.vault_id),
        title=event.title,
        description=event.description,
        start_time=event.start_time,
        end_time=event.end_time,
        is_all_day=event.is_all_day,
        timezone=event.timezone,
        location=event.location,
        color=event.color,
        recurrence_rule=event.recurrence_rule,
        source=event.source,
        external_id=event.external_id,
        exclude_from_ai=event.exclude_from_ai,
        hlc_timestamp=event.hlc_timestamp,
        is_deleted=event.is_deleted,
        created_at=event.created_at.isoformat(),
        updated_at=event.updated_at.isoformat(),
    )


def _to_calendar_reminder_response(reminder: NotificationEvent) -> CalendarEventReminderResponse:
    offset_minutes, reminder_type = _calendar_notification_metadata(reminder)
    return CalendarEventReminderResponse(
        id=str(reminder.id),
        event_id=str(reminder.source_entity_id),
        remind_at=_notification_datetime_response(reminder.fire_at),
        offset_minutes=offset_minutes,
        reminder_type=reminder_type,
        is_triggered=reminder.status == "fired",
        hlc_timestamp=reminder.hlc_timestamp,
        is_deleted=reminder.is_deleted,
        created_at=reminder.created_at.isoformat(),
        updated_at=reminder.updated_at.isoformat(),
    )


async def _ensure_vault_exists(db: AsyncSession, vault_id: UUID) -> Vault:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    return vault


async def _ensure_event_exists(db: AsyncSession, event_id: UUID) -> CalendarEvent:
    stmt = select(CalendarEvent).where(
        CalendarEvent.id == event_id,
        CalendarEvent.is_deleted.is_(False),
    )
    event = (await db.execute(stmt)).scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Calendar event not found.")
    return event


async def _get_calendar_notification_event(db: AsyncSession, event_id: UUID) -> NotificationEvent | None:
    stmt = select(NotificationEvent).where(
        NotificationEvent.source_module == CALENDAR_SOURCE_MODULE,
        NotificationEvent.source_entity_id == event_id,
        NotificationEvent.is_deleted.is_(False),
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def _cancel_calendar_notification_event(db: AsyncSession, event_id: UUID, now: datetime) -> None:
    reminder = await _get_calendar_notification_event(db, event_id)
    if reminder is None:
        return
    reminder.status = "cancelled"
    reminder.hlc_timestamp = generate_server_hlc()
    reminder.updated_at = now


async def _sync_calendar_notification_event(
    db: AsyncSession,
    event: CalendarEvent,
    offset_minutes: int | None,
    reminder_type: str,
    now: datetime,
) -> NotificationEvent | None:
    _validate_reminder_type(reminder_type)
    if offset_minutes is None or event.is_deleted:
        await _cancel_calendar_notification_event(db, event.id, now)
        return None
    if offset_minutes < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="offset_minutes must be greater than or equal to 0.",
        )

    fire_at = _parse_utc_response(
        _compute_remind_at(event.start_time, offset_minutes), "remind_at"
    ).replace(tzinfo=None)
    reminder = await _get_calendar_notification_event(db, event.id)
    if reminder is None:
        reminder = NotificationEvent(
            vault_id=event.vault_id,
            source_module=CALENDAR_SOURCE_MODULE,
            source_entity_id=event.id,
            fire_at=fire_at,
            priority="normal" if reminder_type == "notification" else "low",
            status="scheduled",
            payload=_calendar_notification_payload(event, offset_minutes, reminder_type),
            hlc_timestamp=generate_server_hlc(),
            updated_at=now,
        )
        db.add(reminder)
        await db.flush()
        return reminder

    reminder.vault_id = event.vault_id
    reminder.fire_at = fire_at
    reminder.priority = "normal" if reminder_type == "notification" else "low"
    reminder.status = "scheduled"
    reminder.payload = _calendar_notification_payload(event, offset_minutes, reminder_type)
    reminder.is_read = False
    reminder.is_dismissed = False
    reminder.hlc_timestamp = generate_server_hlc()
    reminder.updated_at = now
    return reminder


async def _refresh_calendar_notification_event(db: AsyncSession, event: CalendarEvent, now: datetime) -> None:
    reminder = await _get_calendar_notification_event(db, event.id)
    if reminder is None or reminder.status == "cancelled":
        return
    offset_minutes, reminder_type = _calendar_notification_metadata(reminder)
    await _sync_calendar_notification_event(db, event, offset_minutes, reminder_type, now)


async def _recurrence_overrides_for_event(db: AsyncSession, event: CalendarEvent) -> list[CalendarEvent]:
    prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:{event.id}:"
    stmt = select(CalendarEvent).where(
        CalendarEvent.vault_id == event.vault_id,
        CalendarEvent.is_deleted.is_(False),
        CalendarEvent.external_id.like(f"{prefix}%"),
    )
    return list((await db.execute(stmt)).scalars().all())


def _override_occurrence_key(root_event_id: UUID, occurrence_start: datetime) -> str:
    return f"{RECURRENCE_EXCEPTION_PREFIX}:{root_event_id}:{_occurrence_start_key(occurrence_start)}"


def _split_external_id(root_event_id: UUID, occurrence_start: datetime) -> str:
    return f"{RECURRENCE_SPLIT_PREFIX}:{root_event_id}:{_occurrence_start_key(occurrence_start)}"


def _apply_update_fields(
    event: CalendarEvent,
    payload: UpdateCalendarEventRequest,
    normalized_start: str,
    normalized_end: str,
    next_is_all_day: bool,
    next_timezone: str,
) -> None:
    if "title" in payload.model_fields_set:
        if payload.title is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="title cannot be null.")
        event.title = payload.title

    if "description" in payload.model_fields_set:
        event.description = payload.description

    if "location" in payload.model_fields_set:
        event.location = payload.location

    if "color" in payload.model_fields_set:
        event.color = payload.color

    if "recurrence_rule" in payload.model_fields_set:
        event.recurrence_rule = _validate_rrule(payload.recurrence_rule)

    if "exclude_from_ai" in payload.model_fields_set:
        if payload.exclude_from_ai is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="exclude_from_ai cannot be null.",
            )
        event.exclude_from_ai = payload.exclude_from_ai

    event.start_time = normalized_start
    event.end_time = normalized_end
    event.is_all_day = next_is_all_day
    event.timezone = next_timezone
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = utc_now()


def _next_event_window(event: CalendarEvent, payload: UpdateCalendarEventRequest) -> tuple[str, str, bool, str]:
    next_start_time = event.start_time
    next_end_time = event.end_time
    next_is_all_day = event.is_all_day
    next_timezone = event.timezone

    if "start_time" in payload.model_fields_set:
        if payload.start_time is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="start_time cannot be null.")
        next_start_time = payload.start_time

    if "end_time" in payload.model_fields_set:
        if payload.end_time is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="end_time cannot be null.")
        next_end_time = payload.end_time

    if "is_all_day" in payload.model_fields_set:
        if payload.is_all_day is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="is_all_day cannot be null.")
        next_is_all_day = payload.is_all_day

    if "timezone" in payload.model_fields_set:
        if payload.timezone is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="timezone cannot be null.")
        next_timezone = _parse_timezone(payload.timezone)

    normalized_start, normalized_end = _normalize_event_window(
        next_start_time,
        next_end_time,
        next_timezone,
        next_is_all_day,
    )
    return normalized_start, normalized_end, next_is_all_day, next_timezone


def _validate_recurrence_edit_request(event: CalendarEvent, payload: UpdateCalendarEventRequest) -> str:
    mode = payload.recurrence_edit_mode or "all"
    if mode not in VALID_RECURRENCE_EDIT_MODES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="recurrence_edit_mode must be one of: all, this, this_and_future.",
        )
    if mode == "all":
        return mode
    if event.recurrence_rule is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="recurrence_edit_mode requires a recurring event.",
        )
    if not payload.occurrence_start:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="occurrence_start is required for recurrence edit mode.",
        )
    _parse_utc_response(payload.occurrence_start, "occurrence_start")
    return mode


def _new_event_from_series(
    event: CalendarEvent,
    payload: UpdateCalendarEventRequest,
    normalized_start: str,
    normalized_end: str,
    next_is_all_day: bool,
    next_timezone: str,
    external_id: str,
    recurrence_rule: str | None,
) -> CalendarEvent:
    now = utc_now()
    return CalendarEvent(
        vault_id=event.vault_id,
        title=payload.title if "title" in payload.model_fields_set and payload.title is not None else event.title,
        description=payload.description if "description" in payload.model_fields_set else event.description,
        start_time=normalized_start,
        end_time=normalized_end,
        is_all_day=next_is_all_day,
        timezone=next_timezone,
        location=payload.location if "location" in payload.model_fields_set else event.location,
        color=payload.color if "color" in payload.model_fields_set else event.color,
        recurrence_rule=recurrence_rule,
        source=event.source,
        external_id=external_id,
        exclude_from_ai=payload.exclude_from_ai if "exclude_from_ai" in payload.model_fields_set and payload.exclude_from_ai is not None else event.exclude_from_ai,
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )


@router.get("/vaults/{vault_id}/calendar-events", response_model=list[CalendarEventResponse])
async def list_calendar_events(
    vault_id: UUID,
    start: str | None = Query(default=None),
    end: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> list[CalendarEventResponse]:
    await _ensure_vault_exists(db, vault_id)
    normalized_start: str | None = None
    normalized_end: str | None = None
    if start is not None:
        normalized_start = _normalize_range_boundary(start, "start")
    if end is not None:
        normalized_end = _normalize_range_boundary(end, "end")

    stmt = select(CalendarEvent).where(
        CalendarEvent.vault_id == vault_id,
        CalendarEvent.is_deleted.is_(False),
    )
    if normalized_start is not None:
        stmt = stmt.where(CalendarEvent.start_time >= normalized_start)
    if normalized_end is not None:
        stmt = stmt.where(CalendarEvent.start_time <= normalized_end)

    stmt = stmt.order_by(CalendarEvent.start_time.asc(), CalendarEvent.created_at.asc())
    events = (await db.execute(stmt)).scalars().all()
    return [_to_calendar_event_response(event) for event in events]


@router.post(
    "/vaults/{vault_id}/calendar-events",
    response_model=CalendarEventResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_calendar_event(
    vault_id: UUID,
    payload: CreateCalendarEventRequest,
    db: AsyncSession = Depends(get_db),
) -> CalendarEventResponse:
    await _ensure_vault_exists(db, vault_id)
    timezone_name = _parse_timezone(payload.timezone)
    start_time, end_time = _normalize_event_window(
        payload.start_time,
        payload.end_time,
        timezone_name,
        payload.is_all_day,
    )

    now = utc_now()
    event = CalendarEvent(
        vault_id=vault_id,
        title=payload.title,
        description=payload.description,
        start_time=start_time,
        end_time=end_time,
        is_all_day=payload.is_all_day,
        timezone=timezone_name,
        location=payload.location,
        color=payload.color,
        recurrence_rule=_validate_rrule(payload.recurrence_rule),
        source="manual",
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )

    db.add(event)
    await db.commit()
    await db.refresh(event)
    return _to_calendar_event_response(event)


@router.get("/calendar-events/{event_id}", response_model=CalendarEventWithRemindersResponse)
async def get_calendar_event(
    event_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> CalendarEventWithRemindersResponse:
    event = await _ensure_event_exists(db, event_id)
    reminder_stmt = (
        select(NotificationEvent)
        .where(
            NotificationEvent.source_module == CALENDAR_SOURCE_MODULE,
            NotificationEvent.source_entity_id == event_id,
            NotificationEvent.status != "cancelled",
            NotificationEvent.is_deleted.is_(False),
        )
        .order_by(NotificationEvent.fire_at.asc(), NotificationEvent.created_at.asc())
    )
    reminders = (await db.execute(reminder_stmt)).scalars().all()
    return CalendarEventWithRemindersResponse(
        event=_to_calendar_event_response(event),
        reminders=[_to_calendar_reminder_response(reminder) for reminder in reminders],
    )


@router.get("/calendar-events/{event_id}/occurrences", response_model=list[CalendarOccurrenceResponse])
async def list_calendar_event_occurrences(
    event_id: UUID,
    start: str = Query(...),
    end: str = Query(...),
    db: AsyncSession = Depends(get_db),
) -> list[CalendarOccurrenceResponse]:
    event = await _ensure_event_exists(db, event_id)
    range_start = _parse_utc_response(_normalize_range_boundary(start, "start"), "start")
    range_end = _parse_utc_response(_normalize_range_boundary(end, "end"), "end")
    if range_end <= range_start:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="end must be after start.")

    overrides = await _recurrence_overrides_for_event(db, event)
    override_prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:{event.id}:"
    excluded_starts = {
        override.external_id[len(override_prefix):]
        for override in overrides
        if override.external_id is not None and override.external_id.startswith(override_prefix)
    }
    occurrences = _expand_event_occurrences(event, range_start, range_end, excluded_starts)
    for override in overrides:
        override_start = _parse_utc_response(override.start_time, "override.start_time")
        override_end = _parse_utc_response(override.end_time, "override.end_time")
        if _occurrence_overlaps(override_start, override_end, range_start, range_end):
            occurrences.append(_occurrence_from_event(override, event.id, is_override=True))

    occurrences.sort(key=lambda item: item.occurrence_start)
    return occurrences


@router.patch("/calendar-events/{event_id}", response_model=CalendarEventResponse)
async def update_calendar_event(
    event_id: UUID,
    payload: UpdateCalendarEventRequest,
    db: AsyncSession = Depends(get_db),
) -> CalendarEventResponse:
    event = await _ensure_event_exists(db, event_id)
    update_fields = payload.model_fields_set - {"recurrence_edit_mode", "occurrence_start"}
    if not update_fields:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    mode = _validate_recurrence_edit_request(event, payload)
    normalized_start, normalized_end, next_is_all_day, next_timezone = _next_event_window(event, payload)

    if mode == "this":
        occurrence_start = _parse_utc_response(payload.occurrence_start or "", "occurrence_start")
        if "start_time" not in payload.model_fields_set:
            normalized_start = _to_utc_response(occurrence_start)
        if "end_time" not in payload.model_fields_set:
            normalized_end = _to_utc_response(occurrence_start + _event_duration(event))
        override = _new_event_from_series(
            event,
            payload,
            normalized_start,
            normalized_end,
            next_is_all_day,
            next_timezone,
            _override_occurrence_key(event.id, occurrence_start),
            None,
        )
        db.add(override)
        await db.commit()
        await db.refresh(override)
        return _to_calendar_event_response(override)

    if mode == "this_and_future":
        occurrence_start = _parse_utc_response(payload.occurrence_start or "", "occurrence_start")
        until = occurrence_start - timedelta(seconds=1)
        parts = _parse_rrule(event.recurrence_rule)
        if parts is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="recurrence_edit_mode requires a recurring event.")
        event.recurrence_rule = _serialize_rrule({**parts, "UNTIL": _format_rrule_until(until)})
        event.hlc_timestamp = generate_server_hlc()
        event.updated_at = utc_now()

        if "start_time" not in payload.model_fields_set:
            normalized_start = _to_utc_response(occurrence_start)
        if "end_time" not in payload.model_fields_set:
            normalized_end = _to_utc_response(occurrence_start + _event_duration(event))

        new_rule = _validate_rrule(payload.recurrence_rule) if "recurrence_rule" in payload.model_fields_set else _serialize_rrule({key: value for key, value in parts.items() if key != "UNTIL"})
        split_event = _new_event_from_series(
            event,
            payload,
            normalized_start,
            normalized_end,
            next_is_all_day,
            next_timezone,
            _split_external_id(event.id, occurrence_start),
            new_rule,
        )
        db.add(split_event)
        await db.commit()
        await db.refresh(split_event)
        return _to_calendar_event_response(split_event)

    _apply_update_fields(event, payload, normalized_start, normalized_end, next_is_all_day, next_timezone)
    await _refresh_calendar_notification_event(db, event, event.updated_at)

    await db.commit()
    await db.refresh(event)
    return _to_calendar_event_response(event)


@router.delete("/calendar-events/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_calendar_event(
    event_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> Response:
    event = await _ensure_event_exists(db, event_id)
    event.is_deleted = True
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = utc_now()
    await _cancel_calendar_notification_event(db, event.id, event.updated_at)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/calendar-events/{event_id}/reminders",
    response_model=CalendarEventReminderResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_event_reminder(
    event_id: UUID,
    payload: CreateEventReminderRequest,
    db: AsyncSession = Depends(get_db),
) -> CalendarEventReminderResponse:
    event = await _ensure_event_exists(db, event_id)
    now = utc_now()
    reminder = await _sync_calendar_notification_event(
        db,
        event,
        payload.offset_minutes,
        payload.reminder_type,
        now,
    )
    if reminder is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Calendar reminder was not created.")
    await db.commit()
    await db.refresh(reminder)
    return _to_calendar_reminder_response(reminder)


@router.patch("/calendar-event-reminders/{reminder_id}", response_model=CalendarEventReminderResponse)
async def update_event_reminder(
    reminder_id: UUID,
    payload: UpdateEventReminderRequest,
    db: AsyncSession = Depends(get_db),
) -> CalendarEventReminderResponse:
    stmt = select(NotificationEvent).where(
        NotificationEvent.id == reminder_id,
        NotificationEvent.source_module == CALENDAR_SOURCE_MODULE,
        NotificationEvent.status != "cancelled",
        NotificationEvent.is_deleted.is_(False),
    )
    reminder = (await db.execute(stmt)).scalar_one_or_none()
    if reminder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event reminder not found.")
    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    event = await _ensure_event_exists(db, reminder.source_entity_id)
    offset_minutes, reminder_type = _calendar_notification_metadata(reminder)
    if "offset_minutes" in payload.model_fields_set:
        if payload.offset_minutes is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="offset_minutes cannot be null.",
            )
        offset_minutes = payload.offset_minutes

    if "reminder_type" in payload.model_fields_set:
        if payload.reminder_type is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="reminder_type cannot be null.",
            )
        _validate_reminder_type(payload.reminder_type)
        reminder_type = payload.reminder_type

    reminder = await _sync_calendar_notification_event(db, event, offset_minutes, reminder_type, utc_now())
    if reminder is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Calendar reminder was not updated.")
    await db.commit()
    await db.refresh(reminder)
    return _to_calendar_reminder_response(reminder)


@router.delete("/calendar-event-reminders/{reminder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_event_reminder(
    reminder_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> Response:
    stmt = select(NotificationEvent).where(
        NotificationEvent.id == reminder_id,
        NotificationEvent.source_module == CALENDAR_SOURCE_MODULE,
        NotificationEvent.status != "cancelled",
        NotificationEvent.is_deleted.is_(False),
    )
    reminder = (await db.execute(stmt)).scalar_one_or_none()
    if reminder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event reminder not found.")

    reminder.status = "cancelled"
    reminder.hlc_timestamp = generate_server_hlc()
    reminder.updated_at = utc_now()
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
