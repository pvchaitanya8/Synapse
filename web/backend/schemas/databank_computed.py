"""Versioned, bounded data expressions for manual Collection schema authoring."""

from collections.abc import Mapping
from math import isfinite
from typing import Annotated, Literal, TypeAlias
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, model_validator


MAX_EXPRESSION_NODES = 128
MAX_EXPRESSION_DEPTH = 16
MAX_COMPUTED_NUMBER = 2**53 - 1


def finite_literal(value: bool | int | float | None):
    if type(value) in (int, float) and (abs(value) > MAX_COMPUTED_NUMBER or not isfinite(value)):
        raise ValueError("Choose a finite number within the supported exact-integer range.")
    return value


Scalar: TypeAlias = bool | int | float | None
LiteralScalar = Annotated[StrictBool | StrictInt | StrictFloat | None, AfterValidator(finite_literal)]


class ComputedModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class ConstantNode(ComputedModel):
    op: Literal["constant"]
    value: LiteralScalar


class PropertyNode(ComputedModel):
    op: Literal["property"]
    property_id: UUID


class BinaryNode(ComputedModel):
    op: Literal["add", "subtract", "multiply", "divide", "equal", "not_equal", "less", "less_equal", "greater", "greater_equal"]
    left: "Expression"
    right: "Expression"


class ConditionalNode(ComputedModel):
    op: Literal["if"]
    condition: "Expression"
    when_true: "Expression"
    when_false: "Expression"


Expression: TypeAlias = Annotated[ConstantNode | PropertyNode | BinaryNode | ConditionalNode, Field(discriminator="op")]
BinaryNode.model_rebuild()
ConditionalNode.model_rebuild()


class FormulaDefinition(ComputedModel):
    version: Literal[1] = 1
    result_kind: Literal["number", "checkbox"] = "number"
    expression: Expression

    @model_validator(mode="before")
    @classmethod
    def bound_expression(cls, data):
        if not isinstance(data, Mapping) or "expression" not in data:
            return data
        pending = [(data["expression"], 1)]
        count = 0
        while pending:
            node, depth = pending.pop()
            count += 1
            if count > MAX_EXPRESSION_NODES or depth > MAX_EXPRESSION_DEPTH:
                raise ValueError("Use an expression with at most 128 nodes and 16 levels.")
            if isinstance(node, ComputedModel):
                node = vars(node)
            if isinstance(node, Mapping):
                pending.extend((node[key], depth + 1) for key in
                               ("left", "right", "condition", "when_true", "when_false") if key in node)
        return data


class RollupDefinition(ComputedModel):
    version: Literal[1] = 1
    relation_property_id: UUID
    target_property_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    operator: Literal["count", "sum", "min", "max", "average"]

    @model_validator(mode="after")
    def validate_target(self):
        if (self.operator == "count") != (self.target_property_id is None):
            raise ValueError("Count uses related records. Other rollups require a numeric target property.")
        return self


class ComputedReading(ComputedModel):
    value: LiteralScalar = None
    error: str | None = None
    partial: bool = False
    source_revision: str
    inputs: list["ComputedInput"] = Field(default_factory=list, max_length=256)
    ai_excluded: bool = False


class ComputedInput(ComputedModel):
    record_id: UUID
    property_id: UUID | None
    property_name: str
    record_title: str
    value: LiteralScalar
    page_revision: str
    record_revision: int
    schema_revision: int


ComputedReading.model_rebuild()

