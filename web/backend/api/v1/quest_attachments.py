from uuid import UUID
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CalendarEvent, Canvas, CaptureItem, Page, Quest, QuestAttachment, Vault, utc_now
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc
from backend.quest_link_projection import project_quest_links
from backend.security.private_scoped_route import PrivateScopedVaultRoute

router = APIRouter(
    tags=["quest-attachments"],
    dependencies=[Depends(set_rls_context)],
    route_class=PrivateScopedVaultRoute,
)

LINK_MIME_TYPE = "application/x-synapse-link"
LINK_UPLOAD_STATUS = "linked"
LINK_STORAGE_PREFIX = "synapse-link://"
VALID_LINK_ENTITY_TYPES = {"page", "q_card", "calendar_event", "canvas"}


class CreateAttachmentRequest(BaseModel):
    filename: str
    mime_type: str
    size_bytes: int = Field(default=0, ge=0)


class CreateQuestLinkRequest(BaseModel):
    target_type: str
    target_id: str


class AttachmentResponse(BaseModel):
    id: str
    quest_id: str
    user_id: str
    filename: str
    mime_type: str
    size_bytes: int
    storage_key: str
    upload_status: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str
    is_link: bool = False
    linked_entity_type: str | None = None
    linked_entity_id: str | None = None
    linked_entity_title: str | None = None
    link_available: bool | None = None


class CreateAttachmentResponse(BaseModel):
    id: str
    upload_url: str
    storage_key: str
    upload_status: str
    attachment: AttachmentResponse


class UpdateAttachmentStatusRequest(BaseModel):
    upload_status: str


async def _verify_quest_ownership(quest_id: UUID, user_id: UUID, db: AsyncSession, *, lock: bool = False) -> Quest:
    stmt = select(Quest).join(Vault, Vault.id == Quest.vault_id).where(
        Quest.id == quest_id,
        Quest.is_deleted.is_(False),
        Vault.user_id == user_id,
        Vault.is_deleted.is_(False),
        Vault.vault_type == 'cloud',
    )
    if lock:
        stmt = stmt.with_for_update(of=Quest)
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Quest not found.",
        )
    return quest


def _safe_attachment_filename(filename: str) -> str:
    safe_name = filename.replace("\\", "/").rsplit("/", maxsplit=1)[-1].strip()
    return safe_name or "attachment"


def _parse_link_storage_key(storage_key: str) -> tuple[str, str] | None:
    if not storage_key.startswith(LINK_STORAGE_PREFIX):
        return None

    raw_path = storage_key.removeprefix(LINK_STORAGE_PREFIX)
    target_type, separator, target_id = raw_path.partition("/")
    if not separator or target_type not in VALID_LINK_ENTITY_TYPES or not target_id:
        return None
    return target_type, target_id


async def _resolve_link_target(target_type: str, target_id: UUID, quest: Quest,
    db: AsyncSession, *, expected_revision: str | None = None) -> str:
    model = {"page": Page, "canvas": Canvas, "calendar_event": CalendarEvent, "q_card": CaptureItem}.get(target_type)
    if model is None:
        raise HTTPException(404, "Linked entity not found in this quest vault.")
    # Parent-before-target locking keeps the authorized target active through the link commit.
    item = (await db.execute(select(model).where(model.id == target_id,
        model.vault_id == quest.vault_id, model.is_deleted.is_(False),
    ).with_for_update(of=model))).scalar_one_or_none()
    if item is None:
        raise HTTPException(404, "Linked entity not found in this quest vault.")
    if expected_revision is not None and item.hlc_timestamp != expected_revision:
        raise HTTPException(409, "The linked item changed. Review its current version before creating the link.")
    if isinstance(item, CaptureItem):
        return item.title or item.body[:80] or "Untitled Q Card"
    return item.title


