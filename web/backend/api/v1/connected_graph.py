"""Current owned Cloud graph projection with derived Canvas references."""
from collections import defaultdict, deque
from datetime import datetime
from typing import Annotated, Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import DateTime, String, Uuid, and_, func, literal, or_, text, tuple_, union_all
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.api.v1.canvas_page_references import reference_query
from backend.db.databank import DatabankCollection, DatabankRecord
from backend.db.models import CalendarEvent, Canvas, CaptureItem, KnowledgeGraphEdge, Page, Quest, Vault
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault

router = APIRouter(prefix="/vaults/{vault_id}/connected-graph", tags=["connected-graph"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
Actor = Annotated[UUID, Depends(get_current_user_id)]
Db = Annotated[AsyncSession, Depends(get_db)]
NodeKind = Literal["page", "canvas", "quest", "calendar_event", "q_card"]
AuthoredKind = Literal["page", "quest", "calendar_event", "q_card"]
RelationKind = Literal["related_to", "references", "blocks", "continuation_of", "semantic_similarity"]
NODE_LIMIT = 256
LINK_LIMIT = 300
RELATIONS = ("related_to", "references", "blocks", "continuation_of", "semantic_similarity")


class GraphNode(BaseModel):
    kind: NodeKind
    id: UUID
    title: str
    revision: str
    starts_at: str | None = None


class NodeIdentity(BaseModel):
    kind: NodeKind
    id: UUID


class GraphLink(BaseModel):
    id: UUID
    kind: RelationKind
    origin: Literal["authored", "canvas_reference"]
    source: NodeIdentity
    target: NodeIdentity
    created_at: datetime | None = None
    revision: str | None = None


class GraphTarget(NodeIdentity):
    title: str


class GraphTargets(BaseModel):
    items: list[GraphTarget]
    partial: bool


class GraphProjection(BaseModel):
    nodes: list[GraphNode]
    links: list[GraphLink]
    partial: bool


class GraphPath(BaseModel):
    nodes: list[GraphNode]
    links: list[GraphLink]


async def authorize(db: Db, vault: UUID, actor: UUID, *, write: bool = False) -> None:
    if not has_browser_authority(db):
        raise HTTPException(404, "Connected graph is unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    target = await db.scalar(select(Vault.id).where(Vault.id == vault, Vault.user_id == actor,
                                                   Vault.vault_type == "cloud", Vault.is_deleted.is_(False)))
    if target is None:
        raise HTTPException(404, "Connected graph is unavailable.")
    access = await require_web_vault(db, vault, actor, "manage" if write else "read", stable_read=True)
    if access.role != "owner":
        raise HTTPException(404, "Connected graph is unavailable.")


def node_projection(vault: UUID, actor: UUID):
    def entity(model, kind: NodeKind):
        starts_at = model.start_time if kind == "calendar_event" else literal(None, type_=String)
        return select(literal(kind).label("kind"), model.id, func.left(func.coalesce(model.title, "Untitled"), 240).label("title"),
                      model.hlc_timestamp.label("revision"), starts_at.label("starts_at")).where(
            model.vault_id == vault, model.is_deleted.is_(False),
        )

    visible_pages = entity(Page, "page").outerjoin(
        DatabankRecord, and_(DatabankRecord.page_id == Page.id, DatabankRecord.vault_id == vault),
    ).outerjoin(DatabankCollection, and_(DatabankCollection.id == DatabankRecord.collection_id,
                                       DatabankCollection.vault_id == vault)).where(
        or_(DatabankRecord.page_id.is_(None), DatabankCollection.is_deleted.is_(False)),
    )
    return union_all(visible_pages, entity(Canvas, "canvas"), entity(Quest, "quest"),
                     entity(CalendarEvent, "calendar_event"),
                     entity(CaptureItem, "q_card").where(CaptureItem.user_id == actor)).cte("current_graph_nodes")


def authored_projection(nodes, vault: UUID):
    source, target = nodes.alias("graph_source"), nodes.alias("graph_target")
    return select(KnowledgeGraphEdge.id, KnowledgeGraphEdge.edge_type.label("kind"), KnowledgeGraphEdge.created_at,
        KnowledgeGraphEdge.hlc_timestamp.label("revision"),
        literal("authored").label("origin"), source.c.kind.label("source_kind"), source.c.id.label("source_id"),
        target.c.kind.label("target_kind"), target.c.id.label("target_id")).select_from(KnowledgeGraphEdge).join(
        source, and_(source.c.id == KnowledgeGraphEdge.source_entity_id, source.c.kind == KnowledgeGraphEdge.source_entity_type),
    ).join(target, and_(target.c.id == KnowledgeGraphEdge.target_entity_id,
                        target.c.kind == KnowledgeGraphEdge.target_entity_type)).where(
        KnowledgeGraphEdge.vault_id == vault, KnowledgeGraphEdge.is_deleted.is_(False),
        KnowledgeGraphEdge.edge_type.in_(RELATIONS), source.c.kind != "canvas", target.c.kind != "canvas",
    )


def derived_projection(nodes, vault: UUID):
    deduplicated = reference_query(vault).with_only_columns(
        Canvas.id.label("source_id"), Page.id.label("target_id"),
    ).distinct(Canvas.id, Page.id).subquery()
    resolved = nodes.alias("reference_pages")
    return select(deduplicated.c.source_id, deduplicated.c.target_id).join(
        resolved, and_(resolved.c.kind == "page", deduplicated.c.target_id == resolved.c.id),
    )


@router.get("", response_model=GraphProjection)
async def read_graph(vault_id: UUID, actor: Actor, db: Db,
                     anchor_kind: NodeKind | None = Query(default=None),
                     anchor_id: UUID | None = Query(default=None)) -> GraphProjection:
    if (anchor_kind is None) != (anchor_id is None):
        raise HTTPException(422, "Choose both the source kind and identity.")
    try:
        await authorize(db, vault_id, actor)
        return await current_graph(vault_id, actor, db, anchor_kind, anchor_id)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Graph relationships could not be checked. Try again.") from None


async def current_graph(vault_id: UUID, actor: Actor, db: Db, anchor_kind: NodeKind | None = None,
                        anchor_id: UUID | None = None) -> GraphProjection:
    """Resolve the bounded current nodes and links in one database snapshot."""
    graph_nodes = node_projection(vault_id, actor)
    manual = authored_projection(graph_nodes, vault_id)
    derived = derived_projection(graph_nodes, vault_id)
    if anchor_kind is not None:
        anchor = or_(and_(KnowledgeGraphEdge.source_entity_type == anchor_kind, KnowledgeGraphEdge.source_entity_id == anchor_id),
                     and_(KnowledgeGraphEdge.target_entity_type == anchor_kind, KnowledgeGraphEdge.target_entity_id == anchor_id))
        manual = manual.where(anchor)
        if anchor_kind == "page":
            derived = derived.where(derived.selected_columns.target_id == anchor_id)
        elif anchor_kind == "canvas":
            derived = derived.where(derived.selected_columns.source_id == anchor_id)
    # Take the current node and relationship reads from one PostgreSQL
    # statement so concurrent endpoint or Canvas edits cannot mix revisions.
    canvas = derived.with_only_columns(
        literal(None, type_=Uuid).label("id"),
        literal("references").label("kind"),
        literal(None, type_=DateTime(timezone=True)).label("created_at"),
        literal(None, type_=String).label("revision"),
        literal("canvas_reference").label("origin"),
        literal("canvas").label("source_kind"), derived.selected_columns.source_id,
        literal("page").label("target_kind"), derived.selected_columns.target_id,
    )
    if anchor_kind not in (None, "page", "canvas"):
        canvas = canvas.where(False)
    candidates = union_all(manual, canvas).cte("graph_links")
    link_order = (candidates.c.origin, candidates.c.id, candidates.c.source_id, candidates.c.target_id)
    limited_links = select(candidates).order_by(*link_order).limit(LINK_LIMIT + 1).subquery()
    shown_links = select(candidates).order_by(*link_order).limit(LINK_LIMIT).cte("shown_graph_links")
    endpoints = union_all(
        select(shown_links.c.source_kind, shown_links.c.source_id),
        select(shown_links.c.target_kind, shown_links.c.target_id),
    )
    is_endpoint = tuple_(graph_nodes.c.kind, graph_nodes.c.id).in_(endpoints)
    query = select(graph_nodes)
    if anchor_id:
        is_anchor = and_(graph_nodes.c.kind == anchor_kind, graph_nodes.c.id == anchor_id)
        query = query.where(or_(is_anchor, is_endpoint)).order_by(is_anchor.desc())
    else:
        query = query.order_by(is_endpoint.desc())
    bounded_nodes = query.order_by(graph_nodes.c.kind, graph_nodes.c.id).limit(NODE_LIMIT + 1).subquery()
    projected = (await db.execute(select(
        select(func.jsonb_agg(func.to_jsonb(bounded_nodes.table_valued()))).scalar_subquery().label("nodes"),
        select(func.jsonb_agg(func.to_jsonb(limited_links.table_valued()))).scalar_subquery().label("links"),
    ))).mappings().one()
    rows = projected["nodes"] or []
    link_rows = projected["links"] or []
    nodes = [GraphNode.model_validate(row) for row in rows[:NODE_LIMIT]]
    links = []
    for row in link_rows[:LINK_LIMIT]:
        # A derived ID identifies the reference, never a writable Graph edge.
        reference_id = row["id"] or uuid5(
            NAMESPACE_URL, f"synapse:canvas:{row['source_id']}:page:{row['target_id']}",
        )
        links.append(GraphLink(id=reference_id, kind=row["kind"], origin=row["origin"], created_at=row["created_at"], revision=row["revision"],
            source=NodeIdentity(kind=row["source_kind"], id=row["source_id"]),
            target=NodeIdentity(kind=row["target_kind"], id=row["target_id"])))
    identities = {(node.kind, node.id) for node in nodes}
    if anchor_id and (anchor_kind, anchor_id) not in identities:
        raise HTTPException(404, "The graph source is unavailable.")
    visible = [link for link in links if (link.source.kind, link.source.id) in identities
               and (link.target.kind, link.target.id) in identities]
    return GraphProjection(nodes=nodes, links=visible, partial=len(link_rows) > LINK_LIMIT or len(rows) > NODE_LIMIT or len(visible) < len(links))


def visible_path(graph: GraphProjection, source: NodeIdentity, target: NodeIdentity,
                 kinds: set[NodeKind], relations: set[RelationKind]) -> GraphPath:
    nodes = {(node.kind, node.id): node for node in graph.nodes if node.kind in kinds}
    start, end = (source.kind, source.id), (target.kind, target.id)
    if start == end or start not in nodes or end not in nodes:
        return GraphPath(nodes=[], links=[])

    neighbors = defaultdict(list)
    for link in graph.links:
        first, last = (link.source.kind, link.source.id), (link.target.kind, link.target.id)
        if link.kind in relations and first in nodes and last in nodes:
            neighbors[first].append((last, link))
            neighbors[last].append((first, link))

    pending = deque([start])
    previous: dict[tuple[NodeKind, UUID], tuple[tuple[NodeKind, UUID], GraphLink] | None] = {start: None}
    while pending and end not in previous:
        current = pending.popleft()
        for neighbor, link in neighbors[current]:
            if neighbor not in previous:
                previous[neighbor] = current, link
                pending.append(neighbor)
    if end not in previous:
        return GraphPath(nodes=[], links=[])

    path_nodes, path_links = [nodes[end]], []
    step = previous[end]
    while step is not None:
        parent, link = step
        path_nodes.append(nodes[parent])
        path_links.append(link)
        step = previous[parent]
    return GraphPath(nodes=list(reversed(path_nodes)), links=list(reversed(path_links)))


@router.get("/path", response_model=GraphPath)
async def read_path(vault_id: UUID, actor: Actor, db: Db, source_kind: NodeKind, source_id: UUID,
                    target_kind: NodeKind, target_id: UUID,
                    kinds: Annotated[list[NodeKind], Query(min_length=1, max_length=5)],
                    relations: Annotated[list[RelationKind], Query(min_length=1, max_length=5)]) -> GraphPath:
    try:
        await authorize(db, vault_id, actor)
        graph = await current_graph(vault_id, actor, db)
        return visible_path(graph, NodeIdentity(kind=source_kind, id=source_id),
                            NodeIdentity(kind=target_kind, id=target_id), set(kinds), set(relations))
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Current relationships could not be checked. Try again.") from None


@router.get("/targets", response_model=GraphTargets)
async def read_targets(vault_id: UUID, actor: Actor, db: Db,
                       source_kind: AuthoredKind, source_id: UUID, target_kind: AuthoredKind,
                       query: str = Query(default="", max_length=120)) -> GraphTargets:
    try:
        await authorize(db, vault_id, actor)
        nodes = node_projection(vault_id, actor)
        source = nodes.alias("selected_graph_source")
        source_live = select(source.c.id).where(source.c.kind == source_kind, source.c.id == source_id).exists()
        candidates = select(nodes.c.kind, nodes.c.id, nodes.c.title).where(
            source_live, nodes.c.kind == target_kind,
            or_(nodes.c.kind != source_kind, nodes.c.id != source_id),
        )
        if query.strip():
            candidates = candidates.where(nodes.c.title.icontains(query.strip(), autoescape=True))
        rows = (await db.execute(candidates.order_by(nodes.c.title, nodes.c.id).limit(51))).mappings().all()
        return GraphTargets(items=[GraphTarget.model_validate(row) for row in rows[:50]], partial=len(rows) > 50)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Connection targets could not be checked. Try again.") from None


@router.get("/nodes/{kind}/{node_id}", response_model=GraphNode)
async def resolve_node(vault_id: UUID, kind: NodeKind, node_id: UUID, actor: Actor, db: Db) -> GraphNode:
    try:
        await authorize(db, vault_id, actor)
        nodes = node_projection(vault_id, actor)
        row = (await db.execute(select(nodes).where(nodes.c.kind == kind, nodes.c.id == node_id))).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, "The graph item is unavailable.")
        return GraphNode.model_validate(row)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The graph item could not be checked.") from None
