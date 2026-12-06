"""Bounded global computed views; stored text predicates/order retain PostgreSQL semantics."""

from functools import cmp_to_key
import hashlib
import json
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, or_

from backend.databank_view_query import condition_predicate, sort_column, view_cursor
from backend.schemas.databank import PropertyDefinition, RecordResponse
from backend.schemas.databank_views import ViewConfiguration, ViewFilter


MAX_COMPUTED_CANDIDATES = 500
MAX_BATCH_BYTES = 16 * 1024 * 1024


class ComputedView:
    def __init__(self, config: ViewConfiguration, definitions: list[PropertyDefinition]):
        self.config = config
        self.properties = {field.id: field for field in definitions}
        self.conditions = [*config.filters, *(condition for group in config.filter_groups for condition in group.filters)]
        self.orders = [config.sort, *config.additional_sorts]
        self.referenced = {condition.property_id for condition in self.conditions}
        self.referenced.update(order.property_id for order in self.orders if order.property_id is not None)
        if config.group_property_id is not None:
            self.referenced.add(config.group_property_id)
        self.computed = {identity for identity in self.referenced
                         if self.properties[identity].kind in ("formula", "rollup")}
        self.columns = []
        self.condition_columns: list[int | None] = []
        for condition in self.conditions:
            if condition.property_id in self.computed:
                self.condition_columns.append(None)
            else:
                self.condition_columns.append(len(self.columns))
                self.columns.append(condition_predicate(condition, self.properties))
        self.sort_columns: list[int | None] = []
        for order in self.orders:
            if order.property_id in self.computed:
                self.sort_columns.append(None)
            else:
                column = sort_column(self.properties.get(order.property_id))
                self.sort_columns.append(len(self.columns))
                # Rank stored values in PostgreSQL, including title/select collation.
                self.columns.append(func.dense_rank().over(order_by=(
                    column.desc().nulls_last() if order.direction == "desc" else column.asc().nulls_last(),
                )))

    def safe_predicates(self) -> list:
        """Only push predicates that are necessary under the outer conjunction."""
        if self.config.filter_operator == "or":
            return []
        result = [condition_predicate(condition, self.properties) for condition in self.config.filters
                  if condition.property_id not in self.computed]
        for group in self.config.filter_groups:
            stored = [condition_predicate(condition, self.properties) for condition in group.filters
                      if condition.property_id not in self.computed]
            if group.operator == "and":
                result.extend(stored)
            elif len(stored) == len(group.filters):
                result.append(or_(*stored))
        return result

    @staticmethod
    def compare(condition: ViewFilter, value) -> bool:
        if condition.operator == "empty":
            return value is None
        if value is None:
            return False
        if condition.operator == "equals":
            return type(value) is type(condition.value) and value == condition.value \
                if type(value) is bool or type(condition.value) is bool else value == condition.value
        if condition.operator == "greater":
            return value > condition.value
        if condition.operator == "less":
            return value < condition.value
        raise HTTPException(422, "This calculated comparison is unavailable.")

    def matches(self, row: RecordResponse, extra: tuple) -> bool:
        tested = [bool(extra[column]) if column is not None else self.compare(condition, row.values.get(condition.property_id))
                  for condition, column in zip(self.conditions, self.condition_columns)]
        branches = tested[:len(self.config.filters)]
        position = len(self.config.filters)
        for group in self.config.filter_groups:
            parts = tested[position:position + len(group.filters)]
            branches.append(any(parts) if group.operator == "or" else all(parts))
            position += len(group.filters)
        return not branches or (any(branches) if self.config.filter_operator == "or" else all(branches))

    def page(self, rows: list[RecordResponse], extras: dict[UUID, tuple],
             after: UUID | None, after_cursor: str | None, view_context: str, limit: int):
        for row in rows:
            if any(row.computed[identity].error for identity in self.computed):
                raise HTTPException(422, "A calculation in this view is unavailable. Review its properties before using the view.")
        fingerprint = hashlib.sha256(json.dumps([
            (str(row.id), row.page_revision, row.revision,
             [(str(identity), row.computed[identity].source_revision, row.computed[identity].partial,
               row.computed[identity].ai_excluded) for identity in sorted(self.computed, key=str)])
            for row in sorted(rows, key=lambda row: row.id)
        ], separators=(",", ":")).encode()).hexdigest()
        context = view_context + "/" + fingerprint
        eligible = [row for row in rows if self.matches(row, extras[row.id])]

        def compare(left: RecordResponse, right: RecordResponse):
            for order, column in zip(self.orders, self.sort_columns):
                if column is not None:
                    a, b = extras[left.id][column], extras[right.id][column]
                    descending = False  # Already ranked in the requested SQL direction.
                else:
                    a, b = left.values.get(order.property_id), right.values.get(order.property_id)
                    descending = order.direction == "desc"
                if a is None or b is None:
                    comparison = 0 if a is b else 1 if a is None else -1
                else:
                    comparison = (a > b) - (a < b)
                    if descending:
                        comparison = -comparison
                if comparison:
                    return comparison
            return (left.id > right.id) - (left.id < right.id)

        eligible.sort(key=cmp_to_key(compare))
        start = 0
        if after is not None:
            anchor = next((index for index, row in enumerate(eligible) if row.id == after), None)
            if anchor is None:
                raise HTTPException(409, "The calculated view changed while loading. Refresh the view.")
            row = eligible[anchor]
            if view_cursor(row.id, row.page_revision, row.revision, context) != after_cursor:
                raise HTTPException(409, "The calculated view changed while loading. Refresh the view.")
            start = anchor + 1
        selected = eligible[start:start + limit]
        cursor = view_cursor(selected[-1].id, selected[-1].page_revision, selected[-1].revision, context) if selected else None
        return selected, cursor


async def bounded_rows(db, query, maximum: int):
    rows, size = [], 0
    stream = await db.stream(query.limit(maximum + 1).execution_options(yield_per=16))
    try:
        async for row in stream:
            size += len(json.dumps(row[0].property_values, ensure_ascii=False).encode())
            if len(rows) >= maximum or size > MAX_BATCH_BYTES:
                raise HTTPException(422, "This calculated view exceeds its work limit. Use ordinary-property filters with Match all to narrow it.")
            rows.append(tuple(row))
    finally:
        await stream.close()
    return rows
