"""Request-local computation within an already admitted Cloud Vault transaction."""

from dataclasses import dataclass, field
import hashlib
import json
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer
from sqlmodel import select

from backend.databank_computed import (
    ComputationBudget, ComputationError, aggregate, apply_binary, check_result,
    expression_properties, expression_type, number,
)
from backend.db.databank import DatabankCollection, DatabankRecord
from backend.db.models import Page
from backend.schemas.databank import CollectionDefinition, PropertyDefinition, Value, relation_identities
from backend.schemas.databank_computed import (
    ComputedInput, ComputedReading, ConditionalNode, ConstantNode, Expression, PropertyNode, Scalar,
)


@dataclass
class RecordSnapshot:
    collection_id: UUID
    id: UUID
    title: str
    page_revision: str
    revision: int
    values: dict[str, Value]
    excluded: bool


@dataclass
class Evaluation:
    value: Scalar
    partial: bool = False
    excluded: bool = False
    inputs: dict[tuple[UUID, UUID | None], ComputedInput] = field(default_factory=dict)
    schema_revisions: dict[UUID, int] = field(default_factory=dict)

    @classmethod
    def combine(cls, value: Scalar, sources: list["Evaluation"]) -> "Evaluation":
        inputs = {key: item for source in sources for key, item in source.inputs.items()}
        if len(inputs) > 256:
            raise ComputationError("work_limit")
        revisions = {key: revision for source in sources for key, revision in source.schema_revisions.items()}
        return cls(value, any(source.partial for source in sources),
                   any(source.excluded for source in sources), inputs, revisions)


