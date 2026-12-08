from datetime import datetime
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Page, Quest, TimeBlock, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.calendar import (
    CreateTimeBlockRequest,
    TimeBlockResponse,
    UpdateTimeBlockRequest,
)
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    tags=["time_blocks"],
    dependencies=[Depends(set_rls_context)],
)


def _parse_datetime(value: str, field_name: str) -> datetime:
    normalized = value.replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be a valid ISO 8601 datetime.",
        ) from exc


def _validate_time_window(start_time: str, end_time: str) -> None:
    start_dt = _parse_datetime(start_time, "start_time")
    end_dt = _parse_datetime(end_time, "end_time")
    if end_dt <= start_dt:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="end_time must be after start_time.",
        )


def _parse_uuid_field(value: str, field_name: str) -> UUID:
    try:
        return UUID(value)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be a valid UUID.",
        ) from exc


def _assert_quest_or_page_exclusive(quest_id: UUID | None, page_id: UUID | None) -> None:
    if quest_id is not None and page_id is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="quest_id and page_id are mutually exclusive.",
        )


def _to_time_block_response(block: TimeBlock) -> TimeBlockResponse:
    return TimeBlockResponse(
        id=str(block.id),
        vault_id=str(block.vault_id),
        title=block.title,
        start_time=block.start_time,
        end_time=block.end_time,
        color=block.color,
        quest_id=str(block.quest_id) if block.quest_id else None,
        page_id=str(block.page_id) if block.page_id else None,
        is_completed=block.is_completed,
        notes=block.notes,
        hlc_timestamp=block.hlc_timestamp,
        is_deleted=block.is_deleted,
        created_at=block.created_at.isoformat(),
        updated_at=block.updated_at.isoformat(),
    )


async def _ensure_vault_exists(db: AsyncSession, vault_id: UUID) -> Vault:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    return vault


async def _ensure_time_block_exists(db: AsyncSession, block_id: UUID) -> TimeBlock:
    stmt = select(TimeBlock).where(TimeBlock.id == block_id, TimeBlock.is_deleted.is_(False))
    block = (await db.execute(stmt)).scalar_one_or_none()
    if block is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Time block not found.")
    return block


async def _ensure_quest_in_vault(db: AsyncSession, vault_id: UUID, quest_id: UUID) -> Quest:
    stmt = select(Quest).where(
        Quest.id == quest_id,
        Quest.vault_id == vault_id,
        Quest.is_deleted.is_(False),
    )
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")
    return quest


async def _ensure_page_in_vault(db: AsyncSession, vault_id: UUID, page_id: UUID) -> Page:
    stmt = select(Page).where(
        Page.id == page_id,
        Page.vault_id == vault_id,
        Page.is_deleted.is_(False),
    )
    page = (await db.execute(stmt)).scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found.")
    return page


