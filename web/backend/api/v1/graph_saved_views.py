"""Private Graph presentation settings under current owner Cloud Vault authority."""
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from sqlalchemy import func
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from backend.api.v1.connected_graph import Actor, Db, NodeKind, RelationKind, authorize
from backend.db.models import GraphSavedView, utc_now
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context

router = APIRouter(prefix="/vaults/{vault_id}/connected-graph/views", tags=["graph-saved-views"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
VIEW_LIMIT = 24


class ViewSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["graph", "list"]
    kinds: Annotated[list[NodeKind], Field(max_length=5)]
    relations: Annotated[list[RelationKind], Field(max_length=5)]

    @field_validator("kinds", "relations")
    @classmethod
    def normalize_filter(cls, values: list[str]) -> list[str]:
        return sorted(set(values))


class SaveView(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    settings: ViewSettings

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        if any(ord(character) < 32 or ord(character) == 127 for character in value):
            raise ValueError("Use a single-line view name.")
        return value


class ViewReceipt(SaveView):
    id: UUID
    archived: bool


def receipt(view: GraphSavedView) -> ViewReceipt:
    return ViewReceipt(id=view.id, name=view.name, settings=ViewSettings.model_validate_json(view.settings),
                       archived=view.archived_at is not None)


def active_views(vault_id: UUID, actor: UUID):
    return select(GraphSavedView).where(GraphSavedView.vault_id == vault_id, GraphSavedView.user_id == actor,
                                        GraphSavedView.archived_at.is_(None))


@router.get("", response_model=list[ViewReceipt])
async def list_views(vault_id: UUID, actor: Actor, db: Db) -> list[ViewReceipt]:
    try:
        await authorize(db, vault_id, actor)
        rows = (await db.execute(active_views(vault_id, actor).order_by(func.lower(GraphSavedView.name),
                                                                       GraphSavedView.id).limit(VIEW_LIMIT))).scalars()
        return [receipt(row) for row in rows]
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Saved Graph views could not be checked. Try again.") from None


@router.get("/{view_id}", response_model=ViewReceipt)
async def check_view(vault_id: UUID, view_id: UUID, actor: Actor, db: Db) -> ViewReceipt:
    try:
        await authorize(db, vault_id, actor)
        row = await db.get(GraphSavedView, (actor, vault_id, view_id))
        if row is None:
            raise HTTPException(404, "No receipt exists for this Graph view.")
        return receipt(row)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Graph view could not be checked. Try again.") from None


@router.put("/{view_id}", response_model=ViewReceipt)
async def save_view(vault_id: UUID, view_id: UUID, payload: SaveView, actor: Actor, db: Db) -> ViewReceipt:
    try:
        await authorize(db, vault_id, actor, write=True)
        prior = await db.get(GraphSavedView, (actor, vault_id, view_id))
        if prior is not None:
            original = receipt(prior)
            if original.name != payload.name or original.settings != payload.settings:
                raise HTTPException(409, "This Graph view identity already has different settings.")
            return original
        views = active_views(vault_id, actor)
        duplicate = views.where(func.lower(GraphSavedView.name) == func.lower(payload.name)).limit(1)
        if (await db.execute(duplicate)).scalar_one_or_none() is not None:
            raise HTTPException(409, "Choose a different name for this Graph view.")
        count = await db.scalar(select(func.count()).select_from(views.subquery()))
        if count is None or count >= VIEW_LIMIT:
            raise HTTPException(409, "Remove a saved Graph view before saving another.")
        row = GraphSavedView(id=view_id, user_id=actor, vault_id=vault_id, name=payload.name,
                             settings=payload.settings.model_dump_json())
        result = receipt(row)
        db.add(row)
        await db.commit()
        return result
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Graph view save could not be verified. Check its original identity.") from None


@router.put("/{view_id}/archive", response_model=ViewReceipt)
async def archive_view(vault_id: UUID, view_id: UUID, actor: Actor, db: Db) -> ViewReceipt:
    try:
        await authorize(db, vault_id, actor, write=True)
        row = await db.get(GraphSavedView, (actor, vault_id, view_id))
        if row is None:
            raise HTTPException(404, "No receipt exists for this Graph view.")
        if row.archived_at is None:
            row.archived_at = utc_now()
        result = receipt(row)
        await db.commit()
        return result
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Graph view removal could not be verified. Refresh saved views.") from None
