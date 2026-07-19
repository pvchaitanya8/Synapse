"""Synix conversation and message API endpoints.

Provides conversation history reads with citation sources attached to
assistant messages, fulfilling the 'Trust Through Citation' promise.
"""

import json
import re
from datetime import datetime, timedelta, timezone
from time import perf_counter
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import String, cast, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.config import settings
from backend.db.models import (
    Block,
    CalendarEvent,
    CaptureItem,
    KnowledgeGraphEdge,
    Page,
    Quest,
    SynixConversation,
    SynixMessageRow,
    TimeBlock,
    Vault,
)
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    tags=["synix"],
    dependencies=[Depends(set_rls_context)],
)


# ── Response Schemas ──


class PageRefResponse(BaseModel):
    entity_type: str
    entity_id: str
    page_id: str
    page_title: str
    block_id: str | None = None
    excerpt: str
    range: dict[str, int] | None = None
    label: str | None = None


class SynixMessageResponse(BaseModel):
    id: str
    conversation_id: str
    role: str
    content: str
    token_count: int | None = None
    latency_ms: int | None = None
    sources: list[PageRefResponse]
    created_at: str


class SynixConversationResponse(BaseModel):
    id: str
    user_id: str
    title: str
    model_id: str
    system_prompt: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class ConversationWithMessagesResponse(BaseModel):
    conversation: SynixConversationResponse
    messages: list[SynixMessageResponse]


class SynixConversationCreateRequest(BaseModel):
    title: str | None = None


class SynixChatRequest(BaseModel):
    vault_id: UUID
    content: str


class SynixSendResponse(BaseModel):
    conversation: SynixConversationResponse
    messages: list[SynixMessageResponse]


class SynixToolContractResponse(BaseModel):
    name: str
    side_effect: str
    lld8_category: str
    requires_review: bool


class SynixProviderStatusResponse(BaseModel):
    status: str
    provider: str
    model: str
    mode: str
    reason: str | None = None


class SynixAgentStepResponse(BaseModel):
    id: str
    label: str
    status: str
    detail: str


class SynixReviewActionResponse(BaseModel):
    id: str
    type: str
    label: str
    rationale: str
    confidence: float
    payload: dict[str, object]
    status: str
    created_at: str


class SynixAgentResponse(BaseModel):
    conversation: SynixConversationResponse
    messages: list[SynixMessageResponse]
    answer: str
    sources: list[PageRefResponse]
    steps: list[SynixAgentStepResponse]
    review_actions: list[SynixReviewActionResponse]
    unavailable_capabilities: list[str]
    latency_ms: int
    provider: str
    model: str


ALLOWED_SYNIX_TOOLS: tuple[SynixToolContractResponse, ...] = (
    SynixToolContractResponse(
        name="create_quest",
        side_effect="durable_write",
        lld8_category="Create reviewed Quest draft",
        requires_review=True,
    ),
    SynixToolContractResponse(
        name="create_time_block",
        side_effect="durable_write",
        lld8_category="Create reviewed Time Block draft",
        requires_review=True,
    ),
    SynixToolContractResponse(
        name="create_calendar_event",
        side_effect="durable_write",
        lld8_category="Create reviewed Calendar event draft",
        requires_review=True,
    ),
    SynixToolContractResponse(
        name="search_pages",
        side_effect="read",
        lld8_category="Search allowed content",
        requires_review=False,
    ),
    SynixToolContractResponse(
        name="search_quests",
        side_effect="read",
        lld8_category="Search AI-eligible quests",
        requires_review=False,
    ),
    SynixToolContractResponse(
        name="search_captures",
        side_effect="read",
        lld8_category="Search synced Q Cards",
        requires_review=False,
    ),
    SynixToolContractResponse(
        name="search_calendar",
        side_effect="read",
        lld8_category="Search AI-eligible calendar context",
        requires_review=False,
    ),
    SynixToolContractResponse(
        name="search_knowledge_graph",
        side_effect="read",
        lld8_category="Search vault graph links",
        requires_review=False,
    ),
    SynixToolContractResponse(
        name="add_tag",
        side_effect="durable_write",
        lld8_category="Add reviewed tags where the target module allows it",
        requires_review=True,
    ),
    SynixToolContractResponse(
        name="create_capture",
        side_effect="durable_write",
        lld8_category="Create reviewed Q Card draft",
        requires_review=True,
    ),
    SynixToolContractResponse(
        name="create_knowledge_graph_link",
        side_effect="durable_write",
        lld8_category="Create reviewed Knowledge Graph link draft",
        requires_review=True,
    ),
)


# ── Helpers ──


MAX_MOBILE_CHAT_PROMPT_CHARS = 2000
MAX_MOBILE_CHAT_SOURCES = 5
MAX_AGENT_CONTEXT_ITEMS = 18
MAX_AGENT_PROMPT_CHARS = 4000
SNIPPET_RADIUS = 100
TOKEN_PATTERN = re.compile(r"\w+")
REVIEW_ACTION_TYPES = {
    "create_quest",
    "create_time_block",
    "create_calendar_event",
    "create_capture",
    "create_knowledge_graph_link",
}
READ_TOOL_NAMES = {
    "search_pages",
    "search_quests",
    "search_captures",
    "search_calendar",
    "search_knowledge_graph",
}
MOBILE_CHAT_COMMAND_PREFIX = re.compile(
    r"^(?:please\s+)?(?:find|search(?:\s+for)?|show(?:\s+me)?|look\s+up|lookup|tell\s+me\s+about|"
    r"summarize|what(?:'s|\s+is)|where\s+is|do\s+we\s+have)\s+",
    re.IGNORECASE,
)
MOBILE_CHAT_STOPWORDS = {
    "about",
    "again",
    "find",
    "for",
    "from",
    "have",
    "look",
    "please",
    "search",
    "show",
    "summarize",
    "tell",
    "that",
    "the",
    "this",
    "what",
    "where",
    "with",
}


