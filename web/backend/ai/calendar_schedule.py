"""Read-only, bounded Calendar occurrence snapshots for reviewed AI planning."""
import hashlib
import json
from bisect import insort
from datetime import timedelta, timezone
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import String, and_, case, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from backend.ai.calendar_privacy import calendar_ai_eligible
from backend.ai.synix_source_contract import MAX_SCHEDULE_SOURCES, ScheduleEvidence, ScheduleOccurrence
from backend.api.v1.calendar_events import (
    _expand_event_occurrences, _occurrence_from_event, _occurrence_overlaps,
    _occurrence_start_key, _parse_datetime, _parse_utc_response, _to_utc_response,
)
from backend.calendar_expansion import CalendarExpansionBudget, CalendarExpansionLimit
from backend.calendar_lineage import RECURRENCE_EXCEPTION_PREFIX
from backend.db.models import CalendarEvent, Vault

MAX_SCHEDULE_RECORDS = 500
MAX_SCHEDULE_OCCURRENCES = 250
MAX_SCHEDULE_ITERATIONS = 50_000
LimitReason = Literal["record_limit", "occurrence_limit", "expansion_limit"]


class CalendarContextWindow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start_time: AwareDatetime
    end_time: AwareDatetime
    timezone: str = Field(min_length=1, max_length=128)

    @field_validator("start_time", "end_time", mode="before")
    @classmethod
    def explicit_instant(cls, value):
        if not isinstance(value, str):
            raise ValueError("Use an ISO datetime with an explicit timezone offset.")
        return value

    @field_validator("timezone")
    @classmethod
    def named_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Use a valid IANA timezone.") from None
        return value

    @model_validator(mode="after")
    def ordered_bounded_window(self):
        duration = self.end_time.astimezone(timezone.utc) - self.start_time.astimezone(timezone.utc)
        if duration <= timedelta(0) or duration > timedelta(days=31):
            raise ValueError("Choose an increasing window of at most 31 days.")
        return self


class SynixCalendarContextRequest(CalendarContextWindow):
    vault_id: UUID


class CalendarContextOccurrence(BaseModel):
    event_id: UUID
    root_event_id: UUID
    title: str
    start_time: str
    end_time: str
    original_start: str
    event_timezone: str
    is_all_day: bool
    is_override: bool
    revision: str
    root_revision: str


class CalendarContextResponse(BaseModel):
    vault_id: UUID
    window: CalendarContextWindow
    scope: Literal["ai_eligible_calendar_only"] = "ai_eligible_calendar_only"
    coverage: Literal["complete_for_eligible_calendar", "limited"]
    limit_reasons: list[LimitReason]
    occurrences: list[CalendarContextOccurrence]
    snapshot_revision: str
    # Always stated, regardless of whether any private rows exist. Do not disclose
    # their counts or suggest that eligible-only emptiness means a time is free.
    unavailable_capabilities: list[str] = Field(default_factory=lambda: ["complete_free_busy", "time_blocks"])


def schedule_evidence_for(snapshot: CalendarContextResponse) -> ScheduleEvidence:
    return ScheduleEvidence(occurrences=[
        ScheduleOccurrence(title=row.title, start_time=row.start_time, end_time=row.end_time,
                           is_all_day=row.is_all_day)
        for row in snapshot.occurrences[:MAX_SCHEDULE_SOURCES]
    ])


