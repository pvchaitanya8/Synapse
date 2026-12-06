from __future__ import annotations

import json
from datetime import timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import and_, exists, or_, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.databank import DatabankCollection, DatabankRecord
from backend.db.models import CalendarEvent, Canvas, CaptureItem, Habit, NotificationEvent, Page, PushDelivery, Quest, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.notifications import (
    AcknowledgeNotification,
    NotificationAcknowledgment,
    NotificationOccurrence,
    NotificationPayload,
    NotificationResponse,
    UpdateNotificationRequest,
    PushDeliveryResponse,
)
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority, hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    prefix="/notifications",
    tags=["notifications"],
    route_class=PrivateScopedVaultRoute,
    dependencies=[Depends(set_rls_context)],
)
SOURCE_MODELS = {"page": Page, "canvas": Canvas, "quest": Quest, "habit": Habit,
                 "calendar_event": CalendarEvent, "q_card": CaptureItem}


def _parse_payload(raw_payload: str) -> NotificationPayload:
    try:
        data = json.loads(raw_payload)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Notification payload is not valid JSON.",
        ) from exc

    return NotificationPayload(**data)


def _acknowledged_at(event: NotificationEvent) -> str | None:
    if event.acknowledged_at is None or event.acknowledged_fire_at != event.fire_at:
        return None
    return event.acknowledged_at.replace(tzinfo=timezone.utc).isoformat()


def _awaits_acknowledgment(event: NotificationEvent) -> bool:
    return event.priority == "critical" and _acknowledged_at(event) is None


def _dismissible():
    return or_(NotificationEvent.priority != "critical", and_(
        NotificationEvent.acknowledged_at.is_not(None), NotificationEvent.acknowledged_fire_at == NotificationEvent.fire_at,
    ))


def _owned_events(db: AsyncSession, user_id: UUID):
    stmt = select(NotificationEvent).join(Vault, Vault.id == NotificationEvent.vault_id).where(
        NotificationEvent.is_deleted.is_(False), Vault.user_id == user_id, Vault.is_deleted.is_(False),
    )
    return stmt.where(Vault.vault_type == "cloud") if has_browser_authority(db) else stmt


def _to_notification_response(event: NotificationEvent, payload: NotificationPayload | None) -> NotificationResponse:
    waiting = _awaits_acknowledgment(event)
    return NotificationResponse(
        id=str(event.id),
        vault_id=str(event.vault_id),
        source_module=event.source_module if payload is not None else "system",
        source_entity_id=str(event.source_entity_id) if payload is not None else None,
        fire_at=event.fire_at.isoformat(),
        priority=event.priority,
        status=event.status,
        payload=payload or NotificationPayload(title="Critical alert", body="The linked item is unavailable.",
                                               action="none", entity_type="none"),
        is_read=event.is_read and not waiting,
        is_dismissed=event.is_dismissed and not waiting,
        created_at=event.created_at.replace(tzinfo=timezone.utc).isoformat(),
        updated_at=event.updated_at.replace(tzinfo=timezone.utc).isoformat(),
        acknowledged_at=_acknowledged_at(event) if event.priority == "critical" else None,
    )


async def _project_notifications(db: AsyncSession, events: list[NotificationEvent]) -> list[NotificationResponse]:
    payloads: dict[UUID, NotificationPayload] = {}
    critical_by_kind: dict[str, list[NotificationEvent]] = {}
    for event in events:
        if event.priority != "critical":
            payloads[event.id] = _parse_payload(event.payload)
            continue
        try:
            payload = NotificationPayload.model_validate_json(event.payload)
        except ValueError:
            continue
        if payload.action == "open_entity" and payload.entity_type in SOURCE_MODELS:
            critical_by_kind.setdefault(payload.entity_type, []).append(event)
            payloads[event.id] = payload

    for kind, matching in critical_by_kind.items():
        model = SOURCE_MODELS[kind]
        pairs = list({(event.vault_id, event.source_entity_id) for event in matching})
        stmt = select(model.vault_id, model.id).where(model.is_deleted.is_(False))
        if model is CaptureItem:
            stmt = stmt.where(CaptureItem.archived_at.is_(None))
        if model is Page:
            archived = exists(select(DatabankRecord.page_id)
                .join(DatabankCollection, DatabankCollection.id == DatabankRecord.collection_id)
                .where(DatabankRecord.page_id == Page.id, DatabankRecord.vault_id == Page.vault_id,
                       DatabankCollection.vault_id == Page.vault_id, DatabankCollection.is_deleted.is_(True)))
            stmt = stmt.where(~archived)
        live = set()
        for offset in range(0, len(pairs), 512):
            rows = await db.execute(stmt.where(tuple_(model.vault_id, model.id).in_(pairs[offset:offset + 512])))
            live.update(rows.all())
        for event in matching:
            if (event.vault_id, event.source_entity_id) not in live:
                payloads.pop(event.id, None)
    return [_to_notification_response(event, payloads.get(event.id)) for event in events]


async def _get_user_notification(
    db: AsyncSession,
    notification_id: UUID,
    user_id: UUID,
    *,
    write: bool = False,
) -> NotificationEvent:
    await hold_browser_authority(db)
    stmt = _owned_events(db, user_id).where(NotificationEvent.id == notification_id)
    if write:
        stmt = stmt.with_for_update(of=NotificationEvent)
    event = (await db.execute(stmt)).scalar_one_or_none()
    if event is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Notification not found.",
        )
    return event


