import hashlib
import json
from collections.abc import Iterator
from datetime import datetime, time, timedelta, timezone
from typing import Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dateutil.tz import gettz, datetime_exists
from dateutil.rrule import rrulestr
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, CalendarEvent, CalendarEventReminder, NotificationEvent, Vault, utc_now
from backend.calendar_reminders import _stamp
from backend.calendar_lineage import RECURRENCE_EXCEPTION_PREFIX, lock_calendar_event
from backend.calendar_expansion import CalendarExpansionBudget
from backend.calendar_write_locks import lock_calendar_writes
from backend.db.session import get_db
from backend.schemas.calendar import (
    CalendarEventReminderResponse,
    CalendarOccurrenceResponse,
    CalendarEventResponse,
    CalendarEventWithRemindersResponse,
    CreateCalendarEventRequest,
    CreateEventReminderRequest,
    ReviewedRecurrenceReceipt,
    ReviewedRecurrenceRequest,
    RetiredRecurrenceReceipt,
    UpdateCalendarEventRequest,
    UpdateEventReminderRequest,
)
from backend.security.account_write_order import hold_account_write_gate
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority, hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import generate_server_hlc

VALID_REMINDER_TYPES = {"notification", "email"}
CALENDAR_SOURCE_MODULE = "calendar"
CALENDAR_ENTITY_TYPE = "calendar_event"
VALID_RRULE_FREQUENCIES = {"DAILY", "WEEKLY", "MONTHLY"}
VALID_RRULE_KEYS = {"FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL"}
VALID_RECURRENCE_EDIT_MODES = {"this", "this_and_future", "all"}
WEEKDAY_INDEX = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}
RRULE_ORDER = ["FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL"]
RECURRENCE_SPLIT_PREFIX = "recurrence-split"

router = APIRouter(
    tags=["calendar"],
    dependencies=[Depends(set_rls_context)],
)
reviewed_recurrence_router = APIRouter(
    tags=["calendar"], route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)],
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


async def validate_synced_calendar_event(db: AsyncSession, existing: CalendarEvent | None, payload: dict, *, allow_restore: bool = False) -> None:
    if "deletion_batch_id" in payload and payload["deletion_batch_id"] != (existing.deletion_batch_id if existing else None):
        raise HTTPException(409, "Calendar deletion provenance is server-managed.")
    if existing is not None and (existing.is_deleted or payload.get("is_deleted") is True) and "external_id" in payload and payload["external_id"] != existing.external_id:
        raise HTTPException(409, "Deleted Calendar relationships cannot be changed.")
    if existing is not None and (existing.is_deleted or payload.get("is_deleted") is True):
        original = existing.model_dump(mode="json")
        for field in (
            "title", "description", "start_time", "end_time", "is_all_day", "location", "color",
            "recurrence_rule", "source", "exclude_from_ai", "timezone",
        ):
            if field in payload and payload[field] != original[field]:
                raise HTTPException(409, "Calendar deletion and restore cannot also edit event details.")
    if "is_deleted" in payload and not isinstance(payload["is_deleted"], bool):
        raise HTTPException(400, "Calendar is_deleted must be a boolean.")
    values = {**(existing.model_dump() if existing is not None else {}), **payload}
    if existing is not None and str(values.get("vault_id")) != str(existing.vault_id):
        raise HTTPException(400, "Calendar events cannot move between vaults.")
    if existing is not None and existing.is_deleted and not values.get("is_deleted"):
        if not allow_restore:
            raise HTTPException(409, "Restore the deleted event through its restore workflow before editing.")
        if existing.recurrence_rule or (existing.external_id or "").startswith(f"{RECURRENCE_EXCEPTION_PREFIX}:"):
            raise HTTPException(409, "Recurring events need a reviewed series restore.")
        original = existing.model_dump(mode="json")
        for field in (
            "vault_id", "title", "description", "start_time", "end_time", "is_all_day",
            "location", "color", "recurrence_rule", "source", "external_id",
            "exclude_from_ai", "timezone",
        ):
            if field in payload and payload[field] != original[field]:
                raise HTTPException(409, "Restore the event before editing its details.")
    if existing is not None and values.get("is_deleted"):
        return
    if not isinstance(values.get("title"), str) or not values["title"].strip():
        raise HTTPException(400, "Calendar title cannot be blank.")
    for field in ("timezone", "start_time", "end_time"):
        if not isinstance(values.get(field), str) or not values[field].strip():
            raise HTTPException(400, f"Calendar {field} must be a valid string.")
    if values.get("recurrence_rule") is not None and not isinstance(values["recurrence_rule"], str):
        raise HTTPException(400, "Calendar recurrence_rule must be a string or null.")
    if not isinstance(values.get("is_all_day", False), bool):
        raise HTTPException(400, "Calendar is_all_day must be a boolean.")
    _parse_timezone(values.get("timezone", "UTC"))
    start = _parse_utc_response(values.get("start_time", ""), "start_time")
    end = _parse_utc_response(values.get("end_time", ""), "end_time")
    if end <= start:
        raise HTTPException(400, "Calendar end must be after start.")
    _validate_rrule(values.get("recurrence_rule"))
    if existing is not None and str(values.get("vault_id")) != str(existing.vault_id):
        raise HTTPException(400, "Calendar events cannot move between vaults.")
    try:
        vault_id = UUID(str(values.get("vault_id", "")))
    except ValueError:
        raise HTTPException(400, "Calendar vault_id is invalid.")
    await _ensure_vault_exists(db, vault_id)
    external_id = values.get("external_id")
    if isinstance(external_id, str) and external_id.startswith(f"{RECURRENCE_EXCEPTION_PREFIX}:"):
        try:
            _, parent_id, anchor = external_id.split(":", 2)
            parent = await _ensure_event_exists(db, UUID(parent_id), for_update=True)
        except ValueError:
            raise HTTPException(400, "The recurrence exception identity is invalid.")
        if parent.vault_id != vault_id or not parent.recurrence_rule:
            raise HTTPException(400, "A recurrence exception must belong to a recurring event in this vault.")
        _validate_recurrence_edit_request(parent, UpdateCalendarEventRequest(recurrence_edit_mode="this", occurrence_start=anchor))
        if existing is None:
            duplicate = (await db.execute(select(CalendarEvent.id).where(
                CalendarEvent.vault_id == vault_id,
                CalendarEvent.external_id == external_id,
            ))).scalar_one_or_none()
            if duplicate is not None:
                raise HTTPException(409, "This recurrence occurrence already has an exception. Reload the series.")
    elif values.get("is_deleted"):
        raise HTTPException(400, "A new deleted event must be a recurrence cancellation.")


