from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Canvas, Folder, Page, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.folders import CreateFolderRequest, FolderResponse, UpdateFolderRequest
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    tags=["folders"],
    dependencies=[Depends(set_rls_context)],
)


def _to_folder_response(folder: Folder) -> FolderResponse:
    return FolderResponse(
        id=str(folder.id),
        vault_id=str(folder.vault_id),
        parent_folder_id=str(folder.parent_folder_id) if folder.parent_folder_id else None,
        name=folder.name,
        created_at=folder.created_at.isoformat(),
        updated_at=folder.updated_at.isoformat(),
    )


async def _would_create_cycle(db: AsyncSession, folder: Folder, parent_folder_id: UUID) -> bool:
    current_id: UUID | None = parent_folder_id
    visited: set[UUID] = set()

    while current_id is not None:
        if current_id == folder.id:
            return True
        if current_id in visited:
            return True
        visited.add(current_id)

        stmt = select(Folder).where(Folder.id == current_id, Folder.is_deleted.is_(False))
        current = (await db.execute(stmt)).scalar_one_or_none()
        if current is None:
            return False
        current_id = current.parent_folder_id

    return False


@router.get("/vaults/{vault_id}/folders", response_model=list[FolderResponse])
async def list_folders(vault_id: UUID, db: AsyncSession = Depends(get_db)) -> list[FolderResponse]:
    stmt = (
        select(Folder)
        .where(Folder.vault_id == vault_id, Folder.is_deleted.is_(False))
        .order_by(Folder.name.asc())
    )
    folders = (await db.execute(stmt)).scalars().all()
    return [_to_folder_response(folder) for folder in folders]


@router.post(
    "/vaults/{vault_id}/folders",
    response_model=FolderResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_folder(
    vault_id: UUID,
    payload: CreateFolderRequest,
    db: AsyncSession = Depends(get_db),
) -> FolderResponse:
    vault_stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(vault_stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")

    parent_folder_uuid: UUID | None = None
    if payload.parent_folder_id is not None:
        try:
            parent_folder_uuid = UUID(payload.parent_folder_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="parent_folder_id must be a valid UUID.",
            ) from exc

        parent_stmt = select(Folder).where(
            Folder.id == parent_folder_uuid,
            Folder.vault_id == vault_id,
            Folder.is_deleted.is_(False),
        )
        parent = (await db.execute(parent_stmt)).scalar_one_or_none()
        if parent is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Parent folder not found.",
            )

    folder = Folder(
        vault_id=vault_id,
        parent_folder_id=parent_folder_uuid,
        name=payload.name,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(folder)
    await db.commit()
    await db.refresh(folder)
    return _to_folder_response(folder)


@router.patch("/folders/{folder_id}", response_model=FolderResponse)
async def update_folder(
    folder_id: UUID,
    payload: UpdateFolderRequest,
    db: AsyncSession = Depends(get_db),
) -> FolderResponse:
    stmt = select(Folder).where(Folder.id == folder_id, Folder.is_deleted.is_(False))
    folder = (await db.execute(stmt)).scalar_one_or_none()
    if folder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")

    parent_field_provided = "parent_folder_id" in payload.model_fields_set
    if payload.name is None and not parent_field_provided:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if payload.name is not None:
        folder.name = payload.name

    if parent_field_provided:
        if payload.parent_folder_id is None:
            folder.parent_folder_id = None
        else:
            try:
                parent_folder_uuid = UUID(payload.parent_folder_id)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="parent_folder_id must be a valid UUID.",
                ) from exc

            parent_stmt = select(Folder).where(
                Folder.id == parent_folder_uuid,
                Folder.is_deleted.is_(False),
            )
            parent = (await db.execute(parent_stmt)).scalar_one_or_none()
            if parent is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Parent folder not found.",
                )
            if parent.vault_id != folder.vault_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Cannot move folder to a different vault.",
                )
            if await _would_create_cycle(db, folder, parent.id):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Cannot move folder into itself or one of its descendants.",
                )
            folder.parent_folder_id = parent.id

    folder.hlc_timestamp = generate_server_hlc()
    folder.updated_at = utc_now()

    await db.commit()
    await db.refresh(folder)
    return _to_folder_response(folder)


@router.delete("/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_folder(folder_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    stmt = select(Folder).where(Folder.id == folder_id, Folder.is_deleted.is_(False))
    folder = (await db.execute(stmt)).scalar_one_or_none()
    if folder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")

    deleted_parent_id = folder.parent_folder_id
    deleted_at = utc_now()

    child_folders = (
        await db.execute(
            select(Folder).where(
                Folder.parent_folder_id == folder.id,
                Folder.is_deleted.is_(False),
            )
        )
    ).scalars().all()
    for child_folder in child_folders:
        child_folder.parent_folder_id = deleted_parent_id
        child_folder.hlc_timestamp = generate_server_hlc()
        child_folder.updated_at = deleted_at

    pages = (
        await db.execute(
            select(Page).where(
                Page.folder_id == folder.id,
                Page.is_deleted.is_(False),
            )
        )
    ).scalars().all()
    for page in pages:
        page.folder_id = deleted_parent_id
        page.hlc_timestamp = generate_server_hlc()
        page.updated_at = deleted_at

    canvases = (
        await db.execute(
            select(Canvas).where(
                Canvas.folder_id == folder.id,
                Canvas.is_deleted.is_(False),
            )
        )
    ).scalars().all()
    for canvas in canvases:
        canvas.folder_id = deleted_parent_id
        canvas.hlc_timestamp = generate_server_hlc()
        canvas.updated_at = deleted_at

    folder.is_deleted = True
    folder.hlc_timestamp = generate_server_hlc()
    folder.updated_at = deleted_at

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/folders/{folder_id}/restore", response_model=FolderResponse)
async def restore_folder(folder_id: UUID, db: AsyncSession = Depends(get_db)) -> FolderResponse:
    stmt = select(Folder).where(Folder.id == folder_id)
    folder = (await db.execute(stmt)).scalar_one_or_none()
    if folder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")

    if folder.parent_folder_id is not None:
        parent_stmt = select(Folder).where(
            Folder.id == folder.parent_folder_id,
            Folder.vault_id == folder.vault_id,
            Folder.is_deleted.is_(False),
        )
        parent = (await db.execute(parent_stmt)).scalar_one_or_none()
        if parent is None:
            folder.parent_folder_id = None

    folder.is_deleted = False
    folder.hlc_timestamp = generate_server_hlc()
    folder.updated_at = utc_now()

    await db.commit()
    await db.refresh(folder)
    return _to_folder_response(folder)
