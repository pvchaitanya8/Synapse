import hashlib
import json
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.capture_tags import require_capture_tag_move, validate_capture_category
from backend.db.models import Block, CaptureItem, Folder, NotificationEvent, Page, Quest, QuestCollection, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.capture import (
    CaptureItemResponse,
    CaptureFilingReviewResponse,
    CaptureRestoreReviewResponse,
    CreateCaptureRequest,
    TriageCaptureRequest,
    TriageResponse,
    UpdateCaptureRequest,
)
from backend.schemas.sync import PushRequest
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc, stamp_sync_record

router = APIRouter(
    tags=["captures"],
    dependencies=[Depends(set_rls_context)],
)

Q_CARD_SOURCE_MODULE = "q_cards"
Q_CARD_ENTITY_TYPE = "q_card"


def _parse_uuid_field(value: str, field_name: str) -> UUID:
    try:
        return UUID(value)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be a valid UUID.",
        ) from exc


def _to_db_datetime(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _capture_notification_payload(item: CaptureItem) -> str:
    body = item.body.strip()
    return json.dumps(
        {
            "title": item.title or "Q Card reminder",
            "body": body,
            "action": "open_entity",
            "entity_type": Q_CARD_ENTITY_TYPE,
        },
        separators=(",", ":"),
        sort_keys=True,
    )


async def _ensure_user_vault(db: AsyncSession, vault_id: UUID, user_id: UUID) -> Vault:
    vault_stmt = select(Vault).where(
        Vault.id == vault_id,
        Vault.user_id == user_id,
        Vault.is_deleted.is_(False),
    )
    vault = (await db.execute(vault_stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    return vault


async def _get_capture_notification_event(db: AsyncSession, capture_id: UUID, *, lock: bool = False) -> NotificationEvent | None:
    stmt = select(NotificationEvent).where(
        NotificationEvent.source_module == Q_CARD_SOURCE_MODULE,
        NotificationEvent.source_entity_id == capture_id,
        NotificationEvent.is_deleted.is_(False),
    )
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    return (await db.execute(stmt)).scalar_one_or_none()


async def _cancel_capture_notification_event(db: AsyncSession, capture_id: UUID, now: datetime) -> None:
    event = await _get_capture_notification_event(db, capture_id)
    if event is None:
        return

    from backend.push_delivery import pause_capture_deliveries
    await pause_capture_deliveries(db, event.id, now)
    event.status = "cancelled"
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = now


async def sync_capture_archive_reminder(db: AsyncSession, item: CaptureItem, now: datetime) -> None:
    await _sync_capture_notification_event(db, item, now, archive_transition=True)


async def _sync_capture_notification_event(db: AsyncSession, item: CaptureItem, now: datetime, *,
                                           archive_transition: bool = False) -> None:
    if item.reminder_at is None or item.vault_id is None or item.is_deleted:
        await _cancel_capture_notification_event(db, item.id, now)
        return
    archived = item.archived_at is not None
    event = await _get_capture_notification_event(db, item.id, lock=archive_transition or archived)
    if archive_transition and (event is not None and event.vault_id != item.vault_id):
        return
    if archived and event is not None:
        from backend.push_delivery import pause_capture_deliveries
        await pause_capture_deliveries(db, event.id, now)
    if not archived and archive_transition and item.reminder_at <= now:
        return
    if event is not None and event.fire_at == item.reminder_at:
        if event.status == "fired" and (archive_transition or archived or item.reminder_at <= now):
            return
        if event.status == "cancelled" and not archived and item.reminder_at <= now:
            return
    disposition = "cancelled" if archived else "scheduled"
    if event is None:
        db.add(
            NotificationEvent(
                vault_id=item.vault_id,
                source_module=Q_CARD_SOURCE_MODULE,
                source_entity_id=item.id,
                fire_at=item.reminder_at,
                priority="normal",
                status=disposition,
                payload=_capture_notification_payload(item),
                hlc_timestamp=generate_server_hlc(),
                updated_at=now,
            )
        )
        return

    event.vault_id = item.vault_id
    event.fire_at = item.reminder_at
    event.priority = "normal"
    event.status = disposition
    event.payload = _capture_notification_payload(item)
    event.is_read = False
    event.is_dismissed = False
    stamp_sync_record(event, now)


def _to_capture_response(item: CaptureItem) -> CaptureItemResponse:
    return CaptureItemResponse(
        id=str(item.id),
        user_id=str(item.user_id),
        vault_id=str(item.vault_id) if item.vault_id else None,
        title=item.title,
        body=item.body,
        source=item.source,
        is_triaged=item.is_triaged,
        triaged_to_type=item.triaged_to_type,
        triaged_to_id=str(item.triaged_to_id) if item.triaged_to_id else None,
        color=item.color,
        category_id=str(item.category_id) if item.category_id else None,
        is_pinned=item.is_pinned,
        reminder_at=item.reminder_at.isoformat() if item.reminder_at else None,
        audio_url=item.audio_url,
        audio_transcription=item.audio_transcription,
        archived_at=item.archived_at.isoformat() if item.archived_at else None,
        hlc_timestamp=item.hlc_timestamp,
        is_deleted=item.is_deleted,
        created_at=item.created_at.isoformat(),
        updated_at=item.updated_at.isoformat(),
    )


@router.post('/captures/{capture_id}/filing-review', response_model=CaptureFilingReviewResponse)
async def read_filing_review(capture_id: UUID, payload: PushRequest, response: Response,
                            user_id: UUID = Depends(get_current_user_id),
                            db: AsyncSession = Depends(get_db)) -> CaptureFilingReviewResponse:
    from backend.capture_filing_review import read_capture_filing_review
    response.headers['Cache-Control'] = 'private, no-store'
    return await read_capture_filing_review(db, capture_id, user_id, payload)


@router.post('/captures/{capture_id}/restore-review', response_model=CaptureRestoreReviewResponse)
async def read_restore_review(capture_id: UUID, payload: PushRequest, response: Response,
                             user_id: UUID = Depends(get_current_user_id),
                             db: AsyncSession = Depends(get_db)) -> CaptureRestoreReviewResponse:
    from backend.capture_restore_review import read_capture_restore_review
    response.headers['Cache-Control'] = 'private, no-store'
    return await read_capture_restore_review(db, capture_id, user_id, payload)


@router.get("/captures", response_model=list[CaptureItemResponse])
async def list_captures(
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> list[CaptureItemResponse]:
    stmt = (
        select(CaptureItem)
        .where(CaptureItem.user_id == user_id, CaptureItem.is_deleted.is_(False))
        .order_by(CaptureItem.created_at.desc())
    )
    items = (await db.execute(stmt)).scalars().all()
    return [_to_capture_response(item) for item in items]


@router.get("/captures/inbox", response_model=list[CaptureItemResponse])
async def list_inbox(
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> list[CaptureItemResponse]:
    stmt = (
        select(CaptureItem)
        .where(
            CaptureItem.user_id == user_id,
            CaptureItem.is_deleted.is_(False),
            CaptureItem.is_triaged.is_(False),
            CaptureItem.archived_at.is_(None),
        )
        .order_by(CaptureItem.created_at.desc())
    )
    items = (await db.execute(stmt)).scalars().all()
    return [_to_capture_response(item) for item in items]


@router.post(
    "/captures",
    response_model=CaptureItemResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_capture(
    payload: CreateCaptureRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> CaptureItemResponse:
    item = await stage_capture(payload, user_id, db)
    await db.commit()
    await db.refresh(item)
    return _to_capture_response(item)


async def stage_capture(payload: CreateCaptureRequest, user_id: UUID, db: AsyncSession) -> CaptureItem:
    """Stage capture and reminder effects in the caller's transaction."""
    vault_uuid: UUID | None = None
    if payload.vault_id is not None:
        vault_uuid = _parse_uuid_field(payload.vault_id, "vault_id")
        await _ensure_user_vault(db, vault_uuid, user_id)

    if payload.category_id is not None:
        await validate_capture_category(db, user_id, vault_uuid, payload.category_id)
    if payload.reminder_at is not None and vault_uuid is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="vault_id is required when setting a capture reminder.",
        )

    title = payload.title.strip()
    if not title and payload.body:
        title = payload.body.strip().split("\n")[0][:100]
    if not title:
        title = "Quick Capture"

    now = utc_now()
    item = CaptureItem(
        user_id=user_id,
        vault_id=vault_uuid,
        title=title,
        body=payload.body,
        source=payload.source,
        color=payload.color,
        category_id=payload.category_id,
        is_pinned=payload.is_pinned,
        reminder_at=_to_db_datetime(payload.reminder_at),
        audio_url=payload.audio_url,
        audio_transcription=payload.audio_transcription,
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )
    db.add(item)
    await db.flush()
    await _sync_capture_notification_event(db, item, now)
    return item


@router.patch("/captures/{capture_id}", response_model=CaptureItemResponse)
async def update_capture(
    capture_id: UUID,
    payload: UpdateCaptureRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> CaptureItemResponse:
    stmt = select(CaptureItem).where(
        CaptureItem.id == capture_id,
        CaptureItem.user_id == user_id,
        CaptureItem.is_deleted.is_(False),
    ).with_for_update().execution_options(populate_existing=True)
    item = (await db.execute(stmt)).scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Capture not found.")

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided.",
        )

    if "title" in payload.model_fields_set and payload.title is not None:
        item.title = payload.title
    if "body" in payload.model_fields_set and payload.body is not None:
        item.body = payload.body
    original_vault = item.vault_id
    destination_vault = original_vault
    if "vault_id" in payload.model_fields_set:
        destination_vault = _parse_uuid_field(payload.vault_id, "vault_id") if payload.vault_id else None
        if destination_vault is not None:
            await _ensure_user_vault(db, destination_vault, user_id)
        if destination_vault != original_vault:
            await require_capture_tag_move(db, item.id, original_vault)
    if "is_triaged" in payload.model_fields_set:
        item.is_triaged = payload.is_triaged
    if "triaged_to_type" in payload.model_fields_set:
        item.triaged_to_type = payload.triaged_to_type
    if "triaged_to_id" in payload.model_fields_set:
        item.triaged_to_id = (
            _parse_uuid_field(payload.triaged_to_id, "triaged_to_id") if payload.triaged_to_id else None
        )
    if "color" in payload.model_fields_set and payload.color is not None:
        item.color = payload.color
    category_id = payload.category_id if "category_id" in payload.model_fields_set else item.category_id
    if category_id != item.category_id and item.archived_at is not None:
        raise HTTPException(409, "Restore the archived Capture before changing its category.")
    if category_id and (category_id != item.category_id or destination_vault != original_vault):
        await validate_capture_category(db, user_id, destination_vault, category_id)
    item.category_id = category_id
    item.vault_id = destination_vault
    if "is_pinned" in payload.model_fields_set:
        item.is_pinned = bool(payload.is_pinned)
    if "reminder_at" in payload.model_fields_set:
        item.reminder_at = _to_db_datetime(payload.reminder_at)
    if "audio_url" in payload.model_fields_set:
        item.audio_url = payload.audio_url
    if "audio_transcription" in payload.model_fields_set:
        item.audio_transcription = payload.audio_transcription

    if item.reminder_at is not None and item.vault_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="vault_id is required when setting a capture reminder.",
        )

    stamp_sync_record(item, utc_now())
    await _sync_capture_notification_event(db, item, item.updated_at)

    await db.commit()
    await db.refresh(item)
    return _to_capture_response(item)


@router.delete("/captures/{capture_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_capture(
    capture_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> Response:
    stmt = select(CaptureItem).where(
        CaptureItem.id == capture_id,
        CaptureItem.user_id == user_id,
        CaptureItem.is_deleted.is_(False),
    )
    item = (await db.execute(stmt)).scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Capture not found.")

    item.is_deleted = True
    item.hlc_timestamp = generate_server_hlc()
    item.updated_at = utc_now()
    await _cancel_capture_notification_event(db, item.id, item.updated_at)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/captures/{capture_id}/triage", response_model=TriageResponse)
async def triage_capture(
    capture_id: UUID,
    payload: TriageCaptureRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> TriageResponse:
    vault_uuid = _parse_uuid_field(payload.vault_id, "vault_id")
    vault = await _ensure_user_vault(db, vault_uuid, user_id)
    if payload.target_type == 'quest':
        from backend.quest_collections_lifecycle import lock_collection_lifecycle
        await lock_collection_lifecycle(db, vault_uuid)
    stmt = select(CaptureItem).where(
        CaptureItem.id == capture_id,
        CaptureItem.user_id == user_id,
        CaptureItem.is_deleted.is_(False),
    ).with_for_update()
    item = (await db.execute(stmt)).scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Capture not found.")
    if item.is_triaged:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Capture already triaged.")
    if item.archived_at is not None:
        raise HTTPException(409, "Restore this Capture from Archive before filing.")

    target_id: UUID
    hlc = generate_server_hlc()
    now = utc_now()

    if payload.target_type == "page":
        if payload.collection_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="collection_id cannot be used when triaging to a page.",
            )

        folder_uuid: UUID | None = None
        if payload.folder_id:
            folder_uuid = _parse_uuid_field(payload.folder_id, "folder_id")
            folder_stmt = select(Folder).where(
                Folder.id == folder_uuid,
                Folder.vault_id == vault_uuid,
                Folder.is_deleted.is_(False),
            )
            folder = (await db.execute(folder_stmt)).scalar_one_or_none()
            if folder is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")

        page = Page(
            vault_id=vault_uuid,
            folder_id=folder_uuid,
            title=item.title or "Untitled Capture",
            hlc_timestamp=hlc,
            updated_at=now,
        )
        db.add(page)
        await db.flush()

        block = Block(
            page_id=page.id,
            block_type="text",
            content=item.body,
            content_hash=hashlib.sha256(item.body.encode()).hexdigest(),
            ordering_index="a0",
            hlc_timestamp=generate_server_hlc(),
            updated_at=now,
        )
        db.add(block)
        target_id = page.id
    elif payload.target_type == "quest":
        if payload.folder_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="folder_id cannot be used when triaging to a quest.",
            )

        collection_uuid: UUID | None = None
        if payload.collection_id:
            collection_uuid = _parse_uuid_field(payload.collection_id, "collection_id")
            collection_stmt = select(QuestCollection).where(
                QuestCollection.id == collection_uuid,
                QuestCollection.vault_id == vault_uuid,
                QuestCollection.is_deleted.is_(False),
            )
            collection = (await db.execute(collection_stmt)).scalar_one_or_none()
            if collection is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest collection not found.")

        from backend.api.v1.quests import _next_quest_ordering_index
        quest = Quest(
            vault_id=vault_uuid,
            collection_id=collection_uuid,
            title=item.title or "Untitled Capture",
            description=item.body,
            category="Inbox",
            ordering_index=await _next_quest_ordering_index(db, vault_uuid, collection_uuid),
            hlc_timestamp=hlc,
            updated_at=now,
        )
        db.add(quest)
        await db.flush()
        target_id = quest.id
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid target_type.")

    evidence = None
    if item.vault_id == vault_uuid and vault.vault_type == 'cloud':
        from backend.capture_triage_sync import filing_evidence
        evidence = filing_evidence(item, vault.id, payload.target_type, target_id)
    item.is_triaged = True
    item.triaged_to_type = payload.target_type
    item.triaged_to_id = target_id
    item.vault_id = vault_uuid
    item.hlc_timestamp = generate_server_hlc()
    item.updated_at = now

    if evidence is not None:
        await db.flush()
        db.add(evidence)
    await db.commit()

    return TriageResponse(
        capture_id=str(capture_id),
        target_type=payload.target_type,
        target_id=str(target_id),
    )