@router.get("/vaults/{vault_id}/time-blocks", response_model=list[TimeBlockResponse])
async def list_time_blocks(
    vault_id: UUID,
    start: str | None = Query(default=None),
    end: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> list[TimeBlockResponse]:
    await _ensure_vault_exists(db, vault_id)
    if start is not None:
        _parse_datetime(start, "start")
    if end is not None:
        _parse_datetime(end, "end")

    stmt = select(TimeBlock).where(
        TimeBlock.vault_id == vault_id,
        TimeBlock.is_deleted.is_(False),
    )
    if start is not None:
        stmt = stmt.where(TimeBlock.start_time >= start)
    if end is not None:
        stmt = stmt.where(TimeBlock.start_time <= end)

    stmt = stmt.order_by(TimeBlock.start_time.asc(), TimeBlock.created_at.asc())
    blocks = (await db.execute(stmt)).scalars().all()
    return [_to_time_block_response(block) for block in blocks]


@router.post(
    "/vaults/{vault_id}/time-blocks",
    response_model=TimeBlockResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_time_block(
    vault_id: UUID,
    payload: CreateTimeBlockRequest,
    db: AsyncSession = Depends(get_db),
) -> TimeBlockResponse:
    block = await stage_time_block(vault_id, payload, db)
    await db.commit()
    await db.refresh(block)
    return _to_time_block_response(block)


async def stage_time_block(vault_id: UUID, payload: CreateTimeBlockRequest, db: AsyncSession,
                           *, block_id: UUID | None = None) -> TimeBlock:
    """Stage a validated block in the caller's transaction."""
    await _ensure_vault_exists(db, vault_id)
    _validate_time_window(payload.start_time, payload.end_time)

    quest_uuid = _parse_uuid_field(payload.quest_id, "quest_id") if payload.quest_id is not None else None
    page_uuid = _parse_uuid_field(payload.page_id, "page_id") if payload.page_id is not None else None
    _assert_quest_or_page_exclusive(quest_uuid, page_uuid)

    if quest_uuid is not None:
        await _ensure_quest_in_vault(db, vault_id, quest_uuid)
    if page_uuid is not None:
        await _ensure_page_in_vault(db, vault_id, page_uuid)

    now = utc_now()
    block = TimeBlock(
        id=block_id or uuid4(),
        vault_id=vault_id,
        title=payload.title,
        start_time=payload.start_time,
        end_time=payload.end_time,
        color=payload.color,
        quest_id=quest_uuid,
        page_id=page_uuid,
        notes=payload.notes,
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )

    db.add(block)
    return block


@router.patch("/time-blocks/{block_id}", response_model=TimeBlockResponse)
async def update_time_block(
    block_id: UUID,
    payload: UpdateTimeBlockRequest,
    db: AsyncSession = Depends(get_db),
) -> TimeBlockResponse:
    block = await _ensure_time_block_exists(db, block_id)
    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    next_start_time = block.start_time
    next_end_time = block.end_time
    next_quest_id = block.quest_id
    next_page_id = block.page_id

    if "title" in payload.model_fields_set:
        if payload.title is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="title cannot be null.")
        block.title = payload.title

    if "start_time" in payload.model_fields_set:
        if payload.start_time is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="start_time cannot be null.")
        next_start_time = payload.start_time
        block.start_time = payload.start_time

    if "end_time" in payload.model_fields_set:
        if payload.end_time is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="end_time cannot be null.")
        next_end_time = payload.end_time
        block.end_time = payload.end_time

    if "color" in payload.model_fields_set:
        block.color = payload.color

    if "quest_id" in payload.model_fields_set:
        next_quest_id = _parse_uuid_field(payload.quest_id, "quest_id") if payload.quest_id is not None else None
        block.quest_id = next_quest_id

    if "page_id" in payload.model_fields_set:
        next_page_id = _parse_uuid_field(payload.page_id, "page_id") if payload.page_id is not None else None
        block.page_id = next_page_id

    if "is_completed" in payload.model_fields_set:
        if payload.is_completed is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="is_completed cannot be null.")
        block.is_completed = payload.is_completed

    if "notes" in payload.model_fields_set:
        block.notes = payload.notes

    _validate_time_window(next_start_time, next_end_time)
    _assert_quest_or_page_exclusive(next_quest_id, next_page_id)

    if "quest_id" in payload.model_fields_set and next_quest_id is not None:
        await _ensure_quest_in_vault(db, block.vault_id, next_quest_id)
    if "page_id" in payload.model_fields_set and next_page_id is not None:
        await _ensure_page_in_vault(db, block.vault_id, next_page_id)

    block.hlc_timestamp = generate_server_hlc()
    block.updated_at = utc_now()

    await db.commit()
    await db.refresh(block)
    return _to_time_block_response(block)


@router.delete("/time-blocks/{block_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_time_block(
    block_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> Response:
    block = await _ensure_time_block_exists(db, block_id)
    block.is_deleted = True
    block.hlc_timestamp = generate_server_hlc()
    block.updated_at = utc_now()
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
