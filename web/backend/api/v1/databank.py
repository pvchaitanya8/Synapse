"""Vault-scoped Databank Collections over existing canonical Pages."""

from dataclasses import dataclass
from datetime import date
import hashlib
import json
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import func, or_, text
from sqlalchemy.orm import defer
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.databank_schema import convert_record
from backend.databank_computed import ComputationError
from backend.databank_computation_context import CollectionComputation, RecordSnapshot, validate_computed_definitions
from backend.databank_view_query import order_view_records, validate_view_config, view_cursor
from backend.databank_computed_query import ComputedView, MAX_BATCH_BYTES, MAX_COMPUTED_CANDIDATES, bounded_rows
from backend.db.databank import DatabankCaptureSource, DatabankCollection, DatabankRecord, DatabankView
from backend.db.models import BrowserOperationReceipt, Canvas, CaptureItem, Page, utc_now
from backend.db.session import get_db
from backend.page_authoring import stage_page
from backend.schemas.databank import (
    ApplySchema,
    CollectionDefinition,
    CollectionLifecycle,
    CollectionResponse,
    CreateCollection,
    CreateRecord,
    DatabankModel,
    HistoricalValue,
    RecordHistory,
    MutationReceipt,
    PropertyDefinition,
    RecordResponse,
    RecordOption,
    RenameCollection,
    SchemaPreview,
    SchemaReview,
    UpdateRecord,
    Value,
    Values,
    normalize_value,
    relation_identities,
)
from backend.schemas.databank_capture import CaptureReference, FileCapture, FilingPreview
from backend.schemas.databank_views import (
    RemoveView, SavedViewRecords, UpdateView, ViewConfiguration, ViewResponse, WriteView,
)
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.security.session_disposition import SessionAdmissionDenied, session_admission_denied
from backend.security.web_vault_authority import (
    WEB_GRANT_REVISION, ScopedVaultRoute, VaultCapability, WebVaultAccess, require_web_vault,
)
from backend.sync_utils import stamp_sync_record


class DatabankRoute(ScopedVaultRoute):
    def get_route_handler(self):
        route = super().get_route_handler()

        async def private(request: Request):
            try:
                response = await route(request)
            except RequestValidationError:
                response = JSONResponse({"detail": "Check the fields and try again."}, status_code=422)
            except SessionAdmissionDenied as error:
                response = await session_admission_denied(request, error)
            except HTTPException as error:
                response = JSONResponse({"detail": error.detail}, status_code=error.status_code, headers=error.headers)
            response.headers["Cache-Control"] = "private, no-store"
            return response

        return private


router = APIRouter(
    prefix="/vaults/{vault_id}/databank/collections",
    tags=["databank"],
    route_class=DatabankRoute,
    dependencies=[Depends(set_rls_context)],
)
Db = Annotated[AsyncSession, Depends(get_db)]
Owner = Annotated[UUID, Depends(get_current_user_id)]


async def require_vault(
    db: AsyncSession, vault_id: UUID, user_id: UUID, *,
    write: bool = False, stable_read: bool = False, capability: VaultCapability | None = None,
) -> WebVaultAccess:
    return await require_web_vault(
        db, vault_id, user_id, capability or ("manage" if write else "read"), stable_read=stable_read,
    )


async def require_collection(
    db: AsyncSession, vault_id: UUID, collection_id: UUID, *,
    write: bool = False, stable_read: bool = False, include_deleted: bool = False
) -> DatabankCollection:
    query = select(DatabankCollection).where(
        DatabankCollection.id == collection_id, DatabankCollection.vault_id == vault_id
    )
    if not include_deleted:
        query = query.where(DatabankCollection.is_deleted.is_(False))
    if write or stable_read:
        query = query.with_for_update(read=stable_read)
    collection = (await db.execute(query)).scalar_one_or_none()
    if collection is None:
        raise HTTPException(404, "Collection not found.")
    return collection


def definitions(collection: DatabankCollection) -> list[PropertyDefinition]:
    return CollectionDefinition.model_validate({"properties": collection.properties}).properties


def expect_revision(actual: int, expected: int) -> None:
    if actual != expected:
        raise HTTPException(409, "This item changed. Reopen it to review the latest revision.")


