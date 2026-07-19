from __future__ import annotations

import json
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import NotificationEvent, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.notifications import (
    NotificationPayload,
    NotificationResponse,
    UpdateNotificationRequest,
)
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    prefix="/notifications",
    tags=["notifications"],
    dependencies=[Depends(set_rls_context)],
)


def _parse_payload(raw_payload: str) -> NotificationPayload:
    try:
        data = json.loads(raw_payload)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Notification payload is not valid JSON.",
        ) from exc

    return NotificationPayload(**data)


def _to_notification_response(event: NotificationEvent) -> NotificationResponse:
    return NotificationResponse(
        id=str(event.id),
        vault_id=str(event.vault_id),
        source_module=event.source_module,
        source_entity_id=str(event.source_entity_id),
        fire_at=event.fire_at.isoformat(),
        priority=event.priority,
        status=event.status,
        payload=_parse_payload(event.payload),
        is_read=event.is_read,
        is_dismissed=event.is_dismissed,
        created_at=event.created_at.isoformat(),
        updated_at=event.updated_at.isoformat(),
    )


async def _get_user_notification(
    db: AsyncSession,
    notification_id: UUID,
    user_id: UUID,
) -> NotificationEvent:
    stmt = (
        select(NotificationEvent)
        .join(Vault, Vault.id == NotificationEvent.vault_id)
        .where(
            NotificationEvent.id == notification_id,
            NotificationEvent.is_deleted.is_(False),
            Vault.user_id == user_id,
            Vault.is_deleted.is_(False),
        )
    )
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
    stmt = (
        select(NotificationEvent)
        .join(Vault, Vault.id == NotificationEvent.vault_id)
        .where(
            NotificationEvent.is_deleted.is_(False),
            Vault.user_id == user_id,
            Vault.is_deleted.is_(False),
        )
        .order_by(NotificationEvent.created_at.desc())
    )
    events = (await db.execute(stmt)).scalars().all()
    return [_to_notification_response(event) for event in events]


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

    event = await _get_user_notification(db, notification_id, user_id)
    if payload.is_read is not None:
        event.is_read = payload.is_read
    if payload.is_dismissed is not None:
        event.is_dismissed = payload.is_dismissed
        if payload.is_dismissed:
            event.status = "dismissed"

    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = utc_now()
    await db.commit()
    await db.refresh(event)
    return _to_notification_response(event)


@router.post("/mark-all-read", status_code=status.HTTP_204_NO_CONTENT)
async def mark_all_notifications_read(
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> Response:
    stmt = (
        select(NotificationEvent)
        .join(Vault, Vault.id == NotificationEvent.vault_id)
        .where(
            NotificationEvent.is_deleted.is_(False),
            NotificationEvent.is_read.is_(False),
            Vault.user_id == user_id,
            Vault.is_deleted.is_(False),
        )
    )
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
    stmt = (
        select(NotificationEvent)
        .join(Vault, Vault.id == NotificationEvent.vault_id)
        .where(
            NotificationEvent.is_deleted.is_(False),
            NotificationEvent.is_dismissed.is_(False),
            Vault.user_id == user_id,
            Vault.is_deleted.is_(False),
        )
    )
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
