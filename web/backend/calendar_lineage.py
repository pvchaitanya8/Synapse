"""Shared recurrence identity and parent-first Calendar row locking."""
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CalendarEvent
from backend.calendar_write_locks import lock_calendar_writes

RECURRENCE_EXCEPTION_PREFIX = "recurrence-exception"


async def lock_calendar_event(
    db: AsyncSession, event_id: UUID, *, vault_id: UUID | None = None,
) -> CalendarEvent | None:
    identity_query = select(CalendarEvent.vault_id, CalendarEvent.external_id).where(
        CalendarEvent.id == event_id,
    )
    if vault_id is not None:
        identity_query = identity_query.where(CalendarEvent.vault_id == vault_id)
    identity = (await db.execute(identity_query)).one_or_none()
    if identity is None:
        return None
    row_vault_id, external_id = identity
    await lock_calendar_writes(db, row_vault_id)
    if external_id and external_id.startswith(f"{RECURRENCE_EXCEPTION_PREFIX}:"):
        try:
            parent_id = UUID(external_id.split(":", 2)[1])
        except (ValueError, IndexError):
            raise HTTPException(409, "The Calendar occurrence relationship is invalid. Reload the series.") from None
        if parent_id == event_id:
            raise HTTPException(409, "The Calendar occurrence cannot be its own series.")
        parent = (await db.execute(select(CalendarEvent.id).where(
            CalendarEvent.id == parent_id, CalendarEvent.vault_id == row_vault_id,
        ).with_for_update())).scalar_one_or_none()
        if parent is None:
            raise HTTPException(409, "The Calendar occurrence series is unavailable. Reload the series.")
    # A concurrent split/reparent cannot make us proceed with the wrong parent locked.
    row = (await db.execute(select(CalendarEvent).where(
        CalendarEvent.id == event_id, CalendarEvent.vault_id == row_vault_id,
        CalendarEvent.external_id.is_(None) if external_id is None else CalendarEvent.external_id == external_id,
    ).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if row is None:
        raise HTTPException(409, "The Calendar occurrence relationship changed. Reload the series.")
    return row