def _provider_status() -> SynixProviderStatusResponse:
    if settings.gemini_api_key.strip():
        return SynixProviderStatusResponse(
            status="ready",
            provider="gemini",
            model=settings.gemini_model,
            mode="live",
        )
    if settings.llm_mock_enabled:
        return SynixProviderStatusResponse(
            status="ready",
            provider="mock",
            model="synix-deterministic-mock",
            mode="mock",
            reason="LLM_MOCK_ENABLED is true; responses are deterministic and review-gated.",
        )
    return SynixProviderStatusResponse(
        status="unavailable",
        provider="none",
        model=settings.gemini_model,
        mode="unconfigured",
        reason="Set GEMINI_API_KEY for live Synix or LLM_MOCK_ENABLED=true for deterministic dev mode.",
    )


def _to_conversation_response(conv: SynixConversation) -> SynixConversationResponse:
    return SynixConversationResponse(
        id=str(conv.id),
        user_id=str(conv.user_id),
        title=conv.title,
        model_id=conv.model_id,
        system_prompt=conv.system_prompt,
        hlc_timestamp=conv.hlc_timestamp,
        is_deleted=conv.is_deleted,
        created_at=conv.created_at.isoformat(),
        updated_at=conv.updated_at.isoformat(),
    )


def _parse_sources_json(raw: str | None) -> list[PageRefResponse]:
    """Parse stored citation sources into structured, navigable references.

    Synix has emitted both the legacy PageRef shape and the LLD_8 citation
    source shape. This normalizer accepts both, filters malformed entries, and
    returns only sources the desktop can navigate to.
    """
    if not raw:
        return []

    try:
        sources = json.loads(raw) if isinstance(raw, str) else raw
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(sources, list):
        return []

    result: list[PageRefResponse] = []
    seen: set[tuple[str, str, str | None]] = set()
    for src in sources:
        if not isinstance(src, dict):
            continue

        normalized = _normalize_source(src)
        if normalized is None:
            continue

        key = (normalized.entity_type, normalized.entity_id, normalized.block_id)
        if key in seen:
            continue
        seen.add(key)
        result.append(normalized)

    return result


def _normalize_source(src: dict[str, object]) -> PageRefResponse | None:
    entity_type = _clean_string(src.get("entity_type")) or (
        "block" if _clean_string(src.get("block_id")) else "page"
    )
    block_id = _clean_string(src.get("block_id"))
    entity_id = _clean_string(src.get("entity_id")) or block_id or _clean_string(src.get("page_id"))
    page_id = _clean_string(src.get("page_id"))
    if not page_id and entity_type == "page":
        page_id = entity_id
    if not entity_id or not page_id:
        return None

    page_title = (
        _clean_string(src.get("page_title"))
        or _clean_string(src.get("label"))
        or "Untitled"
    )
    excerpt = _clean_string(src.get("excerpt")) or ""
    label = _clean_string(src.get("label")) or page_title

    return PageRefResponse(
        entity_type=entity_type,
        entity_id=entity_id,
        page_id=page_id,
        page_title=page_title,
        block_id=block_id,
        excerpt=excerpt,
        range=_normalize_range(src.get("range")),
        label=label,
    )


def _clean_string(value: object) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _clean_title(value: str | None) -> str:
    title = re.sub(r"\s+", " ", (value or "").strip())
    return title[:80] if title else "New Chat"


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
    normalized_query = re.sub(r"\s+", " ", query.strip().casefold())
    index = normalized_text.find(normalized_query) if normalized_query else -1
    if index < 0:
        for token in TOKEN_PATTERN.findall(normalized_query):
            index = normalized_text.find(token)
            if index >= 0:
                break

    if index < 0:
        return collapsed[:220]

    start = max(0, index - SNIPPET_RADIUS)
    end = min(len(collapsed), index + len(normalized_query) + SNIPPET_RADIUS)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(collapsed) else ""
    return f"{prefix}{collapsed[start:end].strip()}{suffix}"


def _like_value(value: str) -> str:
    return f"%{value.strip().casefold()}%"


def _mobile_chat_search_terms(prompt: str) -> list[str]:
    normalized = re.sub(r"\s+", " ", prompt).strip(" \t\r\n?!.,;:")
    if not normalized:
        return []

    cleaned = MOBILE_CHAT_COMMAND_PREFIX.sub("", normalized).strip(" \t\r\n?!.,;:")
    terms: list[str] = []
    seen: set[str] = set()

    for candidate in (cleaned, normalized):
        folded = candidate.casefold()
        if len(folded) >= 2 and folded not in seen:
            seen.add(folded)
            terms.append(candidate)

    for token in TOKEN_PATTERN.findall(cleaned.casefold()):
        if len(token) <= 2 or token in MOBILE_CHAT_STOPWORDS or token in seen:
            continue
        seen.add(token)
        terms.append(token)
        if len(terms) >= 8:
            break

    return terms


def _normalize_range(value: object) -> dict[str, int] | None:
    if not isinstance(value, dict):
        return None
    start = value.get("start")
    end = value.get("end")
    if not isinstance(start, int) or not isinstance(end, int) or start < 0 or end < start:
        return None
    return {"start": start, "end": end}


