from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import (
    CalendarEvent,
    CaptureItem,
    KnowledgeGraphEdge,
    Page,
    Quest,
    Vault,
    utc_now,
)
from backend.db.session import get_db
from backend.schemas.knowledge_graph import (
    CreateGraphEdgeRequest,
    KnowledgeGraphEdgeResponse,
    UpdateGraphEdgeRequest,
)
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

EntityType = Literal["page", "quest", "calendar_event", "q_card"]
SUPPORTED_ENTITY_TYPES = ("page", "quest", "calendar_event", "q_card")
SUPPORTED_EDGE_TYPES = (
    "related_to",
    "references",
    "blocks",
    "continuation_of",
    "semantic_similarity",
)

router = APIRouter(
    tags=["knowledge-graph"],
    dependencies=[Depends(set_rls_context)],
)


def _to_edge_response(edge: KnowledgeGraphEdge) -> KnowledgeGraphEdgeResponse:
    return KnowledgeGraphEdgeResponse(
        id=str(edge.id),
        vault_id=str(edge.vault_id),
        source_entity_type=edge.source_entity_type,
        source_entity_id=str(edge.source_entity_id),
        target_entity_type=edge.target_entity_type,
        target_entity_id=str(edge.target_entity_id),
        edge_type=edge.edge_type,
        notes=edge.notes,
        hlc_timestamp=edge.hlc_timestamp,
        is_deleted=edge.is_deleted,
        created_at=edge.created_at.isoformat(),
        updated_at=edge.updated_at.isoformat(),
    )


async def _ensure_vault_exists(db: AsyncSession, vault_id: UUID) -> None:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found."
        )


def _parse_entity_id(value: str, field_name: str) -> UUID:
    try:
        return UUID(value)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be a valid UUID.",
        ) from exc


async def _ensure_entity_in_vault(
    db: AsyncSession,
    entity_type: str,
    entity_id: UUID,
    vault_id: UUID,
    label: str,
) -> None:
    if entity_type == "page":
        stmt = select(Page.id).where(
            Page.id == entity_id,
            Page.vault_id == vault_id,
            Page.is_deleted.is_(False),
        )
    elif entity_type == "quest":
        stmt = select(Quest.id).where(
            Quest.id == entity_id,
            Quest.vault_id == vault_id,
            Quest.is_deleted.is_(False),
        )
    elif entity_type == "calendar_event":
        stmt = select(CalendarEvent.id).where(
            CalendarEvent.id == entity_id,
            CalendarEvent.vault_id == vault_id,
            CalendarEvent.is_deleted.is_(False),
        )
    elif entity_type == "q_card":
        stmt = select(CaptureItem.id).where(
            CaptureItem.id == entity_id,
            CaptureItem.vault_id == vault_id,
            CaptureItem.is_deleted.is_(False),
        )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported graph entity type: {entity_type}.",
        )

    existing_id = (await db.execute(stmt)).scalar_one_or_none()
    if existing_id is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"{label} {entity_type} not found in route vault.",
        )


async def _ensure_unique_edge(
    db: AsyncSession,
    vault_id: UUID,
    source_entity_type: str,
    source_entity_id: UUID,
    target_entity_type: str,
    target_entity_id: UUID,
    edge_type: str,
) -> None:
    stmt = select(KnowledgeGraphEdge).where(
        KnowledgeGraphEdge.vault_id == vault_id,
        KnowledgeGraphEdge.source_entity_type == source_entity_type,
        KnowledgeGraphEdge.source_entity_id == source_entity_id,
        KnowledgeGraphEdge.target_entity_type == target_entity_type,
        KnowledgeGraphEdge.target_entity_id == target_entity_id,
        KnowledgeGraphEdge.edge_type == edge_type,
        KnowledgeGraphEdge.is_deleted.is_(False),
    )
    existing_edge = (await db.execute(stmt)).scalar_one_or_none()
    if existing_edge is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A graph edge between these entities already exists.",
        )


async def _get_active_edge(db: AsyncSession, edge_id: UUID) -> KnowledgeGraphEdge:
    stmt = select(KnowledgeGraphEdge).where(
        KnowledgeGraphEdge.id == edge_id,
        KnowledgeGraphEdge.is_deleted.is_(False),
    )
    edge = (await db.execute(stmt)).scalar_one_or_none()
    if edge is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Knowledge graph edge not found.",
        )
    return edge


