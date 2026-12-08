"""Owner-private contextual creation; no shared Page content is written."""
from datetime import date, datetime
import re
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator


def text(value: str) -> str:
    if "\x00" in value:
        raise ValueError("Text contains a null character.")
    try:
        value.encode("utf-8")
    except UnicodeError:
        raise ValueError("Use valid Unicode text.") from None
    return value


def deadline(value: str) -> str:
    if datetime.fromisoformat(value.replace("Z", "+00:00")).tzinfo is None:
        raise ValueError("Include a timezone for a timed deadline.")
    return value


def civil_day(value: str) -> str:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("Use an ISO civil date.")
    date.fromisoformat(value)
    return value


Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200), AfterValidator(text)]
Revision = Annotated[str, StringConstraints(pattern=r"^\d{13}:\d{6}:[^:\s]{1,128}$")]


class ContextModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ContextStep(ContextModel):
    id: UUID
    title: Title


class CreatePageQuest(ContextModel):
    operation_id: UUID
    source_page_id: UUID
    expected_source_revision: Revision
    link_id: UUID
    title: Title
    description: Annotated[str, Field(max_length=16_000), AfterValidator(text)] | None = None
    priority: Literal["none", "low", "medium", "high", "urgent"] = "none"
    due_date: Annotated[str, Field(max_length=64), AfterValidator(deadline)] | None = None
    my_day_date: Annotated[str, AfterValidator(civil_day)] | None = None
    collection_id: UUID | None = None
    steps: Annotated[list[ContextStep], Field(max_length=64)] = Field(default_factory=list)

    @model_validator(mode="after")
    def unique_identities(self):
        identities = [self.operation_id, self.link_id, *[step.id for step in self.steps]]
        if len(identities) != len(set(identities)) or self.source_page_id in identities:
            raise ValueError("Use distinct new operation and child identities.")
        return self


class PageQuestSource(ContextModel):
    id: UUID
    vault_id: UUID
    title: str
    revision: str
    exclude_from_ai: bool


class PageQuestReceipt(ContextModel):
    id: UUID
    revision: str
    link_id: UUID
    step_ids: list[UUID]