async def _get_allowed_source_page_ids(
    db: AsyncSession,
    sources: list[PageRefResponse],
) -> set[str]:
    """Return page IDs Synix is allowed to cite from a full response payload."""
    page_ids_by_source_id: dict[str, UUID] = {}
    for source in sources:
        try:
            page_ids_by_source_id[source.page_id] = UUID(source.page_id)
        except ValueError:
            continue

    if not page_ids_by_source_id:
        return set()

    page_ids = list(page_ids_by_source_id.values())
    stmt = (
        select(Page.id)
        .join(Vault, Page.vault_id == Vault.id)
        .where(
            Page.id.in_(page_ids),
            Page.is_deleted.is_(False),
            Page.exclude_from_ai.is_(False),
            Vault.is_deleted.is_(False),
            Vault.vault_type != "local",
        )
    )
    return {
        str(page_id)
        for page_id in (await db.execute(stmt)).scalars().all()
    }


def _filter_sources_by_allowed_page_ids(
    sources: list[PageRefResponse],
    allowed_page_ids: set[str],
) -> list[PageRefResponse]:
    """Remove citations that were not authorized by the batched privacy query."""
    return [source for source in sources if source.page_id in allowed_page_ids]


def _parse_message_sources(msg: SynixMessageRow) -> list[PageRefResponse]:
    return _parse_sources_json(msg.sources_json) if msg.role == "assistant" else []


async def _get_synix_conversation(
    conversation_id: UUID,
    db: AsyncSession,
) -> SynixConversation:
    stmt = select(SynixConversation).where(
        SynixConversation.id == conversation_id,
        SynixConversation.is_deleted.is_(False),
    )
    conversation = (await db.execute(stmt)).scalar_one_or_none()
    if conversation is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation not found.",
        )
    return conversation


async def _get_mobile_chat_vault(vault_id: UUID, db: AsyncSession) -> Vault:
    stmt = select(Vault).where(
        Vault.id == vault_id,
        Vault.is_deleted.is_(False),
    )
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    if vault.vault_type != "cloud":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Synix mobile chat only works with synced cloud vaults.",
        )
    return vault


async def _search_mobile_chat_sources(
    db: AsyncSession,
    *,
    vault_id: UUID,
    query: str,
) -> list[PageRefResponse]:
    normalized = query.strip()
    if not normalized:
        return []

    search_terms = _mobile_chat_search_terms(normalized)
    if not search_terms:
        return []
    likes = [_like_value(term) for term in search_terms]
    snippet_query = search_terms[0]
    sources: list[PageRefResponse] = []

    page_stmt = (
        select(Page)
        .where(
            Page.vault_id == vault_id,
            Page.is_deleted.is_(False),
            Page.exclude_from_ai.is_(False),
            or_(*(Page.title.ilike(like) for like in likes)),
        )
        .order_by(Page.updated_at.desc())
        .limit(MAX_MOBILE_CHAT_SOURCES)
    )
    pages = (await db.execute(page_stmt)).scalars().all()
    for page in pages:
        page_id = str(page.id)
        sources.append(
            PageRefResponse(
                entity_type="page",
                entity_id=page_id,
                page_id=page_id,
                page_title=page.title,
                excerpt=page.title,
                label=page.title,
            )
        )

    if len(sources) >= MAX_MOBILE_CHAT_SOURCES:
        return sources[:MAX_MOBILE_CHAT_SOURCES]

    block_stmt = (
        select(Block, Page)
        .join(Page, Page.id == Block.page_id)
        .where(
            Page.vault_id == vault_id,
            Page.is_deleted.is_(False),
            Page.exclude_from_ai.is_(False),
            Block.is_deleted.is_(False),
            or_(
                *(cast(Block.content, String).ilike(like) for like in likes),
                *(cast(Block.properties, String).ilike(like) for like in likes),
            ),
        )
        .order_by(Block.updated_at.desc())
        .limit(MAX_MOBILE_CHAT_SOURCES * 2)
    )
    rows = (await db.execute(block_stmt)).all()
    seen_blocks: set[str] = set()
    for block, page in rows:
        block_id = str(block.id)
        if block_id in seen_blocks:
            continue
        seen_blocks.add(block_id)
        sources.append(
            PageRefResponse(
                entity_type="block",
                entity_id=block_id,
                page_id=str(page.id),
                page_title=page.title,
                block_id=block_id,
                excerpt=_snippet(_extract_text(block.content), snippet_query),
                label=page.title,
            )
        )
        if len(sources) >= MAX_MOBILE_CHAT_SOURCES:
            break

    return sources


def _build_mobile_chat_reply(prompt: str, sources: list[PageRefResponse]) -> str:
    if not sources:
        return (
            "I could not find matching AI-eligible page context in this synced cloud vault. "
            "Try a more specific term, or use desktop Synix for local-model reasoning."
        )

    source_lines = [
        f"{index}. {source.page_title}: {source.excerpt or 'Matched page context.'}"
        for index, source in enumerate(sources, start=1)
    ]
    prompt_summary = prompt.strip()[:160]
    return (
        f'For "{prompt_summary}", I found {len(sources)} relevant AI-eligible source'
        f"{'' if len(sources) == 1 else 's'}:\n\n"
        + "\n".join(source_lines)
        + "\n\nMobile V1 Synix is chat-only and read-only; durable writes and voice stay on desktop."
    )