def _to_attachment_response(att: QuestAttachment, projection: dict | None = None) -> AttachmentResponse:
    parsed_link = _parse_link_storage_key(att.storage_key) if att.mime_type == LINK_MIME_TYPE else None
    linked_entity_type = parsed_link[0] if parsed_link else None
    linked_entity_id = parsed_link[1] if parsed_link else None
    filename = projection["filename"] if projection is not None else att.filename

    return AttachmentResponse(
        id=str(att.id),
        quest_id=str(att.quest_id),
        user_id=str(att.user_id),
        filename=filename,
        mime_type=att.mime_type,
        size_bytes=att.size_bytes,
        storage_key=att.storage_key,
        upload_status=att.upload_status,
        hlc_timestamp=att.hlc_timestamp,
        is_deleted=att.is_deleted,
        created_at=att.created_at.isoformat(),
        updated_at=att.updated_at.isoformat(),
        is_link=parsed_link is not None,
        linked_entity_type=linked_entity_type,
        linked_entity_id=linked_entity_id,
        linked_entity_title=filename if parsed_link else None,
        link_available=projection["link_available"] if projection is not None else True if parsed_link else None,
    )


@router.get(
    "/quests/{quest_id}/attachments",
    response_model=list[AttachmentResponse],
)
async def list_attachments(
    quest_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> list[AttachmentResponse]:
    await _verify_quest_ownership(quest_id, user_id, db)

    stmt = (
        select(QuestAttachment)
        .where(
            QuestAttachment.quest_id == quest_id,
            QuestAttachment.user_id == user_id,
            QuestAttachment.is_deleted.is_(False),
        )
        .order_by(QuestAttachment.created_at.desc())
    )
    items = (await db.execute(stmt)).scalars().all()
    projection = await project_quest_links(db, items)
    return [_to_attachment_response(a, projection.get(a.id)) for a in items]


@router.post(
    "/quests/{quest_id}/attachments",
    response_model=CreateAttachmentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_attachment(
    quest_id: UUID,
    payload: CreateAttachmentRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> CreateAttachmentResponse:
    await _verify_quest_ownership(quest_id, user_id, db)

    import uuid as _uuid

    if payload.mime_type == LINK_MIME_TYPE:
        raise HTTPException(422, 'Use the linked-item workflow for Quest links.')

    filename = _safe_attachment_filename(payload.filename)
    storage_key = f"attachments/{quest_id}/{_uuid.uuid4().hex}/{filename}"

    attachment = QuestAttachment(
        quest_id=quest_id,
        user_id=user_id,
        filename=filename,
        mime_type=payload.mime_type,
        size_bytes=payload.size_bytes,
        storage_key=storage_key,
        upload_status="pending_upload",
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(attachment)
    await db.commit()
    await db.refresh(attachment)

    upload_url = f"/api/v1/attachments/{attachment.id}/upload-url?content_type={quote(payload.mime_type, safe='')}"
    return CreateAttachmentResponse(
        id=str(attachment.id),
        upload_url=upload_url,
        storage_key=attachment.storage_key,
        upload_status=attachment.upload_status,
        attachment=_to_attachment_response(attachment),
    )


@router.get(
    "/quests/{quest_id}/links",
    response_model=list[AttachmentResponse],
)
async def list_quest_links(
    quest_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> list[AttachmentResponse]:
    await _verify_quest_ownership(quest_id, user_id, db)

    stmt = (
        select(QuestAttachment)
        .where(
            QuestAttachment.quest_id == quest_id,
            QuestAttachment.user_id == user_id,
            QuestAttachment.mime_type == LINK_MIME_TYPE,
            QuestAttachment.upload_status == LINK_UPLOAD_STATUS,
            QuestAttachment.is_deleted.is_(False),
        )
        .order_by(QuestAttachment.created_at.desc())
    )
    items = (await db.execute(stmt)).scalars().all()
    projection = await project_quest_links(db, items)
    return [_to_attachment_response(item, projection.get(item.id)) for item in items]


@router.post(
    "/quests/{quest_id}/links",
    response_model=AttachmentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_quest_link(
    quest_id: UUID,
    payload: CreateQuestLinkRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> AttachmentResponse:
    quest = await _verify_quest_ownership(quest_id, user_id, db, lock=True)
    target_type = payload.target_type
    if target_type not in VALID_LINK_ENTITY_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"target_type must be one of: {', '.join(sorted(VALID_LINK_ENTITY_TYPES))}",
        )

    try:
        target_id = UUID(payload.target_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="target_id must be a valid UUID.") from exc

    title = await _resolve_link_target(target_type, target_id, quest, db)
    storage_key = f"{LINK_STORAGE_PREFIX}{target_type}/{target_id}"

    existing_stmt = select(QuestAttachment).where(
        QuestAttachment.quest_id == quest_id,
        QuestAttachment.user_id == user_id,
        QuestAttachment.storage_key == storage_key,
        QuestAttachment.mime_type == LINK_MIME_TYPE,
        QuestAttachment.is_deleted.is_(False),
    )
    existing = (await db.execute(existing_stmt)).scalar_one_or_none()
    if existing is not None:
        existing.filename = title
        existing.upload_status = LINK_UPLOAD_STATUS
        existing.hlc_timestamp = generate_server_hlc()
        existing.updated_at = utc_now()
        await db.commit()
        await db.refresh(existing)
        return _to_attachment_response(existing)

    attachment = QuestAttachment(
        quest_id=quest_id,
        user_id=user_id,
        filename=title,
        mime_type=LINK_MIME_TYPE,
        size_bytes=0,
        storage_key=storage_key,
        upload_status=LINK_UPLOAD_STATUS,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(attachment)
    await db.commit()
    await db.refresh(attachment)
    projection = await project_quest_links(db, [attachment])
    return _to_attachment_response(attachment, projection.get(attachment.id))


@router.patch(
    "/quests/{quest_id}/attachments/{attachment_id}",
    response_model=AttachmentResponse,
)
async def update_attachment_status(
    quest_id: UUID,
    attachment_id: UUID,
    payload: UpdateAttachmentStatusRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> AttachmentResponse:
    await _verify_quest_ownership(quest_id, user_id, db)

    stmt = select(QuestAttachment).where(
        QuestAttachment.id == attachment_id,
        QuestAttachment.quest_id == quest_id,
        QuestAttachment.user_id == user_id,
        QuestAttachment.is_deleted.is_(False),
    )
    attachment = (await db.execute(stmt)).scalar_one_or_none()
    if attachment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Attachment not found.",
        )

    valid_statuses = {"pending_upload", "cloud_r2", "local", LINK_UPLOAD_STATUS}
    if payload.upload_status not in valid_statuses:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"upload_status must be one of: {', '.join(sorted(valid_statuses))}",
        )

    if (attachment.mime_type == LINK_MIME_TYPE) != (payload.upload_status == LINK_UPLOAD_STATUS):
        raise HTTPException(422, 'File upload status cannot change an item into a link, or a link into a file.')
    if attachment.upload_status == 'cloud_r2' and payload.upload_status != 'cloud_r2':
        raise HTTPException(422, 'An uploaded cloud file cannot return to a pending upload state.')

    attachment.upload_status = payload.upload_status
    attachment.hlc_timestamp = generate_server_hlc()
    attachment.updated_at = utc_now()

    await db.commit()
    await db.refresh(attachment)
    projection = await project_quest_links(db, [attachment])
    return _to_attachment_response(attachment, projection.get(attachment.id))


@router.delete(
    "/quests/{quest_id}/attachments/{attachment_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_attachment(
    quest_id: UUID,
    attachment_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> Response:
    await _verify_quest_ownership(quest_id, user_id, db)

    stmt = select(QuestAttachment).where(
        QuestAttachment.id == attachment_id,
        QuestAttachment.quest_id == quest_id,
        QuestAttachment.user_id == user_id,
        QuestAttachment.is_deleted.is_(False),
    )
    attachment = (await db.execute(stmt)).scalar_one_or_none()
    if attachment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Attachment not found.",
        )

    attachment.is_deleted = True
    attachment.hlc_timestamp = generate_server_hlc()
    attachment.updated_at = utc_now()
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
