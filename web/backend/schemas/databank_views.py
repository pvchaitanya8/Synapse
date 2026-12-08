"""Saved presentation preferences over authorized canonical records."""

from typing import Literal
from uuid import UUID

from pydantic import Field, model_validator

from backend.schemas.databank import CollectionRecords, DatabankModel, Name, Revision, Value


class ViewFilter(DatabankModel):
    property_id: UUID
    operator: Literal["equals", "contains", "greater", "less", "empty"]
    value: Value = None

    @model_validator(mode="after")
    def validate_operand(self) -> "ViewFilter":
        if (self.value is None) != (self.operator == "empty"):
            raise ValueError("Use an operand for comparisons and leave empty checks without a value.")
        return self


class ViewSort(DatabankModel):
    property_id: UUID | None = None
    direction: Literal["asc", "desc"] = "asc"


class ViewFilterGroup(DatabankModel):
    operator: Literal["and", "or"] = "and"
    filters: list[ViewFilter] = Field(min_length=1, max_length=12)


class ViewConfiguration(DatabankModel):
    layout: Literal["table", "board", "calendar"]
    group_property_id: UUID | None = None
    date_property_id: UUID | None = None
    filters: list[ViewFilter] = Field(default_factory=list, max_length=12)
    sort: ViewSort = Field(default_factory=ViewSort)
    additional_sorts: list[ViewSort] = Field(default_factory=list, max_length=3, exclude_if=lambda value: not value)
    filter_operator: Literal["and", "or"] | None = Field(default=None, exclude_if=lambda value: value is None)
    filter_groups: list[ViewFilterGroup] = Field(default_factory=list, max_length=4, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def validate_layout(self) -> "ViewConfiguration":
        sorts = [self.sort, *self.additional_sorts]
        if len({item.property_id for item in sorts}) != len(sorts):
            raise ValueError("Choose each sort field once.")
        if len(self.filters) + sum(len(group.filters) for group in self.filter_groups) > 24:
            raise ValueError("Use at most 24 conditions in a saved view.")
        if self.layout == "board" and self.group_property_id is None:
            raise ValueError("Choose a group property for the Board.")
        if (self.layout == "calendar") != (self.date_property_id is not None):
            raise ValueError("Only Calendar views require a date property.")
        if self.layout == "calendar" and self.group_property_id is not None:
            raise ValueError("Calendar groups records by their date.")
        return self


class WriteView(DatabankModel):
    operation_id: UUID
    name: Name
    expected_schema_revision: Revision
    config: ViewConfiguration


class UpdateView(WriteView):
    expected_revision: Revision


class RemoveView(DatabankModel):
    operation_id: UUID
    expected_revision: Revision


class ViewResponse(DatabankModel):
    id: UUID
    name: Name
    revision: Revision
    schema_revision: Revision
    config: ViewConfiguration
    needs_review: bool


class SavedViewRecords(CollectionRecords):
    active_view: ViewResponse | None
    after_cursor: str | None
