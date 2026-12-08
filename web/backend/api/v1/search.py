import json
import math
import re
from datetime import datetime, timezone
from typing import get_args
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import String, and_, cast, exists, or_, text
from sqlalchemy.orm import aliased
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.calendar_dates import stored_aware_timestamp
from backend.db.databank import DatabankCollection, DatabankRecord
from backend.db.models import (
    Block,
    CalendarEvent,
    CaptureItem,
    EntityTag,
    Folder,
    Page,
    Quest,
    QuestCollection,
    QuestSubtask,
    Tag,
    TimeBlock,
    Vault,
)
from backend.db.session import get_db
from backend.schemas.search import (
    SearchEntityType,
    SearchMatchField,
    SearchResponse,
    SearchResult,
    SearchResultMetadata,
    SearchResultParent,
    SearchSourceModule,
)
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import ScopedVaultRoute, opt_in_web_vault, require_web_vault

router = APIRouter(
    tags=["search"],
    route_class=ScopedVaultRoute,
    dependencies=[Depends(set_rls_context)],
)

TITLE_EXACT_SCORE = 120
TITLE_PREFIX_SCORE = 95
TITLE_SUBSTRING_SCORE = 70
TAG_SCORE = 65
CONTAINER_SCORE = 40
BODY_SCORE = 35
SECONDARY_TEXT_SCORE = 25
STRUCTURED_SCORE = 15
PINNED_SCORE = 15
MAX_RECENCY_SCORE = 20
MAX_DATE_PROXIMITY_SCORE = 12
DEFAULT_LIMIT = 20
MAX_LIMIT = 50
MAX_CANDIDATES_PER_SOURCE = 200
SNIPPET_RADIUS = 80
TOKEN_PATTERN = re.compile(r"\w+")
SEARCH_TYPES = frozenset(get_args(SearchEntityType))


def _normalize(value: str | None) -> str:
    return re.sub(r"\s+", " ", (value or "").strip().casefold())


def _tokens(value: str) -> set[str]:
    return set(TOKEN_PATTERN.findall(_normalize(value)))


def _to_iso(value: datetime | str | None) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.isoformat()


def _parse_dt(value: datetime | str | None) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        parsed = value
    else:
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _extract_text(value: str | None) -> str:
    if not value:
        return ""
    try:
        parsed = json.loads(value)
    except json.JSONDecodeError:
        return value
    chunks: list[str] = []

    def walk(item: object) -> None:
        if isinstance(item, str):
            chunks.append(item)
        elif isinstance(item, list):
            for child in item:
                walk(child)
        elif isinstance(item, dict):
            for child in item.values():
                walk(child)

    walk(parsed)
    return " ".join(chunks)


def _snippet(text: str, query: str) -> str:
    collapsed = re.sub(r"\s+", " ", text).strip()
    if not collapsed:
        return ""
    normalized_text = collapsed.casefold()
    normalized_query = _normalize(query)
    if not normalized_query:
        return collapsed[:180]
    index = normalized_text.find(normalized_query)
    if index < 0:
        return collapsed[:180]
    start = max(0, index - SNIPPET_RADIUS)
    end = min(len(collapsed), index + len(normalized_query) + SNIPPET_RADIUS)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(collapsed) else ""
    return f"{prefix}{collapsed[start:end].strip()}{suffix}"


def _score_text(
    query: str,
    text: str | None,
    field: SearchMatchField,
    *,
    title: bool = False,
    exact_score: int = BODY_SCORE,
) -> tuple[int, set[SearchMatchField]]:
    normalized_query = _normalize(query)
    normalized_text = _normalize(text)
    if not normalized_query or not normalized_text:
        return 0, set()

    if title:
        if normalized_text == normalized_query:
            return TITLE_EXACT_SCORE, {field}
        if normalized_text.startswith(normalized_query):
            return TITLE_PREFIX_SCORE, {field}
        if normalized_query in normalized_text or _tokens(normalized_query).intersection(_tokens(normalized_text)):
            return TITLE_SUBSTRING_SCORE, {field}
        return 0, set()

    if normalized_query in normalized_text or _tokens(normalized_query).intersection(_tokens(normalized_text)):
        return exact_score, {field}
    return 0, set()


