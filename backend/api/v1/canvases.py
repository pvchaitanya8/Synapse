from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Canvas, CanvasEdge, CanvasNode, Folder, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.canvases import (
    CanvasEdgeResponse,
    CanvasNodeResponse,
    CanvasResponse,
    CanvasWithContentResponse,
    CreateCanvasRequest,
    UpdateCanvasRequest,
)
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    tags=["canvases"],
    dependencies=[Depends(set_rls_context)],
)


def _to_canvas_response(canvas: Canvas) -> CanvasResponse:
    return CanvasResponse(
        id=str(canvas.id),
        vault_id=str(canvas.vault_id),
        folder_id=str(canvas.folder_id) if canvas.folder_id else None,
        title=canvas.title,
        icon_emoji=canvas.icon_emoji,
        exclude_from_ai=canvas.exclude_from_ai,
        viewport_state=canvas.viewport_state,
        hlc_timestamp=canvas.hlc_timestamp,
        is_deleted=canvas.is_deleted,
        created_at=canvas.created_at.isoformat(),
        updated_at=canvas.updated_at.isoformat(),
    )


def _to_canvas_node_response(node: CanvasNode) -> CanvasNodeResponse:
    return CanvasNodeResponse(
        id=str(node.id),
        canvas_id=str(node.canvas_id),
        node_type=node.node_type,
        content=node.content,
        content_hash=node.content_hash,
        position_x=node.position_x,
        position_y=node.position_y,
        width=node.width,
        height=node.height,
        color=node.color,
        properties=node.properties,
        hlc_timestamp=node.hlc_timestamp,
        is_deleted=node.is_deleted,
        created_at=node.created_at.isoformat(),
        updated_at=node.updated_at.isoformat(),
    )


def _to_canvas_edge_response(edge: CanvasEdge) -> CanvasEdgeResponse:
    return CanvasEdgeResponse(
        id=str(edge.id),
        canvas_id=str(edge.canvas_id),
        source_node_id=str(edge.source_node_id),
        target_node_id=str(edge.target_node_id),
        label=edge.label,
        edge_style=edge.edge_style,
        color=edge.color,
        hlc_timestamp=edge.hlc_timestamp,
        is_deleted=edge.is_deleted,
        created_at=edge.created_at.isoformat(),
        updated_at=edge.updated_at.isoformat(),
    )


async def _ensure_vault_exists(db: AsyncSession, vault_id: UUID) -> Vault:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    return vault


@router.get("/vaults/{vault_id}/canvases", response_model=list[CanvasResponse])
async def list_canvases(vault_id: UUID, db: AsyncSession = Depends(get_db)) -> list[CanvasResponse]:
    await _ensure_vault_exists(db, vault_id)

    stmt = (
        select(Canvas)
        .where(Canvas.vault_id == vault_id, Canvas.is_deleted.is_(False))
        .order_by(Canvas.created_at.asc())
    )
    canvases = (await db.execute(stmt)).scalars().all()
    return [_to_canvas_response(canvas) for canvas in canvases]


@router.post(
    "/vaults/{vault_id}/canvases",
    response_model=CanvasResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_canvas(
    vault_id: UUID,
    payload: CreateCanvasRequest,
    db: AsyncSession = Depends(get_db),
) -> CanvasResponse:
    await _ensure_vault_exists(db, vault_id)

    folder_uuid: UUID | None = None
    if payload.folder_id is not None:
        try:
            folder_uuid = UUID(payload.folder_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="folder_id must be a valid UUID.",
            ) from exc

        folder_stmt = select(Folder).where(
            Folder.id == folder_uuid,
            Folder.vault_id == vault_id,
            Folder.is_deleted.is_(False),
        )
        folder = (await db.execute(folder_stmt)).scalar_one_or_none()
        if folder is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")

    canvas = Canvas(
        vault_id=vault_id,
        folder_id=folder_uuid,
        title=payload.title,
        icon_emoji=payload.icon_emoji,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )

    db.add(canvas)
    await db.commit()
    await db.refresh(canvas)
    return _to_canvas_response(canvas)


@router.get("/canvases/{canvas_id}", response_model=CanvasWithContentResponse)
async def get_canvas(
    canvas_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> CanvasWithContentResponse:
    canvas_stmt = select(Canvas).where(Canvas.id == canvas_id, Canvas.is_deleted.is_(False))
    canvas = (await db.execute(canvas_stmt)).scalar_one_or_none()
    if canvas is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Canvas not found.")

    node_stmt = (
        select(CanvasNode)
        .where(CanvasNode.canvas_id == canvas_id, CanvasNode.is_deleted.is_(False))
        .order_by(CanvasNode.created_at.asc())
    )
    edge_stmt = (
        select(CanvasEdge)
        .where(CanvasEdge.canvas_id == canvas_id, CanvasEdge.is_deleted.is_(False))
        .order_by(CanvasEdge.created_at.asc())
    )
    nodes = (await db.execute(node_stmt)).scalars().all()
    edges = (await db.execute(edge_stmt)).scalars().all()

    return CanvasWithContentResponse(
        canvas=_to_canvas_response(canvas),
        nodes=[_to_canvas_node_response(node) for node in nodes],
        edges=[_to_canvas_edge_response(edge) for edge in edges],
    )


@router.patch("/canvases/{canvas_id}", response_model=CanvasResponse)
async def update_canvas(
    canvas_id: UUID,
    payload: UpdateCanvasRequest,
    db: AsyncSession = Depends(get_db),
) -> CanvasResponse:
    canvas_stmt = select(Canvas).where(Canvas.id == canvas_id, Canvas.is_deleted.is_(False))
    canvas = (await db.execute(canvas_stmt)).scalar_one_or_none()
    if canvas is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Canvas not found.")

    folder_field_provided = "folder_id" in payload.model_fields_set
    has_other_updates = any(
        [
            payload.title is not None,
            payload.icon_emoji is not None,
            payload.viewport_state is not None,
            payload.exclude_from_ai is not None,
        ]
    )
    if not folder_field_provided and not has_other_updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if payload.title is not None:
        canvas.title = payload.title
    if payload.icon_emoji is not None:
        canvas.icon_emoji = payload.icon_emoji
    if payload.viewport_state is not None:
        canvas.viewport_state = payload.viewport_state
    if payload.exclude_from_ai is not None:
        canvas.exclude_from_ai = payload.exclude_from_ai

    if folder_field_provided:
        if payload.folder_id is None:
            canvas.folder_id = None
        else:
            try:
                folder_uuid = UUID(payload.folder_id)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="folder_id must be a valid UUID.",
                ) from exc

            folder_stmt = select(Folder).where(
                Folder.id == folder_uuid,
                Folder.vault_id == canvas.vault_id,
                Folder.is_deleted.is_(False),
            )
            folder = (await db.execute(folder_stmt)).scalar_one_or_none()
            if folder is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Folder not found.",
                )
            canvas.folder_id = folder.id

    canvas.hlc_timestamp = generate_server_hlc()
    canvas.updated_at = utc_now()

    await db.commit()
    await db.refresh(canvas)
    return _to_canvas_response(canvas)


@router.delete("/canvases/{canvas_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_canvas(canvas_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    stmt = select(Canvas).where(Canvas.id == canvas_id, Canvas.is_deleted.is_(False))
    canvas = (await db.execute(stmt)).scalar_one_or_none()
    if canvas is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Canvas not found.")

    canvas.is_deleted = True
    canvas.hlc_timestamp = generate_server_hlc()
    canvas.updated_at = utc_now()

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