async def _get_agent_vault(vault_id: UUID, db: AsyncSession) -> Vault:
    stmt = select(Vault).where(
        Vault.id == vault_id,
        Vault.is_deleted.is_(False),
    )
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    if vault.vault_type != "cloud":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Synix agent only works with synced cloud vaults.",
        )
    return vault


def _agent_search_terms(prompt: str) -> list[str]:
    terms = _mobile_chat_search_terms(prompt)
    if terms:
        return terms[:8]

    seen: set[str] = set()
    fallback: list[str] = []
    for token in TOKEN_PATTERN.findall(prompt.casefold()):
        if len(token) <= 2 or token in MOBILE_CHAT_STOPWORDS or token in seen:
            continue
        seen.add(token)
        fallback.append(token)
        if len(fallback) >= 8:
            break
    return fallback


def _context_item(
    kind: str,
    entity_id: str,
    title: str,
    summary: str,
    updated_at: datetime | None = None,
) -> dict[str, object]:
    item: dict[str, object] = {
        "kind": kind,
        "entity_id": entity_id,
        "title": title,
        "summary": re.sub(r"\s+", " ", summary).strip()[:800],
    }
    if updated_at is not None:
        item["updated_at"] = updated_at.isoformat()
    return item


async def _search_agent_context(
    db: AsyncSession,
    *,
    vault_id: UUID,
    prompt: str,
) -> tuple[list[dict[str, object]], list[PageRefResponse]]:
    terms = _agent_search_terms(prompt)
    if not terms:
        return [], []

    likes = [_like_value(term) for term in terms]
    context: list[dict[str, object]] = []
    sources: list[PageRefResponse] = []

    page_conditions = [Page.title.ilike(like) for like in likes]
    page_stmt = (
        select(Page)
        .where(
            Page.vault_id == vault_id,
            Page.is_deleted.is_(False),
            Page.exclude_from_ai.is_(False),
            or_(*page_conditions),
        )
        .order_by(Page.updated_at.desc())
        .limit(5)
    )
    for page in (await db.execute(page_stmt)).scalars().all():
        page_id = str(page.id)
        title = page.title or "Untitled"
        context.append(_context_item("page", page_id, title, title, page.updated_at))
        sources.append(
            PageRefResponse(
                entity_type="page",
                entity_id=page_id,
                page_id=page_id,
                page_title=title,
                excerpt=title,
                label=title,
            )
        )

    block_conditions = [
        condition
        for like in likes
        for condition in (cast(Block.content, String).ilike(like), cast(Block.properties, String).ilike(like))
    ]
    block_stmt = (
        select(Block, Page)
        .join(Page, Page.id == Block.page_id)
        .where(
            Page.vault_id == vault_id,
            Page.is_deleted.is_(False),
            Page.exclude_from_ai.is_(False),
            Block.is_deleted.is_(False),
            or_(*block_conditions),
        )
        .order_by(Block.updated_at.desc())
        .limit(8)
    )
    seen_blocks: set[str] = set()
    for block, page in (await db.execute(block_stmt)).all():
        block_id = str(block.id)
        if block_id in seen_blocks:
            continue
        seen_blocks.add(block_id)
        text = _extract_text(block.content)
        excerpt = _snippet(text, terms[0])
        title = page.title or "Untitled"
        context.append(_context_item("block", block_id, title, excerpt, block.updated_at))
        sources.append(
            PageRefResponse(
                entity_type="block",
                entity_id=block_id,
                page_id=str(page.id),
                page_title=title,
                block_id=block_id,
                excerpt=excerpt,
                label=title,
            )
        )

    quest_conditions = [
        condition
        for like in likes
        for condition in (
            Quest.title.ilike(like),
            Quest.description.ilike(like),
            Quest.category.ilike(like),
        )
    ]
    quest_stmt = (
        select(Quest)
        .where(
            Quest.vault_id == vault_id,
            Quest.is_deleted.is_(False),
            Quest.exclude_from_ai.is_(False),
            or_(*quest_conditions),
        )
        .order_by(Quest.updated_at.desc())
        .limit(5)
    )
    for quest in (await db.execute(quest_stmt)).scalars().all():
        summary = " / ".join(
            part
            for part in [
                quest.status,
                quest.priority,
                f"due {quest.due_date}" if quest.due_date else "",
                quest.description or "",
            ]
            if part
        )
        context.append(_context_item("quest", str(quest.id), quest.title, summary, quest.updated_at))

    capture_conditions = [
        condition
        for like in likes
        for condition in (
            CaptureItem.title.ilike(like),
            CaptureItem.body.ilike(like),
            CaptureItem.audio_transcription.ilike(like),
        )
    ]
    capture_stmt = (
        select(CaptureItem)
        .where(
            CaptureItem.vault_id == vault_id,
            CaptureItem.is_deleted.is_(False),
            or_(*capture_conditions),
        )
        .order_by(CaptureItem.updated_at.desc())
        .limit(5)
    )
    for capture in (await db.execute(capture_stmt)).scalars().all():
        summary = capture.body or capture.audio_transcription or capture.title
        context.append(_context_item("q_card", str(capture.id), capture.title, summary, capture.updated_at))

    calendar_conditions = [
        condition
        for like in likes
        for condition in (
            CalendarEvent.title.ilike(like),
            CalendarEvent.description.ilike(like),
            CalendarEvent.location.ilike(like),
        )
    ]
    calendar_stmt = (
        select(CalendarEvent)
        .where(
            CalendarEvent.vault_id == vault_id,
            CalendarEvent.is_deleted.is_(False),
            CalendarEvent.exclude_from_ai.is_(False),
            or_(*calendar_conditions),
        )
        .order_by(CalendarEvent.start_time.asc())
        .limit(5)
    )
    for event in (await db.execute(calendar_stmt)).scalars().all():
        summary = " / ".join(
            part
            for part in [event.start_time, event.end_time, event.location or "", event.description or ""]
            if part
        )
        context.append(_context_item("calendar_event", str(event.id), event.title, summary, event.updated_at))

    graph_conditions = [
        condition
        for like in likes
        for condition in (KnowledgeGraphEdge.edge_type.ilike(like), KnowledgeGraphEdge.notes.ilike(like))
    ]
    graph_stmt = (
        select(KnowledgeGraphEdge)
        .where(
            KnowledgeGraphEdge.vault_id == vault_id,
            KnowledgeGraphEdge.is_deleted.is_(False),
            or_(*graph_conditions),
        )
        .order_by(KnowledgeGraphEdge.updated_at.desc())
        .limit(5)
    )
    for edge in (await db.execute(graph_stmt)).scalars().all():
        title = f"{edge.source_entity_type} -> {edge.target_entity_type}"
        summary = f"{edge.edge_type}: {edge.notes or 'No notes'}"
        context.append(_context_item("knowledge_graph_edge", str(edge.id), title, summary, edge.updated_at))

    return context[:MAX_AGENT_CONTEXT_ITEMS], sources[:MAX_MOBILE_CHAT_SOURCES]