class CollectionOperation:
    """Share the existing transaction lock and durable receipt for unacknowledged writes."""

    def __init__(
        self,
        db: AsyncSession,
        user_id: UUID,
        vault_id: UUID,
        action: str,
        target: UUID,
        payload: DatabankModel,
        operation_id: UUID,
    ) -> None:
        self.db = db
        self.user_id = user_id
        self.operation_id = f"databank:{operation_id}"
        intent = [action, str(vault_id), str(target), payload.model_dump(mode="json", exclude={"operation_id"})]
        if (revision := db.sync_session.info.get(WEB_GRANT_REVISION)) is not None:
            intent.append(revision)
        encoded = json.dumps(intent, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        self.fingerprint = hashlib.sha256(encoded).hexdigest()

    async def replay(self) -> MutationReceipt | None:
        saved = await existing_operation(self.db, self.user_id, self.operation_id)
        if saved is None:
            return None
        if saved.request_hash != self.fingerprint or saved.response_json is None:
            raise HTTPException(409, "This operation was already used for different changes.")
        return MutationReceipt.model_validate_json(saved.response_json)

    async def save(self, target_id: UUID, revision: int) -> MutationReceipt:
        result = MutationReceipt(id=target_id, revision=revision)
        self.db.add(BrowserOperationReceipt(
            user_id=self.user_id, operation_id=self.operation_id,
            request_hash=self.fingerprint, response_json=result.model_dump_json(),
        ))
        try:
            await self.db.commit()
        except IntegrityError as error:
            await self.db.rollback()
            raise HTTPException(409, "This identifier is already in use or its destination changed.") from error
        return result


async def validate_relation_definitions(
    db: AsyncSession, vault_id: UUID, collection_id: UUID, properties: list[PropertyDefinition]
) -> None:
    targets = {
        property.target_collection_id for property in properties
        if property.target_collection_id is not None and property.target_collection_id != collection_id
    }
    if targets:
        current = set((await db.execute(select(DatabankCollection.id).where(
            DatabankCollection.id.in_(targets), DatabankCollection.vault_id == vault_id,
            DatabankCollection.is_deleted.is_(False),
        ))).scalars())
        if current != targets:
            raise HTTPException(422, "A relation destination is unavailable in this Vault.")
    try:
        await validate_computed_definitions(db, vault_id, collection_id, properties)
    except ComputationError as error:
        raise HTTPException(422, "Review the computed schema (" + str(error) + ").") from error


async def relation_targets(
    db: AsyncSession, vault_id: UUID, page_ids: set[UUID]
) -> dict[UUID, UUID]:
    if not page_ids:
        return {}
    query = (
        select(DatabankRecord.page_id, DatabankRecord.collection_id)
        .join(Page, Page.id == DatabankRecord.page_id)
        .join(DatabankCollection, DatabankCollection.id == DatabankRecord.collection_id)
        .where(
            DatabankRecord.page_id.in_(page_ids),
            DatabankRecord.vault_id == vault_id,
            Page.is_deleted.is_(False),
            DatabankCollection.is_deleted.is_(False),
        )
    )
    return {page_id: collection_id for page_id, collection_id in (await db.execute(query)).all()}


async def eligible_relation_values(
    db: AsyncSession, vault_id: UUID,
    entries: list[tuple[PropertyDefinition, str]], *, lock: bool = False,
) -> set[tuple[str | None, UUID | None, str]]:
    """Resolve relation values only within the actor's current RLS scope."""
    targets: dict[str | None, dict[UUID, UUID | None]] = {}
    for kind in (None, "page", "canvas"):
        ids = {UUID(value) for definition, value in entries if definition.target_kind == kind}
        if kind is None:
            targets[kind] = await relation_targets(db, vault_id, ids)
        elif ids:
            model = Canvas if kind == "canvas" else Page
            query = select(model.id).where(
                model.id.in_(ids), model.vault_id == vault_id, model.is_deleted.is_(False),
            ).order_by(model.id)
            if lock:
                query = query.with_for_update(read=True)
            targets[kind] = {identity: None for identity in (await db.execute(query)).scalars()}
        else:
            targets[kind] = {}
    return {
        (definition.target_kind, definition.target_collection_id, value) for definition, value in entries
        if UUID(value) in targets[definition.target_kind]
        and targets[definition.target_kind][UUID(value)] == definition.target_collection_id
    }


async def validate_property_values(
    db: AsyncSession, collection: DatabankCollection, values: Values, *,
    source_page_id: UUID | None = None,
) -> dict[str, Value]:
    properties = {property.id: property for property in definitions(collection)}
    normalized = {}
    relations = []
    for property_id, value in values.items():
        property = properties.get(property_id)
        if property is None:
            raise HTTPException(422, "A property is not part of the current schema.")
        try:
            canonical = normalize_value(property, value)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        if property.kind == "relation":
            relations.extend((property, identity) for identity in relation_identities(canonical))
        normalized[str(property_id)] = canonical

    page_ids = {UUID(value) for definition, value in relations if definition.target_kind != "canvas"}
    if source_page_id is not None:
        page_ids.add(source_page_id)
    if page_ids:
        # Use the same Page lock order as atomic authoring, then lock Canvases.
        query = select(Page.id).where(
            Page.id.in_(page_ids), Page.vault_id == collection.vault_id, Page.is_deleted.is_(False)
        ).order_by(Page.id).with_for_update(read=True)
        active_pages = set((await db.execute(query)).scalars())
        if source_page_id is not None and source_page_id not in active_pages:
            raise HTTPException(404, "Reference Page is unavailable. Restore it through Trash before editing.")
        if not page_ids <= active_pages:
            raise HTTPException(422, "A related item is unavailable in this Vault.")
    eligible = await eligible_relation_values(db, collection.vault_id, relations, lock=True)
    if any((definition.target_kind, definition.target_collection_id, value) not in eligible for definition, value in relations):
        raise HTTPException(422, "A related item is unavailable in this destination.")
    return normalized


@router.get("", response_model=list[CollectionResponse])
async def list_collections(
    vault_id: UUID, db: Db, user_id: Owner, deleted: bool = False,
    after: UUID | None = None, limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[CollectionResponse]:
    await require_vault(db, vault_id, user_id)
    query = select(DatabankCollection).where(
        DatabankCollection.vault_id == vault_id, DatabankCollection.is_deleted.is_(deleted)
    )
    if after is not None:
        query = query.where(DatabankCollection.id > after)
    rows = (await db.execute(query.order_by(DatabankCollection.id).limit(limit))).scalars()
    return [CollectionResponse.model_validate(row, from_attributes=True) for row in rows]


@router.get("/{collection_id}", response_model=CollectionResponse)
async def get_collection(vault_id: UUID, collection_id: UUID, db: Db, user_id: Owner) -> CollectionResponse:
    await require_vault(db, vault_id, user_id)
    row = await require_collection(db, vault_id, collection_id)
    return CollectionResponse.model_validate(row, from_attributes=True)


@router.put("/{collection_id}", response_model=MutationReceipt)
async def create_collection(
    vault_id: UUID, collection_id: UUID, payload: CreateCollection, db: Db, user_id: Owner
) -> MutationReceipt:
    await require_vault(db, vault_id, user_id, write=True)
    operation = CollectionOperation(db, user_id, vault_id, "create", collection_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    await validate_relation_definitions(db, vault_id, collection_id, payload.properties)
    db.add(DatabankCollection(
        id=collection_id, vault_id=vault_id, name=payload.name,
        properties=[property.model_dump(mode="json") for property in payload.properties],
    ))
    return await operation.save(collection_id, 1)


@router.patch("/{collection_id}", response_model=MutationReceipt)
async def rename_collection(
    vault_id: UUID, collection_id: UUID, payload: RenameCollection, db: Db, user_id: Owner
) -> MutationReceipt:
    await require_vault(db, vault_id, user_id, write=True)
    operation = CollectionOperation(db, user_id, vault_id, "rename", collection_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    row = await require_collection(db, vault_id, collection_id, write=True)
    expect_revision(row.revision, payload.expected_revision)
    row.name = payload.name
    row.revision += 1
    return await operation.save(row.id, row.revision)


@router.post("/{collection_id}/lifecycle", response_model=MutationReceipt)
async def change_collection_lifecycle(
    vault_id: UUID, collection_id: UUID, payload: CollectionLifecycle, db: Db, user_id: Owner
) -> MutationReceipt:
    await require_vault(db, vault_id, user_id, write=True)
    operation = CollectionOperation(db, user_id, vault_id, "lifecycle", collection_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    row = await require_collection(db, vault_id, collection_id, write=True, include_deleted=True)
    expect_revision(row.revision, payload.expected_revision)
    if row.is_deleted != payload.is_deleted:
        row.is_deleted = payload.is_deleted
        row.revision += 1
    return await operation.save(row.id, row.revision)


@dataclass
class RecordConversion:
    record: DatabankRecord
    values: dict[str, Value]
    history: list[HistoricalValue]


async def review_schema(
    db: AsyncSession, collection: DatabankCollection, proposed: list[PropertyDefinition]
) -> tuple[SchemaReview, list[RecordConversion]]:
    await validate_relation_definitions(db, collection.vault_id, collection.id, proposed)
    previous = {str(property.id): property for property in definitions(collection)}
    updated = {str(property.id): property for property in proposed}
    digest = hashlib.sha256()

    def bind(data) -> int:
        encoded = json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        digest.update(len(encoded).to_bytes(8, "big"))
        digest.update(encoded)
        return len(encoded)

    bind([str(collection.id), collection.revision, collection.schema_revision,
          [item.model_dump(mode="json") for item in proposed]])
    rows = await db.stream_scalars(select(DatabankRecord).options(defer(DatabankRecord.historical_values)).where(
        DatabankRecord.collection_id == collection.id
    ).order_by(DatabankRecord.page_id).execution_options(yield_per=16))
    scanned_bytes = 0
    scanned_rows = 0
    changes = []
    preserved = 0
    converted_values = 0
    try:
        async for row in rows:
            scanned_rows += 1
            scanned_bytes += bind([str(row.page_id), row.revision, row.property_values])
            # A synchronous review holds a Vault snapshot. Bound its work and leave
            # every record unchanged if it needs the larger background review lane.
            if scanned_rows > 2_000 or scanned_bytes > 16 * 1024 * 1024:
                raise HTTPException(413, "This Collection is too large for a synchronous schema review. Its schema and values were kept.")
            values, history = convert_record(previous, updated, row.property_values, collection.schema_revision)
            changed_values = sum(
                value != row.property_values[key] or type(value) is not type(row.property_values[key])
                for key, value in values.items()
            )
            if history or changed_values or values.keys() != row.property_values.keys():
                changes.append(RecordConversion(row, values, history))
                preserved += len(history)
                converted_values += changed_values
    finally:
        await rows.close()
    return SchemaReview(
        review_fingerprint=digest.hexdigest(), affected_records=len(changes),
        preserved_values=preserved, converted_values=converted_values,
    ), changes


@router.post("/{collection_id}/schema/preview", response_model=SchemaReview)
async def preview_schema(
    vault_id: UUID, collection_id: UUID, payload: SchemaPreview, db: Db, user_id: Owner
) -> SchemaReview:
    await require_vault(db, vault_id, user_id, capability="manage")
    row = await require_collection(db, vault_id, collection_id, stable_read=True)
    expect_revision(row.revision, payload.expected_revision)
    review, _ = await review_schema(db, row, payload.properties)
    return review


@router.put("/{collection_id}/schema", response_model=MutationReceipt)
async def change_schema(
    vault_id: UUID, collection_id: UUID, payload: ApplySchema, db: Db, user_id: Owner
) -> MutationReceipt:
    await require_vault(db, vault_id, user_id, write=True)
    operation = CollectionOperation(db, user_id, vault_id, "schema", collection_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    row = await require_collection(db, vault_id, collection_id, write=True)
    expect_revision(row.revision, payload.expected_revision)
    review, changes = await review_schema(db, row, payload.properties)
    if review.review_fingerprint != payload.review_fingerprint:
        raise HTTPException(409, "Records changed after the preview. Review the conversion again.")
    for change in changes:
        change.record.property_values = change.values
        if change.history:
            additions = [item.model_dump(mode="json") for item in change.history]
            change.record.historical_values = DatabankRecord.historical_values.op("||", return_type=DatabankRecord.historical_values.type)(additions)
        change.record.revision += 1
    row.properties = [property.model_dump(mode="json") for property in payload.properties]
    row.revision += 1
    row.schema_revision += 1
    return await operation.save(row.id, row.revision)


async def require_saved_view(
    db: AsyncSession, collection: DatabankCollection, user_id: UUID, view_id: UUID
) -> DatabankView:
    row = (await db.execute(select(DatabankView).where(
        DatabankView.id == view_id,
        DatabankView.collection_id == collection.id,
        DatabankView.vault_id == collection.vault_id,
        DatabankView.creator_id == user_id,
        DatabankView.is_deleted.is_(False),
    ))).scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "Saved view not found.")
    return row


@router.get("/{collection_id}/views", response_model=list[ViewResponse])
async def list_saved_views(
    vault_id: UUID, collection_id: UUID, db: Db, user_id: Owner, after: UUID | None = None,
) -> list[ViewResponse]:
    access = await require_vault(db, vault_id, user_id, stable_read=True)
    collection = await require_collection(db, vault_id, collection_id, stable_read=access.role == "owner")
    query = select(DatabankView).where(
        DatabankView.collection_id == collection.id,
        DatabankView.creator_id == user_id,
        DatabankView.is_deleted.is_(False),
    )
    if after is not None:
        query = query.where(DatabankView.id > after)
    rows = (await db.execute(query.order_by(DatabankView.id).limit(30))).scalars()
    return [ViewResponse(
        id=row.id, name=row.name, config=ViewConfiguration.model_validate(row.config),
        revision=row.revision, schema_revision=row.schema_revision,
        needs_review=row.schema_revision != collection.schema_revision,
    ) for row in rows]


@router.get("/{collection_id}/views/{view_id}", response_model=ViewResponse)
async def get_saved_view(
    vault_id: UUID, collection_id: UUID, view_id: UUID, db: Db, user_id: Owner
) -> ViewResponse:
    access = await require_vault(db, vault_id, user_id, stable_read=True)
    collection = await require_collection(db, vault_id, collection_id, stable_read=access.role == "owner")
    row = await require_saved_view(db, collection, user_id, view_id)
    return ViewResponse(
        id=row.id, name=row.name, revision=row.revision, schema_revision=row.schema_revision,
        config=ViewConfiguration.model_validate(row.config),
        needs_review=row.schema_revision != collection.schema_revision,
    )


@router.put("/{collection_id}/views/{view_id}", response_model=MutationReceipt)
async def create_saved_view(
    vault_id: UUID, collection_id: UUID, view_id: UUID, payload: WriteView, db: Db, user_id: Owner,
) -> MutationReceipt:
    access = await require_vault(db, vault_id, user_id, capability="edit")
    operation = CollectionOperation(db, user_id, vault_id, f"view-create:{collection_id}",
                                    view_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    collection = await require_collection(db, vault_id, collection_id, write=access.role == "owner")
    expect_revision(collection.schema_revision, payload.expected_schema_revision)
    config = validate_view_config(payload.config, definitions(collection))
    db.add(DatabankView(
        id=view_id, collection_id=collection_id, vault_id=vault_id, creator_id=user_id,
        name=payload.name, config=config.model_dump(mode="json"), schema_revision=collection.schema_revision,
    ))
    return await operation.save(view_id, 1)


@router.patch("/{collection_id}/views/{view_id}", response_model=MutationReceipt)
async def update_saved_view(
    vault_id: UUID, collection_id: UUID, view_id: UUID, payload: UpdateView, db: Db, user_id: Owner,
) -> MutationReceipt:
    access = await require_vault(db, vault_id, user_id, capability="edit")
    operation = CollectionOperation(db, user_id, vault_id, f"view-update:{collection_id}",
                                    view_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    collection = await require_collection(db, vault_id, collection_id, write=access.role == "owner")
    expect_revision(collection.schema_revision, payload.expected_schema_revision)
    row = await require_saved_view(db, collection, user_id, view_id)
    expect_revision(row.revision, payload.expected_revision)
    config = validate_view_config(payload.config, definitions(collection))
    row.name = payload.name
    row.config = config.model_dump(mode="json")
    row.schema_revision = collection.schema_revision
    row.revision += 1
    return await operation.save(row.id, row.revision)


@router.post("/{collection_id}/views/{view_id}/archive", response_model=MutationReceipt)
async def archive_saved_view(
    vault_id: UUID, collection_id: UUID, view_id: UUID, payload: RemoveView, db: Db, user_id: Owner,
) -> MutationReceipt:
    access = await require_vault(db, vault_id, user_id, capability="edit")
    operation = CollectionOperation(db, user_id, vault_id, f"view-archive:{collection_id}",
                                    view_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    collection = await require_collection(db, vault_id, collection_id, write=access.role == "owner")
    row = await require_saved_view(db, collection, user_id, view_id)
    expect_revision(row.revision, payload.expected_revision)
    row.is_deleted = True
    row.revision += 1
    return await operation.save(row.id, row.revision)


@router.get("/{collection_id}/records", response_model=SavedViewRecords)
async def list_collection_records(
    vault_id: UUID, collection_id: UUID, db: Db, user_id: Owner,
    after: UUID | None = None, limit: Annotated[int, Query(ge=1, le=100)] = 50,
    schema_revision: Annotated[int | None, Query(ge=1)] = None,
    view_id: UUID | None = None,
    view_revision: Annotated[int | None, Query(ge=1)] = None,
    after_cursor: Annotated[str | None, Query(pattern=r"^[a-f0-9]{64}$")] = None,
    date_from: date | None = None, date_to: date | None = None,
) -> SavedViewRecords:
    access = await require_vault(db, vault_id, user_id, stable_read=True)
    collection = await require_collection(db, vault_id, collection_id, stable_read=access.role == "owner")
    if schema_revision is not None:
        expect_revision(collection.schema_revision, schema_revision)
    query = select(
        DatabankRecord, Page.title, Page.hlc_timestamp,
        func.jsonb_array_length(DatabankRecord.historical_values),
        DatabankCaptureSource.record_id.is_not(None), Page.exclude_from_ai,
    ).options(defer(DatabankRecord.historical_values)).join(Page, Page.id == DatabankRecord.page_id).outerjoin(
        DatabankCaptureSource, DatabankCaptureSource.record_id == DatabankRecord.page_id,
    )
    base_filters = [DatabankRecord.collection_id == collection.id, DatabankRecord.vault_id == vault_id,
                    Page.vault_id == vault_id, Page.is_deleted.is_(False)]
    fields = definitions(collection)
    view = None
    view_context = ''
    calculated = None
    if view_id is not None:
        if (after is None) != (after_cursor is None):
            raise HTTPException(422, "Send the saved view's record and cursor together.")
        saved = await require_saved_view(db, collection, user_id, view_id)
        if saved.schema_revision != collection.schema_revision:
            raise HTTPException(409, "The Collection schema changed. Review the saved view before opening it.")
        if view_revision is not None:
            expect_revision(saved.revision, view_revision)
        config = validate_view_config(ViewConfiguration.model_validate(saved.config), fields)
        if date_from is not None or date_to is not None:
            if config.layout != "calendar" or date_from is None or date_to is None or date_to < date_from:
                raise HTTPException(422, "Choose a valid date range for the saved Calendar.")
            calendar_date = DatabankRecord.property_values[str(config.date_property_id)].astext
            base_filters.append(calendar_date.between(date_from.isoformat(), date_to.isoformat()))
        view_context = f'{saved.id}/{saved.revision}/{collection.schema_revision}'
        projection = ComputedView(config, fields)
        if projection.computed:
            calculated = projection
            query = query.where(*base_filters, *projection.safe_predicates()).order_by(DatabankRecord.page_id)
        else:
            query = await order_view_records(db, query, base_filters, config, fields, after, after_cursor, view_context)
        view = ViewResponse(id=saved.id, name=saved.name, config=config, revision=saved.revision,
                            schema_revision=saved.schema_revision, needs_review=False)
    else:
        if date_from is not None or date_to is not None or view_revision is not None or after_cursor is not None:
            raise HTTPException(422, "Choose a saved view before filtering by its configuration.")
        if after is not None:
            base_filters.append(DatabankRecord.page_id > after)
        query = query.where(*base_filters).order_by(DatabankRecord.page_id)
    extras = {}
    if calculated is not None:
        candidates = await bounded_rows(db, query, MAX_COMPUTED_CANDIDATES)
        rows = candidates
    else:
        rows = (await db.execute(query.limit(limit))).all()
    properties = {str(property.id): property for property in fields}
    relations = [
        (properties[key], identity) for record, *_ in rows for key, value in record.property_values.items()
        if key in properties and properties[key].kind == "relation"
        for identity in relation_identities(value)
    ]
    eligible = await eligible_relation_values(db, vault_id, relations)
    computation = CollectionComputation(db, vault_id)
    snapshots = [RecordSnapshot(collection.id, record.page_id, title, page_revision, record.revision,
                                record.property_values, excluded)
                 for record, title, page_revision, _, _, excluded in rows]
    computation.seed(collection, snapshots)
    responses = []
    response_bytes = 0
    for record, title, page_revision, history_count, has_capture_source, _ in rows:
        values = dict(record.property_values)
        unavailable = []
        for key, value in values.items():
            if value is not None and key in properties and properties[key].kind == "relation":
                definition = properties[key]
                identities = relation_identities(value)
                visible = [identity for identity in identities
                           if (definition.target_kind, definition.target_collection_id, identity) in eligible]
                if len(visible) != len(identities):
                    values[key] = visible if definition.multiple else None
                    unavailable.append(key)
        computed = await computation.readings(computation.records[(collection.id, record.page_id)])
        values.update({str(identity): reading.value for identity, reading in computed.items()})
        responses.append(RecordResponse(
            computed=computed, id=record.page_id, title=title, page_revision=page_revision, revision=record.revision,
            values=values, unavailable_relations=unavailable, historical_value_count=history_count,
            has_capture_source=has_capture_source,
        ))
        response_bytes += len(responses[-1].model_dump_json().encode())
        if response_bytes > MAX_BATCH_BYTES:
            raise HTTPException(422, "This calculation batch is too large. Narrow the view or request fewer records.")
    cursor = view_cursor(responses[-1].id, responses[-1].page_revision, responses[-1].revision, view_context) if view and responses else None
    if any(field.kind in ("formula", "rollup") for field in fields) and not await computation.current_snapshots():
        raise HTTPException(409, "Records changed while calculating. Refresh the Collection before continuing.")
    if calculated is not None:
        if rows:
            # Admission bounds the rank input. Page mutations can bypass Vault
            # ordering, so compare the live identities/versions before publication.
            ranks = (await db.execute(select(
                DatabankRecord.page_id, Page.title, Page.hlc_timestamp, DatabankRecord.revision,
                Page.exclude_from_ai, *calculated.columns,
            ).select_from(DatabankRecord).join(Page, Page.id == DatabankRecord.page_id).where(
                *base_filters, DatabankRecord.page_id.in_([row[0].page_id for row in rows]),
            ))).all()
            admitted = {row[0].page_id: (row[1], row[2], row[0].revision, row[5]) for row in rows}
            if {row[0] for row in ranks} != set(admitted) or any(tuple(row[1:5]) != admitted[row[0]] for row in ranks):
                raise HTTPException(409, "Pages changed while calculating. Refresh the Collection before continuing.")
            extras = {row[0]: tuple(row[5:]) for row in ranks}
        responses, cursor = calculated.page(responses, extras, after, after_cursor, view_context, limit)
    return SavedViewRecords(
        collection=CollectionResponse.model_validate(collection, from_attributes=True),
        records=responses, active_view=view,
        after_cursor=cursor,
    )


@router.get("/{collection_id}/record-options", response_model=list[RecordOption])
async def list_record_options(
    vault_id: UUID, collection_id: UUID, db: Db, user_id: Owner,
    after: UUID | None = None, current: UUID | None = None,
) -> list[RecordOption]:
    access = await require_vault(db, vault_id, user_id, stable_read=True)
    await require_collection(db, vault_id, collection_id, stable_read=access.role == "owner")
    query = select(Page.id, Page.title).join(DatabankRecord, Page.id == DatabankRecord.page_id).where(
        DatabankRecord.collection_id == collection_id, Page.is_deleted.is_(False),
    )
    if current is not None:
        query = query.where(Page.id == current)
    elif after is not None:
        query = query.where(Page.id > after)
    rows = (await db.execute(query.order_by(Page.id).limit(25))).all()
    return [RecordOption(id=row.id, title=row.title) for row in rows]


@router.get("/{collection_id}/relation-options/{property_id}", response_model=list[RecordOption])
async def list_relation_options(
    vault_id: UUID, collection_id: UUID, property_id: UUID, db: Db, user_id: Owner,
    after: UUID | None = None, current: UUID | None = None,
) -> list[RecordOption]:
    access = await require_vault(db, vault_id, user_id, stable_read=True)
    collection = await require_collection(db, vault_id, collection_id, stable_read=access.role == "owner")
    definition = next((item for item in definitions(collection) if item.id == property_id), None)
    if definition is None or definition.kind != "relation":
        raise HTTPException(404, "Relation property is unavailable.")
    model = Canvas if definition.target_kind == "canvas" else Page
    query = select(model.id, model.title).where(model.vault_id == vault_id, model.is_deleted.is_(False))
    if definition.target_kind is None:
        target = await require_collection(db, vault_id, definition.target_collection_id,
                                          stable_read=access.role == "owner")
        query = query.join(DatabankRecord, Page.id == DatabankRecord.page_id).where(
            DatabankRecord.collection_id == target.id,
        )
    if current is not None:
        query = query.where(model.id == current)
    elif after is not None:
        query = query.where(model.id > after)
    rows = (await db.execute(query.order_by(model.id).limit(25))).all()
    return [RecordOption(id=identity, title=title) for identity, title in rows]


@router.get("/{collection_id}/records/{page_id}/history", response_model=RecordHistory)
async def list_record_history(
    vault_id: UUID, collection_id: UUID, page_id: UUID, db: Db, user_id: Owner,
    before: Annotated[int | None, Query(ge=0)] = None, limit: Annotated[int, Query(ge=1, le=20)] = 20,
) -> RecordHistory:
    access = await require_vault(db, vault_id, user_id, stable_read=True)
    await require_collection(db, vault_id, collection_id, stable_read=access.role == "owner")
    count = (await db.execute(select(func.jsonb_array_length(DatabankRecord.historical_values))
        .join(Page, Page.id == DatabankRecord.page_id).where(
            DatabankRecord.page_id == page_id, DatabankRecord.collection_id == collection_id,
            Page.is_deleted.is_(False)
        ).with_for_update(read=True, of=Page))).scalar_one_or_none()
    if count is None:
        raise HTTPException(404, "Record not found.")
    end = count if before is None else min(count, before)
    start = max(0, end - limit)
    values = (await db.execute(text("""
        SELECT historical_values -> position
        FROM databank_record
        CROSS JOIN generate_series(CAST(:start AS integer), CAST(:end AS integer)) AS offsets(position)
        WHERE page_id = :page_id AND collection_id = :collection_id
        ORDER BY position DESC
    """), {"start": start, "end": end - 1, "page_id": page_id, "collection_id": collection_id})).scalars()
    history = [HistoricalValue.model_validate(value) for value in values]
    entries = [
        (PropertyDefinition(id=value.property_id, name=value.property_name, kind="relation",
                            target_collection_id=value.target_collection_id, target_kind=value.target_kind,
                            multiple=value.multiple), identity)
        for value in history if value.kind == "relation"
        for identity in relation_identities(value.value)
    ]
    eligible = await eligible_relation_values(db, vault_id, entries)
    for value in history:
        if value.kind != "relation" or value.value is None:
            continue
        identities = relation_identities(value.value)
        visible = [identity for identity in identities
                   if (value.target_kind, value.target_collection_id, identity) in eligible]
        if len(visible) != len(identities):
            value.value = visible if value.multiple else None
            if not visible:
                value.target_collection_id = None
                value.target_kind = None
            value.unavailable = True
    return RecordHistory(values=history, before=start or None)


async def filing_capture(
    db: AsyncSession, vault_id: UUID, user_id: UUID, capture_id: UUID, *,
    write: bool = False, allow_unfiled: bool = False,
) -> CaptureItem:
    source_vault = CaptureItem.vault_id == vault_id
    if allow_unfiled:
        source_vault = or_(source_vault, CaptureItem.vault_id.is_(None))
    query = select(CaptureItem).where(
        CaptureItem.id == capture_id, source_vault,
        CaptureItem.user_id == user_id, CaptureItem.is_deleted.is_(False),
    )
    if write:
        query = query.with_for_update()
    source = (await db.execute(query)).scalar_one_or_none()
    if source is None:
        raise HTTPException(404, "Capture not found in this Cloud Vault.")
    if source.archived_at is not None:
        raise HTTPException(409, "Restore this Capture from Archive before filing.")
    if source.is_triaged:
        raise HTTPException(409, "This Capture already has a filed destination.")
    return source


@router.get("/capture-preview/{capture_id}", response_model=FilingPreview)
async def preview_collection_filing(
    vault_id: UUID, capture_id: UUID, db: Db, user_id: Owner
) -> FilingPreview:
    access = await require_vault(db, vault_id, user_id)
    if not access.allows("create"):
        raise HTTPException(403, "Your Vault role does not allow filing.")
    capture = await filing_capture(db, vault_id, user_id, capture_id, allow_unfiled=access.role == "editor")
    return FilingPreview(capture_id=capture.id, capture_revision=capture.hlc_timestamp,
                         title=capture.title, body=capture.body)


@router.put("/{collection_id}/records/{page_id}/from-capture", response_model=MutationReceipt)
async def file_capture_as_record(
    vault_id: UUID, collection_id: UUID, page_id: UUID, payload: FileCapture, db: Db, user_id: Owner
) -> MutationReceipt:
    access = await require_vault(db, vault_id, user_id, capability="create")
    if access.role == "editor" and payload.disposition != "keep":
        raise HTTPException(422, "Keep the private Capture when filing into a shared Vault.")
    operation = CollectionOperation(db, user_id, vault_id, f"record-capture:{collection_id}",
                                    page_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    collection = await require_collection(db, vault_id, collection_id, write=access.role == "owner")
    expect_revision(collection.schema_revision, payload.expected_schema_revision)
    capture = await filing_capture(
        db, vault_id, user_id, payload.capture_id, write=True, allow_unfiled=access.role == "editor",
    )
    if capture.hlc_timestamp != payload.expected_capture_revision:
        raise HTTPException(409, "The Capture changed. Reopen it and review the filing again.")
    values = await validate_property_values(db, collection, payload.values)
    try:
        page = await stage_page(
            db, vault_id=vault_id, title=payload.title, page_id=page_id,
            body=capture.body if payload.body is None else payload.body,
        )
        db.add(DatabankRecord(page_id=page.id, collection_id=collection.id,
                              vault_id=vault_id, property_values=values))
        await db.flush()
    except IntegrityError as error:
        await db.rollback()
        raise HTTPException(409, "This record identifier is already in use.") from error
    db.add(DatabankCaptureSource(
        record_id=page.id, capture_id=capture.id, capture_revision=capture.hlc_timestamp,
        disposition=payload.disposition,
    ))
    if payload.disposition == "archive":
        capture.is_triaged = True
        capture.triaged_to_type = "page"
        capture.triaged_to_id = page.id
        stamp_sync_record(capture, utc_now())
    return await operation.save(page.id, 1)


@router.get("/{collection_id}/records/{page_id}/capture-source", response_model=CaptureReference)
async def read_capture_reference(
    vault_id: UUID, collection_id: UUID, page_id: UUID, db: Db, user_id: Owner
) -> CaptureReference:
    access = await require_vault(db, vault_id, user_id, stable_read=True)
    await require_collection(db, vault_id, collection_id, stable_read=access.role == "owner")
    query = (
        select(DatabankCaptureSource, CaptureItem.title)
        .join(DatabankRecord, DatabankRecord.page_id == DatabankCaptureSource.record_id)
        .join(Page, Page.id == DatabankRecord.page_id)
        .outerjoin(CaptureItem, (CaptureItem.id == DatabankCaptureSource.capture_id)
            & or_(CaptureItem.vault_id == vault_id, CaptureItem.vault_id.is_(None)) & CaptureItem.is_deleted.is_(False)
            & (CaptureItem.user_id == user_id))
        .where(DatabankRecord.collection_id == collection_id, Page.id == page_id, Page.is_deleted.is_(False))
    )
    result = (await db.execute(query)).one_or_none()
    if result is None:
        raise HTTPException(404, "This record has no available Capture reference.")
    source, title = result
    return CaptureReference(capture_id=source.capture_id, capture_revision=source.capture_revision,
                            disposition=source.disposition, available=title is not None, title=title)


@router.put("/{collection_id}/records/{page_id}", response_model=MutationReceipt)
async def create_collection_record(
    vault_id: UUID, collection_id: UUID, page_id: UUID, payload: CreateRecord, db: Db, user_id: Owner
) -> MutationReceipt:
    access = await require_vault(db, vault_id, user_id, capability="create")
    operation = CollectionOperation(db, user_id, vault_id, f"record-create:{collection_id}",
                                    page_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    collection = await require_collection(db, vault_id, collection_id, write=access.role == "owner")
    expect_revision(collection.schema_revision, payload.expected_schema_revision)
    values = await validate_property_values(db, collection, payload.values)
    try:
        page = await stage_page(db, vault_id=vault_id, title=payload.title, page_id=page_id)
    except IntegrityError as error:
        await db.rollback()
        raise HTTPException(409, "This record identifier is already in use.") from error
    db.add(DatabankRecord(page_id=page.id, collection_id=collection.id, vault_id=vault_id,
                          property_values=values, ai_lineage_known=True))
    return await operation.save(page.id, 1)


@router.patch("/{collection_id}/records/{page_id}", response_model=MutationReceipt)
async def update_collection_record(
    vault_id: UUID, collection_id: UUID, page_id: UUID, payload: UpdateRecord, db: Db, user_id: Owner
) -> MutationReceipt:
    access = await require_vault(db, vault_id, user_id, capability="edit")
    operation = CollectionOperation(db, user_id, vault_id, f"record-update:{collection_id}",
                                    page_id, payload, payload.operation_id)
    if receipt := await operation.replay():
        return receipt
    collection = await require_collection(db, vault_id, collection_id, write=access.role == "owner")
    expect_revision(collection.schema_revision, payload.expected_schema_revision)
    row = (await db.execute(select(DatabankRecord).where(
        DatabankRecord.page_id == page_id, DatabankRecord.collection_id == collection.id
    ).with_for_update())).scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "Record not found.")
    expect_revision(row.revision, payload.expected_revision)
    values = await validate_property_values(db, collection, payload.values, source_page_id=page_id)
    row.property_values = {**row.property_values, **values}
    row.revision += 1
    return await operation.save(page_id, row.revision)