def _rrule_until_datetime(parts: dict[str, str]) -> datetime | None:
    until_value = parts.get("UNTIL")
    if until_value is None:
        return None
    return datetime.strptime(until_value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)


def _format_rrule_until(value: datetime) -> str:
    return value.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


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


def _iter_series_starts(event: CalendarEvent, *, budget: CalendarExpansionBudget | None = None) -> Iterator[datetime]:
    parts = _parse_rrule(event.recurrence_rule)
    if parts is None:
        return
    base = _parse_utc_response(event.start_time, "event.start_time").astimezone(_timezone_info(event.timezone))
    count = int(parts["COUNT"]) if "COUNT" in parts else None
    until = _rrule_until_datetime(parts)
    rule = rrulestr(_serialize_rrule({key: value for key, value in parts.items() if key not in {"COUNT", "UNTIL"}}), dtstart=base)
    emitted = 0
    for index, candidate in enumerate(rule):
        if budget is not None:
            budget.consume()
        if index >= 100_000:
            raise HTTPException(400, "This series is too large to review in one operation. Shorten the repeat range.")
        if not datetime_exists(candidate):
            continue
        instant = base.astimezone(timezone.utc) if candidate.replace(tzinfo=None) == base.replace(tzinfo=None) else candidate.astimezone(timezone.utc)
        if (until is not None and instant > until) or (count is not None and emitted >= count):
            break
        yield instant
        emitted += 1
        if count is not None and emitted >= count:
            break


def _series_starts(event: CalendarEvent, range_end: datetime, take: int | None = None, *, budget: CalendarExpansionBudget | None = None) -> list[datetime]:
    starts = []
    if take == 0:
        return starts
    for instant in _iter_series_starts(event, budget=budget):
        if instant > range_end:
            break
        starts.append(instant)
        if take is not None and len(starts) >= take:
            break
    return starts


def _occurrence_end(event: CalendarEvent, start: datetime) -> datetime:
    if not event.is_all_day:
        return start + _event_duration(event)
    tz = _timezone_info(event.timezone)
    days = (_parse_utc_response(event.end_time, "event.end_time").astimezone(tz).date() - _parse_utc_response(event.start_time, "event.start_time").astimezone(tz).date()).days
    return (start.astimezone(tz) + timedelta(days=days)).astimezone(timezone.utc)