def _build_agent_system_prompt() -> str:
    return (
        "You are Synix, the AI assistant inside Synapse. You may reason across the provided "
        "AI-eligible cloud-vault context and propose actions, but you must not claim that any "
        "durable write has already happened. All create/edit/delete work is review-gated. "
        "Return only JSON with keys: answer, steps, review_actions. "
        "steps is an array of {label,status,detail}. "
        "review_actions is an array of {type,label,rationale,confidence,payload}. "
        "Allowed review action types: create_quest, create_time_block, create_calendar_event, "
        "create_capture, create_knowledge_graph_link. Use citations like [1] when relying on "
        "numbered Page or Block sources. If no sources are relevant, say so plainly."
    )


def _build_agent_user_prompt(content: str, context: list[dict[str, object]], sources: list[PageRefResponse]) -> str:
    source_payload = [
        {
            "index": index,
            "entity_type": source.entity_type,
            "entity_id": source.entity_id,
            "page_id": source.page_id,
            "block_id": source.block_id,
            "title": source.page_title,
            "excerpt": source.excerpt,
        }
        for index, source in enumerate(sources, start=1)
    ]
    return json.dumps(
        {
            "user_request": content,
            "eligible_context": context,
            "numbered_sources": source_payload,
            "today_utc": datetime.now(timezone.utc).date().isoformat(),
        },
        ensure_ascii=True,
    )


def _extract_gemini_text(payload: dict[str, object]) -> str:
    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        return ""
    candidate = candidates[0]
    if not isinstance(candidate, dict):
        return ""
    content = candidate.get("content")
    if not isinstance(content, dict):
        return ""
    parts = content.get("parts")
    if not isinstance(parts, list):
        return ""
    chunks: list[str] = []
    for part in parts:
        if isinstance(part, dict) and isinstance(part.get("text"), str):
            chunks.append(part["text"])
    return "\n".join(chunks).strip()


def _parse_agent_json(text: str) -> dict[str, object]:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?", "", cleaned).strip()
        cleaned = re.sub(r"```$", "", cleaned).strip()
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


async def _call_gemini_agent(content: str, context: list[dict[str, object]], sources: list[PageRefResponse]) -> dict[str, object]:
    provider = _provider_status()
    if provider.provider != "gemini" or provider.status != "ready":
        return {}

    url = f"{settings.gemini_api_base_url.rstrip('/')}/models/{settings.gemini_model}:generateContent"
    request_body = {
        "systemInstruction": {"parts": [{"text": _build_agent_system_prompt()}]},
        "contents": [
            {
                "role": "user",
                "parts": [{"text": _build_agent_user_prompt(content, context, sources)}],
            }
        ],
        "generationConfig": {
            "temperature": 0.2,
            "responseMimeType": "application/json",
        },
    }

    try:
        async with httpx.AsyncClient(timeout=25.0) as client:
            response = await client.post(
                url,
                params={"key": settings.gemini_api_key},
                json=request_body,
            )
            response.raise_for_status()
            return _parse_agent_json(_extract_gemini_text(response.json()))
    except (httpx.HTTPError, json.JSONDecodeError, KeyError, TypeError, ValueError):
        return {}


def _clean_confidence(value: object) -> float:
    if isinstance(value, (int, float)):
        return max(0.0, min(1.0, float(value)))
    return 0.72


