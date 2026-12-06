"""Compare retained Graph memberships using present Cloud Vault authority."""
from datetime import datetime, timezone
from typing import Annotated, Literal, TypeVar
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from backend.api.v1.connected_graph import (
    LINK_LIMIT, NODE_LIMIT, Actor, Db, GraphLink, GraphNode, NodeIdentity, RelationKind, authorize, current_graph,
)
from backend.db.models import GraphCheckpoint
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context

router = APIRouter(prefix="/vaults/{vault_id}/connected-graph/history", tags=["graph-history"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])


class CheckpointRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID


class CheckpointSummary(BaseModel):
    id: UUID
    captured_at: datetime


class LinkIdentity(BaseModel):
    origin: Literal["authored", "canvas_reference"]
    id: UUID
    kind: RelationKind
    source: NodeIdentity
    target: NodeIdentity

    def key(self) -> tuple[str, UUID, str, str, UUID, str, UUID]:
        return (self.origin, self.id, self.kind, self.source.kind, self.source.id, self.target.kind, self.target.id)

    @classmethod
    def from_link(cls, link: GraphLink) -> "LinkIdentity":
        return cls(origin=link.origin, id=link.id, kind=link.kind, source=link.source, target=link.target)


class RetainedIdentities(BaseModel):
    model_config = ConfigDict(extra="forbid")
    nodes: Annotated[list[NodeIdentity], Field(max_length=NODE_LIMIT)]
    links: Annotated[list[LinkIdentity], Field(max_length=LINK_LIMIT)]


Presence = Literal["both", "earlier", "later"]
Identity = TypeVar("Identity", bound=tuple)


class HistoricalNode(GraphNode):
    presence: Presence


class HistoricalLink(GraphLink):
    presence: Presence


class HistoricalComparison(BaseModel):
    earlier: CheckpointSummary
    later: CheckpointSummary
    nodes: list[HistoricalNode]
    links: list[HistoricalLink]
    partial: bool


def summary(checkpoint: GraphCheckpoint) -> CheckpointSummary:
    return CheckpointSummary(id=checkpoint.id, captured_at=checkpoint.created_at.replace(tzinfo=timezone.utc))


def presence(identity: Identity, earlier: set[Identity], later: set[Identity]) -> Presence | None:
    if identity in earlier:
        return "both" if identity in later else "earlier"
    return "later" if identity in later else None


@router.get("/checkpoints", response_model=list[CheckpointSummary])
async def list_checkpoints(vault_id: UUID, actor: Actor, db: Db) -> list[CheckpointSummary]:
    try:
        await authorize(db, vault_id, actor)
        rows = (await db.execute(select(GraphCheckpoint).where(
            GraphCheckpoint.user_id == actor, GraphCheckpoint.vault_id == vault_id,
        ).order_by(GraphCheckpoint.created_at.desc(), GraphCheckpoint.id.desc()).limit(24))).scalars()
        return [summary(row) for row in rows]
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Graph history could not be checked. Try again.") from None


@router.post("/checkpoints", response_model=CheckpointSummary)
async def record_checkpoint(vault_id: UUID, payload: CheckpointRequest, actor: Actor, db: Db) -> CheckpointSummary:
    try:
        await authorize(db, vault_id, actor, write=True)
        prior = await db.get(GraphCheckpoint, (actor, vault_id, payload.id))
        if prior is not None:
            return summary(prior)
        graph = await current_graph(vault_id, actor, db)
        retained = RetainedIdentities(nodes=[NodeIdentity(kind=node.kind, id=node.id) for node in graph.nodes],
                                     links=[LinkIdentity.from_link(link) for link in graph.links])
        row = GraphCheckpoint(id=payload.id, user_id=actor, vault_id=vault_id, identities=retained.model_dump_json())
        response = summary(row)
        db.add(row)
        await db.commit()
        return response
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Graph checkpoint could not be verified. Check its original identity.") from None


@router.get("/checkpoints/{checkpoint_id}", response_model=CheckpointSummary)
async def check_checkpoint(vault_id: UUID, checkpoint_id: UUID, actor: Actor, db: Db) -> CheckpointSummary:
    try:
        await authorize(db, vault_id, actor)
        value = await db.get(GraphCheckpoint, (actor, vault_id, checkpoint_id))
        if value is None:
            raise HTTPException(404, "No receipt exists for this Graph checkpoint.")
        return summary(value)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Graph checkpoint could not be verified.") from None


@router.get("/compare", response_model=HistoricalComparison)
async def compare_history(vault_id: UUID, earlier: UUID, later: UUID, actor: Actor, db: Db) -> HistoricalComparison:
    if earlier == later:
        raise HTTPException(422, "Choose two different Graph checkpoints.")
    try:
        await authorize(db, vault_id, actor)
        before = await db.get(GraphCheckpoint, (actor, vault_id, earlier))
        after = await db.get(GraphCheckpoint, (actor, vault_id, later))
        if before is None or after is None or (before.created_at, before.id) >= (after.created_at, after.id):
            raise HTTPException(404, "The requested Graph checkpoints are unavailable.")
        try:
            old = RetainedIdentities.model_validate_json(before.identities)
            new = RetainedIdentities.model_validate_json(after.identities)
        except ValueError:
            raise HTTPException(409, "A retained Graph checkpoint cannot be compared.") from None
        current = await current_graph(vault_id, actor, db)
        old_nodes = {(node.kind, node.id) for node in old.nodes}
        new_nodes = {(node.kind, node.id) for node in new.nodes}
        old_links = {link.key() for link in old.links}
        new_links = {link.key() for link in new.links}
        nodes = [HistoricalNode(**node.model_dump(), presence=found)
                 for node in current.nodes if (found := presence((node.kind, node.id), old_nodes, new_nodes))]
        links = [HistoricalLink(**link.model_dump(), presence=found)
                 for link in current.links if (found := presence(LinkIdentity.from_link(link).key(), old_links, new_links))]
        return HistoricalComparison(earlier=summary(before), later=summary(after), nodes=nodes, links=links,
                                    partial=current.partial)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Graph history could not be compared. Try again.") from None
