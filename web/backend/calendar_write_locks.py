"""Fence Calendar schedule reviews against REST/sync writes, before row locks."""
import hashlib
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CalendarEvent, CalendarEventReminder, Vault


async def lock_calendar_writes(db: AsyncSession, vault_id: UUID, *, reviewing: bool = False) -> None:
    key = int.from_bytes(hashlib.sha256(f"calendar-writes:{vault_id}".encode()).digest()[:8], "big", signed=True)
    function = "pg_advisory_xact_lock" if reviewing else "pg_advisory_xact_lock_shared"
    await db.execute(text(f"SELECT {function}(:key)"), {"key": key})


async def lock_sync_calendar_writes(db: AsyncSession, items, models, normalize, parse_payload) -> None:
    # Resolve saved and proposed scopes through RLS, then sort before any batch
    # receipt, collection lifecycle or entity row lock. Do not upgrade mid-batch.
    event_ids: set[UUID] = set()
    reminder_ids: set[UUID] = set()
    proposed_vaults: set[UUID] = set()
    for item in items:
        model = models.get(normalize(item.entity_type))
        if model not in {CalendarEvent, CalendarEventReminder}:
            continue
        try:
            entity_id = UUID(item.entity_id)
            payload = parse_payload(item.payload)
        except (ValueError, TypeError, HTTPException):
            continue
        if model is CalendarEvent:
            event_ids.add(entity_id)
            proposed = payload.get("vault_id")
            if proposed:
                try:
                    proposed_id = UUID(str(proposed))
                except (ValueError, TypeError):
                    continue
                proposed_vaults.add(proposed_id)
        else:
            reminder_ids.add(entity_id)
            if payload.get("event_id"):
                try:
                    event_ids.add(UUID(str(payload["event_id"])))
                except (ValueError, TypeError):
                    pass
    if reminder_ids:
        event_ids.update((await db.execute(select(CalendarEventReminder.event_id).where(
            CalendarEventReminder.id.in_(reminder_ids)))).scalars().all())
    scopes = set((await db.execute(select(CalendarEvent.vault_id).where(
        CalendarEvent.id.in_(event_ids)).distinct())).scalars().all()) if event_ids else set()
    if proposed_vaults:
        scopes.update((await db.execute(select(Vault.id).where(Vault.id.in_(proposed_vaults)))).scalars().all())
    for vault_id in sorted(scopes, key=str):
        await lock_calendar_writes(db, vault_id)
