"""Evaluate the typed expression core without scripts, I/O or implicit coercion."""

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from math import isfinite
from uuid import UUID

from backend.schemas.databank_computed import (
    BinaryNode, ConditionalNode, ConstantNode, Expression, FormulaDefinition,
    MAX_COMPUTED_NUMBER, PropertyNode, Scalar,
)


class ComputationError(ValueError):
    """A bounded, content-free code suitable for an authorized field explanation."""


@dataclass
class ComputationBudget:
    remaining: int = 20_000

    def consume(self, amount: int = 1) -> None:
        self.remaining -= amount
        if self.remaining < 0:
            raise ComputationError("work_limit")


def number(value: Scalar) -> int | float:
    if type(value) not in (int, float):
        raise ComputationError("number_required")
    if abs(value) > MAX_COMPUTED_NUMBER or not isfinite(value):
        raise ComputationError("number_out_of_range")
    return value


def expression_properties(expression: Expression) -> set[UUID]:
    if isinstance(expression, PropertyNode):
        return {expression.property_id}
    if isinstance(expression, BinaryNode):
        return expression_properties(expression.left) | expression_properties(expression.right)
    if isinstance(expression, ConditionalNode):
        return (expression_properties(expression.condition) | expression_properties(expression.when_true)
                | expression_properties(expression.when_false))
    return set()


def expression_type(expression: Expression, property_kind: Callable[[UUID], str]) -> str:
    """Check both conditional branches before a schema change can be approved."""
    if isinstance(expression, ConstantNode):
        return "unset" if expression.value is None else "checkbox" if type(expression.value) is bool else "number"
    if isinstance(expression, PropertyNode):
        kind = property_kind(expression.property_id)
        if kind not in ("number", "checkbox"):
            raise ComputationError("numeric_or_checkbox_required")
        return kind
    if isinstance(expression, ConditionalNode):
        if expression_type(expression.condition, property_kind) not in ("checkbox", "unset"):
            raise ComputationError("condition_requires_checkbox")
        kinds = {expression_type(expression.when_true, property_kind),
                 expression_type(expression.when_false, property_kind)} - {"unset"}
        if len(kinds) > 1:
            raise ComputationError("incompatible_types")
        return next(iter(kinds), "unset")
    left = expression_type(expression.left, property_kind)
    right = expression_type(expression.right, property_kind)
    if expression.op in ("equal", "not_equal"):
        if left != right and "unset" not in (left, right):
            raise ComputationError("incompatible_types")
        return "checkbox"
    if left not in ("number", "unset") or right not in ("number", "unset"):
        raise ComputationError("number_required")
    return "checkbox" if expression.op in ("less", "less_equal", "greater", "greater_equal") else "number"


def evaluate_expression(expression: Expression, lookup: Callable[[UUID], Scalar], budget: ComputationBudget) -> Scalar:
    budget.consume()
    if isinstance(expression, ConstantNode):
        return expression.value
    if isinstance(expression, PropertyNode):
        return lookup(expression.property_id)
    if isinstance(expression, ConditionalNode):
        condition = evaluate_expression(expression.condition, lookup, budget)
        if condition is None:
            return None
        if type(condition) is not bool:
            raise ComputationError("condition_requires_checkbox")
        chosen = expression.when_true if condition else expression.when_false
        return evaluate_expression(chosen, lookup, budget)

    left = evaluate_expression(expression.left, lookup, budget)
    right = evaluate_expression(expression.right, lookup, budget)
    return apply_binary(expression.op, left, right)


def apply_binary(operator: str, left: Scalar, right: Scalar) -> Scalar:
    if operator in ("equal", "not_equal"):
        if left is not None and right is not None and (type(left) is bool) != (type(right) is bool):
            raise ComputationError("incompatible_types")
        equal = left == right
        return equal if operator == "equal" else not equal
    if left is None or right is None:
        return None
    left, right = number(left), number(right)
    if operator == "less":
        return left < right
    if operator == "less_equal":
        return left <= right
    if operator == "greater":
        return left > right
    if operator == "greater_equal":
        return left >= right
    if operator == "divide":
        if right == 0:
            raise ComputationError("division_by_zero")
        return number(left / right)
    if operator == "add":
        return number(left + right)
    if operator == "subtract":
        return number(left - right)
    return number(left * right)


def evaluate_formula(definition: FormulaDefinition, lookup: Callable[[UUID], Scalar], budget: ComputationBudget) -> Scalar:
    value = evaluate_expression(definition.expression, lookup, budget)
    return check_result(value, definition.result_kind)


def check_result(value: Scalar, result_kind: str) -> Scalar:
    if value is None:
        return None
    if result_kind == "checkbox":
        if type(value) is not bool:
            raise ComputationError("checkbox_required")
        return value
    return number(value)


def aggregate(operator: str, values: Iterable[Scalar], budget: ComputationBudget) -> Scalar:
    numbers = []
    count = 0
    for value in values:
        budget.consume()
        count += 1
        if value is not None and operator != "count":
            numbers.append(number(value))
    if operator == "count":
        return count
    if operator == "sum":
        return number(sum(numbers))
    if not numbers:
        return None
    if operator == "min":
        return min(numbers)
    if operator == "max":
        return max(numbers)
    if operator == "average":
        return number(sum(numbers) / len(numbers))
    raise ComputationError("unsupported_rollup")
