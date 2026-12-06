import hashlib
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import Block, utc_now
from backend.db.session import get_db
from backend.schemas.pages import BlockResponse, CreateBlockRequest, UpdateBlockRequest
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import ScopedVaultRoute, opt_in_web_vault
from backend.sync_utils import generate_server_hlc
from backend.page_write_locks import lock_block, lock_page

router = APIRouter(
    tags=["blocks"],
    route_class=ScopedVaultRoute,
    dependencies=[Depends(set_rls_context)],
)


def _to_block_response(block: Block) -> BlockResponse:
    return BlockResponse(
        id=str(block.id),
        page_id=str(block.page_id),
        block_type=block.block_type,
        content=block.content,
        content_hash=block.content_hash,
        ordering_index=block.ordering_index,
        properties=block.properties,
        hlc_timestamp=block.hlc_timestamp,
        is_deleted=block.is_deleted,
        created_at=block.created_at.isoformat(),
        updated_at=block.updated_at.isoformat(),
    )


@router.post(
    "/pages/{page_id}/blocks",
    response_model=BlockResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_block(
    page_id: UUID,
    payload: CreateBlockRequest,
    vault_id: UUID | None = None,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> BlockResponse:
    await opt_in_web_vault(db, vault_id, user_id, "edit")
    await lock_page(db, page_id, vault_id=vault_id)

    now = utc_now()
    block = Block(
        page_id=page_id,
        block_type=payload.block_type,
        content=payload.content,
        content_hash=hashlib.sha256(payload.content.encode()).hexdigest(),
        ordering_index=payload.ordering_index,
        properties=payload.properties,
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )

    db.add(block)
    await db.commit()
    return _to_block_response(block)


@router.patch("/blocks/{block_id}", response_model=BlockResponse)
async def update_block(
    block_id: UUID,
    payload: UpdateBlockRequest,
    vault_id: UUID | None = None,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> BlockResponse:
    await opt_in_web_vault(db, vault_id, user_id, "edit")
    block = await lock_block(db, block_id, vault_id=vault_id)

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if "content" in payload.model_fields_set:
        if payload.content is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="content cannot be null.",
            )
        block.content = payload.content
        block.content_hash = hashlib.sha256(payload.content.encode()).hexdigest()

    if "block_type" in payload.model_fields_set:
        if payload.block_type is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="block_type cannot be null.",
            )
        block.block_type = payload.block_type

    if "ordering_index" in payload.model_fields_set:
        if payload.ordering_index is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="ordering_index cannot be null.",
            )
        block.ordering_index = payload.ordering_index

    if "properties" in payload.model_fields_set:
        block.properties = payload.properties

    block.hlc_timestamp = generate_server_hlc()
    block.updated_at = utc_now()

    await db.commit()
    return _to_block_response(block)


@router.delete("/blocks/{block_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_block(block_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    block = await lock_block(db, block_id, deleting=True)

    block.is_deleted = True
    block.hlc_timestamp = generate_server_hlc()
    block.updated_at = utc_now()

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
