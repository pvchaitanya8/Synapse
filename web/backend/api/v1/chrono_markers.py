"""Read current private Quest deadlines and stored Collection dates in Chrono."""
from datetime import date, datetime, timedelta
import re
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import Date, Text, and_, case, cast, func, text, true
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.calendar_dates import stored_aware_timestamp
from backend.db.databank import DatabankCollection, DatabankRecord
from backend.db.models import Page, Quest
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault

router = APIRouter(tags=["chrono"], route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
CIVIL_DATE = r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"
MAX_SOURCE_ROWS = 300


class QuestDeadline(BaseModel):
    kind: Literal["quest"] = "quest"
    source_id: UUID
    title: str
    day: date
    instant: datetime | None = None
    completed: bool


class CollectionDate(BaseModel):
    kind: Literal["collection_date"] = "collection_date"
    source_id: UUID
    title: str
    day: date
    collection_id: UUID
    property_id: UUID
    property_name: str


class ChronoMarkers(BaseModel):
    markers: list[QuestDeadline | CollectionDate]
    partial: bool


async def quest_deadlines(db: AsyncSession, vault_id: UUID, zone: ZoneInfo, start: date, end: date,
                          lower: date, upper: date):
    raw = Quest.due_date
    instant = stored_aware_timestamp(raw)
    day = case((and_(raw.op("~")(CIVIL_DATE), func.pg_input_is_valid(raw, "date")), cast(raw, Date)),
               else_=cast(func.timezone(zone.key, instant), Date))
    # Apply the display interval before LIMIT so adjacent records cannot displace visible deadlines.
    return (await db.execute(select(Quest.id, func.left(Quest.title, 200), day, instant, Quest.status).where(
        Quest.vault_id == vault_id, Quest.is_deleted.is_(False),
        func.left(raw, 10).between(lower.isoformat(), upper.isoformat()), day.between(start, end),
    ).order_by(day, Quest.id).limit(MAX_SOURCE_ROWS + 1))).all()


async def stored_dates(db: AsyncSession, vault_id: UUID, start: date, end: date):
    definitions = func.jsonb_array_elements(DatabankCollection.properties).table_valued("value").lateral()
    definition = cast(definitions.c.value, JSONB)
    property_id = definition["id"].astext
    value = DatabankRecord.property_values.op("->>", return_type=Text())(property_id)
    return (await db.execute(select(
        DatabankRecord.page_id, func.left(Page.title, 200), DatabankRecord.collection_id,
        property_id, definition["name"].astext, value,
    ).select_from(DatabankRecord).join(
        DatabankCollection, (DatabankCollection.id == DatabankRecord.collection_id)
        & (DatabankCollection.vault_id == DatabankRecord.vault_id),
    ).join(
        Page, (Page.id == DatabankRecord.page_id) & (Page.vault_id == DatabankRecord.vault_id),
    ).join(definitions, true()).where(
        DatabankRecord.vault_id == vault_id, DatabankCollection.is_deleted.is_(False),
        Page.is_deleted.is_(False), definition["kind"].astext == "date",
        value.between(start.isoformat(), end.isoformat()),
    ).order_by(value, DatabankRecord.page_id, property_id).limit(MAX_SOURCE_ROWS + 1))).all()


@router.get("/vaults/{vault_id}/chrono/markers", response_model=ChronoMarkers)
async def chrono_markers(
    vault_id: UUID,
    start_day: Annotated[str, Query(pattern=CIVIL_DATE)],
    end_day: Annotated[str, Query(pattern=CIVIL_DATE)],
    time_zone: Annotated[str, Query(min_length=1, max_length=80)],
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[UUID, Depends(get_current_user_id)],
) -> ChronoMarkers:
    if not has_browser_authority(db):
        raise HTTPException(404, "Private Chrono sources are unavailable.")
    try:
        start, end = date.fromisoformat(start_day), date.fromisoformat(end_day)
        zone = ZoneInfo(time_zone)
        # A stored offset and the display zone can span two civil dates.
        lower, upper = start - timedelta(days=2), end + timedelta(days=2)
    except (ValueError, OverflowError, ZoneInfoNotFoundError):
        raise HTTPException(422, "Choose valid civil dates and an IANA timezone.") from None
    if not 0 <= (end - start).days <= 62:
        raise HTTPException(422, "Choose a Chrono range of at most 63 days.")
    try:
        await db.execute(text("SET LOCAL lock_timeout = '2s'"))
        await db.execute(text("SET LOCAL statement_timeout = '5s'"))
        access = await require_web_vault(db, vault_id, actor, stable_read=True)
        if access.role != "owner":
            raise HTTPException(404, "Private Chrono sources are unavailable.")
        quests = await quest_deadlines(db, vault_id, zone, start, end, lower, upper)
        records = await stored_dates(db, vault_id, start, end)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Chrono sources could not be loaded. Try again or choose a narrower range.") from None

    markers: list[QuestDeadline | CollectionDate] = []
    for quest_id, title, day, instant, status in quests[:MAX_SOURCE_ROWS]:
        markers.append(QuestDeadline(source_id=quest_id, title=title, day=day,
                                     instant=instant, completed=status == "done"))
    for page_id, title, collection_id, property_id, property_name, raw in records[:MAX_SOURCE_ROWS]:
        try:
            if not re.fullmatch(CIVIL_DATE, raw):
                continue
            marker = CollectionDate(source_id=page_id, title=title, day=date.fromisoformat(raw),
                                    collection_id=collection_id, property_id=UUID(property_id), property_name=property_name)
        except (TypeError, ValueError):
            continue
        markers.append(marker)
    markers.sort(key=lambda item: (item.day, item.kind, item.title.casefold(), item.source_id,
                                   item.property_id if isinstance(item, CollectionDate) else item.source_id))
    return ChronoMarkers(markers=markers, partial=max(len(quests), len(records)) > MAX_SOURCE_ROWS)
