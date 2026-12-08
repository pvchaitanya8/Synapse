"""Versioned, content-free planning summaries owned by saved Synix turns."""
import json
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError

from backend.ai.calendar_schedule import CalendarContextResponse, CalendarContextWindow, LimitReason, MAX_SCHEDULE_OCCURRENCES


class CalendarPlanningSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal[1] = 1
    vault_id: UUID
    window: CalendarContextWindow
    scope: Literal["ai_eligible_calendar_only"]
    coverage: Literal["complete_for_eligible_calendar", "limited"]
    limit_reasons: list[LimitReason] = Field(max_length=3)
    occurrence_count: int = Field(ge=0, le=MAX_SCHEDULE_OCCURRENCES, strict=True)
    snapshot_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    captured_at: AwareDatetime
    unavailable_capabilities: list[Literal["complete_free_busy", "time_blocks"]]


def planning_summary(context: CalendarContextResponse, captured_at: datetime) -> CalendarPlanningSummary:
    captured = captured_at if captured_at.tzinfo else captured_at.replace(tzinfo=timezone.utc)
    return CalendarPlanningSummary(vault_id=context.vault_id, window=context.window,
        scope=context.scope, coverage=context.coverage, limit_reasons=context.limit_reasons,
        occurrence_count=len(context.occurrences), snapshot_revision=context.snapshot_revision,
        captured_at=captured, unavailable_capabilities=context.unavailable_capabilities)


def read_planning_summary(raw: str) -> CalendarPlanningSummary | None:
    """Unknown/corrupt stored records stay stored, but are never projected as coverage."""
    try:
        value = json.loads(raw)
        if not isinstance(value, dict) or type(value.get("schema_version")) is not int \
            or not isinstance(value.get("captured_at"), str):
            return None
        summary = CalendarPlanningSummary.model_validate(value)
        if len(set(summary.limit_reasons)) != len(summary.limit_reasons) \
            or (summary.coverage == "limited") != bool(summary.limit_reasons) \
            or len(summary.unavailable_capabilities) != 2 \
            or set(summary.unavailable_capabilities) != {"complete_free_busy", "time_blocks"}:
            return None
        return summary
    except (TypeError, ValueError, ValidationError):
        return None