def _normalize_payload(action_type: str, payload: object, content: str, vault_id: UUID) -> dict[str, object] | None:
    data = payload if isinstance(payload, dict) else {}
    now = datetime.now(timezone.utc)
    title = _clean_string(data.get("title")) or _clean_title(content)
    if action_type == "create_quest":
        return {
            "title": title,
            "notes": _clean_string(data.get("notes")) or _clean_string(data.get("description")),
            "priority": _clean_string(data.get("priority")) or "none",
            "due_date": _clean_string(data.get("due_date")),
            "category": _clean_string(data.get("category")),
        }
    if action_type == "create_capture":
        return {
            "title": title,
            "body": _clean_string(data.get("body")) or _clean_string(data.get("notes")) or content,
            "source": "manual",
            "vault_id": str(vault_id),
            "color": _clean_string(data.get("color")) or "default",
        }
    if action_type == "create_calendar_event":
        start_time = _clean_string(data.get("start_time")) or now.isoformat()
        end_time = _clean_string(data.get("end_time")) or (now + timedelta(hours=1)).isoformat()
        return {
            "title": title,
            "description": _clean_string(data.get("description")),
            "start_time": start_time,
            "end_time": end_time,
            "location": _clean_string(data.get("location")),
        }
    if action_type == "create_time_block":
        start_time = _clean_string(data.get("start_time")) or now.isoformat()
        end_time = _clean_string(data.get("end_time")) or (now + timedelta(hours=1)).isoformat()
        return {
            "title": title,
            "start_time": start_time,
            "end_time": end_time,
            "color": _clean_string(data.get("color")),
        }
    if action_type == "create_knowledge_graph_link":
        source_entity_id = _clean_string(data.get("source_entity_id"))
        target_entity_id = _clean_string(data.get("target_entity_id"))
        if not source_entity_id or not target_entity_id:
            return None
        return {
            "source_entity_type": _clean_string(data.get("source_entity_type")) or "page",
            "source_entity_id": source_entity_id,
            "target_entity_type": _clean_string(data.get("target_entity_type")) or "page",
            "target_entity_id": target_entity_id,
            "edge_type": _clean_string(data.get("edge_type")) or "related_to",
            "notes": _clean_string(data.get("notes")) or _clean_string(data.get("rationale")),
        }
    return None


def _normalize_steps(raw_steps: object, context_count: int, provider: SynixProviderStatusResponse) -> list[SynixAgentStepResponse]:
    steps: list[SynixAgentStepResponse] = [
        SynixAgentStepResponse(
            id="retrieve-context",
            label="Retrieved eligible context",
            status="complete",
            detail=f"Scanned cloud-vault Pages, Quests, Q Cards, Calendar, and Knowledge Graph; found {context_count} candidate item(s).",
        ),
        SynixAgentStepResponse(
            id="provider",
            label="Checked AI provider",
            status="complete" if provider.status == "ready" else "blocked",
            detail=f"{provider.provider} / {provider.model} / {provider.mode}",
        ),
    ]
    if isinstance(raw_steps, list):
        for raw in raw_steps[:5]:
            if not isinstance(raw, dict):
                continue
            label = _clean_string(raw.get("label"))
            detail = _clean_string(raw.get("detail"))
            if not label or not detail:
                continue
            steps.append(
                SynixAgentStepResponse(
                    id=str(uuid4()),
                    label=label[:80],
                    status=_clean_string(raw.get("status")) or "complete",
                    detail=detail[:500],
                )
            )
    return steps[:7]


def _fallback_answer(content: str, context: list[dict[str, object]], sources: list[PageRefResponse], provider: SynixProviderStatusResponse) -> str:
    if sources:
        source_lines = [
            f"[{index}] {source.page_title}: {source.excerpt or 'Matched context.'}"
            for index, source in enumerate(sources, start=1)
        ]
        return (
            f"I found {len(sources)} cited source(s) for this request and prepared review-gated next steps. "
            "Nothing has been written yet.\n\n"
            + "\n".join(source_lines)
        )
    if context:
        context_lines = [
            f"- {item['kind']}: {item['title']}"
            for item in context[:5]
        ]
        return (
            "I found related cloud-vault items, but no page/block source that can be opened as a citation. "
            "Nothing has been written yet.\n\n"
            + "\n".join(context_lines)
        )
    if provider.status != "ready":
        return f"{provider.reason or 'Synix provider is unavailable.'} I can still create review-only drafts from explicit instructions."
    return f"I could not find matching AI-eligible vault context for \"{content[:120]}\". Nothing has been written."


def _fallback_review_actions(content: str, vault_id: UUID, sources: list[PageRefResponse]) -> list[dict[str, object]]:
    lowered = content.casefold()
    actions: list[dict[str, object]] = []
    if any(token in lowered for token in ("todo", "task", "quest", "remind me", "follow up")):
        actions.append(
            {
                "type": "create_quest",
                "label": "Create quest draft",
                "rationale": "The request appears to describe a task or follow-up.",
                "confidence": 0.78,
                "payload": {"title": _clean_title(content), "notes": content, "priority": "none"},
            }
        )
    if any(token in lowered for token in ("meeting", "schedule", "calendar", "event")):
        now = datetime.now(timezone.utc)
        actions.append(
            {
                "type": "create_calendar_event",
                "label": "Create calendar event draft",
                "rationale": "The request appears to describe scheduled time.",
                "confidence": 0.7,
                "payload": {
                    "title": _clean_title(content),
                    "description": content,
                    "start_time": now.isoformat(),
                    "end_time": (now + timedelta(hours=1)).isoformat(),
                },
            }
        )
    if any(token in lowered for token in ("capture", "q card", "quick note", "note this")):
        actions.append(
            {
                "type": "create_capture",
                "label": "Create Q Card draft",
                "rationale": "The request appears to be a quick capture.",
                "confidence": 0.72,
                "payload": {"title": _clean_title(content), "body": content, "vault_id": str(vault_id)},
            }
        )
    if any(token in lowered for token in ("connect", "link", "relate")) and len(sources) >= 2:
        actions.append(
            {
                "type": "create_knowledge_graph_link",
                "label": "Create graph link draft",
                "rationale": "The request asks to connect related sources.",
                "confidence": 0.68,
                "payload": {
                    "source_entity_type": "page",
                    "source_entity_id": sources[0].page_id,
                    "target_entity_type": "page",
                    "target_entity_id": sources[1].page_id,
                    "edge_type": "related_to",
                    "notes": content,
                },
            }
        )
    return actions


