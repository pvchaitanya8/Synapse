"""Bounded values and stable identifiers for Databank Collections."""

from datetime import date
from math import isfinite
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator, BaseModel, ConfigDict, Field, StrictBool, StrictFloat,
    StrictInt, StrictStr, StringConstraints, model_validator,
)
from backend.schemas.databank_computed import ComputedReading, FormulaDefinition, RollupDefinition


def valid_database_text(value: str) -> str:
    if "\x00" in value:
        raise ValueError("Text cannot contain a null character.")
    return value


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160),
                 AfterValidator(valid_database_text)]
PageTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
                      AfterValidator(valid_database_text)]
PropertyText = Annotated[StrictStr, Field(max_length=16_000), AfterValidator(valid_database_text)]
Revision = Annotated[int, Field(strict=True, ge=1)]
RelationItems = Annotated[list[Annotated[StrictStr, StringConstraints(max_length=36)]], Field(max_length=64)]
Value = StrictBool | StrictInt | StrictFloat | PropertyText | RelationItems | None
Values = Annotated[dict[UUID, Value], Field(max_length=64)]
PropertyKind = Literal["text", "number", "date", "select", "checkbox", "relation", "formula", "rollup"]
MAX_SAFE_NUMBER = 2**53 - 1


class DatabankModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class SelectOption(DatabankModel):
    id: UUID
    label: Name


class PropertyDefinition(DatabankModel):
    id: UUID
    name: Name
    kind: PropertyKind
    options: list[SelectOption] = Field(default_factory=list, max_length=64)
    target_collection_id: UUID | None = None
    target_kind: Literal["page", "canvas"] | None = Field(default=None, exclude_if=lambda value: value is None)
    multiple: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    formula: FormulaDefinition | None = Field(default=None, exclude_if=lambda value: value is None)
    rollup: RollupDefinition | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def validate_kind_configuration(self) -> "PropertyDefinition":
        if self.kind != "select" and self.options:
            raise ValueError("Only select properties can define options.")
        if len({option.id for option in self.options}) != len(self.options):
            raise ValueError("Option identifiers must be unique.")
        if self.kind == "relation":
            if (self.target_kind is None) != (self.target_collection_id is not None):
                raise ValueError("Choose a destination Collection or a Page/Canvas target kind.")
        elif self.target_collection_id is not None or self.target_kind is not None:
            raise ValueError("Only relation properties can define a destination.")
        if self.multiple and self.kind != "relation":
            raise ValueError("Only relations can contain multiple links.")
        if (self.kind == "formula") != (self.formula is not None):
            raise ValueError("Formula properties require their versioned expression.")
        if (self.kind == "rollup") != (self.rollup is not None):
            raise ValueError("Rollup properties require their relation and operation.")
        return self


class CollectionDefinition(DatabankModel):
    properties: list[PropertyDefinition] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def validate_unique_properties(self) -> "CollectionDefinition":
        if len({item.id for item in self.properties}) != len(self.properties):
            raise ValueError("Property identifiers must be unique.")
        return self


class CreateCollection(CollectionDefinition):
    operation_id: UUID
    name: Name


class RenameCollection(DatabankModel):
    operation_id: UUID
    expected_revision: Revision
    name: Name


class CollectionLifecycle(DatabankModel):
    operation_id: UUID
    expected_revision: Revision
    is_deleted: StrictBool


class CollectionResponse(CollectionDefinition):
    id: UUID
    vault_id: UUID
    name: Name
    revision: Revision
    schema_revision: Revision
    is_deleted: bool


class CreateRecord(DatabankModel):
    operation_id: UUID
    expected_schema_revision: Revision
    title: PageTitle
    values: Values = Field(default_factory=dict)


class UpdateRecord(DatabankModel):
    operation_id: UUID
    expected_schema_revision: Revision
    expected_revision: Revision
    values: Values


class MutationReceipt(DatabankModel):
    id: UUID
    revision: Revision


def normalize_value(property: PropertyDefinition, value: Value) -> Value:
    """Return one canonical JSON representation without implicit type conversion."""
    if property.kind in ("formula", "rollup"):
        raise ValueError("Computed fields are read-only. Change their expression through schema review.")
    if value is None:
        return None
    if property.kind == "relation" and property.multiple:
        if isinstance(value, list):
            try:
                identities = [str(UUID(item)) for item in value]
            except ValueError:
                pass
            else:
                if len(identities) == len(set(identities)):
                    return identities
        raise ValueError("Choose each linked item once, with at most 64 links.")
    if property.kind == "text" and isinstance(value, str):
        return value
    if property.kind == "number" and type(value) in (int, float):
        if -MAX_SAFE_NUMBER <= value <= MAX_SAFE_NUMBER and isfinite(value):
            return value
    if property.kind == "checkbox" and type(value) is bool:
        return value
    if property.kind == "date" and isinstance(value, str):
        try:
            parsed = date.fromisoformat(value)
        except ValueError:
            pass
        else:
            if parsed.isoformat() == value:
                return value
    if property.kind in ("select", "relation") and isinstance(value, str):
        try:
            identity = UUID(value)
        except ValueError:
            pass
        else:
            if property.kind == "relation" or any(option.id == identity for option in property.options):
                return str(identity)
    raise ValueError(f"Invalid {property.kind} value.")


def relation_identities(value: Value) -> list[str]:
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        return [value]
    return []


class HistoricalValue(DatabankModel):
    property_id: UUID
    property_name: Name
    kind: PropertyKind
    value: Value
    from_schema_revision: Revision
    target_collection_id: UUID | None = None
    target_kind: Literal["page", "canvas"] | None = Field(default=None, exclude_if=lambda value: value is None)
    multiple: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    unavailable: bool = False


class RecordResponse(DatabankModel):
    id: UUID
    title: str
    page_revision: str
    revision: Revision
    values: Values
    unavailable_relations: list[UUID]
    historical_value_count: int
    has_capture_source: bool
    computed: dict[UUID, ComputedReading] = Field(default_factory=dict, exclude_if=lambda value: not value)


class RecordOption(DatabankModel):
    id: UUID
    title: str


class CollectionRecords(DatabankModel):
    collection: CollectionResponse
    records: list[RecordResponse]


class RecordHistory(DatabankModel):
    values: list[HistoricalValue]
    before: int | None


class SchemaPreview(CollectionDefinition):
    expected_revision: Revision


class ApplySchema(SchemaPreview):
    operation_id: UUID
    review_fingerprint: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]


class SchemaReview(DatabankModel):
    review_fingerprint: str
    affected_records: int
    preserved_values: int
    converted_values: int
