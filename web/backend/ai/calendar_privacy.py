"""Calendar AI reads honor both an occurrence and its original series boundary."""
from uuid import UUID

from sqlalchemy import String, and_, cast, func, or_, select, tuple_
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnElement

from backend.calendar_lineage import RECURRENCE_EXCEPTION_PREFIX
from backend.db.models import CalendarEvent


def calendar_ai_eligible(*, vault_id: UUID | None = None, event_ids: set[UUID] | None = None) -> ColumnElement[bool]:
    parent = aliased(CalendarEvent)
    prefix = f"{RECURRENCE_EXCEPTION_PREFIX}:"
    if vault_id is not None:
        scope = parent.vault_id == vault_id
    elif event_ids is not None:
        candidate = aliased(CalendarEvent)
        scope = parent.vault_id.in_(select(candidate.vault_id).where(candidate.id.in_(event_ids)).correlate(None))
    else:
        raise ValueError("Calendar AI eligibility requires an explicit vault or citation scope.")
    # A noncorrelated membership read lets PostgreSQL hash the eligible parents
    # once, rather than repeatedly scanning a series' vault under RLS. Only
    # database UUIDs are cast to text; malformed external identities cannot throw.
    parents = select(parent.vault_id, cast(parent.id, String)).where(
        scope,
        parent.is_deleted.is_(False), parent.exclude_from_ai.is_(False),
        parent.recurrence_rule.is_not(None), func.trim(parent.recurrence_rule) != "",
        or_(parent.external_id.is_(None), ~parent.external_id.startswith(prefix)),
    ).correlate(None)
    parent_exists = tuple_(CalendarEvent.vault_id, func.lower(func.split_part(
        CalendarEvent.external_id, ":", 2,
    ))).in_(parents)
    return and_(
        CalendarEvent.is_deleted.is_(False), CalendarEvent.exclude_from_ai.is_(False),
        or_(CalendarEvent.external_id.is_(None), ~CalendarEvent.external_id.startswith(prefix), parent_exists),
    )