def _normalize_review_actions(
    raw_actions: object,
    *,
    content: str,
    vault_id: UUID,
    sources: list[PageRefResponse],
) -> list[SynixReviewActionResponse]:
    candidates: list[object] = []
    if isinstance(raw_actions, list):
        candidates.extend(raw_actions)
    candidates.extend(_fallback_review_actions(content, vault_id, sources))

    actions: list[SynixReviewActionResponse] = []
    seen: set[str] = set()
    for candidate in candidates:
        if not isinstance(candidate, dict):
            continue
        action_type = _clean_string(candidate.get("type"))
        if action_type not in REVIEW_ACTION_TYPES or action_type in seen:
            continue
        payload = _normalize_payload(action_type, candidate.get("payload"), content, vault_id)
        if payload is None:
            continue
        seen.add(action_type)
        label = _clean_string(candidate.get("label")) or action_type.replace("_", " ").title()
        rationale = _clean_string(candidate.get("rationale")) or "Synix generated a review-only proposal."
        actions.append(
            SynixReviewActionResponse(
                id=str(uuid4()),
                type=action_type,
                label=label[:120],
                rationale=rationale[:500],
                confidence=_clean_confidence(candidate.get("confidence")),
                payload=payload,
                status="pending",
                created_at=datetime.now(timezone.utc).isoformat(),
            )
        )
        if len(actions) >= 5:
            break
    return actions


async def _to_message_response(
    msg: SynixMessageRow,
    db: AsyncSession,
) -> SynixMessageResponse:
    sources = _parse_message_sources(msg)
    if sources:
        allowed_page_ids = await _get_allowed_source_page_ids(db, sources)
        sources = _filter_sources_by_allowed_page_ids(sources, allowed_page_ids)

    return _to_message_response_with_sources(msg, sources)


def _to_message_response_with_sources(
    msg: SynixMessageRow,
    sources: list[PageRefResponse],
) -> SynixMessageResponse:
    if msg.role != "assistant":
        sources = []

    return SynixMessageResponse(
        id=str(msg.id),
        conversation_id=str(msg.conversation_id),
        role=msg.role,
        content=msg.content,
        token_count=msg.token_count,
        latency_ms=msg.latency_ms,
        sources=sources,
        created_at=msg.created_at.isoformat(),
    )


async def _to_message_responses_batched(
    messages: list[SynixMessageRow],
    db: AsyncSession,
) -> list[SynixMessageResponse]:
    """Build responses with one citation-privacy query for the whole request."""
    sources_by_message_id: dict[UUID, list[PageRefResponse]] = {
        message.id: _parse_message_sources(message)
        for message in messages
    }
    all_sources = [
        source
        for sources in sources_by_message_id.values()
        for source in sources
    ]
    allowed_page_ids = await _get_allowed_source_page_ids(db, all_sources)

    return [
        _to_message_response_with_sources(
            message,
            _filter_sources_by_allowed_page_ids(
                sources_by_message_id.get(message.id, []),
                allowed_page_ids,
            ),
        )
        for message in messages
    ]


# ── Endpoints ──


@router.get(
    "/tools",
    response_model=list[SynixToolContractResponse],
)
async def list_allowed_tools() -> list[SynixToolContractResponse]:
    """Return the LLD_8-approved Synix V1 tool contract list."""
    return list(ALLOWED_SYNIX_TOOLS)


@router.get(
    "/synix/provider-status",
    response_model=SynixProviderStatusResponse,
)
async def get_provider_status() -> SynixProviderStatusResponse:
    """Return provider readiness without exposing secrets."""
    return _provider_status()