@router.get(
    "/vaults/{vault_id}/graph-edges", response_model=list[KnowledgeGraphEdgeResponse]
)
async def list_graph_edges(
    vault_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> list[KnowledgeGraphEdgeResponse]:
    await _ensure_vault_exists(db, vault_id)

    stmt = (
        select(KnowledgeGraphEdge)
        .where(
            KnowledgeGraphEdge.vault_id == vault_id,
            KnowledgeGraphEdge.source_entity_type.in_(SUPPORTED_ENTITY_TYPES),
            KnowledgeGraphEdge.target_entity_type.in_(SUPPORTED_ENTITY_TYPES),
            KnowledgeGraphEdge.edge_type.in_(SUPPORTED_EDGE_TYPES),
            KnowledgeGraphEdge.is_deleted.is_(False),
        )
        .order_by(KnowledgeGraphEdge.created_at.desc())
    )
    edges = (await db.execute(stmt)).scalars().all()
    return [_to_edge_response(edge) for edge in edges]


@router.get(
    "/graph-edges/entity/{entity_type}/{entity_id}",
    response_model=list[KnowledgeGraphEdgeResponse],
)
async def list_entity_graph_edges(
    entity_type: EntityType,
    entity_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> list[KnowledgeGraphEdgeResponse]:
    stmt = (
        select(KnowledgeGraphEdge)
        .where(
            KnowledgeGraphEdge.is_deleted.is_(False),
            KnowledgeGraphEdge.source_entity_type.in_(SUPPORTED_ENTITY_TYPES),
            KnowledgeGraphEdge.target_entity_type.in_(SUPPORTED_ENTITY_TYPES),
            KnowledgeGraphEdge.edge_type.in_(SUPPORTED_EDGE_TYPES),
            or_(
                (KnowledgeGraphEdge.source_entity_type == entity_type)
                & (KnowledgeGraphEdge.source_entity_id == entity_id),
                (KnowledgeGraphEdge.target_entity_type == entity_type)
                & (KnowledgeGraphEdge.target_entity_id == entity_id),
            ),
        )
        .order_by(KnowledgeGraphEdge.created_at.desc())
    )
    edges = (await db.execute(stmt)).scalars().all()
    return [_to_edge_response(edge) for edge in edges]


@router.post(
    "/vaults/{vault_id}/graph-edges",
    response_model=KnowledgeGraphEdgeResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_graph_edge(
    vault_id: UUID,
    payload: CreateGraphEdgeRequest,
    db: AsyncSession = Depends(get_db),
) -> KnowledgeGraphEdgeResponse:
    await _ensure_vault_exists(db, vault_id)

    if payload.edge_type not in SUPPORTED_EDGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported graph edge type.",
        )

    source_entity_id = _parse_entity_id(payload.source_entity_id, "source_entity_id")
    target_entity_id = _parse_entity_id(payload.target_entity_id, "target_entity_id")

    if (
        payload.source_entity_type == payload.target_entity_type
        and source_entity_id == target_entity_id
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A graph edge cannot reference the same source and target entity.",
        )

    await _ensure_entity_in_vault(
        db,
        payload.source_entity_type,
        source_entity_id,
        vault_id,
        "Source",
    )
    await _ensure_entity_in_vault(
        db,
        payload.target_entity_type,
        target_entity_id,
        vault_id,
        "Target",
    )
    await _ensure_unique_edge(
        db,
        vault_id,
        payload.source_entity_type,
        source_entity_id,
        payload.target_entity_type,
        target_entity_id,
        payload.edge_type,
    )

    edge = KnowledgeGraphEdge(
        vault_id=vault_id,
        source_entity_type=payload.source_entity_type,
        source_entity_id=source_entity_id,
        target_entity_type=payload.target_entity_type,
        target_entity_id=target_entity_id,
        edge_type=payload.edge_type,
        notes=payload.notes,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(edge)
    await db.commit()
    await db.refresh(edge)
    return _to_edge_response(edge)


@router.patch("/graph-edges/{edge_id}", response_model=KnowledgeGraphEdgeResponse)
async def update_graph_edge(
    edge_id: UUID,
    payload: UpdateGraphEdgeRequest,
    db: AsyncSession = Depends(get_db),
) -> KnowledgeGraphEdgeResponse:
    edge = await _get_active_edge(db, edge_id)
    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if "edge_type" in payload.model_fields_set and payload.edge_type is not None:
        if payload.edge_type not in SUPPORTED_EDGE_TYPES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsupported graph edge type.",
            )
        edge.edge_type = payload.edge_type
    if "notes" in payload.model_fields_set:
        edge.notes = payload.notes

    edge.hlc_timestamp = generate_server_hlc()
    edge.updated_at = utc_now()
    await db.commit()
    await db.refresh(edge)
    return _to_edge_response(edge)


@router.delete("/graph-edges/{edge_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_graph_edge(
    edge_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> Response:
    edge = await _get_active_edge(db, edge_id)
    edge.is_deleted = True
    edge.hlc_timestamp = generate_server_hlc()
    edge.updated_at = utc_now()
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
