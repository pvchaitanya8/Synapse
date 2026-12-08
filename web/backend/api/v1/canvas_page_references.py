"""Current canonical Page references derived from owned Cloud Canvas nodes."""
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import Text, case, cast, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Canvas, CanvasNode, Page
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault

router = APIRouter(prefix="/vaults/{vault_id}", tags=["canvas-page-references"], route_class=PrivateScopedVaultRoute,
                   dependencies=[Depends(set_rls_context)])
MAX_REFERENCES = 200
Db = Annotated[AsyncSession, Depends(get_db)]
Actor = Annotated[UUID, Depends(get_current_user_id)]


class PageReference(BaseModel):
    canvas_id: UUID
    canvas_title: str
    node_id: UUID
    page_id: UUID
    page_title: str


class ReferenceList(BaseModel):
    items: list[PageReference]
    partial: bool


def reference_query(vault: UUID):
    raw = CanvasNode.properties
    # Retained Canvas nodes store JSON in text. Ignore invalid or oversized reference metadata.
    bounded = case((func.octet_length(raw) <= 16_000, raw))
    properties = cast(case((func.pg_input_is_valid(bounded, "jsonb"), bounded)), JSONB)
    target = func.lower(properties["pageId"].astext)
    return select(
        Canvas.id.label("canvas_id"), func.left(Canvas.title, 200).label("canvas_title"),
        CanvasNode.id.label("node_id"), Page.id.label("page_id"), func.left(Page.title, 200).label("page_title"),
    ).select_from(Canvas).join(CanvasNode, Canvas.id == CanvasNode.canvas_id).join(
        Page, (Page.vault_id == Canvas.vault_id) & (cast(Page.id, Text) == target),
    ).where(
        Canvas.vault_id == vault, Canvas.is_deleted.is_(False), CanvasNode.is_deleted.is_(False),
        CanvasNode.node_type == "page_reference", Page.is_deleted.is_(False),
    )


async def owned_cloud(db: AsyncSession, vault: UUID, actor: UUID) -> None:
    if not has_browser_authority(db):
        raise HTTPException(404, "Canvas references are unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    access = await require_web_vault(db, vault, actor, stable_read=True)
    if access.role != "owner":
        raise HTTPException(404, "Canvas references are unavailable.")


async def require_live(db: AsyncSession, model, identity: UUID, vault: UUID) -> None:
    allowed = (await db.execute(select(model.id).where(
        model.id == identity, model.vault_id == vault, model.is_deleted.is_(False),
    ))).scalar_one_or_none()
    if allowed is None:
        raise HTTPException(404, "The source is unavailable.")


async def collect(db: AsyncSession, base) -> ReferenceList:
    rows = (await db.execute(base.order_by(Canvas.id, CanvasNode.id).limit(MAX_REFERENCES + 1))).mappings().all()
    return ReferenceList(items=[PageReference.model_validate(row) for row in rows[:MAX_REFERENCES]],
                         partial=len(rows) > MAX_REFERENCES)


@router.get("/canvases/{canvas_id}/page-references", response_model=ReferenceList)
async def canvas_references(vault_id: UUID, canvas_id: UUID, db: Db, actor: Actor) -> ReferenceList:
    try:
        await owned_cloud(db, vault_id, actor)
        await require_live(db, Canvas, canvas_id, vault_id)
        return await collect(db, reference_query(vault_id).where(Canvas.id == canvas_id))
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Canvas references could not be loaded. Try again.") from None


@router.get("/pages/{page_id}/canvas-backlinks", response_model=ReferenceList)
async def canvas_backlinks(vault_id: UUID, page_id: UUID, db: Db, actor: Actor) -> ReferenceList:
    try:
        await owned_cloud(db, vault_id, actor)
        await require_live(db, Page, page_id, vault_id)
        return await collect(db, reference_query(vault_id).where(Page.id == page_id))
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Canvas backlinks could not be loaded. Try again.") from None


@router.get("/canvases/{canvas_id}/page-references/{node_id}", response_model=PageReference)
async def resolve_reference(vault_id: UUID, canvas_id: UUID, node_id: UUID, db: Db, actor: Actor) -> PageReference:
    try:
        await owned_cloud(db, vault_id, actor)
        row = (await db.execute(reference_query(vault_id).where(
            Canvas.id == canvas_id, CanvasNode.id == node_id,
        ))).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, "The linked Page is unavailable.")
        return PageReference.model_validate(row)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Canvas reference could not be checked. Try again.") from None
