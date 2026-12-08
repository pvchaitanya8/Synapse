"""Untrusted provider output; authorization and domain writes remain in the API."""
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, model_validator,
)

from backend.schemas.capture import CaptureColor
from backend.schemas.knowledge_graph import VALID_EDGE_TYPES, VALID_ENTITY_TYPES


def _nonblank(value: str) -> str:
    if not value.strip():
        raise ValueError("Text cannot be blank")
    return value


Title = Annotated[str, Field(min_length=1, max_length=300), AfterValidator(_nonblank)]
ShortText = Annotated[str, Field(max_length=500)]
Notes = Annotated[str, Field(max_length=8000)]


class ProviderModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class QuestPayload(ProviderModel):
    title: Title
    notes: Notes | None = None
    description: Notes | None = None
    priority: Literal["none", "low", "medium", "high", "urgent"] = "none"
    due_date: AwareDatetime | None = None
    category: ShortText | None = None


class SchedulePayload(ProviderModel):
    title: Title
    start_time: AwareDatetime
    end_time: AwareDatetime

    @model_validator(mode="after")
    def ordered_window(self) -> Self:
        if self.end_time <= self.start_time:
            raise ValueError("End must be after start")
        return self


class EventPayload(SchedulePayload):
    description: Notes | None = None
    location: ShortText | None = None


class TimeBlockPayload(SchedulePayload):
    color: ShortText | None = None


class CapturePayload(ProviderModel):
    title: Title
    body: Notes | None = None
    notes: Notes | None = None
    color: CaptureColor = "default"


class GraphPayload(ProviderModel):
    source_entity_type: VALID_ENTITY_TYPES = "page"
    source_entity_id: UUID
    target_entity_type: VALID_ENTITY_TYPES = "page"
    target_entity_id: UUID
    edge_type: VALID_EDGE_TYPES = "related_to"
    notes: Notes | None = None

    @model_validator(mode="after")
    def distinct_endpoints(self) -> Self:
        if (self.source_entity_type, self.source_entity_id) == (self.target_entity_type, self.target_entity_id):
            raise ValueError("Graph endpoints must differ")
        return self


class ProviderAction(ProviderModel):
    label: Annotated[str, Field(min_length=1, max_length=120), AfterValidator(_nonblank)]
    rationale: Annotated[str, Field(min_length=1, max_length=500), AfterValidator(_nonblank)]
    confidence: float = Field(ge=0, le=1)


class QuestAction(ProviderAction):
    type: Literal["create_quest"]
    payload: QuestPayload


class EventAction(ProviderAction):
    type: Literal["create_calendar_event"]
    payload: EventPayload


class TimeBlockAction(ProviderAction):
    type: Literal["create_time_block"]
    payload: TimeBlockPayload


class CaptureAction(ProviderAction):
    type: Literal["create_capture"]
    payload: CapturePayload


class GraphAction(ProviderAction):
    type: Literal["create_knowledge_graph_link"]
    payload: GraphPayload


class ProviderStep(ProviderModel):
    label: Annotated[str, Field(min_length=1, max_length=80), AfterValidator(_nonblank)]
    status: Literal["complete", "blocked"]
    detail: Annotated[str, Field(min_length=1, max_length=500), AfterValidator(_nonblank)]


class SynixProviderResponse(ProviderModel):
    answer: Annotated[str, Field(min_length=1, max_length=16000), AfterValidator(_nonblank)]
    steps: list[ProviderStep] = Field(max_length=5)
    review_actions: list[QuestAction | EventAction | TimeBlockAction | CaptureAction | GraphAction] = Field(max_length=5)


class MemoPageFields(ProviderModel):
    title: Annotated[str, Field(min_length=1, max_length=200), AfterValidator(_nonblank)]
    body: Annotated[str, Field(min_length=1, max_length=8000), AfterValidator(_nonblank)]


class MemoPageAction(ProviderAction):
    type: Literal["create_page"]
    payload: MemoPageFields


class SmartMemoProviderResponse(ProviderModel):
    answer: Annotated[str, Field(min_length=1, max_length=16000), AfterValidator(_nonblank)]
    steps: list[ProviderStep] = Field(max_length=5)
    review_actions: list[MemoPageAction | QuestAction | EventAction] = Field(max_length=3)

    @model_validator(mode="after")
    def one_per_kind(self) -> Self:
        if len({action.type for action in self.review_actions}) != len(self.review_actions):
            raise ValueError("Return at most one proposed item per kind.")
        return self


def provider_response_schema() -> dict[str, object]:
    # Project the same validated contract onto Gemini's supported schema subset.
    # String bounds and semantic validators still run server-side.
    supported = {
        "$defs", "$ref", "type", "format", "title", "description", "enum",
        "items", "minItems", "maxItems", "minimum", "maximum", "anyOf",
        "properties", "additionalProperties", "required",
    }

    def project(schema: dict[str, object]) -> dict[str, object]:
        result: dict[str, object] = {}
        for key, value in schema.items():
            if key == "const":
                result["enum"] = [value]
            elif key not in supported:
                continue
            elif key in {"properties", "$defs"} and isinstance(value, dict):
                result[key] = {name: project(field) for name, field in value.items()}
            elif isinstance(value, dict):
                result[key] = project(value)
            elif key == "anyOf" and isinstance(value, list):
                result[key] = [project(item) for item in value]
            else:
                result[key] = value
        return result

    schema = project(SynixProviderResponse.model_json_schema())

    def inline(node: object) -> object:
        if isinstance(node, list):
            return [inline(item) for item in node]
        if not isinstance(node, dict):
            return node
        if "$ref" in node:
            return inline(schema["$defs"][node["$ref"].split("/")[-1]])
        if "anyOf" in node:
            choices = [item for item in node["anyOf"] if item.get("type") != "null"]
            if len(choices) == 1:
                # Optional fields can be omitted; server validation also accepts null.
                return inline(choices[0])
        return {key: inline(value) for key, value in node.items()
                if key != "$defs" and not (key == "format" and value == "uuid")}

    wire = inline(schema)
    variants = wire["properties"]["review_actions"]["items"]["anyOf"]
    fields: dict[str, object] = {}
    kinds: list[str] = []
    payload_rules: list[str] = []
    for variant in variants:
        kind = variant["properties"]["type"]["enum"][0]
        kinds.append(kind)
        payload = variant["properties"]["payload"]
        payload_rules.append(f"{kind}: required {', '.join(payload['required'])}; allowed {', '.join(payload['properties'])}")
        for name, field in payload["properties"].items():
            if name not in fields or fields[name] == field:
                fields[name] = field
            elif fields[name].get("type") == field.get("type") == "string":
                # Capture restricts color names; Time Blocks accept other color strings.
                fields[name] = {"type": "string"}
            else:
                raise ValueError("Provider payload schemas require explicit reconciliation")
    # Gemini rejects the nested action union on the configured live model. Its
    # decoder gets a shallow field superset; SynixProviderResponse still validates
    # the exact type/payload pairing before anything can be saved.
    item = variants[0]
    item["properties"]["type"] = {"type": "string", "enum": kinds}
    item["properties"]["payload"] = {
        "type": "object", "properties": fields, "additionalProperties": False,
        "description": "; ".join(payload_rules) + ". Omit fields belonging to other action types.",
    }
    wire["properties"]["review_actions"]["items"] = item
    return wire