def _expand_event_occurrences(
    event: CalendarEvent,
    range_start: datetime,
    range_end: datetime,
    excluded_starts: set[str] | None = None,
    *,
    budget: CalendarExpansionBudget | None = None,
    required_starts: set[str] | None = None,
) -> list[CalendarOccurrenceResponse]:
    excluded = excluded_starts or set()
    if _parse_rrule(event.recurrence_rule) is None:
        start = _parse_utc_response(event.start_time, "event.start_time")
        end = _parse_utc_response(event.end_time, "event.end_time")
        return [_occurrence_from_event(event, event.id)] if _occurrence_overlaps(start, end, range_start, range_end) else []
    results = []
    required = required_starts or set()
    verification_end = max([range_end, *(_parse_utc_response(value, "occurrence anchor") for value in required)])
    starts = _series_starts(event, verification_end, budget=budget)
    if required and not required.issubset({_occurrence_start_key(value) for value in starts}):
        raise HTTPException(400, "An occurrence anchor is not part of this series.")
    for start in starts:
        end = _occurrence_end(event, start)
        if _occurrence_start_key(start) not in excluded and _occurrence_overlaps(start, end, range_start, range_end):
            results.append(CalendarOccurrenceResponse(
                event_id=str(event.id), root_event_id=str(event.id), title=event.title,
                start_time=_to_utc_response(start), end_time=_to_utc_response(end),
                occurrence_start=_to_utc_response(start), occurrence_end=_to_utc_response(end),
                timezone=event.timezone, is_all_day=event.is_all_day, is_override=False,
            ))
    return results


def _validate_reminder_type(value: str, field_name: str = "reminder_type", *, allow_legacy: bool = False) -> None:
    if value not in VALID_REMINDER_TYPES:
        options = ", ".join(sorted(VALID_REMINDER_TYPES))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {field_name}. Must be one of: {options}.",
        )
    if value == 'email' and not allow_legacy:
        raise HTTPException(501, 'Email reminders are unavailable. Choose a notification reminder instead.')


def _compute_remind_at(start_time: str, offset_minutes: int) -> str:
    if type(offset_minutes) is not int or offset_minutes < 0:
        raise HTTPException(400, "offset_minutes must be a nonnegative integer.")
    start_dt = _to_utc(_parse_datetime(start_time, "event.start_time"), "UTC")
    try:
        return _to_utc_response(start_dt - timedelta(minutes=offset_minutes))
    except OverflowError as exc:
        raise HTTPException(400, "The reminder offset is outside the supported date range.") from exc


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
        deletion_batch_id=event.deletion_batch_id,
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


