from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import EntityTag, Tag, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.tags import (
    CreateEntityTagRequest,
    CreateTagRequest,
    EntityTagResponse,
    TagResponse,
    UpdateTagRequest,
)
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc, stamp_sync_record

EntityType = Literal["page", "canvas", "quest", "calendar_event"]

router = APIRouter(
    tags=["tags"],
    dependencies=[Depends(set_rls_context)],
)


def require_native_tag_lifecycle(db: AsyncSession) -> None:
    if has_browser_authority(db):
        raise HTTPException(422, "Manage Vault tags through the reviewed Vault tags workflow.")


def _to_tag_response(tag: Tag) -> TagResponse:
    return TagResponse(
        id=str(tag.id),
        vault_id=str(tag.vault_id),
        name=tag.name,
        color=tag.color,
        icon_emoji=tag.icon_emoji,
        hlc_timestamp=tag.hlc_timestamp,
        is_deleted=tag.is_deleted,
        created_at=tag.created_at.isoformat(),
        updated_at=tag.updated_at.isoformat(),
    )


def _to_entity_tag_response(entity_tag: EntityTag) -> EntityTagResponse:
    return EntityTagResponse(
        id=str(entity_tag.id),
        tag_id=str(entity_tag.tag_id),
        entity_type=entity_tag.entity_type,
        entity_id=str(entity_tag.entity_id),
        hlc_timestamp=entity_tag.hlc_timestamp,
        is_deleted=entity_tag.is_deleted,
        created_at=entity_tag.created_at.isoformat(),
        updated_at=entity_tag.updated_at.isoformat(),
    )


async def _ensure_vault_exists(db: AsyncSession, vault_id: UUID) -> None:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")


async def _get_active_tag(db: AsyncSession, tag_id: UUID, *, write: bool = False) -> Tag:
    stmt = select(Tag).where(Tag.id == tag_id, Tag.is_deleted.is_(False))
    if write:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    tag = (await db.execute(stmt)).scalar_one_or_none()
    if tag is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tag not found.")
    return tag


@router.get("/vaults/{vault_id}/tags", response_model=list[TagResponse])
async def list_tags(vault_id: UUID, db: AsyncSession = Depends(get_db)) -> list[TagResponse]:
    stmt = (
        select(Tag)
        .where(Tag.vault_id == vault_id, Tag.is_deleted.is_(False))
        .order_by(Tag.name.asc())
    )
    tags = (await db.execute(stmt)).scalars().all()
    return [_to_tag_response(tag) for tag in tags]


@router.post(
    "/vaults/{vault_id}/tags",
    response_model=TagResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_tag(
    vault_id: UUID,
    payload: CreateTagRequest,
    db: AsyncSession = Depends(get_db),
) -> TagResponse:
    require_native_tag_lifecycle(db)
    await _ensure_vault_exists(db, vault_id)

    duplicate_stmt = select(Tag).where(
        Tag.vault_id == vault_id,
        Tag.name == payload.name,
        Tag.is_deleted.is_(False),
    )
    duplicate = (await db.execute(duplicate_stmt)).scalar_one_or_none()
    if duplicate is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A tag with this name already exists in the vault.",
        )

    tag = Tag(
        vault_id=vault_id,
        name=payload.name,
        color=payload.color,
        icon_emoji=payload.icon_emoji,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(tag)
    await db.commit()
    await db.refresh(tag)
    return _to_tag_response(tag)


@router.patch("/tags/{tag_id}", response_model=TagResponse)
async def update_tag(
    tag_id: UUID,
    payload: UpdateTagRequest,
    db: AsyncSession = Depends(get_db),
) -> TagResponse:
    require_native_tag_lifecycle(db)
    tag = await _get_active_tag(db, tag_id, write=True)

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if "name" in payload.model_fields_set:
        tag.name = payload.name
    if "color" in payload.model_fields_set:
        tag.color = payload.color
    if "icon_emoji" in payload.model_fields_set:
        tag.icon_emoji = payload.icon_emoji

    stamp_sync_record(tag, utc_now())

    await db.commit()
    await db.refresh(tag)
    return _to_tag_response(tag)


@router.delete("/tags/{tag_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_tag(tag_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    require_native_tag_lifecycle(db)
    tag = await _get_active_tag(db, tag_id, write=True)
    tag.is_deleted = True
    stamp_sync_record(tag, utc_now())
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/tags/{tag_id}/entities", response_model=list[EntityTagResponse])
async def list_tag_entities(
    tag_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> list[EntityTagResponse]:
    await _get_active_tag(db, tag_id)
    stmt = (
        select(EntityTag)
        .where(EntityTag.tag_id == tag_id, EntityTag.is_deleted.is_(False))
        .order_by(EntityTag.created_at.asc())
    )
    entity_tags = (await db.execute(stmt)).scalars().all()
    return [_to_entity_tag_response(entity_tag) for entity_tag in entity_tags]


@router.post(
    "/tags/{tag_id}/entities",
    response_model=EntityTagResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_entity_tag(
    tag_id: UUID,
    payload: CreateEntityTagRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> EntityTagResponse:
    await _get_active_tag(db, tag_id)

    try:
        entity_id = UUID(payload.entity_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="entity_id must be a valid UUID.",
        ) from exc

    existing_stmt = select(EntityTag).where(
        EntityTag.tag_id == tag_id,
        EntityTag.entity_type == payload.entity_type,
        EntityTag.entity_id == entity_id,
        EntityTag.is_deleted.is_(False),
    )
    existing = (await db.execute(existing_stmt)).scalar_one_or_none()
    if existing is not None:
        response.status_code = status.HTTP_200_OK
        return _to_entity_tag_response(existing)

    entity_tag = EntityTag(
        tag_id=tag_id,
        entity_type=payload.entity_type,
        entity_id=entity_id,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(entity_tag)
    await db.commit()
    await db.refresh(entity_tag)
    return _to_entity_tag_response(entity_tag)


@router.delete("/entity-tags/{entity_tag_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_entity_tag(entity_tag_id: UUID, db: AsyncSession = Depends(get_db),
                            actor: UUID = Depends(get_current_user_id)) -> Response:
    stmt = select(EntityTag).where(EntityTag.id == entity_tag_id, EntityTag.is_deleted.is_(False))
    entity_tag = (await db.execute(stmt)).scalar_one_or_none()
    if entity_tag is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Entity tag not found.")

    if entity_tag.entity_type == "q_card":
        from backend.capture_tags import validate_capture_tag_sync
        await validate_capture_tag_sync(db, actor, entity_tag, {}, removing=True)
    entity_tag.is_deleted = True
    entity_tag.hlc_timestamp = generate_server_hlc()
    entity_tag.updated_at = utc_now()
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/entities/{entity_type}/{entity_id}/tags", response_model=list[TagResponse])
async def list_entity_tags(
    entity_type: EntityType,
    entity_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> list[TagResponse]:
    stmt = (
        select(Tag)
        .join(EntityTag, EntityTag.tag_id == Tag.id)
        .where(
            EntityTag.entity_type == entity_type,
            EntityTag.entity_id == entity_id,
            EntityTag.is_deleted.is_(False),
            Tag.is_deleted.is_(False),
        )
        .order_by(Tag.name.asc())
    )
    tags = (await db.execute(stmt)).scalars().all()
    return [_to_tag_response(tag) for tag in tags]
