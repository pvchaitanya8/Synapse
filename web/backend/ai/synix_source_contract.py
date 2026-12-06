"""Wire types for revision-bound Synix Cloud sources."""

from collections.abc import Awaitable, Callable
from typing import Annotated, Literal, Protocol
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

SourceCategory = Literal["page", "collection_record"]
MAX_SOURCES = 8
MAX_SCHEDULE_SOURCES = 24


class EligibleSource(BaseModel):
    kind: SourceCategory
    id: UUID
    title: str


class EligibleSourceCatalogue(BaseModel):
    matches: list[EligibleSource]
    selected: list[EligibleSource]
    partial: bool


class SourceEvidence(EligibleSource):
    page_revision: str
    collection_id: UUID | None = None
    collection_revision: int | None = None
    record_revision: int | None = None
    block_id: UUID | None = None
    block_revision: str | None = None
    excerpt: str


SourceRead = Callable[[tuple[UUID, ...]], Awaitable[list[SourceEvidence]]]


class ScheduleOccurrence(BaseModel):
    """Only the occurrence fields the scheduling model needs."""

    model_config = ConfigDict(extra="forbid")
    title: str
    start_time: str
    end_time: str
    is_all_day: bool


class ScheduleEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    occurrences: Annotated[list[ScheduleOccurrence], Field(max_length=MAX_SCHEDULE_SOURCES)]

ScheduleRead = Callable[[str], Awaitable[ScheduleEvidence | None]]


class CalendarTransport(Protocol):
    async def __call__(
        self, revision: str, read_current: ScheduleRead, is_current: Callable[[], bool],
    ) -> tuple[ScheduleEvidence, int]: ...


class SourceTransportUnavailable(Exception):
    """Current operation could not publish sources through the private transport."""


class SourceTransport(Protocol):
    async def __call__(
        self, selected: list[UUID], read_current: SourceRead, is_current: Callable[[], bool],
    ) -> tuple[list[SourceEvidence], int]: ...