class CollectionComputation:
    """No computed value, source snapshot or missing-target cache escapes a request."""

    def __init__(self, db: AsyncSession, vault_id: UUID):
        self.db = db
        self.vault_id = vault_id
        self.budget = ComputationBudget()
        self.schemas: dict[UUID, tuple[int, dict[UUID, PropertyDefinition]] | None] = {}
        self.invalid_schemas: set[UUID] = set()
        self.records: dict[tuple[UUID, UUID], RecordSnapshot] = {}
        self.missing: set[tuple[UUID, UUID]] = set()
        self.generations: dict[UUID, int] = {}
        self.prefetched: dict[tuple[UUID, UUID], int] = {}
        self.memo: dict[tuple[UUID, UUID, UUID], Evaluation] = {}
        self.visiting: set[tuple[UUID, UUID, UUID]] = set()
        self.loaded_bytes = 0

    def seed(self, collection: DatabankCollection, snapshots: list[RecordSnapshot]) -> None:
        definitions = CollectionDefinition.model_validate({"properties": collection.properties}).properties
        self.schemas[collection.id] = (collection.schema_revision, {item.id: item for item in definitions})
        self.records.update(((row.collection_id, row.id), row) for row in snapshots)
        self.generations[collection.id] = self.generations.get(collection.id, 0) + 1

    async def schema(self, collection_id: UUID):
        if collection_id in self.invalid_schemas:
            raise ComputationError("unsupported_schema")
        if collection_id not in self.schemas:
            self.budget.consume()
            row = (await self.db.execute(select(DatabankCollection).where(
                DatabankCollection.id == collection_id, DatabankCollection.vault_id == self.vault_id,
                DatabankCollection.is_deleted.is_(False),
            ))).scalar_one_or_none()
            if row is None:
                self.schemas[collection_id] = None
            else:
                try:
                    definitions = CollectionDefinition.model_validate({"properties": row.properties}).properties
                except ValidationError:
                    self.invalid_schemas.add(collection_id)
                    raise ComputationError("unsupported_schema") from None
                self.schemas[collection_id] = (row.schema_revision, {item.id: item for item in definitions})
        return self.schemas[collection_id]

    async def load_related(self, collection_id: UUID, ids: set[UUID]) -> None:
        pending = {identity for identity in ids if (collection_id, identity) not in self.records
                   and (collection_id, identity) not in self.missing}
        if not pending:
            return
        self.budget.consume(len(pending))
        if len(pending) > 4096 or await self.schema(collection_id) is None:
            if len(pending) > 4096:
                raise ComputationError("work_limit")
            self.missing.update((collection_id, identity) for identity in pending)
            return
        query = select(DatabankRecord, Page.title, Page.hlc_timestamp, Page.exclude_from_ai).options(
            defer(DatabankRecord.historical_values),
        ).join(Page, Page.id == DatabankRecord.page_id).where(
            DatabankRecord.collection_id == collection_id, DatabankRecord.vault_id == self.vault_id,
            Page.vault_id == self.vault_id, Page.is_deleted.is_(False), DatabankRecord.page_id.in_(pending),
        ).order_by(DatabankRecord.page_id).execution_options(yield_per=16)
        rows = await self.db.stream(query)
        try:
            async for record, title, page_revision, excluded in rows:
                self.loaded_bytes += len(json.dumps(record.property_values, ensure_ascii=False).encode())
                if self.loaded_bytes > 16 * 1024 * 1024:
                    raise ComputationError("work_limit")
                self.records[(collection_id, record.page_id)] = RecordSnapshot(
                    collection_id, record.page_id, title, page_revision, record.revision,
                    record.property_values, excluded,
                )
        finally:
            await rows.close()
        self.missing.update((collection_id, identity) for identity in pending
                            if (collection_id, identity) not in self.records)
        self.generations[collection_id] = self.generations.get(collection_id, 0) + 1

    async def relation_rows(self, source: RecordSnapshot, relation: PropertyDefinition) -> list[RecordSnapshot | None]:
        if relation.kind != "relation" or relation.target_collection_id is None:
            raise ComputationError("collection_relation_required")
        generation = self.generations.get(source.collection_id, 0)
        key = (source.collection_id, relation.id)
        if self.prefetched.get(key) != generation:
            # Batch the same field across the current page and already requested
            # related records. Every target still passes the current database RLS.
            ids = {UUID(identity) for (collection_id, _), row in list(self.records.items())
                   if collection_id == source.collection_id
                   for identity in relation_identities(row.values.get(str(relation.id)))}
            await self.load_related(relation.target_collection_id, ids)
            self.prefetched[key] = generation
        return [self.records.get((relation.target_collection_id, UUID(identity)))
                for identity in relation_identities(source.values.get(str(relation.id)))]

    async def expression(self, expression: Expression, source: RecordSnapshot) -> Evaluation:
        self.budget.consume()
        if isinstance(expression, ConstantNode):
            return Evaluation(expression.value)
        if isinstance(expression, PropertyNode):
            return await self.evaluate(source, expression.property_id)
        if isinstance(expression, ConditionalNode):
            condition = await self.expression(expression.condition, source)
            if condition.value is None:
                return Evaluation.combine(None, [condition])
            if type(condition.value) is not bool:
                raise ComputationError("condition_requires_checkbox")
            branch = expression.when_true if condition.value else expression.when_false
            selected = await self.expression(branch, source)
            return Evaluation.combine(selected.value, [condition, selected])
        left = await self.expression(expression.left, source)
        right = await self.expression(expression.right, source)
        return Evaluation.combine(apply_binary(expression.op, left.value, right.value), [left, right])

    async def evaluate(self, source: RecordSnapshot, property_id: UUID) -> Evaluation:
        key = (source.collection_id, source.id, property_id)
        if key in self.memo:
            return self.memo[key]
        self.budget.consume()
        if key in self.visiting:
            raise ComputationError("cycle")
        if len(self.visiting) >= 32:
            raise ComputationError("dependency_depth")
        schema = await self.schema(source.collection_id)
        definition = schema[1].get(property_id) if schema else None
        if definition is None:
            raise ComputationError("missing_property")
        self.visiting.add(key)
        try:
            if definition.formula is not None:
                result = await self.expression(definition.formula.expression, source)
                result.value = check_result(result.value, definition.formula.result_kind)
            elif definition.rollup is not None:
                relation = schema[1].get(definition.rollup.relation_property_id)
                if relation is None or relation.kind != "relation" or relation.target_collection_id is None:
                    raise ComputationError("collection_relation_required")
                target_schema = await self.schema(relation.target_collection_id)
                if target_schema is None:
                    raise ComputationError("target_unavailable")
                target_definition = target_schema[1].get(definition.rollup.target_property_id)
                if definition.rollup.operator != "count":
                    if target_definition is None:
                        raise ComputationError("missing_property")
                    target_kind = target_definition.formula.result_kind if target_definition.formula else (
                        "number" if target_definition.rollup else target_definition.kind)
                    if target_kind != "number":
                        raise ComputationError("number_required")
                rows = await self.relation_rows(source, relation)
                operands = []
                for row in rows:
                    if row is None:
                        continue
                    if definition.rollup.operator == "count":
                        item = ComputedInput(record_id=row.id, property_id=None, property_name="Record",
                                             record_title=row.title, value=1, page_revision=row.page_revision,
                                             record_revision=row.revision, schema_revision=target_schema[0])
                        operands.append(Evaluation(1, excluded=row.excluded, inputs={(row.id, None): item}))
                    else:
                        target = definition.rollup.target_property_id
                        operand = await self.evaluate(row, target)
                        # A constant-derived field has no literal leaves. Its own
                        # schema/value must still bind the rollup's dependency receipt.
                        dependency = ComputedInput(
                            record_id=row.id, property_id=target, property_name=target_definition.name,
                            record_title=row.title, value=operand.value, page_revision=row.page_revision,
                            record_revision=row.revision, schema_revision=target_schema[0],
                        )
                        operands.append(Evaluation.combine(operand.value, [operand, Evaluation(
                            operand.value, inputs={(row.id, target): dependency},
                        )]))
                value = aggregate(definition.rollup.operator, (item.value for item in operands), self.budget)
                result = Evaluation.combine(value, operands)
                result.schema_revisions[relation.target_collection_id] = target_schema[0]
                result.partial = result.partial or any(row is None for row in rows)
            else:
                value = source.values.get(str(property_id))
                if definition.kind == "number" and value is not None:
                    value = number(value)
                elif definition.kind == "checkbox":
                    if value is not None and type(value) is not bool:
                        raise ComputationError("checkbox_required")
                elif definition.kind != "number":
                    raise ComputationError("numeric_or_checkbox_required")
                item = ComputedInput(record_id=source.id, property_id=property_id, property_name=definition.name,
                                     record_title=source.title, value=value, page_revision=source.page_revision,
                                     record_revision=source.revision, schema_revision=schema[0])
                result = Evaluation(value, inputs={(source.id, property_id): item})
            result.excluded = result.excluded or source.excluded
            result.schema_revisions[source.collection_id] = schema[0]
            self.memo[key] = result
            return result
        finally:
            self.visiting.remove(key)

    async def readings(self, source: RecordSnapshot) -> dict[UUID, ComputedReading]:
        schema = await self.schema(source.collection_id)
        result = {}
        for definition in schema[1].values():
            if definition.kind not in ("formula", "rollup"):
                continue
            try:
                value = await self.evaluate(source, definition.id)
                inputs = sorted(value.inputs.values(), key=lambda item: (str(item.record_id), str(item.property_id)))
                revision = [str(source.id), source.page_revision, source.revision, schema[0],
                            value.value, value.partial, value.excluded,
                            [(str(item.record_id), str(item.property_id), item.page_revision,
                              item.record_revision, item.schema_revision) for item in inputs],
                            sorted((str(identity), revision) for identity, revision in value.schema_revisions.items())]
                digest = hashlib.sha256(json.dumps(revision, separators=(",", ":")).encode()).hexdigest()
                result[definition.id] = ComputedReading(value=value.value, partial=value.partial,
                                                       ai_excluded=value.excluded or value.partial, source_revision=digest, inputs=inputs)
            except ComputationError as error:
                digest = hashlib.sha256(f"{source.id}/{source.revision}/{schema[0]}/{error}".encode()).hexdigest()
                result[definition.id] = ComputedReading(error=str(error), source_revision=digest,
                                                       ai_excluded=True)
        return result

    async def current_snapshots(self) -> bool:
        """Recheck cached eligible and missing inputs without taking mutation RLS locks."""
        keys = set(self.records) | self.missing
        if not keys:
            return True
        query = select(
            DatabankRecord.collection_id, DatabankRecord.page_id, Page.title, Page.hlc_timestamp,
            DatabankRecord.revision, Page.exclude_from_ai, DatabankCollection.schema_revision,
        ).join(Page, Page.id == DatabankRecord.page_id).join(
            DatabankCollection, DatabankCollection.id == DatabankRecord.collection_id,
        ).where(
            DatabankRecord.page_id.in_({identity for _, identity in keys}),
            DatabankRecord.vault_id == self.vault_id, Page.vault_id == self.vault_id,
            DatabankCollection.vault_id == self.vault_id, Page.is_deleted.is_(False),
            DatabankCollection.is_deleted.is_(False),
        )
        found = set()
        for collection_id, identity, title, page_revision, revision, excluded, schema_revision in (await self.db.execute(query)).all():
            key = (collection_id, identity)
            if key not in keys:
                continue  # A wrong-destination legacy reference remains unavailable.
            expected = self.records.get(key)
            if expected is None or (expected.title, expected.page_revision, expected.revision, expected.excluded) != (
                title, page_revision, revision, excluded,
            ) or self.schemas[collection_id][0] != schema_revision:
                return False
            found.add(key)
        return found == set(self.records)


