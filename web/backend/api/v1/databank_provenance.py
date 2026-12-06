"""Navigate current owner Cloud destinations and the Capture they were filed from."""
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import and_, or_, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.databank import DatabankCaptureSource, DatabankCollection, DatabankRecord
from backend.db.models import CaptureFiling, CaptureItem, Page, Quest
from backend.db.session import get_db
from backend.schemas.databank_capture import Disposition
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault

Actor = Annotated[UUID, Depends(get_current_user_id)]
Db = Annotated[AsyncSession, Depends(get_db)]
PAGE_SIZE = 20
router = APIRouter(prefix="/vaults/{vault_id}/databank/provenance", tags=["databank-provenance"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
direct_router = APIRouter(prefix="/vaults/{vault_id}/filing-provenance", tags=["capture-filing-provenance"],
                          route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
TargetKind = Literal["page", "quest"]


class RecordLink(BaseModel):
    page_id: UUID
    page_title: str
    collection_id: UUID
    collection_name: str


class CaptureLink(BaseModel):
    id: UUID
    title: str
    disposition: Disposition
    archived: bool


class RecordContext(RecordLink):
    source: CaptureLink | None


class FiledRecords(BaseModel):
    records: list[RecordLink]
    after: UUID | None


class DirectDestination(BaseModel):
    id: UUID
    title: str
    kind: TargetKind


class DirectDestinations(BaseModel):
    destinations: list[DirectDestination]
    after: UUID | None


async def authorize(db: Db, vault_id: UUID, actor: UUID) -> None:
    if not has_browser_authority(db):
        raise HTTPException(404, "Filing provenance is unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    access = await require_web_vault(db, vault_id, actor, stable_read=True)
    if access.role != "owner":
        raise HTTPException(404, "Filing provenance is unavailable.")


def live_records(vault_id: UUID):
    return (
        select(Page.id.label("page_id"), Page.title.label("page_title"),
               DatabankCollection.id.label("collection_id"), DatabankCollection.name.label("collection_name"))
        .select_from(DatabankRecord)
        .join(Page, and_(Page.id == DatabankRecord.page_id, Page.vault_id == vault_id))
        .join(DatabankCollection, and_(DatabankCollection.id == DatabankRecord.collection_id,
                                      DatabankCollection.vault_id == vault_id))
        .where(DatabankRecord.vault_id == vault_id, Page.is_deleted.is_(False),
               DatabankCollection.is_deleted.is_(False))
    )


def retained_source(vault_id: UUID, actor: UUID):
    return and_(CaptureItem.id == DatabankCaptureSource.capture_id, CaptureItem.vault_id == vault_id,
                CaptureItem.user_id == actor, CaptureItem.is_deleted.is_(False))


@router.get("/pages/{page_id}", response_model=RecordContext)
async def page_context(vault_id: UUID, page_id: UUID, actor: Actor, db: Db) -> RecordContext:
    try:
        await authorize(db, vault_id, actor)
        query = (live_records(vault_id).add_columns(CaptureItem.id, CaptureItem.title,
                                                   DatabankCaptureSource.disposition, CaptureItem.archived_at)
                 .outerjoin(DatabankCaptureSource, DatabankCaptureSource.record_id == DatabankRecord.page_id)
                 .outerjoin(CaptureItem, retained_source(vault_id, actor))
                 .where(Page.id == page_id))
        row = (await db.execute(query)).one_or_none()
        if row is None:
            raise HTTPException(404, "This Page has no available Collection context.")
        identity, title, collection, name, source_id, source_title, disposition, archived_at = row
        source = CaptureLink(id=source_id, title=source_title, disposition=disposition,
                             archived=archived_at is not None) if source_id else None
        return RecordContext(page_id=identity, page_title=title, collection_id=collection, collection_name=name, source=source)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The current Collection context could not be checked.") from None


@router.get("/captures/{capture_id}", response_model=FiledRecords)
async def capture_destinations(vault_id: UUID, capture_id: UUID, actor: Actor, db: Db,
                               after: UUID | None = None, page_id: UUID | None = None) -> FiledRecords:
    if after is not None and page_id is not None:
        raise HTTPException(422, "Choose a destination or a page of destinations.")
    try:
        await authorize(db, vault_id, actor)
        query = (live_records(vault_id)
                 .join(DatabankCaptureSource, DatabankCaptureSource.record_id == DatabankRecord.page_id)
                 .join(CaptureItem, retained_source(vault_id, actor))
                 .where(DatabankCaptureSource.capture_id == capture_id))
        if page_id is not None:
            query = query.where(Page.id == page_id)
        if after is not None:
            query = query.where(Page.id > after)
        rows = (await db.execute(query.order_by(Page.id).limit(PAGE_SIZE + 1))).mappings().all()
        records = [RecordLink.model_validate(row) for row in rows[:PAGE_SIZE]]
        return FiledRecords(records=records, after=records[-1].page_id if len(rows) > PAGE_SIZE else None)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The current filed records could not be checked.") from None


def filing_scope(query, vault_id: UUID, actor: UUID):
    return (query.select_from(CaptureFiling)
            .join(CaptureItem, and_(CaptureItem.id == CaptureFiling.capture_id, CaptureItem.vault_id == vault_id,
                                   CaptureItem.user_id == actor, CaptureItem.is_deleted.is_(False)))
            .where(CaptureFiling.vault_id == vault_id, CaptureFiling.user_id == actor))


def current_filing(vault_id: UUID, actor: UUID, kind: TargetKind):
    target, key = (Page, CaptureFiling.page_id) if kind == "page" else (Quest, CaptureFiling.quest_id)
    query = filing_scope(select(CaptureItem.id, CaptureItem.title, CaptureItem.archived_at), vault_id, actor)
    query = query.join(target, and_(target.id == key, target.vault_id == vault_id, target.is_deleted.is_(False)))
    return query, target.id


@direct_router.get("/targets/{kind}/{target_id}", response_model=CaptureLink | None)
async def direct_source(vault_id: UUID, kind: TargetKind, target_id: UUID, actor: Actor, db: Db) -> CaptureLink | None:
    try:
        await authorize(db, vault_id, actor)
        query, key = current_filing(vault_id, actor, kind)
        row = (await db.execute(query.where(key == target_id))).one_or_none()
        if row is None:
            return None
        capture_id, title, archived_at = row
        return CaptureLink(id=capture_id, title=title, disposition="keep", archived=archived_at is not None)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The current source could not be checked.") from None


@direct_router.get("/captures/{capture_id}", response_model=DirectDestinations)
async def direct_destinations(vault_id: UUID, capture_id: UUID, actor: Actor, db: Db,
                              after: UUID | None = None) -> DirectDestinations:
    try:
        await authorize(db, vault_id, actor)
        query = filing_scope(select(CaptureFiling.id, Page.id, Page.title, Quest.id, Quest.title), vault_id, actor)
        query = (query.outerjoin(Page, and_(Page.id == CaptureFiling.page_id, Page.vault_id == vault_id, Page.is_deleted.is_(False)))
                 .outerjoin(Quest, and_(Quest.id == CaptureFiling.quest_id, Quest.vault_id == vault_id, Quest.is_deleted.is_(False)))
                 .where(CaptureFiling.capture_id == capture_id, or_(Page.id.is_not(None), Quest.id.is_not(None))))
        if after is not None:
            query = query.where(CaptureFiling.id > after)
        rows = (await db.execute(query.order_by(CaptureFiling.id).limit(PAGE_SIZE + 1))).all()
        destinations = [
            DirectDestination(id=page_id, title=page_title, kind="page") if page_id
            else DirectDestination(id=quest_id, title=quest_title, kind="quest")
            for _, page_id, page_title, quest_id, quest_title in rows[:PAGE_SIZE]
        ]
        return DirectDestinations(destinations=destinations, after=rows[PAGE_SIZE - 1][0] if len(rows) > PAGE_SIZE else None)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The current filed destination could not be checked.") from None