def _to_calendar_reminder_response(reminder: CalendarEventReminder) -> CalendarEventReminderResponse:
    return CalendarEventReminderResponse(
        id=str(reminder.id),
        event_id=str(reminder.event_id),
        remind_at=reminder.remind_at,
        offset_minutes=reminder.offset_minutes,
        reminder_type=reminder.reminder_type,
        is_triggered=reminder.is_triggered,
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


async def _ensure_event_exists(db: AsyncSession, event_id: UUID, *, for_update: bool = False) -> CalendarEvent:
    if for_update:
        event = await lock_calendar_event(db, event_id)
        if event is None or event.is_deleted:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Calendar event not found.")
        return event
    stmt = select(CalendarEvent).where(
        CalendarEvent.id == event_id,
        CalendarEvent.is_deleted.is_(False),
    )
    event = (await db.execute(stmt)).scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Calendar event not found.")
    return event


async def _cancel_calendar_notification_event(db: AsyncSession, event_id: UUID, now: datetime) -> None:
    from backend.push_delivery import cancel_unsent_deliveries
    reminders = (await db.execute(select(NotificationEvent).where(
        NotificationEvent.source_module == CALENDAR_SOURCE_MODULE,
        NotificationEvent.source_entity_id == event_id,
        NotificationEvent.is_deleted.is_(False),
    ))).scalars().all()
    for reminder in reminders:
        # Fired history remains fired, but its unsent external attempt must not
        # become eligible again when the parent is later restored.
        await cancel_unsent_deliveries(db, reminder.id, now)
        if reminder.status == "scheduled":
            reminder.status = "cancelled"
            _stamp(reminder, now)


async def _refresh_calendar_notification_event(db: AsyncSession, event: CalendarEvent, now: datetime) -> None:
    from backend.calendar_reminders import refresh_event_reminders
    await refresh_event_reminders(db, event)


async def _recurrence_overrides_for_event(db: AsyncSession, event: CalendarEvent, *, include_deleted: bool = False) -> list[CalendarEvent]:
    prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:{event.id}:"
    stmt = select(CalendarEvent).where(
        CalendarEvent.vault_id == event.vault_id,
        CalendarEvent.external_id.like(f"{prefix}%"),
    )
    if not include_deleted:
        stmt = stmt.where(CalendarEvent.is_deleted.is_(False))
    return list((await db.execute(stmt)).scalars().all())


async def cancel_calendar_reminders(db: AsyncSession, event: CalendarEvent) -> None:
    from backend.calendar_reminders import adopt_legacy_reminders, _stamp
    await adopt_legacy_reminders(db, event)
    now = utc_now()
    await _cancel_calendar_notification_event(db, event.id, now)
    reminders = (await db.execute(select(CalendarEventReminder).where(
        CalendarEventReminder.event_id == event.id, CalendarEventReminder.is_deleted.is_(False),
    ))).scalars().all()
    for reminder in reminders:
        reminder.is_deleted = True
        _stamp(reminder, now)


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
    _stamp(event, utc_now())


def _next_event_window(event: CalendarEvent, payload: UpdateCalendarEventRequest,
                       *, occurrence: datetime | None = None) -> tuple[str, str, bool, str]:
    next_start_time = event.start_time if occurrence is None else _to_utc_response(occurrence)
    next_end_time = event.end_time if occurrence is None else _to_utc_response(_occurrence_end(event, occurrence))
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

    if next_is_all_day:
        # Persisted bounds are UTC instants. Interpret their dates in the
        # original event timezone when the reviewer has not supplied dates.
        original_zone = _timezone_info(event.timezone)
        if original_zone is None:
            raise HTTPException(400, "The saved timezone is unavailable. Review this schedule before editing.")
        if "start_time" not in payload.model_fields_set:
            next_start_time = _parse_utc_response(next_start_time, "start_time").astimezone(original_zone).date().isoformat()
        if "end_time" not in payload.model_fields_set:
            next_end_time = _parse_utc_response(next_end_time, "end_time").astimezone(original_zone).date().isoformat()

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
    occurrence = _parse_utc_response(payload.occurrence_start, "occurrence_start")
    starts = _series_starts(event, occurrence)
    if not starts or starts[-1] != occurrence:
        raise HTTPException(400, "The selected time is not an occurrence of this series. Reload the calendar.")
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
    event = await stage_calendar_event(vault_id, payload, db)
    await db.commit()
    await db.refresh(event)
    return _to_calendar_event_response(event)


async def stage_calendar_event(vault_id: UUID, payload: CreateCalendarEventRequest, db: AsyncSession) -> CalendarEvent:
    """Stage validated scheduling data without independently committing it."""
    await _ensure_vault_exists(db, vault_id)
    await lock_calendar_writes(db, vault_id)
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
    return event


@router.get("/calendar-events/{event_id}", response_model=CalendarEventWithRemindersResponse)
async def get_calendar_event(
    event_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> CalendarEventWithRemindersResponse:
    event = await _ensure_event_exists(db, event_id, for_update=True)
    from backend.calendar_reminders import adopt_legacy_reminders
    await adopt_legacy_reminders(db, event)
    reminder_stmt = (
        select(CalendarEventReminder)
        .where(
            CalendarEventReminder.event_id == event_id,
            CalendarEventReminder.is_deleted.is_(False),
        )
        .order_by(CalendarEventReminder.remind_at.asc(), CalendarEventReminder.created_at.asc())
    )
    reminders = (await db.execute(reminder_stmt)).scalars().all()
    await db.commit()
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

    overrides = await _recurrence_overrides_for_event(db, event, include_deleted=True)
    override_prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:{event.id}:"
    excluded_starts = {
        _occurrence_start_key(_parse_utc_response(override.external_id[len(override_prefix):], "override occurrence"))
        for override in overrides
        if override.external_id is not None and override.external_id.startswith(override_prefix)
    }
    occurrences = _expand_event_occurrences(event, range_start, range_end, excluded_starts)
    for override in overrides:
        if override.is_deleted:
            continue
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
    event = await _ensure_event_exists(db, event_id, for_update=True)
    if has_browser_authority(db) and requires_recurrence_review(event):
        raise HTTPException(409, "Review changes to this recurring event before saving.")
    saved = await stage_calendar_event_update(db, event, payload)
    await db.commit()
    await db.refresh(saved)
    return _to_calendar_event_response(saved)


@reviewed_recurrence_router.post("/vaults/{vault_id}/calendar-events/{event_id}/reviewed-recurrence", response_model=ReviewedRecurrenceReceipt)
async def review_calendar_recurrence(vault_id: UUID, event_id: UUID, payload: ReviewedRecurrenceRequest,
                                     response: Response, actor: UUID = Depends(get_current_user_id),
                                     db: AsyncSession = Depends(get_db)) -> ReviewedRecurrenceReceipt:
    response.headers["Cache-Control"] = "private, no-store"
    return await record_calendar_recurrence(db, actor, vault_id, event_id, payload, action="apply")


@reviewed_recurrence_router.post("/vaults/{vault_id}/calendar-events/{event_id}/reviewed-recurrence/receipt",
             response_model=ReviewedRecurrenceReceipt)
async def recover_calendar_recurrence(vault_id: UUID, event_id: UUID, payload: ReviewedRecurrenceRequest,
                                      response: Response, actor: UUID = Depends(get_current_user_id),
                                      db: AsyncSession = Depends(get_db)) -> ReviewedRecurrenceReceipt:
    response.headers["Cache-Control"] = "private, no-store"
    return await record_calendar_recurrence(db, actor, vault_id, event_id, payload, action="inspect")


@reviewed_recurrence_router.post("/vaults/{vault_id}/calendar-events/{event_id}/reviewed-recurrence/retire",
             response_model=RetiredRecurrenceReceipt)
async def retire_calendar_recurrence(vault_id: UUID, event_id: UUID, payload: ReviewedRecurrenceRequest,
                                     actor: UUID = Depends(get_current_user_id),
                                     db: AsyncSession = Depends(get_db)) -> RetiredRecurrenceReceipt:
    return await record_calendar_recurrence(db, actor, vault_id, event_id, payload, action="retire")


async def record_calendar_recurrence(db: AsyncSession, actor: UUID, vault_id: UUID, event_id: UUID,
                                     payload: ReviewedRecurrenceRequest, *,
                                     action: Literal["apply", "inspect", "retire"]) -> ReviewedRecurrenceReceipt | RetiredRecurrenceReceipt:
    recover_only = action == "inspect"
    if not has_browser_authority(db):
        raise HTTPException(404, "The reviewed recurrence is unavailable.")
    try:
        await db.execute(text("SET LOCAL lock_timeout = '2s'"))
        await db.execute(text("SET LOCAL statement_timeout = '5s'"))
        owned = await db.scalar(select(Vault.id).where(Vault.id == vault_id, Vault.user_id == actor,
            Vault.vault_type == "cloud", Vault.is_deleted.is_(False)))
        if owned is None:
            raise HTTPException(404, "The reviewed recurrence is unavailable.")
        await hold_account_write_gate(db, actor)
        # Order both receipt inspection and the original before Vault/row locks.
        await lock_calendar_writes(db, vault_id, reviewing=True)
        access = await require_web_vault(db, vault_id, actor, "read" if recover_only else "manage", stable_read=recover_only)
        if access.role != "owner":
            raise HTTPException(404, "The reviewed recurrence is unavailable.")
        key = f"calendar-recurrence:{payload.operation_id}"
        body = [str(vault_id), str(event_id), payload.model_dump(mode="json", exclude_unset=True)]
        digest = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        prior = await existing_operation(db, actor, key)
        await hold_browser_authority(db)
        if prior is not None:
            if prior.request_hash != digest or prior.response_json is None:
                raise HTTPException(409, "The original recurrence change does not match.")
            record = json.loads(prior.response_json)
            if record.get("retired") is True:
                if action == "retire":
                    return RetiredRecurrenceReceipt.model_validate(record)
                raise HTTPException(410, "The original recurring change was retired.")
            if action == "retire":
                raise HTTPException(409, "The change was already saved. Check its receipt.")
            return ReviewedRecurrenceReceipt.model_validate(record)
        if recover_only:
            raise HTTPException(404, "No receipt exists for this recurrence change.")
        if action == "retire":
            receipt = RetiredRecurrenceReceipt(operation_id=payload.operation_id)
            db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=digest,
                                           response_json=receipt.model_dump_json()))
            await db.commit()
            return receipt
        event = await lock_calendar_event(db, event_id, vault_id=vault_id)
        if event is None or event.is_deleted:
            raise HTTPException(404, "The reviewed series is unavailable.")
        overrides = await _recurrence_overrides_for_event(db, event, include_deleted=True)
        identities = sorted([str(item.id), item.hlc_timestamp] for item in overrides)
        current_digest = hashlib.sha256(json.dumps(identities, separators=(",", ":")).encode()).hexdigest()
        if event.hlc_timestamp != payload.expected_revision or current_digest != payload.expected_exception_digest:
            raise HTTPException(409, "The series or an occurrence changed. Open the current event and review your changes.")
        changes = payload.changes
        if payload.delete:
            if not event.recurrence_rule or changes.model_fields_set - {"recurrence_edit_mode", "occurrence_start"}:
                raise HTTPException(422, "Review a recurring series and the exact deletion scope.")
            await stage_calendar_event_delete(db, event, changes)
            saved = event
        elif not event.recurrence_rule:
            if changes.recurrence_edit_mode != "this" or not event.external_id or not event.external_id.startswith(f"{RECURRENCE_EXCEPTION_PREFIX}:"):
                raise HTTPException(404, "The reviewed occurrence is unavailable.")
            _, parent_id, anchor = event.external_id.split(":", 2)
            parent = await _ensure_event_exists(db, UUID(parent_id))
            if parent.vault_id != vault_id or not changes.occurrence_start or _parse_utc_response(changes.occurrence_start, "occurrence_start") != _parse_utc_response(anchor, "occurrence_start"):
                raise HTTPException(409, "The reviewed occurrence changed. Open it again.")
            _validate_recurrence_edit_request(parent, changes)
            if changes.recurrence_rule is not None:
                raise HTTPException(422, "One occurrence cannot become a recurring series.")
            changes = changes.model_copy(update={"recurrence_edit_mode": "all", "occurrence_start": None})
            saved = await stage_calendar_event_update(db, event, changes)
        else:
            if changes.recurrence_edit_mode == "this" and changes.recurrence_rule is not None:
                # The browser echoes the unchanged parent rule. Only edits to
                # that rule are unsupported in a single-occurrence change.
                if changes.recurrence_rule != event.recurrence_rule:
                    raise HTTPException(422, "One occurrence cannot change the recurrence rule.")
            saved = await stage_calendar_event_update(db, event, changes)
        await hold_browser_authority(db)
        receipt = ReviewedRecurrenceReceipt(event_id=saved.id, revision=saved.hlc_timestamp)
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=digest,
                                       response_json=receipt.model_dump_json()))
        await db.commit()
        return receipt
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The recurrence change could not be verified. Check the original operation.") from None