def _recency_score(value: datetime | str | None) -> int:
    parsed = _parse_dt(value)
    if parsed is None:
        return 0
    age_days = max(0.0, (datetime.now(timezone.utc) - parsed).total_seconds() / 86400)
    return max(0, min(MAX_RECENCY_SCORE, round(MAX_RECENCY_SCORE / (1 + math.log1p(age_days)))))


def _date_proximity_score(value: datetime | str | None) -> int:
    parsed = _parse_dt(value)
    if parsed is None:
        return 0
    distance_days = abs((parsed - datetime.now(timezone.utc)).total_seconds()) / 86400
    if distance_days > 30:
        return 0
    return max(0, min(MAX_DATE_PROXIMITY_SCORE, round(MAX_DATE_PROXIMITY_SCORE / (1 + distance_days / 7))))


def _candidate_limit(limit: int) -> int:
    return min(MAX_CANDIDATES_PER_SOURCE, max(limit * 4, limit, 25))


def _like_query(query: str) -> str:
    return f"%{query}%"


def _query_predicate(query: str, *columns: object):
    normalized_query = _normalize(query)
    if not normalized_query:
        return None
    like_value = _like_query(normalized_query)
    return or_(*(column.ilike(like_value) for column in columns))


def _tag_exists_predicate(
    *,
    vault_id: UUID,
    entity_type: str,
    entity_id_column: object,
    tag_id: UUID | None = None,
    query: str | None = None,
):
    conditions = [
        EntityTag.tag_id == Tag.id,
        EntityTag.entity_type == entity_type,
        EntityTag.entity_id == entity_id_column,
        EntityTag.is_deleted.is_(False),
        Tag.vault_id == vault_id,
        Tag.is_deleted.is_(False),
    ]
    if tag_id is not None:
        conditions.append(Tag.id == tag_id)
    normalized_query = _normalize(query)
    if normalized_query:
        conditions.append(Tag.name.ilike(_like_query(normalized_query)))
    return exists().where(and_(*conditions))


def _apply_date_filters(stmt, column: object, start: str | datetime | None, end: str | datetime | None):
    if start is not None:
        stmt = stmt.where(column >= start)
    if end is not None:
        stmt = stmt.where(column <= end)
    return stmt


def _parse_entity_types(raw_types: list[str] | None) -> set[SearchEntityType] | None:
    if not raw_types:
        return None
    parsed: set[SearchEntityType] = set()
    for raw_value in raw_types:
        for value in raw_value.split(","):
            normalized = value.strip()
            if not normalized:
                continue
            if normalized not in SEARCH_TYPES:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Unsupported entity_type: {normalized}.",
                )
            parsed.add(normalized)  # type: ignore[arg-type]
    return parsed


