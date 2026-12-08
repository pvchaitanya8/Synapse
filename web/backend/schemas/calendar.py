from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class CreateCalendarEventRequest(BaseModel):
    title: str
    description: str | None = None
    start_time: str
    end_time: str
    is_all_day: bool = False
    timezone: str = "UTC"
    location: str | None = None
    color: str | None = None
    recurrence_rule: str | None = None


class UpdateCalendarEventRequest(BaseModel):
    title: str | None = None
    description: str | None = None
    start_time: str | None = None
    end_time: str | None = None
    is_all_day: bool | None = None
    timezone: str | None = None
    location: str | None = None
    color: str | None = None
    recurrence_rule: str | None = None
    recurrence_edit_mode: str | None = None
    occurrence_start: str | None = None
    exclude_from_ai: bool | None = None


class ReviewedRecurrenceChanges(UpdateCalendarEventRequest):
    model_config = ConfigDict(extra="forbid")
    recurrence_edit_mode: Literal["this", "this_and_future", "all"]


class ReviewedRecurrenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    expected_revision: str = Field(min_length=1, max_length=128)
    expected_exception_digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    changes: ReviewedRecurrenceChanges
    delete: bool = Field(default=False, strict=True)


class ReviewedRecurrenceReceipt(BaseModel):
    event_id: UUID
    revision: str


class RetiredRecurrenceReceipt(BaseModel):
    operation_id: UUID
    retired: Literal[True] = True


class CreateEventReminderRequest(BaseModel):
    offset_minutes: int = Field(default=15, strict=True, ge=0, le=2_147_483_647)
    reminder_type: str = "notification"


class UpdateEventReminderRequest(BaseModel):
    offset_minutes: int | None = Field(default=None, strict=True, ge=0, le=2_147_483_647)
    reminder_type: str | None = None


class CreateTimeBlockRequest(BaseModel):
    title: str
    start_time: str
    end_time: str
    color: str | None = None
    quest_id: str | None = None
    page_id: str | None = None
    notes: str | None = None


class UpdateTimeBlockRequest(BaseModel):
    title: str | None = None
    start_time: str | None = None
    end_time: str | None = None
    color: str | None = None
    quest_id: str | None = None
    page_id: str | None = None
    is_completed: bool | None = None
    notes: str | None = None


class CalendarEventResponse(BaseModel):
    id: str
    vault_id: str
    title: str
    description: str | None = None
    start_time: str
    end_time: str
    is_all_day: bool
    timezone: str
    deletion_batch_id: str | None = None
    location: str | None = None
    color: str | None = None
    recurrence_rule: str | None = None
    source: str
    external_id: str | None = None
    exclude_from_ai: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CalendarOccurrenceResponse(BaseModel):
    event_id: str
    root_event_id: str
    title: str
    start_time: str
    end_time: str
    occurrence_start: str
    occurrence_end: str
    timezone: str
    is_all_day: bool
    is_override: bool = False


class CalendarRestoreOccurrence(BaseModel):
    event: CalendarEventResponse
    state: Literal["deleted_with_series", "previously_cancelled", "unknown", "active"]


class CalendarSeriesRestoreReview(BaseModel):
    event: CalendarEventResponse
    occurrences: list[CalendarRestoreOccurrence]
    reminders_rearmed: Literal[False] = False


class CalendarRestoreChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    event_id: UUID
    expected_revision: str = Field(min_length=1, max_length=128)
    action: Literal["restore", "keep"]


class RestoreCalendarSeriesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    expected_revision: str = Field(min_length=1, max_length=128)
    occurrences: list[CalendarRestoreChoice] = Field(max_length=10000)


class RestoreCalendarSeriesResponse(BaseModel):
    operation_id: UUID
    restored_events: list[CalendarEventResponse]
    reminders_rearmed: Literal[False] = False


class CalendarEventReminderResponse(BaseModel):
    id: str
    event_id: str
    remind_at: str
    offset_minutes: int
    reminder_type: str
    is_triggered: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CalendarEventWithRemindersResponse(BaseModel):
    event: CalendarEventResponse
    reminders: list[CalendarEventReminderResponse]


class TimeBlockResponse(BaseModel):
    id: str
    vault_id: str
    title: str
    start_time: str
    end_time: str
    color: str | None = None
    quest_id: str | None = None
    page_id: str | None = None
    is_completed: bool
    notes: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str