async def stage_calendar_event_update(db: AsyncSession, event: CalendarEvent,
                                      payload: UpdateCalendarEventRequest) -> CalendarEvent:
    update_fields = payload.model_fields_set - {"recurrence_edit_mode", "occurrence_start"}
    if not update_fields:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    mode = _validate_recurrence_edit_request(event, payload)
    occurrence_start = _parse_utc_response(payload.occurrence_start or "", "occurrence_start") if mode != "all" else None
    if mode == "this_and_future" and _series_starts(event, occurrence_start) == [occurrence_start]:
        mode = "all"
    normalized_start, normalized_end, next_is_all_day, next_timezone = _next_event_window(
        event, payload, occurrence=occurrence_start if mode != "all" else None,
    )

    if mode == "this":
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
        prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:{event.id}:"
        matches = [item for item in await _recurrence_overrides_for_event(db, event, include_deleted=True)
                   if _parse_utc_response(item.external_id[len(prefix):], "override occurrence") == occurrence_start]
        if len(matches) > 1:
            raise HTTPException(409, "This occurrence has duplicate overrides. Review them before editing.")
        if matches:
            existing_override = matches[0]
            if existing_override.is_deleted:
                raise HTTPException(409, "This occurrence was deleted. Restore it before editing.")
            override_payload = UpdateCalendarEventRequest(**{key: getattr(override, key) for key in ("title", "description", "location", "color", "exclude_from_ai")})
            _apply_update_fields(existing_override, override_payload, normalized_start, normalized_end, next_is_all_day, next_timezone)
            override = existing_override
            await _refresh_calendar_notification_event(db, override, override.updated_at)
        else:
            db.add(override)
        _stamp(event, utc_now())
        await _refresh_calendar_notification_event(db, event, event.updated_at)
        return override

    if mode == "this_and_future":
        original = CalendarEvent.model_validate(event.model_dump())
        prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:{event.id}:"
        future_overrides = [override for override in await _recurrence_overrides_for_event(db, event, include_deleted=True)
                            if _parse_utc_response(override.external_id[len(prefix):], "override occurrence") >= occurrence_start]
        until = occurrence_start - timedelta(seconds=1)
        parts = _parse_rrule(event.recurrence_rule)
        if parts is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="recurrence_edit_mode requires a recurring event.")
        before = len(_series_starts(event, occurrence_start)) - 1
        root_parts = {key: value for key, value in parts.items() if key not in {"COUNT", "UNTIL"}}
        following_parts = dict(parts)
        if "COUNT" in parts:
            root_parts["COUNT"] = str(before)
            following_parts["COUNT"] = str(int(parts["COUNT"]) - before)
        else:
            root_parts["UNTIL"] = _format_rrule_until(until)
        event.recurrence_rule = _serialize_rrule(root_parts)
        _stamp(event, utc_now())

        requested_rule = _validate_rrule(payload.recurrence_rule) if "recurrence_rule" in payload.model_fields_set else _serialize_rrule(parts)
        new_rule = _serialize_rrule(following_parts) if requested_rule == _serialize_rrule(parts) else requested_rule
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
        if future_overrides:
            last = max(_parse_utc_response(override.external_id[len(prefix):], "override occurrence") for override in future_overrides)
            old_starts = [value for value in _series_starts(original, last) if value >= occurrence_start]
            next_starts = _series_starts(split_event, datetime.max.replace(tzinfo=timezone.utc), take=len(old_starts))
            for override in future_overrides:
                old = _parse_utc_response(override.external_id[len(prefix):], "override occurrence")
                index = old_starts.index(old) if old in old_starts else -1
                override.external_id = _override_occurrence_key(split_event.id, next_starts[index]) if 0 <= index < len(next_starts) else None
                _stamp(override, utc_now())
        await _refresh_calendar_notification_event(db, event, event.updated_at)
        return split_event

    original = CalendarEvent.model_validate(event.model_dump())
    overrides = await _recurrence_overrides_for_event(db, event, include_deleted=True)
    _apply_update_fields(event, payload, normalized_start, normalized_end, next_is_all_day, next_timezone)
    if overrides and (original.start_time != event.start_time or original.timezone != event.timezone or original.recurrence_rule != event.recurrence_rule):
        prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:{event.id}:"
        last = max(_parse_utc_response(row.external_id[len(prefix):], "override occurrence") for row in overrides)
        old_starts = _series_starts(original, last)
        next_starts = _series_starts(event, datetime.max.replace(tzinfo=timezone.utc), take=len(old_starts))
        for row in overrides:
            anchor = _parse_utc_response(row.external_id[len(prefix):], "override occurrence")
            index = old_starts.index(anchor) if anchor in old_starts else -1
            row.external_id = _override_occurrence_key(event.id, next_starts[index]) if 0 <= index < len(next_starts) else None
            _stamp(row, event.updated_at)
    await _refresh_calendar_notification_event(db, event, event.updated_at)

    return event