def _add_result(
    results: list[SearchResult],
    *,
    query: str,
    entity_type: SearchEntityType,
    entity_id: UUID,
    vault_id: UUID,
    source_module: SearchSourceModule,
    title: str,
    text_fields: list[tuple[str | None, SearchMatchField, int]],
    last_modified: datetime | str,
    revision: str,
    tags: list[str],
    parent: SearchResultParent | None = None,
    metadata: SearchResultMetadata | None = None,
    score_title: bool = True,
    title_boost: bool = False,
    structured_boost: bool = False,
    date_boost_value: datetime | str | None = None,
) -> None:
    score = 0
    match_fields: set[SearchMatchField] = set()

    if score_title:
        title_score, title_fields = _score_text(query, title, "title", title=True)
        score += title_score
        match_fields.update(title_fields)

    for text, field, field_score in text_fields:
        field_points, fields = _score_text(query, text, field, exact_score=field_score)
        score += field_points
        match_fields.update(fields)

    for tag in tags:
        tag_score, fields = _score_text(query, tag, "tag", exact_score=TAG_SCORE)
        score += tag_score
        match_fields.update(fields)

    if title_boost:
        score += PINNED_SCORE
    if structured_boost:
        score += STRUCTURED_SCORE
    if score == 0 and _normalize(query):
        return

    score += _recency_score(last_modified)
    if date_boost_value is not None:
        score += _date_proximity_score(date_boost_value)

    snippet_text = " ".join(text for text, _, _ in text_fields if text) or title
    result_metadata = metadata or SearchResultMetadata()
    result_metadata.tags = tags
    results.append(
        SearchResult(
            entity_type=entity_type,
            entity_id=str(entity_id),
            vault_id=str(vault_id),
            source_module=source_module,
            title=title or "Untitled",
            snippet=_snippet(snippet_text, query),
            score=score,
            match_fields=sorted(match_fields),
            last_modified=_to_iso(last_modified),
            revision=revision,
            parent=parent,
            metadata=result_metadata,
        )
    )


async def _load_tag_map(
    db: AsyncSession,
    vault_id: UUID,
    entity_keys: set[tuple[str, UUID]],
) -> tuple[dict[tuple[str, UUID], list[str]], dict[tuple[str, UUID], set[UUID]]]:
    if not entity_keys:
        return {}, {}

    entity_predicates = []
    for entity_type in sorted({key[0] for key in entity_keys}):
        ids = [entity_id for key_type, entity_id in entity_keys if key_type == entity_type]
        entity_predicates.append(
            and_(
                EntityTag.entity_type == entity_type,
                EntityTag.entity_id.in_(ids),
            )
        )

    stmt = (
        select(EntityTag, Tag)
        .join(Tag, Tag.id == EntityTag.tag_id)
        .where(
            Tag.vault_id == vault_id,
            Tag.is_deleted.is_(False),
            EntityTag.is_deleted.is_(False),
            or_(*entity_predicates),
        )
    )
    rows = (await db.execute(stmt)).all()
    names: dict[tuple[str, UUID], list[str]] = {}
    ids: dict[tuple[str, UUID], set[UUID]] = {}
    for entity_tag, tag in rows:
        key = (entity_tag.entity_type, entity_tag.entity_id)
        names.setdefault(key, []).append(tag.name)
        ids.setdefault(key, set()).add(tag.id)
    return names, ids


async def _load_folder_names(db: AsyncSession, folder_ids: set[UUID]) -> dict[UUID, str]:
    if not folder_ids:
        return {}
    folders = (
        await db.execute(
            select(Folder).where(
                Folder.id.in_(folder_ids),
                Folder.is_deleted.is_(False),
            )
        )
    ).scalars().all()
    return {folder.id: folder.name for folder in folders}


async def _load_collection_names(db: AsyncSession, collection_ids: set[UUID]) -> dict[UUID, str]:
    if not collection_ids:
        return {}
    collections = (
        await db.execute(
            select(QuestCollection).where(
                QuestCollection.id.in_(collection_ids),
                QuestCollection.is_deleted.is_(False),
            )
        )
    ).scalars().all()
    return {collection.id: collection.name for collection in collections}


