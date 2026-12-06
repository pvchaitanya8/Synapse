"""Deterministic Collection property conversion with recoverable historical values."""

from decimal import Decimal, InvalidOperation
import re

from backend.schemas.databank import HistoricalValue, PropertyDefinition, Value, normalize_value


DECIMAL_LITERAL = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")


def convert_value(before: PropertyDefinition, after: PropertyDefinition, value: Value) -> Value:
    """Only convert values when their meaning is unambiguous under both definitions."""
    if value is None:
        return None
    value = normalize_value(before, value)
    if before.kind == after.kind:
        if before.kind == "relation" and (before.target_collection_id, before.target_kind, before.multiple) != (after.target_collection_id, after.target_kind, after.multiple):
            raise ValueError("The relation destination changed.")
        return normalize_value(after, value)
    if after.kind == "text":
        if before.kind == "checkbox":
            return "true" if value else "false"
        if before.kind in ("number", "date"):
            return str(value)
        if before.kind == "select":
            return next(option.label for option in before.options if str(option.id) == value)
    if before.kind == "text" and isinstance(value, str):
        if after.kind == "date":
            return normalize_value(after, value)
        if after.kind == "checkbox" and value in {"true", "false"}:
            return value == "true"
        if after.kind == "number" and len(value) <= 128 and DECIMAL_LITERAL.fullmatch(value):
            try:
                parsed = Decimal(value)
                if abs(parsed) <= Decimal(2**53 - 1):
                    number = float(parsed)
                    if Decimal(str(number)) == parsed:
                        return normalize_value(after, int(number) if number.is_integer() else number)
            except (InvalidOperation, OverflowError):
                pass
        if after.kind == "select":
            matches = [option for option in after.options if option.label == value]
            if len(matches) == 1:
                return str(matches[0].id)
    raise ValueError("This value cannot be converted without review.")


def convert_record(
    previous: dict[str, PropertyDefinition],
    updated: dict[str, PropertyDefinition],
    values: dict[str, Value],
    schema_revision: int,
) -> tuple[dict[str, Value], list[HistoricalValue]]:
    converted = {}
    historical = []
    for property_id, value in values.items():
        old = previous[property_id]
        new = updated.get(property_id)
        if new is not None:
            try:
                converted[property_id] = convert_value(old, new, value)
            except ValueError:
                pass
            else:
                continue
        if value is not None:
            historical.append(HistoricalValue(
                property_id=old.id, property_name=old.name, kind=old.kind, value=value,
                from_schema_revision=schema_revision, target_collection_id=old.target_collection_id,
                target_kind=old.target_kind, multiple=old.multiple,
            ))
    return converted, historical