@router.delete("/calendar-events/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_calendar_event(
    event_id: UUID,
    recurrence_edit_mode: str = Query(default="all"),
    occurrence_start: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> Response:
    event = await _ensure_event_exists(db, event_id, for_update=True)
    if has_browser_authority(db) and requires_recurrence_review(event):
        raise HTTPException(409, "Review which occurrences to delete before saving.")
    if event.external_id and event.external_id.startswith(f"{RECURRENCE_EXCEPTION_PREFIX}:"):
        _, parent_id, occurrence_start = event.external_id.split(":", 2)
        event = await _ensure_event_exists(db, UUID(parent_id), for_update=True)
        recurrence_edit_mode = "this"
    payload = UpdateCalendarEventRequest(recurrence_edit_mode=recurrence_edit_mode, occurrence_start=occurrence_start)
    await stage_calendar_event_delete(db, event, payload)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def requires_recurrence_review(event: CalendarEvent) -> bool:
    return bool(event.recurrence_rule or (event.external_id or "").startswith(f"{RECURRENCE_EXCEPTION_PREFIX}:"))


def has_recurrence_identity(value: object) -> bool:
    return isinstance(value, str) and value.startswith((f"{RECURRENCE_EXCEPTION_PREFIX}:", "recurrence-split:"))


async def stage_calendar_event_delete(db: AsyncSession, event: CalendarEvent, payload: UpdateCalendarEventRequest) -> None:
    occurrence_start = payload.occurrence_start
    mode = _validate_recurrence_edit_request(event, payload)
    overrides = await _recurrence_overrides_for_event(db, event, include_deleted=True)
    prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:{event.id}:"
    deleted = []
    if mode == "this":
        occurrence = _parse_utc_response(occurrence_start, "occurrence_start")
        matches = [row for row in overrides if _parse_utc_response(row.external_id[len(prefix):], "override occurrence") == occurrence]
        if len(matches) > 1:
            raise HTTPException(409, "This occurrence has duplicate exceptions. Review them before deleting.")
        marker = matches[0] if matches else _new_event_from_series(
            event, payload, _to_utc_response(occurrence), _to_utc_response(_occurrence_end(event, occurrence)),
            event.is_all_day, event.timezone, _override_occurrence_key(event.id, occurrence), None,
        )
        if not matches:
            db.add(marker)
        deleted = [marker]
    elif mode == "this_and_future":
        occurrence = _parse_utc_response(occurrence_start, "occurrence_start")
        before = len(_series_starts(event, occurrence)) - 1
        if before == 0:
            deleted = [event, *overrides]
        else:
            parts = _parse_rrule(event.recurrence_rule)
            original = {key: value for key, value in parts.items() if key not in {"COUNT", "UNTIL"}}
            if "COUNT" in parts:
                original["COUNT"] = str(before)
            else:
                original["UNTIL"] = _format_rrule_until(occurrence - timedelta(seconds=1))
            event.recurrence_rule = _serialize_rrule(original)
            deleted = [row for row in overrides if _parse_utc_response(row.external_id[len(prefix):], "override occurrence") >= occurrence]
    else:
        deleted = [event, *overrides]
    # Earlier cancellations retain their identity and revision. Only active
    # overrides participate in this new, server-owned deletion cohort.
    deleted = [row for row in deleted if not row.is_deleted]
    if event in deleted and event.recurrence_rule:
        cohort = str(uuid4())
        for row in deleted:
            row.deletion_batch_id = cohort
    _stamp(event, utc_now())
    for row in deleted:
        row.is_deleted = True
        _stamp(row, event.updated_at)
        await cancel_calendar_reminders(db, row)
    if not event.is_deleted:
        await _refresh_calendar_notification_event(db, event, event.updated_at)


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
    event = await _ensure_event_exists(db, event_id, for_update=True)
    now = utc_now()
    _validate_reminder_type(payload.reminder_type)
    from backend.calendar_reminders import project_reminder
    reminder = CalendarEventReminder(event_id=event.id, offset_minutes=payload.offset_minutes,
        reminder_type=payload.reminder_type, remind_at=_compute_remind_at(event.start_time, payload.offset_minutes),
        hlc_timestamp=generate_server_hlc(), updated_at=now)
    db.add(reminder)
    await db.flush()
    await project_reminder(db, event, reminder, rearm=True)
    await db.commit()
    await db.refresh(reminder)
    return _to_calendar_reminder_response(reminder)


@router.patch("/calendar-event-reminders/{reminder_id}", response_model=CalendarEventReminderResponse)
async def update_event_reminder(
    reminder_id: UUID,
    payload: UpdateEventReminderRequest,
    db: AsyncSession = Depends(get_db),
) -> CalendarEventReminderResponse:
    from backend.calendar_reminders import find_reminder
    reminder = await find_reminder(db, reminder_id)
    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    event = await _ensure_event_exists(db, reminder.event_id, for_update=True)
    await db.refresh(reminder)
    offset_minutes, reminder_type = reminder.offset_minutes, reminder.reminder_type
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
        reminder_type = payload.reminder_type

    _validate_reminder_type(reminder_type)
    reminder.offset_minutes = offset_minutes
    reminder.reminder_type = reminder_type
    from backend.calendar_reminders import project_reminder, _stamp
    _stamp(reminder, utc_now())
    await project_reminder(db, event, reminder, rearm=True)
    await db.commit()
    await db.refresh(reminder)
    return _to_calendar_reminder_response(reminder)


@router.delete("/calendar-event-reminders/{reminder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_event_reminder(
    reminder_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> Response:
    from backend.calendar_reminders import find_reminder
    reminder = await find_reminder(db, reminder_id)

    event = await _ensure_event_exists(db, reminder.event_id, for_update=True)
    await db.refresh(reminder)
    reminder.is_deleted = True
    from backend.calendar_reminders import project_reminder, _stamp
    _stamp(reminder, utc_now())
    await project_reminder(db, event, reminder)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


router.include_router(reviewed_recurrence_router)