@router.get("/vaults/{vault_id}/search", response_model=SearchResponse)
async def search_vault(
    vault_id: UUID,
    response: Response,
    query: str = Query(default="", max_length=200),
    entity_type: list[str] | None = Query(default=None),
    tag_id: UUID | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    start: str | None = Query(default=None),
    end: str | None = Query(default=None),
    limit: int = Query(default=DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
    target_id: UUID | None = Query(default=None),
    validate_result: list[str] | None = Query(default=None, max_length=MAX_LIMIT),
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> SearchResponse:
    response.headers["Cache-Control"] = "private, no-store"
    entity_types = _parse_entity_types(entity_type)
    if target_id is not None and (entity_types is None or len(entity_types) != 1):
        raise HTTPException(422, "Choose the exact type of search result to open.")
    targets: dict[str, set[UUID]] = {}
    if validate_result is not None:
        if target_id is not None or len(validate_result) > limit:
            raise HTTPException(422, "Choose one bounded set of search results to check.")
        for selected in validate_result:
            try:
                kind, entity_id = selected.split(":", maxsplit=1)
                if len(selected) != len(kind) + 37 or kind not in SEARCH_TYPES:
                    raise ValueError
                targets.setdefault(kind, set()).add(UUID(entity_id))
            except ValueError:
                raise HTTPException(422, "Choose valid search result identities.") from None
        requested = _parse_entity_types(list(targets))
        entity_types = requested if entity_types is None else entity_types & requested
    normalized_query = _normalize(query)
    if not normalized_query and not entity_types and tag_id is None and status_filter is None and start is None and end is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="query or at least one filter is required.",
        )

    owned_browser = False
    browser = has_browser_authority(db)
    try:
        if browser:
            await db.execute(text("SET LOCAL lock_timeout = '2s'"))
            await db.execute(text("SET LOCAL statement_timeout = '5s'"))
        shared = await opt_in_web_vault(db, vault_id, user_id)
        if shared is None:
            vault = (await db.execute(select(Vault.vault_type).where(
                Vault.id == vault_id, Vault.user_id == user_id, Vault.is_deleted.is_(False),
            ))).scalar_one_or_none()
            if vault is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
            owned_browser = vault == "cloud" and browser
            if owned_browser:
                await require_web_vault(db, vault_id, user_id, stable_read=True)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Search authority could not be verified. Try again.") from None
    if shared is not None:
        shared_types: set[SearchEntityType] = {"page", "block"}
        entity_types = shared_types if entity_types is None else entity_types & shared_types

    current_page = Page.is_deleted.is_(False)
    if owned_browser:
        archived_record = exists(
            select(DatabankRecord.page_id)
            .join(DatabankCollection, DatabankCollection.id == DatabankRecord.collection_id)
            .where(DatabankRecord.vault_id == vault_id, DatabankRecord.page_id == Page.id,
                   DatabankCollection.vault_id == vault_id, DatabankCollection.is_deleted.is_(True))
        )
        current_page = and_(current_page, ~archived_record)

    per_source_limit = _candidate_limit(limit)
    results: list[SearchResult] = []
    tag_entity_keys: set[tuple[str, UUID]] = set()
    page_candidates: list[Page] = []
    block_candidates: list[tuple[Block, Page]] = []
    quest_candidates: list[Quest] = []
    capture_candidates: list[tuple[CaptureItem, str | None]] = []
    event_candidates: list[CalendarEvent] = []
    time_block_candidates: list[TimeBlock] = []
    folder_ids: set[UUID] = set()
    collection_ids: set[UUID] = set()

    if entity_types is None or "page" in entity_types:
        if status_filter is None:
            page_stmt = select(Page).where(Page.vault_id == vault_id, current_page)
            text_predicate = _query_predicate(query, Page.title)
            folder_match = exists().where(
                and_(
                    Folder.id == Page.folder_id,
                    Folder.vault_id == vault_id,
                    Folder.is_deleted.is_(False),
                    Folder.name.ilike(_like_query(normalized_query)),
                )
            )
            if text_predicate is not None:
                page_stmt = page_stmt.where(
                    or_(
                        text_predicate,
                        folder_match,
                        _tag_exists_predicate(
                            vault_id=vault_id,
                            entity_type="page",
                            entity_id_column=Page.id,
                            query=query,
                        ),
                    )
                )
            if tag_id is not None:
                page_stmt = page_stmt.where(
                    _tag_exists_predicate(
                        vault_id=vault_id,
                        entity_type="page",
                        entity_id_column=Page.id,
                        tag_id=tag_id,
                    )
                )
            page_stmt = _apply_date_filters(page_stmt, Page.updated_at, start, end)
            if target_id is not None:
                page_stmt = page_stmt.where(Page.id == target_id)
            elif validate_result is not None:
                page_stmt = page_stmt.where(Page.id.in_(targets.get("page", ())))
            page_stmt = page_stmt.order_by(Page.updated_at.desc()).limit(per_source_limit)
            page_candidates = (await db.execute(page_stmt)).scalars().all()
            tag_entity_keys.update(("page", page.id) for page in page_candidates)
            folder_ids.update(page.folder_id for page in page_candidates if page.folder_id is not None)

    if entity_types is None or "block" in entity_types:
        if status_filter is None:
            block_stmt = (
                select(Block, Page)
                .join(Page, Page.id == Block.page_id)
                .where(
                    Page.vault_id == vault_id,
                    current_page,
                    Block.is_deleted.is_(False),
                )
            )
            text_predicate = _query_predicate(query, cast(Block.content, String), cast(Block.properties, String))
            if text_predicate is not None:
                block_stmt = block_stmt.where(text_predicate)
            if tag_id is not None:
                block_stmt = block_stmt.where(
                    _tag_exists_predicate(
                        vault_id=vault_id,
                        entity_type="page",
                        entity_id_column=Page.id,
                        tag_id=tag_id,
                    )
                )
            block_stmt = _apply_date_filters(block_stmt, Block.updated_at, start, end)
            if target_id is not None:
                block_stmt = block_stmt.where(Block.id == target_id)
            elif validate_result is not None:
                block_stmt = block_stmt.where(Block.id.in_(targets.get("block", ())))
            block_stmt = block_stmt.order_by(Block.updated_at.desc()).limit(per_source_limit)
            block_candidates = (await db.execute(block_stmt)).all()
            tag_entity_keys.update(("page", page.id) for _, page in block_candidates)
            folder_ids.update(page.folder_id for _, page in block_candidates if page.folder_id is not None)

    if entity_types is None or "quest" in entity_types:
        quest_stmt = select(Quest).where(Quest.vault_id == vault_id, Quest.is_deleted.is_(False))
        text_predicate = _query_predicate(
            query,
            Quest.title,
            Quest.description,
            Quest.status,
            Quest.priority,
            Quest.category,
            Quest.rrule,
        )
        collection_match = exists().where(
            and_(
                QuestCollection.id == Quest.collection_id,
                QuestCollection.vault_id == vault_id,
                QuestCollection.is_deleted.is_(False),
                QuestCollection.name.ilike(_like_query(normalized_query)),
            )
        )
        subtask_match = exists().where(
            and_(
                QuestSubtask.quest_id == Quest.id,
                QuestSubtask.is_deleted.is_(False),
                QuestSubtask.title.ilike(_like_query(normalized_query)),
            )
        )
        if text_predicate is not None:
            quest_stmt = quest_stmt.where(
                or_(
                    text_predicate,
                    collection_match,
                    subtask_match,
                    _tag_exists_predicate(
                        vault_id=vault_id,
                        entity_type="quest",
                        entity_id_column=Quest.id,
                        query=query,
                    ),
                )
            )
        if status_filter is not None:
            quest_stmt = quest_stmt.where(Quest.status == status_filter)
        if tag_id is not None:
            quest_stmt = quest_stmt.where(
                _tag_exists_predicate(
                    vault_id=vault_id,
                    entity_type="quest",
                    entity_id_column=Quest.id,
                    tag_id=tag_id,
                )
            )
        quest_date_column = Quest.due_date if start is not None or end is not None else Quest.updated_at
        quest_stmt = _apply_date_filters(quest_stmt, quest_date_column, start, end)
        if target_id is not None:
            quest_stmt = quest_stmt.where(Quest.id == target_id)
        elif validate_result is not None:
            quest_stmt = quest_stmt.where(Quest.id.in_(targets.get("quest", ())))
        quest_stmt = quest_stmt.order_by(Quest.updated_at.desc()).limit(per_source_limit)
        quest_candidates = (await db.execute(quest_stmt)).scalars().all()
        tag_entity_keys.update(("quest", quest.id) for quest in quest_candidates)
        collection_ids.update(quest.collection_id for quest in quest_candidates if quest.collection_id is not None)

    if (entity_types is None or "q_card" in entity_types) and status_filter is None and (tag_id is None or owned_browser):
        category = aliased(Tag)
        capture_stmt = select(CaptureItem, category.name).outerjoin(category, and_(
            category.id == CaptureItem.category_id, category.vault_id == vault_id, category.is_deleted.is_(False),
        )).where(
            CaptureItem.user_id == user_id,
            CaptureItem.vault_id == vault_id,
            CaptureItem.is_deleted.is_(False),
        )
        text_predicate = _query_predicate(
            query,
            CaptureItem.title,
            CaptureItem.body,
            CaptureItem.audio_transcription,
            CaptureItem.source,
            CaptureItem.color,
            category.name,
        )
        if text_predicate is not None:
            if owned_browser:
                text_predicate = or_(text_predicate, _tag_exists_predicate(
                    vault_id=vault_id, entity_type="q_card", entity_id_column=CaptureItem.id, query=query,
                ))
            capture_stmt = capture_stmt.where(text_predicate)
        if tag_id is not None:
            capture_stmt = capture_stmt.where(_tag_exists_predicate(
                vault_id=vault_id, entity_type="q_card", entity_id_column=CaptureItem.id, tag_id=tag_id,
            ))
        capture_stmt = _apply_date_filters(capture_stmt, CaptureItem.updated_at, start, end)
        if target_id is not None:
            capture_stmt = capture_stmt.where(CaptureItem.id == target_id)
        elif validate_result is not None:
            capture_stmt = capture_stmt.where(CaptureItem.id.in_(targets.get("q_card", ())))
        capture_stmt = capture_stmt.order_by(CaptureItem.updated_at.desc()).limit(per_source_limit)
        capture_candidates = (await db.execute(capture_stmt)).all()
        if owned_browser:
            tag_entity_keys.update(("q_card", capture.id) for capture, _ in capture_candidates)

    if entity_types is None or "calendar_event" in entity_types:
        if status_filter is None:
            event_stmt = select(CalendarEvent).where(
                CalendarEvent.vault_id == vault_id,
                CalendarEvent.is_deleted.is_(False),
            )
            text_predicate = _query_predicate(
                query,
                CalendarEvent.title,
                CalendarEvent.description,
                CalendarEvent.location,
                CalendarEvent.recurrence_rule,
                CalendarEvent.timezone,
            )
            if text_predicate is not None:
                event_stmt = event_stmt.where(
                    or_(
                        text_predicate,
                        _tag_exists_predicate(
                            vault_id=vault_id,
                            entity_type="calendar_event",
                            entity_id_column=CalendarEvent.id,
                            query=query,
                        ),
                    )
                )
            if tag_id is not None:
                event_stmt = event_stmt.where(
                    _tag_exists_predicate(
                        vault_id=vault_id,
                        entity_type="calendar_event",
                        entity_id_column=CalendarEvent.id,
                        tag_id=tag_id,
                    )
                )
            event_stmt = _apply_date_filters(event_stmt, CalendarEvent.start_time, start, end)
            if target_id is not None:
                event_stmt = event_stmt.where(CalendarEvent.id == target_id)
            elif validate_result is not None:
                event_stmt = event_stmt.where(CalendarEvent.id.in_(targets.get("calendar_event", ())))
            event_stmt = event_stmt.order_by(CalendarEvent.updated_at.desc()).limit(per_source_limit)
            event_candidates = (await db.execute(event_stmt)).scalars().all()
            tag_entity_keys.update(("calendar_event", event.id) for event in event_candidates)

    if owned_browser and (entity_types is None or "time_block" in entity_types) and tag_id is None and status_filter is None:
        time_block_stmt = select(TimeBlock).where(TimeBlock.vault_id == vault_id, TimeBlock.is_deleted.is_(False))
        predicate = _query_predicate(query, TimeBlock.title, TimeBlock.notes)
        if predicate is not None:
            time_block_stmt = time_block_stmt.where(predicate)
        if start is not None or end is not None:
            try:
                lower, upper = _parse_dt(start), _parse_dt(end)
            except OverflowError:
                raise HTTPException(422, "Choose valid dates for time block search.") from None
            if (start is not None and lower is None) or (end is not None and upper is None):
                raise HTTPException(422, "Choose valid dates for time block search.")
            time_block_stmt = _apply_date_filters(time_block_stmt, stored_aware_timestamp(TimeBlock.start_time), lower, upper)
        if target_id is not None:
            time_block_stmt = time_block_stmt.where(TimeBlock.id == target_id)
        elif validate_result is not None:
            time_block_stmt = time_block_stmt.where(TimeBlock.id.in_(targets.get("time_block", ())))
        time_block_stmt = time_block_stmt.order_by(TimeBlock.updated_at.desc(), TimeBlock.id).limit(per_source_limit)
        time_block_candidates = (await db.execute(time_block_stmt)).scalars().all()

    tag_names_by_entity, _ = await _load_tag_map(db, vault_id, tag_entity_keys)
    folder_names = await _load_folder_names(db, folder_ids)
    collection_names = await _load_collection_names(db, collection_ids)

    for page in page_candidates:
            folder_name = folder_names.get(page.folder_id) if page.folder_id else None
            tags = tag_names_by_entity.get(("page", page.id), [])
            _add_result(
                results,
                query=query,
                entity_type="page",
                entity_id=page.id,
                vault_id=vault_id,
                source_module="pages",
                title=page.title,
                text_fields=[(folder_name, "folder", CONTAINER_SCORE)] if folder_name else [],
                last_modified=page.updated_at,
                revision=page.hlc_timestamp,
                tags=tags,
                metadata=SearchResultMetadata(
                    folder_id=str(page.folder_id) if page.folder_id else None,
                    is_pinned=page.is_pinned,
                    exclude_from_ai=page.exclude_from_ai,
                ),
                title_boost=page.is_pinned,
            )

    for block, page in block_candidates:
            block_text = _extract_text(block.content)
            tags = tag_names_by_entity.get(("page", page.id), [])
            _add_result(
                results,
                query=query,
                entity_type="block",
                entity_id=block.id,
                vault_id=vault_id,
                source_module="pages",
                title=page.title,
                text_fields=[(block_text, "block_content", BODY_SCORE)],
                last_modified=block.updated_at,
                revision=block.hlc_timestamp,
                tags=tags,
                parent=SearchResultParent(entity_type="page", entity_id=str(page.id), title=page.title, revision=page.hlc_timestamp),
                metadata=SearchResultMetadata(
                    folder_id=str(page.folder_id) if page.folder_id else None,
                    is_pinned=page.is_pinned,
                    exclude_from_ai=page.exclude_from_ai,
                ),
                score_title=False,
            )

    quest_subtasks: dict[UUID, list[str]] = {}
    quest_ids = {quest.id for quest in quest_candidates}
    if quest_ids:
        subtasks = (
            await db.execute(
                select(QuestSubtask).where(
                    QuestSubtask.quest_id.in_(quest_ids),
                    QuestSubtask.is_deleted.is_(False),
                )
            )
        ).scalars().all()
        for subtask in subtasks:
            quest_subtasks.setdefault(subtask.quest_id, []).append(subtask.title)

    for quest in quest_candidates:
            collection_name = collection_names.get(quest.collection_id) if quest.collection_id else None
            tags = tag_names_by_entity.get(("quest", quest.id), [])
            text_fields: list[tuple[str | None, SearchMatchField, int]] = [
                (quest.description, "description", BODY_SCORE),
                (" ".join(quest_subtasks.get(quest.id, [])), "subtask_title", SECONDARY_TEXT_SCORE),
            ]
            if collection_name:
                text_fields.append((collection_name, "collection", CONTAINER_SCORE))
            text_fields.extend(
                [
                    (quest.status, "description", STRUCTURED_SCORE),
                    (quest.priority, "description", STRUCTURED_SCORE),
                ]
            )
            _add_result(
                results,
                query=query,
                entity_type="quest",
                entity_id=quest.id,
                vault_id=vault_id,
                source_module="quests",
                title=quest.title,
                text_fields=text_fields,
                last_modified=quest.updated_at,
                revision=quest.hlc_timestamp,
                tags=tags,
                parent=(
                    SearchResultParent(
                        entity_type="quest_collection",
                        entity_id=str(quest.collection_id),
                        title=collection_name,
                    )
                    if quest.collection_id and collection_name
                    else None
                ),
                metadata=SearchResultMetadata(
                    collection_id=str(quest.collection_id) if quest.collection_id else None,
                    status=quest.status,
                    priority=quest.priority,
                    due_date=_to_iso(quest.due_date) if quest.due_date else None,
                    is_pinned=quest.is_pinned,
                    is_starred=quest.is_starred,
                    exclude_from_ai=quest.exclude_from_ai,
                ),
                title_boost=quest.is_pinned or quest.is_starred,
                structured_boost=status_filter is not None and quest.status == status_filter,
                date_boost_value=quest.due_date,
            )

    for capture, category_name in capture_candidates:
            _add_result(
                results,
                query=query,
                entity_type="q_card",
                entity_id=capture.id,
                vault_id=vault_id,
                source_module="q_cards",
                title=capture.title,
                text_fields=[
                    (capture.body, "body", BODY_SCORE),
                    (category_name, "category", SECONDARY_TEXT_SCORE),
                    (capture.audio_transcription, "audio_transcription", SECONDARY_TEXT_SCORE),
                ],
                last_modified=capture.updated_at,
                revision=capture.hlc_timestamp,
                tags=tag_names_by_entity.get(("q_card", capture.id), []),
                metadata=SearchResultMetadata(
                    is_pinned=capture.is_pinned,
                    is_triaged=capture.is_triaged,
                ),
                title_boost=capture.is_pinned,
            )

    for event in event_candidates:
            tags = tag_names_by_entity.get(("calendar_event", event.id), [])
            _add_result(
                results,
                query=query,
                entity_type="calendar_event",
                entity_id=event.id,
                vault_id=vault_id,
                source_module="calendar",
                title=event.title,
                text_fields=[
                    (event.description, "description", BODY_SCORE),
                    (event.location, "location", SECONDARY_TEXT_SCORE),
                    (event.recurrence_rule, "recurrence_rule", STRUCTURED_SCORE),
                ],
                last_modified=event.updated_at,
                revision=event.hlc_timestamp,
                tags=tags,
                metadata=SearchResultMetadata(
                    start_time=event.start_time,
                    end_time=event.end_time,
                    exclude_from_ai=event.exclude_from_ai,
                ),
                date_boost_value=event.start_time,
            )

    for block in time_block_candidates:
        _add_result(
            results,
            query=query,
            entity_type="time_block",
            entity_id=block.id,
            vault_id=vault_id,
            source_module="calendar",
            title=block.title,
            text_fields=[(block.notes, "body", BODY_SCORE)],
            last_modified=block.updated_at,
            revision=block.hlc_timestamp,
            tags=[],
            metadata=SearchResultMetadata(
                status="completed" if block.is_completed else "scheduled",
                start_time=block.start_time,
                end_time=block.end_time,
            ),
            date_boost_value=block.start_time,
        )

    results.sort(
        key=lambda item: (
            -item.score,
            "title" not in item.match_fields,
            not (item.metadata.is_pinned or item.metadata.is_starred),
            -(_parse_dt(item.last_modified) or datetime.min.replace(tzinfo=timezone.utc)).timestamp(),
            item.entity_type,
            item.entity_id,
        )
    )
    limited_results = results[:limit]
    return SearchResponse(query=query, total=len(results), results=limited_results)