@router.post(
    "/conversations",
    response_model=SynixConversationResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_conversation(
    request: SynixConversationCreateRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> SynixConversationResponse:
    """Create a Synix conversation for mobile and cloud-backed clients."""
    conversation = SynixConversation(
        user_id=user_id,
        title=_clean_title(request.title),
        model_id="synix-mobile-retrieval-v1",
        system_prompt="Mobile V1 chat-only retrieval over AI-eligible synced cloud vault context.",
        hlc_timestamp=generate_server_hlc(),
    )
    db.add(conversation)
    await db.commit()
    await db.refresh(conversation)
    return _to_conversation_response(conversation)


@router.get(
    "/conversations",
    response_model=list[SynixConversationResponse],
)
async def list_conversations(
    db: AsyncSession = Depends(get_db),
) -> list[SynixConversationResponse]:
    """List all non-deleted conversations for the current user."""
    stmt = (
        select(SynixConversation)
        .where(SynixConversation.is_deleted.is_(False))
        .order_by(SynixConversation.updated_at.desc())
    )
    convs = (await db.execute(stmt)).scalars().all()
    return [_to_conversation_response(c) for c in convs]


@router.get(
    "/conversations/{conversation_id}/messages",
    response_model=list[SynixMessageResponse],
)
async def get_conversation_messages(
    conversation_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> list[SynixMessageResponse]:
    """Get all messages for a conversation, including citation sources per assistant message."""
    await _get_synix_conversation(conversation_id, db)

    msg_stmt = (
        select(SynixMessageRow)
        .where(SynixMessageRow.conversation_id == conversation_id)
        .order_by(SynixMessageRow.created_at.asc())
    )
    messages = (await db.execute(msg_stmt)).scalars().all()
    return await _to_message_responses_batched(messages, db)


@router.post(
    "/conversations/{conversation_id}/messages",
    response_model=SynixSendResponse,
    status_code=status.HTTP_201_CREATED,
)
async def send_mobile_chat_message(
    conversation_id: UUID,
    request: SynixChatRequest,
    db: AsyncSession = Depends(get_db),
) -> SynixSendResponse:
    """Append a mobile chat prompt and read-only cited response."""
    conversation = await _get_synix_conversation(conversation_id, db)
    await _get_mobile_chat_vault(request.vault_id, db)

    prompt = request.content.strip()
    if not prompt:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message content is required.")
    if len(prompt) > MAX_MOBILE_CHAT_PROMPT_CHARS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Message content must be {MAX_MOBILE_CHAT_PROMPT_CHARS} characters or fewer.",
        )

    started_at = perf_counter()
    user_message = SynixMessageRow(
        conversation_id=conversation.id,
        role="user",
        content=prompt,
        hlc_timestamp=generate_server_hlc(),
    )
    db.add(user_message)

    sources = await _search_mobile_chat_sources(db, vault_id=request.vault_id, query=prompt)
    reply = _build_mobile_chat_reply(prompt, sources)
    assistant_message = SynixMessageRow(
        conversation_id=conversation.id,
        role="assistant",
        content=reply,
        token_count=len(reply.split()),
        latency_ms=round((perf_counter() - started_at) * 1000),
        sources_json=json.dumps([source.model_dump() for source in sources]),
        hlc_timestamp=generate_server_hlc(),
    )
    db.add(assistant_message)

    if conversation.title == "New Chat":
        conversation.title = _clean_title(prompt)
    conversation.updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    conversation.hlc_timestamp = generate_server_hlc()

    await db.commit()
    await db.refresh(conversation)
    await db.refresh(user_message)
    await db.refresh(assistant_message)

    return SynixSendResponse(
        conversation=_to_conversation_response(conversation),
        messages=[
            _to_message_response_with_sources(user_message, []),
            _to_message_response_with_sources(assistant_message, sources),
        ],
    )


@router.post(
    "/conversations/{conversation_id}/agent",
    response_model=SynixAgentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def run_synix_agent(
    conversation_id: UUID,
    request: SynixChatRequest,
    db: AsyncSession = Depends(get_db),
) -> SynixAgentResponse:
    """Run the review-gated Synix agent over AI-eligible cloud-vault context."""
    conversation = await _get_synix_conversation(conversation_id, db)
    await _get_agent_vault(request.vault_id, db)

    content = request.content.strip()
    if not content:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message content is required.")
    if len(content) > MAX_AGENT_PROMPT_CHARS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Message content must be {MAX_AGENT_PROMPT_CHARS} characters or fewer.",
        )

    started_at = perf_counter()
    provider = _provider_status()
    context, sources = await _search_agent_context(db, vault_id=request.vault_id, prompt=content)
    model_payload = await _call_gemini_agent(content, context, sources)
    answer = _clean_string(model_payload.get("answer")) or _fallback_answer(content, context, sources, provider)
    steps = _normalize_steps(model_payload.get("steps"), len(context), provider)
    review_actions = _normalize_review_actions(
        model_payload.get("review_actions"),
        content=content,
        vault_id=request.vault_id,
        sources=sources,
    )
    unavailable_capabilities: list[str] = []
    if provider.status != "ready":
        unavailable_capabilities.append("live_ai_provider")
    unavailable_capabilities.extend(["voice_memo", "ocr", "web_clip", "tts"])
    latency_ms = round((perf_counter() - started_at) * 1000)

    user_message = SynixMessageRow(
        conversation_id=conversation.id,
        role="user",
        content=content,
        hlc_timestamp=generate_server_hlc(),
    )
    assistant_message = SynixMessageRow(
        conversation_id=conversation.id,
        role="assistant",
        content=answer,
        token_count=len(answer.split()),
        latency_ms=latency_ms,
        sources_json=json.dumps([source.model_dump() for source in sources]),
        hlc_timestamp=generate_server_hlc(),
    )
    db.add(user_message)
    db.add(assistant_message)

    if conversation.title == "New Chat":
        conversation.title = _clean_title(content)
    conversation.model_id = provider.model
    conversation.updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    conversation.hlc_timestamp = generate_server_hlc()

    await db.commit()
    await db.refresh(conversation)
    await db.refresh(user_message)
    await db.refresh(assistant_message)

    messages = [
        _to_message_response_with_sources(user_message, []),
        _to_message_response_with_sources(assistant_message, sources),
    ]
    return SynixAgentResponse(
        conversation=_to_conversation_response(conversation),
        messages=messages,
        answer=answer,
        sources=sources,
        steps=steps,
        review_actions=review_actions,
        unavailable_capabilities=unavailable_capabilities,
        latency_ms=latency_ms,
        provider=provider.provider,
        model=provider.model,
    )


@router.get(
    "/conversations/{conversation_id}",
    response_model=ConversationWithMessagesResponse,
)
async def get_conversation_with_messages(
    conversation_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> ConversationWithMessagesResponse:
    """Get a single conversation with all its messages and citation sources."""
    conv = await _get_synix_conversation(conversation_id, db)

    msg_stmt = (
        select(SynixMessageRow)
        .where(SynixMessageRow.conversation_id == conversation_id)
        .order_by(SynixMessageRow.created_at.asc())
    )
    messages = (await db.execute(msg_stmt)).scalars().all()

    return ConversationWithMessagesResponse(
        conversation=_to_conversation_response(conv),
        messages=await _to_message_responses_batched(messages, db),
    )