async def validate_computed_definitions(
    db: AsyncSession, vault_id: UUID, collection_id: UUID, definitions: list[PropertyDefinition],
) -> None:
    if sum(item.kind in ("formula", "rollup") for item in definitions) > 16:
        raise ComputationError("computed_field_limit")
    context = CollectionComputation(db, vault_id)
    context.schemas[collection_id] = (1, {item.id: item for item in definitions})
    visited = set()
    visiting = set()

    def kind(definition: PropertyDefinition) -> str:
        return definition.formula.result_kind if definition.formula else "number" if definition.rollup else definition.kind

    async def visit(current: UUID, identity: UUID, depth: int = 1):
        key = (current, identity)
        if key in visited:
            return
        context.budget.consume()
        if key in visiting:
            raise ComputationError("cycle")
        if depth > 32:
            raise ComputationError("dependency_depth")
        schema = await context.schema(current)
        definition = schema[1].get(identity) if schema else None
        if definition is None:
            raise ComputationError("missing_property")
        visiting.add(key)
        try:
            if definition.formula is not None:
                def property_kind(reference):
                    target = schema[1].get(reference)
                    if target is None:
                        raise ComputationError("missing_property")
                    return kind(target)
                inferred = expression_type(definition.formula.expression, property_kind)
                if inferred not in (definition.formula.result_kind, "unset"):
                    raise ComputationError("incompatible_types")
                for reference in expression_properties(definition.formula.expression):
                    await visit(current, reference, depth + 1)
            elif definition.rollup is not None:
                relation = schema[1].get(definition.rollup.relation_property_id)
                if relation is None or relation.kind != "relation" or relation.target_collection_id is None:
                    raise ComputationError("collection_relation_required")
                target_schema = await context.schema(relation.target_collection_id)
                if target_schema is None:
                    raise ComputationError("target_unavailable")
                if definition.rollup.target_property_id is not None:
                    target = target_schema[1].get(definition.rollup.target_property_id)
                    if target is None or kind(target) != "number":
                        raise ComputationError("number_required")
                    await visit(relation.target_collection_id, definition.rollup.target_property_id, depth + 1)
            visited.add(key)
        finally:
            visiting.remove(key)

    for definition in definitions:
        if definition.kind in ("formula", "rollup"):
            await visit(collection_id, definition.id)