@router.get("", response_model=list[NotificationResponse])
@router.get("/", response_model=list[NotificationResponse], include_in_schema=False)
async def list_notifications(
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> list[NotificationResponse]:
    await hold_browser_authority(db)
    stmt = _owned_events(db, user_id).order_by(NotificationEvent.created_at.desc())
    events = (await db.execute(stmt)).scalars().all()
    return await _project_notifications(db, list(events))


@router.get("/{notification_id}", response_model=NotificationResponse)
async def get_notification(
    notification_id: UUID, db: AsyncSession = Depends(get_db), user_id: UUID = Depends(get_current_user_id),
) -> NotificationResponse:
    event = await _get_user_notification(db, notification_id, user_id)
    item, = await _project_notifications(db, [event])
    return item


@router.patch("/{notification_id}", response_model=NotificationResponse)
async def update_notification(
    notification_id: UUID,
    payload: UpdateNotificationRequest,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> NotificationResponse:
    if payload.is_read is None and payload.is_dismissed is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one notification state field is required.",
        )

    event = await _get_user_notification(db, notification_id, user_id, write=True)
    if _awaits_acknowledgment(event):
        raise HTTPException(409, "Acknowledge the Critical alert before changing its read or archive state.")
    if payload.is_read is not None:
        event.is_read = payload.is_read
    if payload.is_dismissed is not None:
        event.is_dismissed = payload.is_dismissed
        if payload.is_dismissed:
            event.status = "dismissed"

    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = utc_now()
    item, = await _project_notifications(db, [event])
    await db.commit()
    return item


def _critical_receipt(event: NotificationEvent, fire_at: str) -> NotificationAcknowledgment:
    if event.priority != "critical" or fire_at != event.fire_at.isoformat():
        raise HTTPException(409, "This Critical alert changed. Refresh notifications.")
    return NotificationAcknowledgment(id=str(event.id), fire_at=fire_at, acknowledged_at=_acknowledged_at(event))


@router.get("/{notification_id}/acknowledgment", response_model=NotificationAcknowledgment)
async def read_notification_acknowledgment(
    notification_id: UUID, fire_at: NotificationOccurrence = Query(), db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> NotificationAcknowledgment:
    event = await _get_user_notification(db, notification_id, user_id)
    return _critical_receipt(event, fire_at)


@router.post("/{notification_id}/acknowledgment", response_model=NotificationAcknowledgment)
async def acknowledge_notification(
    notification_id: UUID, request: AcknowledgeNotification, db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> NotificationAcknowledgment:
    event = await _get_user_notification(db, notification_id, user_id, write=True)
    receipt = _critical_receipt(event, request.fire_at)
    if receipt.acknowledged_at is not None:
        return receipt
    event.acknowledged_at = utc_now()
    event.acknowledged_fire_at = event.fire_at
    event.is_read = True
    event.updated_at = event.acknowledged_at
    event.hlc_timestamp = generate_server_hlc()
    receipt = _critical_receipt(event, request.fire_at)
    await db.commit()
    return receipt


@router.get('/{notification_id}/deliveries', response_model=list[PushDeliveryResponse])
async def list_push_deliveries(
    notification_id: UUID,
    limit: int = Query(default=50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> list[PushDeliveryResponse]:
    """Provider handoff evidence only, never device-display confirmation or secrets."""
    await _get_user_notification(db, notification_id, user_id)
    rows = (await db.execute(select(PushDelivery).where(
        PushDelivery.notification_id == notification_id, PushDelivery.user_id == user_id,
        PushDelivery.is_deleted.is_(False),
    ).order_by(PushDelivery.created_at.desc(), PushDelivery.id).limit(limit))).scalars().all()
    return [PushDeliveryResponse(id=str(row.id), occurrence_fire_at=row.occurrence_fire_at.replace(tzinfo=timezone.utc),
        state=row.state, attempts=row.attempts, receipt_attempts=row.receipt_attempts,
        next_attempt_at=row.next_attempt_at.replace(tzinfo=timezone.utc), last_error_code=row.last_error_code,
        created_at=row.created_at.replace(tzinfo=timezone.utc), updated_at=row.updated_at.replace(tzinfo=timezone.utc)) for row in rows]


@router.post("/mark-all-read", status_code=status.HTTP_204_NO_CONTENT)
async def mark_all_notifications_read(
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> Response:
    await hold_browser_authority(db)
    stmt = _owned_events(db, user_id).where(NotificationEvent.is_read.is_(False), _dismissible()).order_by(
        NotificationEvent.id).with_for_update(of=NotificationEvent)
    events = (await db.execute(stmt)).scalars().all()
    now = utc_now()
    for event in events:
        event.is_read = True
        event.hlc_timestamp = generate_server_hlc()
        event.updated_at = now

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/dismiss-all", status_code=status.HTTP_204_NO_CONTENT)
async def dismiss_all_notifications(
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> Response:
    await hold_browser_authority(db)
    stmt = _owned_events(db, user_id).where(NotificationEvent.is_dismissed.is_(False), _dismissible()).order_by(
        NotificationEvent.id).with_for_update(of=NotificationEvent)
    events = (await db.execute(stmt)).scalars().all()
    now = utc_now()
    for event in events:
        event.is_read = True
        event.is_dismissed = True
        event.status = "dismissed"
        event.hlc_timestamp = generate_server_hlc()
        event.updated_at = now

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
