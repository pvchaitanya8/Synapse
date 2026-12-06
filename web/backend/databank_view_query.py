"""Validate saved view references and query through the existing authorized record scope."""

import hashlib
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import Float, and_, case, cast, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.databank import DatabankRecord
from backend.db.models import Page
from backend.schemas.databank import PropertyDefinition, normalize_value
from backend.schemas.databank_views import ViewConfiguration, ViewFilter


GROUP_KINDS = {"text", "number", "date", "checkbox", "select"}
COMPARABLE_KINDS = {"text", "number", "date", "select", "checkbox"}

def comparison_property(property: PropertyDefinition) -> PropertyDefinition:
    if property.formula is not None:
        return property.model_copy(update={"kind": property.formula.result_kind, "formula": None})
    if property.rollup is not None:
        return property.model_copy(update={"kind": "number", "rollup": None})
    return property


def validate_conditions(conditions: list[ViewFilter], properties: dict[UUID, PropertyDefinition]) -> list[ViewFilter]:
    validated = []
    for condition in conditions:
        property = properties.get(condition.property_id)
        property = comparison_property(property) if property is not None else None
        if property is None or property.kind not in COMPARABLE_KINDS:
            raise HTTPException(422, "The selected filter property is unavailable.")
        if condition.operator == "contains" and property.kind != "text":
            raise HTTPException(422, "Contains applies to Text properties.")
        if condition.operator in {"greater", "less"} and property.kind not in {"number", "date"}:
            raise HTTPException(422, "Comparisons apply to Number and Date properties.")
        try:
            value = normalize_value(property, condition.value)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        validated.append(condition.model_copy(update={"value": value}))
    return validated


def validate_view_config(config: ViewConfiguration, definitions: list[PropertyDefinition]) -> ViewConfiguration:
    properties = {property.id: property for property in definitions}
    if config.group_property_id is not None:
        group = properties.get(config.group_property_id)
        group = comparison_property(group) if group is not None else None
        if group is None or group.kind not in GROUP_KINDS:
            raise HTTPException(422, "Choose a current scalar property to group records.")
    if config.date_property_id is not None:
        date = properties.get(config.date_property_id)
        if date is None or date.kind != "date":
            raise HTTPException(422, "Choose a current Date property for Calendar.")
    for order in [config.sort, *config.additional_sorts]:
        if order.property_id is not None:
            property = properties.get(order.property_id)
            property = comparison_property(property) if property is not None else None
            if property is None or property.kind not in COMPARABLE_KINDS:
                raise HTTPException(422, "The selected sort property is unavailable.")
    filters = validate_conditions(config.filters, properties)
    groups = [group.model_copy(update={"filters": validate_conditions(group.filters, properties)})
              for group in config.filter_groups]
    return config.model_copy(update={"filters": filters, "filter_groups": groups})


def _column(property: PropertyDefinition):
    column = DatabankRecord.property_values[str(property.id)].astext
    return cast(column, Float) if property.kind == "number" else column

def sort_column(property: PropertyDefinition | None):
    column = _column(property) if property is not None else Page.title
    if property is not None and property.kind == "select" and property.options:
        column = case({str(option.id): option.label for option in property.options}, value=column)
    return column


def view_cursor(page_id: UUID, page_revision: str, record_revision: int, view_context: str = '') -> str:
    # The cursor carries a revision fingerprint, with no titles or property values.
    return hashlib.sha256(f"{page_id}/{page_revision}/{record_revision}/{view_context}".encode()).hexdigest()


def condition_predicate(condition: ViewFilter, properties: dict[UUID, PropertyDefinition]):
    column = _column(properties[condition.property_id])
    if condition.operator == "empty":
        return column.is_(None)
    if condition.operator == "contains":
        return column.icontains(condition.value, autoescape=True)
    if condition.operator == "greater":
        return column > condition.value
    if condition.operator == "less":
        return column < condition.value
    value = str(condition.value).lower() if type(condition.value) is bool else condition.value
    return column == value


async def order_view_records(
    db: AsyncSession, query, base_filters: list, config: ViewConfiguration,
    definitions: list[PropertyDefinition], after: UUID | None, after_cursor: str | None, view_context: str,
):
    properties = {item.id: item for item in definitions}
    predicates = list(base_filters)
    conditions = [condition_predicate(condition, properties) for condition in config.filters]
    for group in config.filter_groups:
        combine = and_ if group.operator == "and" else or_
        conditions.append(combine(*(condition_predicate(condition, properties) for condition in group.filters)))
    if conditions:
        combine = or_ if config.filter_operator == "or" else and_
        predicates.append(combine(*conditions))

    sorts = []
    for order in [config.sort, *config.additional_sorts]:
        property = properties.get(order.property_id)
        column = sort_column(property)
        sorts.append((column, order.direction == "desc"))
    if after is not None:
        anchor = (await db.execute(
            select(*(column for column, _ in sorts), Page.hlc_timestamp, DatabankRecord.revision)
            .select_from(DatabankRecord).join(Page, Page.id == DatabankRecord.page_id)
            .where(*predicates, DatabankRecord.page_id == after).with_for_update(read=True, of=Page)
        )).one_or_none()
        if anchor is None or view_cursor(after, anchor[-2], anchor[-1], view_context) != after_cursor:
            raise HTTPException(409, "The saved view changed while loading. Refresh the view.")
        equal = []
        following = []
        for (column, descending), value in zip(sorts, anchor[:-2]):
            if value is not None:
                comparison = column < value if descending else column > value
                following.append(and_(*equal, or_(column.is_(None), comparison)))
            equal.append(column.is_(None) if value is None else column == value)
        following.append(and_(*equal, DatabankRecord.page_id > after))
        predicates.append(or_(*following))
    order = [column.desc().nulls_last() if descending else column.asc().nulls_last()
             for column, descending in sorts]
    return query.where(*predicates).order_by(*order, DatabankRecord.page_id)