def _response(vault_id: UUID, window: CalendarContextWindow, occurrences: list[CalendarContextOccurrence], reasons: list[LimitReason]) -> CalendarContextResponse:
    ordered = sorted(occurrences, key=lambda row: (_parse_utc_response(row.start_time, "snapshot start"), str(row.event_id), row.original_start))
    content = {"vault_id": str(vault_id), "window": window.model_dump(mode="json"),
               "scope": "ai_eligible_calendar_only", "limit_reasons": reasons,
               "occurrences": [row.model_dump(mode="json") for row in ordered]}
    revision = hashlib.sha256(json.dumps(content, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return CalendarContextResponse(vault_id=vault_id, window=window, occurrences=ordered,
        coverage="limited" if reasons else "complete_for_eligible_calendar", limit_reasons=reasons,
        snapshot_revision=revision)


def _validate_event(event: CalendarEvent) -> None:
    start = _parse_datetime(event.start_time, "snapshot start")
    end = _parse_datetime(event.end_time, "snapshot end")
    if start.tzinfo is None or end.tzinfo is None or end <= start:
        raise ValueError("Unverifiable event window.")
    zone = ZoneInfo(event.timezone)
    if event.is_all_day:
        local_start, local_end = start.astimezone(zone), end.astimezone(zone)
        if any((value.hour, value.minute, value.second, value.microsecond) != (0, 0, 0, 0) for value in (local_start, local_end)):
            raise ValueError("Unverifiable all-day window.")


def _expand_snapshot(vault_id: UUID, window: CalendarContextWindow, rows: list[dict]) -> CalendarContextResponse:
    if len(rows) > MAX_SCHEDULE_RECORDS:
        # Missing exception rows could falsely reintroduce a canceled occurrence.
        # No master expansion is safe when the record snapshot is truncated.
        return _response(vault_id, window, [], ["record_limit"])
    prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:"
    roots: dict[UUID, CalendarEvent] = {}
    overrides: dict[UUID, list[tuple[dict, str]]] = {}
    for row in rows:
        external_id = row["external_id"] or ""
        if external_id.startswith(prefix):
            _, parent, anchor = external_id.split(":", 2)
            if _parse_datetime(anchor, "occurrence anchor").tzinfo is None:
                raise ValueError("Unverifiable occurrence anchor.")
            normalized = _occurrence_start_key(_parse_utc_response(anchor, "occurrence anchor"))
            overrides.setdefault(UUID(parent), []).append((row, normalized))
        elif row["eligible"]:
            roots[row["id"]] = CalendarEvent(**{key: row[key] for key in (
                "id", "vault_id", "title", "start_time", "end_time", "timezone", "is_all_day", "recurrence_rule", "hlc_timestamp",
            )})
    range_start = window.start_time.astimezone(timezone.utc)
    range_end = window.end_time.astimezone(timezone.utc)
    budget = CalendarExpansionBudget(MAX_SCHEDULE_ITERATIONS)
    retained: list[tuple] = []
    reasons: list[LimitReason] = []
    for root in roots.values():
        _validate_event(root)
        customized = overrides.get(root.id, [])
        excluded = {anchor for _, anchor in customized}
        if len(excluded) != len(customized):
            raise ValueError("Ambiguous occurrence identity.")
        try:
            occurrences = _expand_event_occurrences(root, range_start, range_end, excluded, budget=budget, required_starts=excluded)
        except CalendarExpansionLimit:
            return _response(vault_id, window, [row[-1] for row in retained], [*reasons, "expansion_limit"])
        by_id = {root.id: (root.hlc_timestamp, None)}
        for row, anchor in customized:
            if not row["eligible"]:
                continue
            if row["recurrence_rule"]:
                raise ValueError("An occurrence cannot also be a series.")
            override = CalendarEvent(**{key: row[key] for key in (
                "id", "vault_id", "title", "start_time", "end_time", "timezone", "is_all_day", "hlc_timestamp",
            )})
            _validate_event(override)
            start = _parse_utc_response(override.start_time, "occurrence start")
            end = _parse_utc_response(override.end_time, "occurrence end")
            if _occurrence_overlaps(start, end, range_start, range_end):
                occurrences.append(_occurrence_from_event(override, root.id, is_override=True))
                by_id[override.id] = (override.hlc_timestamp, anchor)
        for item in occurrences:
            revision, anchor = by_id[UUID(item.event_id)]
            start = _parse_utc_response(item.start_time, "snapshot start")
            occurrence = CalendarContextOccurrence(event_id=item.event_id, root_event_id=item.root_event_id,
                title=item.title, start_time=_to_utc_response(start),
                end_time=_to_utc_response(_parse_utc_response(item.end_time, "snapshot end")),
                original_start=anchor or _occurrence_start_key(start), event_timezone=item.timezone,
                is_all_day=item.is_all_day, is_override=item.is_override,
                revision=revision, root_revision=root.hlc_timestamp)
            # Keep the earliest bounded set across all processed series, not the
            # first UUID-ordered series. Tuple identity makes ties deterministic.
            insort(retained, (start, item.event_id, occurrence.original_start, occurrence))
            if len(retained) > MAX_SCHEDULE_OCCURRENCES:
                retained.pop()
                if "occurrence_limit" not in reasons:
                    reasons.append("occurrence_limit")
    return _response(vault_id, window, [row[-1] for row in retained], reasons)


async def read_calendar_context(db: AsyncSession, vault_id: UUID, window: CalendarContextWindow, *, omit_event_ids: set[UUID] | None = None) -> CalendarContextResponse:
    prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:"
    roots = select(CalendarEvent.id, CalendarEvent.recurrence_rule).where(CalendarEvent.vault_id == vault_id,
        calendar_ai_eligible(vault_id=vault_id),
        CalendarEvent.id.not_in(omit_event_ids or set()),
        or_(CalendarEvent.external_id.is_(None), ~CalendarEvent.external_id.startswith(prefix))).correlate(None).cte("schedule_roots")
    parent_keys = select(cast(roots.c.id, String)).where(roots.c.recurrence_rule.is_not(None), func.trim(roots.c.recurrence_rule) != "")
    # The inclusion set has already authorized roots and parent relationships.
    # Exception flags decide whether its fields may be projected, not whether
    # the original recurrence anchor must be suppressed.
    eligible = and_(CalendarEvent.is_deleted.is_(False), CalendarEvent.exclude_from_ai.is_(False))
    included = or_(CalendarEvent.id.in_(select(roots.c.id)), and_(CalendarEvent.external_id.startswith(prefix),
        func.lower(func.split_part(CalendarEvent.external_id, ":", 2)).in_(parent_keys)))
    # One RLS-scoped outer-join statement authorizes the cloud vault and captures all
    # parent/exception state. Private/deleted exceptions expose only cancellation
    # identities internally; their titles, dates and revisions are never fetched.
    query = select(Vault.vault_type, CalendarEvent.id, CalendarEvent.vault_id,
        CalendarEvent.external_id, eligible.label("eligible"), *[
            case((eligible, getattr(CalendarEvent, name)), else_=None).label(name)
            for name in ("title", "start_time", "end_time", "timezone", "is_all_day", "recurrence_rule", "hlc_timestamp")
        ]).select_from(Vault).outerjoin(CalendarEvent,
            and_(CalendarEvent.vault_id == Vault.id, included)).where(
                Vault.id == vault_id, Vault.is_deleted.is_(False)).order_by(CalendarEvent.id).limit(MAX_SCHEDULE_RECORDS + 1)
    records = (await db.execute(query)).mappings().all()
    if not records:
        raise HTTPException(404, "Vault not found.")
    if records[0]["vault_type"] != "cloud":
        raise HTTPException(403, "Cloud AI is unavailable for local vaults.")
    rows = [dict(row) for row in records if row["id"] is not None]
    try:
        return await run_in_threadpool(_expand_snapshot, vault_id, window, rows)
    except (HTTPException, ValueError, TypeError, OverflowError, ZoneInfoNotFoundError):
        raise HTTPException(503, "The Calendar snapshot could not be verified. No availability was inferred.") from None
