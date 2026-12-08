"""Synix conversation and message API endpoints.

Provides conversation history reads with citation sources attached to
assistant messages, fulfilling the 'Trust Through Citation' promise.
"""

import hashlib
import json
import re
from datetime import datetime, timedelta, timezone
from time import perf_counter
from uuid import UUID, uuid4
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import String, case, cast, func, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from backend.config import settings
from backend.ai.synix_contract import SynixProviderResponse, provider_response_schema
from backend.ai.synix_provider import provider_json
from backend.ai.synix_time import relative_date_reference
from backend.ai.calendar_privacy import calendar_ai_eligible
from backend.ai.calendar_schedule import CalendarContextResponse, CalendarContextWindow, SynixCalendarContextRequest, read_calendar_context
from backend.ai.calendar_history import CalendarPlanningSummary, planning_summary, read_planning_summary
from backend.api.v1.synix_scope import current_mode
from backend.browser_operations import existing_operation
from backend.db.models import (
    Block,
    BrowserOperationReceipt,
    CalendarEvent,
    CaptureItem,
    KnowledgeGraphEdge,
    Page,
    Quest,
    SynixConversation,
    SynixMessageRow,
    SynixReviewActionRow,
    TimeBlock,
    Vault,
)
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.rls import set_rls_context
from backend.rate_limiter import limiter
from backend.calendar_write_locks import lock_calendar_writes
from backend.sync_utils import generate_server_hlc
from backend.synix_reviews import (
    SynixReviewActionResponse, SynixReviewDecisionRequest, review_available,
    review_response, stage_review_entity, entity_eligible, reviewed_calendar_creations,
)

router = APIRouter(
    tags=["synix"],
    dependencies=[Depends(set_rls_context)],
)


async def check_browser_ai_mode(db: AsyncSession, expected_generation: int | None = None, *, stable: bool = False) -> int | None:
    if not has_browser_authority(db):
        return None
    mode = await current_mode(db, stable=stable)
    if mode.minimal or (expected_generation is not None and mode.generation != expected_generation):
        raise HTTPException(409, "AI is paused or its mode changed. Start a new eligible request.")
    return mode.generation


def legacy_browser_fixture_available() -> bool:
    """Only owned browser verification may inject the archived deterministic route."""
    return False


def require_legacy_synix_read(db: AsyncSession, legacy_fixture: bool) -> None:
    if has_browser_authority(db) and not (legacy_fixture and _provider_status().mode == "mock"):
        # Legacy results lack complete grant-bound provenance. Keep their stored
        # records intact and expose only verified history in ordinary Web.
        raise HTTPException(409, "Open Research access to read verified Web history.",
                            headers={"Cache-Control": "no-store"})


# ── Response Schemas ──


class PageRefResponse(BaseModel):
    entity_type: str
    entity_id: str
    # Empty for non-document sources; never manufacture a Page identity.
    page_id: str = ""
    page_title: str
    block_id: str | None = None
    excerpt: str
    range: dict[str, int] | None = None
    label: str | None = None
    occurrence_start: str | None = None
    occurrence_timezone: str | None = None


def _source_dump(source: PageRefResponse) -> dict[str, object]:
    # Preserve the exact legacy context hash when new occurrence fields are absent.
    return source.model_dump(exclude={name for name in ("occurrence_start", "occurrence_timezone")
                                      if getattr(source, name) is None})


class SynixMessageResponse(BaseModel):
    id: str
    conversation_id: str
    role: str
    content: str
    token_count: int | None = None
    latency_ms: int | None = None
    sources: list[PageRefResponse]
    created_at: str
    review_actions: list[SynixReviewActionResponse] = Field(default_factory=list)
    planning_context: CalendarPlanningSummary | None = None
    planning_context_status: Literal["available", "unavailable"] | None = None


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


class SynixAgentRequest(SynixChatRequest):
    model_config = ConfigDict(extra="forbid")
    # Optional only for older clients. New clients retain this ID on retries.
    operation_id: UUID | None = None
    calendar_window: CalendarContextWindow | None = None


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


class SynixAgentResponse(BaseModel):
    operation_id: UUID | None = None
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
    calendar_context: CalendarContextResponse | None = None


def _agent_digest(value: dict[str, object]) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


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
MAX_AGENT_SOURCES = 18
MAX_AGENT_PROMPT_CHARS = 4000
SNIPPET_RADIUS = 100
TOKEN_PATTERN = re.compile(r"\w+")
DAY_PLAN_INTENT = re.compile(r"\b(?:plan|organize|schedule|prioritize)\s+(?:my|the|today'?s|tomorrow'?s)\s+(?:day|tasks|quests)\b", re.IGNORECASE)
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
    seen: set[tuple[str, str, str, str | None, str | None]] = set()
    for src in sources:
        if not isinstance(src, dict):
            continue

        normalized = _normalize_source(src)
        if normalized is None:
            continue

        key = (normalized.entity_type, normalized.entity_id, normalized.page_id, normalized.block_id, normalized.occurrence_start)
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
    if entity_type not in {"page", "block", "quest", "capture", "q_card", "calendar_event"}:
        return None
    if entity_type in {"page", "block"}:
        if not page_id and entity_type == "page":
            page_id = entity_id
        if not entity_id or not page_id or (entity_type == "page" and entity_id != page_id):
            return None
        if entity_type == "block":
            if block_id and block_id != entity_id:
                return None
            block_id = entity_id
    else:
        entity_id = _clean_string(src.get("entity_id"))
        if not entity_id:
            return None
        page_id, block_id = "", None

    page_title = (
        _clean_string(src.get("page_title"))
        or _clean_string(src.get("label"))
        or "Untitled"
    )
    excerpt = _clean_string(src.get("excerpt")) or ""
    label = _clean_string(src.get("label")) or page_title
    occurrence_start = _clean_string(src.get("occurrence_start")) or None
    occurrence_timezone = _clean_string(src.get("occurrence_timezone")) or None
    if occurrence_start is not None or occurrence_timezone is not None:
        try:
            if entity_type != "calendar_event" or not occurrence_start or not occurrence_timezone:
                return None
            if datetime.fromisoformat(occurrence_start.replace("Z", "+00:00")).tzinfo is None:
                return None
            CalendarContextWindow.named_timezone(occurrence_timezone)
        except (ValueError, TypeError):
            return None

    return PageRefResponse(
        entity_type=entity_type,
        entity_id=entity_id,
        page_id=page_id,
        page_title=page_title,
        block_id=block_id,
        excerpt=excerpt,
        range=_normalize_range(src.get("range")),
        label=label,
        occurrence_start=occurrence_start,
        occurrence_timezone=occurrence_timezone,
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
            Vault.vault_type == "cloud",
        )
    )
    return {
        str(page_id)
        for page_id in (await db.execute(stmt)).scalars().all()
    }


async def _authorized_source_keys(db: AsyncSession, sources: list[PageRefResponse]) -> set[tuple[str, str, str]]:
    """Batch by domain, preserving RLS, live cloud vaults and entity privacy."""
    allowed_pages = await _get_allowed_source_page_ids(db, sources)
    allowed = {(source.entity_type, source.entity_id, source.page_id) for source in sources
               if source.entity_type == "page" and source.page_id in allowed_pages}
    models = {"block": Block, "quest": Quest, "capture": CaptureItem,
              "q_card": CaptureItem, "calendar_event": CalendarEvent}
    for kind, model in models.items():
        ids = set()
        for source in sources:
            if source.entity_type == kind:
                try:
                    ids.add(UUID(source.entity_id))
                except ValueError:
                    continue
        if not ids:
            continue
        if kind == "block":
            stmt = select(Block.id, Block.page_id).join(Page, Page.id == Block.page_id).where(
                Block.id.in_(ids), Block.is_deleted.is_(False), Page.id.in_([UUID(value) for value in allowed_pages]),
            )
            allowed.update((kind, str(block_id), str(page_id)) for block_id, page_id in (await db.execute(stmt)).all())
        else:
            stmt = select(model.id).join(Vault, model.vault_id == Vault.id).where(
                model.id.in_(ids), model.is_deleted.is_(False), Vault.is_deleted.is_(False), Vault.vault_type == "cloud",
            )
            if hasattr(model, "exclude_from_ai"):
                stmt = stmt.where(model.exclude_from_ai.is_(False))
            if kind == "calendar_event":
                stmt = stmt.where(calendar_ai_eligible(event_ids=ids))
            allowed.update((kind, str(entity_id), "") for entity_id in (await db.execute(stmt)).scalars().all())
    return allowed


def _parse_message_sources(msg: SynixMessageRow) -> list[PageRefResponse]:
    return _parse_sources_json(msg.sources_json) if msg.role == "assistant" else []


async def _get_synix_conversation(
    conversation_id: UUID,
    user_id: UUID,
    db: AsyncSession,
    *, lock: bool = False,
) -> SynixConversation:
    stmt = select(SynixConversation).where(
        SynixConversation.id == conversation_id,
        SynixConversation.user_id == user_id,
        SynixConversation.is_deleted.is_(False),
    )
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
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


async def _get_agent_vault(vault_id: UUID, db: AsyncSession, *, lock: bool = False) -> Vault:
    stmt = select(Vault).where(
        Vault.id == vault_id,
        Vault.is_deleted.is_(False),
    )
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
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
    for page in (await db.execute(page_stmt.execution_options(populate_existing=True))).scalars().all():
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
    for block, page in (await db.execute(block_stmt.execution_options(populate_existing=True))).all():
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
    day_planning = bool(DAY_PLAN_INTENT.search(prompt))
    quest_stmt = (
        select(Quest)
        .where(
            Quest.vault_id == vault_id,
            Quest.is_deleted.is_(False),
            Quest.exclude_from_ai.is_(False),
            Quest.status.in_(["backlog", "todo", "in_progress", "not_started"]) if day_planning else or_(*quest_conditions),
        )
        .order_by(
            *([Quest.due_date.asc().nullslast(), case((Quest.priority == "urgent", 0), (Quest.priority == "high", 1),
                (Quest.priority == "medium", 2), (Quest.priority == "low", 3), else_=4), Quest.is_starred.desc()] if day_planning else []),
            Quest.updated_at.desc(), Quest.id,
        )
        .limit(5)
    )
    for quest in (await db.execute(quest_stmt.execution_options(populate_existing=True))).scalars().all():
        summary = " / ".join(
            part
            for part in [
                quest.status,
                quest.priority,
                f"due {quest.due_date}" if quest.due_date else "",
                f"start {quest.start_date}" if quest.start_date else "",
                f"My Day {quest.my_day_date}" if quest.my_day_date else "",
                f"estimate {quest.estimate_minutes} minutes" if quest.estimate_minutes is not None else "",
                f"energy {quest.energy_level}" if quest.energy_level else "",
                f"repeat {quest.rrule}" if quest.rrule else "",
                quest.description or "",
            ]
            if part
        )
        context.append(_context_item("quest", str(quest.id), quest.title, summary, quest.updated_at))
        sources.append(PageRefResponse(entity_type="quest", entity_id=str(quest.id), page_title=quest.title,
                                       excerpt=summary, label=quest.title))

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
    for capture in (await db.execute(capture_stmt.execution_options(populate_existing=True))).scalars().all():
        summary = capture.body or capture.audio_transcription or capture.title
        context.append(_context_item("q_card", str(capture.id), capture.title, summary, capture.updated_at))
        sources.append(PageRefResponse(entity_type="q_card", entity_id=str(capture.id), page_title=capture.title,
                                       excerpt=_snippet(summary, terms[0]), label=capture.title))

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
            calendar_ai_eligible(vault_id=vault_id),
            or_(*calendar_conditions),
        )
        .order_by(CalendarEvent.start_time.asc())
        .limit(5)
    )
    for event in (await db.execute(calendar_stmt.execution_options(populate_existing=True))).scalars().all():
        summary = " / ".join(
            part
            for part in [event.start_time, event.end_time, f"timezone {event.timezone}",
                         f"repeat {event.recurrence_rule}" if event.recurrence_rule else "",
                         event.location or "", event.description or ""]
            if part
        )
        context.append(_context_item("calendar_event", str(event.id), event.title, summary, event.updated_at))
        sources.append(PageRefResponse(entity_type="calendar_event", entity_id=str(event.id), page_title=event.title,
                                       excerpt=summary, label=event.title))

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
    for edge in (await db.execute(graph_stmt.execution_options(populate_existing=True))).scalars().all():
        if not await entity_eligible(db, "knowledge_graph_edge", edge.id, vault_id):
            continue
        title = f"{edge.source_entity_type} -> {edge.target_entity_type}"
        summary = f"{edge.edge_type}: {edge.notes or 'No notes'}"
        context.append(_context_item("knowledge_graph_edge", str(edge.id), title, summary, edge.updated_at))

    context = context[:MAX_AGENT_CONTEXT_ITEMS]
    visible = {(item["kind"], item["entity_id"]) for item in context}
    return context, [source for source in sources if (source.entity_type, source.entity_id) in visible][:MAX_AGENT_SOURCES]


async def _load_agent_context(db: AsyncSession, *, vault_id: UUID, prompt: str,
                              window: CalendarContextWindow | None, omit_event_ids: set[UUID] | None = None):
    context, sources = await _search_agent_context(db, vault_id=vault_id, prompt=prompt)
    if window is None:
        return context, sources, None
    schedule = await read_calendar_context(db, vault_id, window, omit_event_ids=omit_event_ids)
    # Explicit windows replace keyword masters; never mix those records with
    # verified occurrences or imply keyword hits are additional confirmed slots.
    context = [item for item in context if item["kind"] != "calendar_event"]
    sources = [source for source in sources if source.entity_type != "calendar_event"]
    context.append({"kind": "calendar_window", "entity_id": str(vault_id), "title": "Reviewed Calendar window",
        "window": window.model_dump(mode="json"), "scope": schedule.scope,
        "coverage": schedule.coverage, "limit_reasons": schedule.limit_reasons,
        "snapshot_revision": schedule.snapshot_revision, "unavailable_capabilities": schedule.unavailable_capabilities,
        "occurrences": [{**item.model_dump(mode="json"), "title": item.title[:300]} for item in schedule.occurrences]})
    for item in schedule.occurrences:
        excerpt = f"{item.start_time} to {item.end_time}; timezone {item.event_timezone}"
        sources.append(PageRefResponse(entity_type="calendar_event", entity_id=str(item.event_id),
            page_title=item.title[:300], excerpt=excerpt, label=f"{item.title[:300]} - {item.start_time}",
            occurrence_start=item.original_start, occurrence_timezone=item.event_timezone))
    return context, sources, schedule


def _build_agent_system_prompt() -> str:
    return (
        "You are Synix, the AI assistant inside Synapse. You may reason across the provided "
        "AI-eligible cloud-vault context and propose actions, but you must not claim that any "
        "durable write has already happened. All create/edit/delete work is review-gated. "
        "Return only JSON with keys: answer, steps, review_actions. "
        "steps is an array of {label,status,detail}. "
        "review_actions is an array of {type,label,rationale,confidence,payload}. "
        "Return at most five steps and five proposals. Steps are brief activity summaries, "
        "not hidden reasoning; status is complete or blocked. Confidence is a number from 0 to 1. "
        "Follow the per-action required and allowed payload fields described in the response schema. "
        "Graph IDs must come from eligible context. Omit irrelevant payload fields. "
        "Every schedule must include "
        "explicit start_time and end_time with a timezone offset, and end after start. "
        "If a date, time or timezone is ambiguous, ask for clarification without a schedule proposal. "
        "Allowed review action types: create_quest, create_time_block, create_calendar_event, "
        "create_capture, create_knowledge_graph_link. Use citations like [1] when relying on "
        "numbered sources of any supported entity type. If no sources are relevant, say so plainly. "
        "Context is a bounded sample, not a complete inventory. Day planning includes active quests, "
        "and Calendar without a calendar_window is keyword retrieval of saved records. "
        "A calendar_window provides verified occurrences only within its explicit bounds and "
        "IANA timezone; use that timezone for relative scheduling. Respect limited coverage. "
        "Private events and time blocks are unavailable: even a complete eligible Calendar "
        "snapshot is not complete free/busy. Draft suggestions require the user's review. "
        "Never claim a time is free or an occurrence is confirmed from a recurrence master alone. "
        "time_reference contains civil-date anchors computed from one server instant for "
        "explicit request and Calendar-window timezones. For tomorrow in a named zone, "
        "use that anchor's tomorrow date, not the UTC date plus one. UTC and local dates "
        "may differ. Never treat the UTC date as the user's today. Keep explicitly requested "
        "absolute dates unchanged. When multiple zones are mentioned, use the zone requested "
        "for each action; ask for clarification if its zone is ambiguous or has no verified "
        "anchor. Without an explicit window or timezone in the request, ask for clarification "
        "for relative scheduling. Date anchors do not establish free/busy or authorize writes."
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
            **({"occurrence_start": source.occurrence_start, "occurrence_timezone": source.occurrence_timezone}
               if source.occurrence_start else {}),
        }
        for index, source in enumerate(sources, start=1)
    ]
    return json.dumps(
        {
            "user_request": content,
            "eligible_context": context,
            "numbered_sources": source_payload,
            "time_reference": relative_date_reference(content, context, datetime.now(timezone.utc)),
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
        if isinstance(part, dict) and part.get("thought") is not True and isinstance(part.get("text"), str):
            chunks.append(part["text"])
    return "\n".join(chunks).strip()


def _parse_agent_json(text: str) -> dict[str, object]:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?", "", cleaned).strip()
        cleaned = re.sub(r"```$", "", cleaned).strip()

    try:
        parsed = provider_json(cleaned)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


async def _call_gemini_agent(content: str, context: list[dict[str, object]], sources: list[PageRefResponse]) -> dict[str, object]:
    provider = _provider_status()
    if provider.provider == "mock" and provider.status == "ready":
        return {}
    if provider.provider != "gemini" or provider.status != "ready":
        raise HTTPException(status_code=503, detail="The AI provider is not configured. No conversation turn was saved. Check AI settings.")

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
            "responseJsonSchema": provider_response_schema(),
        },
    }

    try:
        async with httpx.AsyncClient(timeout=25.0) as client:
            response = await client.post(
                url,
                headers={"x-goog-api-key": settings.gemini_api_key},
                json=request_body,
            )
            response.raise_for_status()
            envelope = response.json()
            if not isinstance(envelope, dict):
                raise ValueError("Invalid provider envelope")
            feedback = envelope.get("promptFeedback")
            if isinstance(feedback, dict) and feedback.get("blockReason"):
                raise HTTPException(status_code=422, detail="The AI provider could not answer this request. No conversation turn was saved. Rephrase your request.")
            candidates = envelope.get("candidates")
            candidate = candidates[0] if isinstance(candidates, list) and candidates else None
            if isinstance(candidate, dict) and candidate.get("finishReason") in {"SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"}:
                raise HTTPException(status_code=422, detail="The AI provider could not answer this request. No conversation turn was saved. Rephrase your request.")
            if not isinstance(candidate, dict) or candidate.get("finishReason") != "STOP":
                raise ValueError("Incomplete provider response")
            payload = _parse_agent_json(_extract_gemini_text(envelope))
            validated = SynixProviderResponse.model_validate_json(json.dumps(payload, allow_nan=False))
            return validated.model_dump(mode="json")
    except httpx.TimeoutException:
        raise HTTPException(status_code=503, detail="The AI provider did not respond in time. No conversation turn was saved. Try again.") from None
    except httpx.HTTPStatusError as error:
        # Never expose provider bodies, request URLs, credentials or raw exception text.
        code = error.response.status_code
        if code in {401, 403}:
            message = "The AI provider rejected its credentials."
            hint = "Check AI provider settings."
        elif code == 404:
            message = "The configured AI model is unavailable."
            hint = "Check AI provider settings."
        elif code == 429:
            message = "The AI provider is rate-limited."
            hint = "Try again later."
        else:
            message = "The AI provider is unavailable."
            hint = "Try again."
        raise HTTPException(status_code=503, detail=f"{message} No conversation turn was saved. {hint}") from None
    except httpx.HTTPError:
        raise HTTPException(status_code=503, detail="The AI provider could not be reached. No conversation turn was saved. Try again.") from None
    except (json.JSONDecodeError, KeyError, TypeError, ValueError):
        raise HTTPException(status_code=503, detail="The AI provider returned an invalid response. No conversation turn was saved. Try again.") from None


def _clean_confidence(value: object) -> float:
    if isinstance(value, (int, float)):
        return max(0.0, min(1.0, float(value)))
    return 0.72


def _normalize_payload(action_type: str, payload: object, content: str, vault_id: UUID) -> dict[str, object] | None:
    data = payload if isinstance(payload, dict) else {}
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
        start_time = _clean_string(data.get("start_time"))
        end_time = _clean_string(data.get("end_time"))
        if not start_time or not end_time:
            return None
        return {
            "title": title,
            "description": _clean_string(data.get("description")),
            "start_time": start_time,
            "end_time": end_time,
            "location": _clean_string(data.get("location")),
        }
    if action_type == "create_time_block":
        start_time = _clean_string(data.get("start_time"))
        end_time = _clean_string(data.get("end_time"))
        if not start_time or not end_time:
            return None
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
    page_sources = list({source.page_id: source for source in sources
                         if source.entity_type in {"page", "block"} and source.page_id}.values())
    if any(token in lowered for token in ("connect", "link", "relate")) and len(page_sources) >= 2:
        actions.append(
            {
                "type": "create_knowledge_graph_link",
                "label": "Create graph link draft",
                "rationale": "The request asks to connect related sources.",
                "confidence": 0.68,
                "payload": {
                    "source_entity_type": "page",
                    "source_entity_id": page_sources[0].page_id,
                    "target_entity_type": "page",
                    "target_entity_id": page_sources[1].page_id,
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
    mock_mode: bool = False,
) -> list[SynixReviewActionResponse]:
    candidates: list[object] = []
    if isinstance(raw_actions, list):
        candidates.extend(raw_actions)
    if mock_mode:
        candidates.extend(_fallback_review_actions(content, vault_id, sources))

    actions: list[SynixReviewActionResponse] = []
    seen: set[str] = set()
    for candidate in candidates:
        if not isinstance(candidate, dict):
            continue
        action_type = _clean_string(candidate.get("type"))
        if action_type not in REVIEW_ACTION_TYPES:
            continue
        payload = _normalize_payload(action_type, candidate.get("payload"), content, vault_id)
        if payload is None:
            continue
        identity = json.dumps({"type": action_type, "payload": payload}, sort_keys=True)
        if identity in seen:
            continue
        seen.add(identity)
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
        allowed = await _authorized_source_keys(db, sources)
        sources = [source for source in sources if (source.entity_type, source.entity_id, source.page_id) in allowed]

    response = _to_message_response_with_sources(msg, sources)
    await _attach_planning_summaries([msg], [response], db)
    return response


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
    """Authorize citations once per entity kind for the whole history request."""
    sources_by_message_id: dict[UUID, list[PageRefResponse]] = {
        message.id: _parse_message_sources(message)
        for message in messages
    }
    all_sources = [
        source
        for sources in sources_by_message_id.values()
        for source in sources
    ]
    allowed = await _authorized_source_keys(db, all_sources)

    result = [
        _to_message_response_with_sources(
            message,
            [source for source in sources_by_message_id.get(message.id, [])
             if (source.entity_type, source.entity_id, source.page_id) in allowed],
        )
        for message in messages
    ]
    await _attach_planning_summaries(messages, result, db)
    if messages:
        actions = (await db.execute(select(SynixReviewActionRow).where(
            SynixReviewActionRow.message_id.in_([message.id for message in messages]),
            SynixReviewActionRow.is_deleted.is_(False),
        ).order_by(SynixReviewActionRow.created_at, SynixReviewActionRow.id))).scalars().all()
        by_message = {message.id: message for message in result}
        availability: dict[tuple[UUID, str], bool] = {}
        for action in actions:
            key = (action.vault_id, action.context_json)
            if key not in availability:
                availability[key] = await review_available(db, action)
            by_message[str(action.message_id)].review_actions.append(
                review_response(action, available=availability[key]))
    return result


async def _attach_planning_summaries(messages: list[SynixMessageRow], result: list[SynixMessageResponse], db: AsyncSession) -> None:
    summaries: dict[str, CalendarPlanningSummary] = {}
    by_message = {message.id: message for message in result}
    for message in messages:
        if message.role != "assistant" or message.is_deleted or message.planning_context_json is None:
            continue
        response = by_message[str(message.id)]
        response.planning_context_status = "unavailable"
        summary = read_planning_summary(message.planning_context_json)
        if summary:
            summaries[str(message.id)] = summary
    if not summaries:
        return
    # RLS authorizes owned cloud vaults once for the whole history, not per message.
    allowed = set((await db.execute(select(Vault.id).where(
        Vault.id.in_({summary.vault_id for summary in summaries.values()}),
        Vault.vault_type == "cloud", Vault.is_deleted.is_(False),
    ))).scalars().all())
    for message_id, summary in summaries.items():
        if summary.vault_id in allowed:
            by_message[message_id].planning_context = summary
            by_message[message_id].planning_context_status = "available"


# ── Endpoints ──


def _message_history_order():
    # Legacy tied timestamps have no recoverable turn sequence. Keep their read
    # order deterministic without changing stored records or inventing timestamps.
    return (SynixMessageRow.created_at.asc(), case(
        (SynixMessageRow.role == 'system', 0), (SynixMessageRow.role == 'user', 1),
        (SynixMessageRow.role == 'assistant', 2), else_=3), SynixMessageRow.id.asc())


async def _turn_timestamps(db: AsyncSession, conversation_id: UUID) -> tuple[datetime, datetime]:
    # The caller holds the conversation row lock across allocation and commit.
    last = (await db.execute(select(func.max(SynixMessageRow.created_at)).where(
        SynixMessageRow.conversation_id == conversation_id))).scalar_one()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    try:
        question = max(now, last + timedelta(microseconds=1)) if last is not None else now
        return question, question + timedelta(microseconds=1)
    except OverflowError:
        raise HTTPException(409, 'Conversation timestamps cannot be advanced safely. No turn was saved.') from None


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
async def get_provider_status(db: AsyncSession = Depends(get_db),
                              legacy_fixture: bool = Depends(legacy_browser_fixture_available)) -> SynixProviderStatusResponse:
    """Return provider readiness without exposing secrets."""
    provider = _provider_status()
    if has_browser_authority(db) and not (legacy_fixture and provider.mode == "mock"):
        return SynixProviderStatusResponse(status="unavailable", provider="none", model="", mode="withheld",
            reason="Open Research access to review the Web provider and source permissions.")
    return provider


@router.post("/synix/calendar-context", response_model=CalendarContextResponse)
@limiter.limit("30/minute")
async def get_synix_calendar_context(
    payload: SynixCalendarContextRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    legacy_fixture: bool = Depends(legacy_browser_fixture_available),
) -> CalendarContextResponse:
    """Read eligible occurrences only; never infer complete availability or write."""
    if has_browser_authority(db) and not legacy_fixture:
        raise HTTPException(409, "Open Research access to review the current Calendar source permissions.")
    await check_browser_ai_mode(db)
    window = CalendarContextWindow.model_validate(payload.model_dump(mode="json", exclude={"vault_id"}))
    return await read_calendar_context(db, payload.vault_id, window)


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
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    legacy_fixture: bool = Depends(legacy_browser_fixture_available),
) -> list[SynixConversationResponse]:
    """List all non-deleted conversations for the current user."""
    require_legacy_synix_read(db, legacy_fixture)
    stmt = (
        select(SynixConversation)
        .where(
            SynixConversation.user_id == user_id,
            SynixConversation.is_deleted.is_(False),
        )
        .order_by(SynixConversation.updated_at.desc())
    )
    convs = (await db.execute(stmt)).scalars().all()
    return [_to_conversation_response(c) for c in convs]


@router.delete(
    "/conversations/{conversation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_conversation(
    conversation_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Soft-delete a conversation without removing its sync tombstone."""
    conversation = await _get_synix_conversation(conversation_id, user_id, db)
    conversation.is_deleted = True
    conversation.hlc_timestamp = generate_server_hlc()
    conversation.updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/conversations/{conversation_id}/messages",
    response_model=list[SynixMessageResponse],
)
async def get_conversation_messages(
    conversation_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    legacy_fixture: bool = Depends(legacy_browser_fixture_available),
) -> list[SynixMessageResponse]:
    """Get all messages for a conversation, including citation sources per assistant message."""
    require_legacy_synix_read(db, legacy_fixture)
    await _get_synix_conversation(conversation_id, user_id, db)

    msg_stmt = (
        select(SynixMessageRow)
        .where(SynixMessageRow.conversation_id == conversation_id, SynixMessageRow.is_deleted.is_(False))
        .order_by(*_message_history_order())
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
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> SynixSendResponse:
    """Append a mobile chat prompt and read-only cited response."""
    generation = await check_browser_ai_mode(db)
    if has_browser_authority(db):
        raise HTTPException(409, "Open Research access to choose the sources for a Web question.")
    conversation = await _get_synix_conversation(conversation_id, user_id, db, lock=True)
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
    question_at, answer_at = await _turn_timestamps(db, conversation.id)
    user_message = SynixMessageRow(
        conversation_id=conversation.id,
        role="user",
        content=prompt,
        created_at=question_at,
        updated_at=question_at,
        hlc_timestamp=generate_server_hlc(),
    )
    db.add(user_message)

    sources = await _search_mobile_chat_sources(db, vault_id=request.vault_id, query=prompt)
    reply = _build_mobile_chat_reply(prompt, sources)
    assistant_message = SynixMessageRow(
        conversation_id=conversation.id,
        role="assistant",
        content=reply,
        created_at=answer_at,
        updated_at=answer_at,
        token_count=len(reply.split()),
        latency_ms=round((perf_counter() - started_at) * 1000),
        sources_json=json.dumps([_source_dump(source) for source in sources]),
        hlc_timestamp=generate_server_hlc(),
    )
    db.add(assistant_message)

    if conversation.title == "New Chat":
        conversation.title = _clean_title(prompt)
    conversation.updated_at = answer_at
    conversation.hlc_timestamp = generate_server_hlc()

    await check_browser_ai_mode(db, generation)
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
    request: SynixAgentRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    legacy_fixture: bool = Depends(legacy_browser_fixture_available),
) -> SynixAgentResponse:
    """Run the review-gated Synix agent over AI-eligible cloud-vault context."""
    generation = await check_browser_ai_mode(db)
    browser = has_browser_authority(db)
    if browser and (not legacy_fixture or _provider_status().mode != "mock"):
        raise HTTPException(409, "Open Research access to review the Web provider and source permissions.")
    receipt_id = f"synix-agent:{request.operation_id}" if request.operation_id else None
    request_identity: dict[str, object] = {"conversation_id": str(conversation_id), "vault_id": str(request.vault_id), "content": request.content}
    if request.calendar_window is not None:
        request_identity["calendar_window"] = request.calendar_window.model_dump(mode="json")
    digest = _agent_digest(request_identity)
    receipt = await existing_operation(db, user_id, receipt_id) if receipt_id else None
    conversation = await _get_synix_conversation(conversation_id, user_id, db)
    await _get_agent_vault(request.vault_id, db)

    content = request.content.strip()
    if not content:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message content is required.")
    if len(content) > MAX_AGENT_PROMPT_CHARS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Message content must be {MAX_AGENT_PROMPT_CHARS} characters or fewer.",
        )

    # Authorization precedes replay; configuration may have changed since a commit.
    if receipt is not None:
        if receipt.request_hash != digest:
            raise HTTPException(409, "This Synix operation was already used with different content.")
        try:
            saved = json.loads(receipt.response_json)
            response = SynixAgentResponse.model_validate(saved["response"])
        except (ValueError, TypeError, KeyError):
            raise HTTPException(503, "The saved Synix acknowledgment is unavailable. Keep the same operation ID.") from None
        assistant = next((message for message in response.messages if message.role == "assistant"), None)
        ignored = await reviewed_calendar_creations(db, UUID(assistant.id), user_id, request.vault_id) if assistant and request.calendar_window else set()
        context, sources, _ = await _load_agent_context(db, vault_id=request.vault_id, prompt=content,
            window=request.calendar_window, omit_event_ids=ignored)
        if saved.get("context_hash") != _agent_digest({"context": context, "sources": [_source_dump(source) for source in sources]}):
            raise HTTPException(409, "AI context changed since this turn was saved. Open conversation history; do not automatically resubmit it.")
        # Never revive a decided card through an older turn acknowledgment.
        current_actions = []
        for action in response.review_actions:
            row = await db.get(SynixReviewActionRow, UUID(action.id))
            if row is not None and not row.is_deleted:
                current_actions.append(review_response(row, available=await review_available(db, row)))
            else:
                current_actions.append(action.model_copy(update={"payload": {}, "blocked_reason":
                    "This legacy proposal has no durable approval record. Request a new proposal."}))
        response.review_actions = current_actions
        for message in response.messages:
            if message.role == "assistant":
                message.review_actions = current_actions
        return response

    started_at = perf_counter()
    provider = _provider_status()
    if provider.status != "ready":
        raise HTTPException(status_code=503, detail="The AI provider is not configured. No conversation turn was saved. Check AI settings.")
    context, sources, calendar_context = await _load_agent_context(db, vault_id=request.vault_id, prompt=content, window=request.calendar_window)
    context_hash = _agent_digest({"context": context, "sources": [_source_dump(source) for source in sources]})
    await check_browser_ai_mode(db, generation)
    model_payload = {} if browser else await _call_gemini_agent(content, context, sources)
    # Do not hold entity locks across external inference. Refresh and authorize
    # before committing so a concurrent deletion cannot be undone by stale state.
    if request.calendar_window:
        await lock_calendar_writes(db, request.vault_id, reviewing=True)
    await _get_agent_vault(request.vault_id, db, lock=True)
    conversation = await _get_synix_conversation(conversation_id, user_id, db, lock=True)
    latest_context, latest_sources, _ = await _load_agent_context(db, vault_id=request.vault_id, prompt=content, window=request.calendar_window)
    if context_hash != _agent_digest({"context": latest_context, "sources": [_source_dump(source) for source in latest_sources]}):
        raise HTTPException(409, "AI context changed while generating the answer. No conversation turn was saved. Review and try again.")
    await check_browser_ai_mode(db, generation, stable=True)
    answer = _clean_string(model_payload.get("answer")) or _fallback_answer(content, context, sources, provider)
    steps = _normalize_steps(model_payload.get("steps"), len(context), provider)
    review_actions = _normalize_review_actions(
        model_payload.get("review_actions"),
        content=content,
        vault_id=request.vault_id,
        sources=sources,
        mock_mode=provider.mode == "mock",
    )
    if request.calendar_window:
        for action in review_actions:
            if action.type == "create_calendar_event":
                action.payload["timezone"] = request.calendar_window.timezone
    unavailable_capabilities: list[str] = []
    if provider.status != "ready":
        unavailable_capabilities.append("live_ai_provider")
    unavailable_capabilities.extend(["voice_memo", "ocr", "web_clip", "tts"])
    if calendar_context:
        unavailable_capabilities.extend(calendar_context.unavailable_capabilities)
    latency_ms = round((perf_counter() - started_at) * 1000)

    question_at, answer_at = await _turn_timestamps(db, conversation.id)
    user_message = SynixMessageRow(
        conversation_id=conversation.id,
        role="user",
        content=content,
        created_at=question_at,
        updated_at=question_at,
        hlc_timestamp=generate_server_hlc(),
    )
    assistant_message = SynixMessageRow(
        conversation_id=conversation.id,
        role="assistant",
        content=answer,
        created_at=answer_at,
        updated_at=answer_at,
        token_count=len(answer.split()),
        latency_ms=latency_ms,
        sources_json=json.dumps([_source_dump(source) for source in sources]),
        hlc_timestamp=generate_server_hlc(),
    )
    summary = planning_summary(calendar_context, assistant_message.created_at) if calendar_context else None
    if summary:
        assistant_message.planning_context_json = summary.model_dump_json()
    db.add(user_message)
    db.add(assistant_message)
    context_refs = json.dumps([({"kind": "calendar_window", "window": item["window"], "snapshot_revision": item["snapshot_revision"]}
        if item["kind"] == "calendar_window" else {"kind": item["kind"], "entity_id": item["entity_id"]}) for item in context])
    # Preserve exact proposal fields once; clients send decisions, never replacement payloads.
    stored_actions = [SynixReviewActionRow(
        id=UUID(action.id), user_id=user_id, vault_id=request.vault_id, conversation_id=conversation.id,
        message_id=assistant_message.id, action_type=action.type, label=action.label,
        rationale=action.rationale, confidence=action.confidence, payload_json=json.dumps(action.payload, allow_nan=False),
        context_json=context_refs, hlc_timestamp=generate_server_hlc(),
    ) for action in review_actions]
    for action in stored_actions:
        db.add(action)
    review_actions = [review_response(action) for action in stored_actions]

    if conversation.title == "New Chat":
        conversation.title = _clean_title(content)
    conversation.model_id = provider.model
    conversation.updated_at = answer_at
    conversation.hlc_timestamp = generate_server_hlc()

    messages = [
        _to_message_response_with_sources(user_message, []),
        _to_message_response_with_sources(assistant_message, sources),
    ]
    messages[-1].review_actions = review_actions
    if summary:
        messages[-1].planning_context = summary
        messages[-1].planning_context_status = "available"
    response = SynixAgentResponse(
        operation_id=request.operation_id,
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
        calendar_context=calendar_context,
    )
    if receipt_id:
        db.add(BrowserOperationReceipt(user_id=user_id, operation_id=receipt_id,
            request_hash=digest, response_json=json.dumps({"schema_version": 1, "context_hash": context_hash,
                "response": response.model_dump(mode="json")}, allow_nan=False)))
    try:
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Could not confirm the saved Synix turn. Retry with the same operation ID.") from None
    return response


async def _get_review_action(action_id: UUID, user_id: UUID, db: AsyncSession, *, lock: bool = False) -> SynixReviewActionRow:
    stmt = select(SynixReviewActionRow).where(SynixReviewActionRow.id == action_id,
        SynixReviewActionRow.user_id == user_id, SynixReviewActionRow.is_deleted.is_(False))
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    row = (await db.execute(stmt)).scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "Review proposal not found.")
    await _get_synix_conversation(row.conversation_id, user_id, db, lock=lock)
    return row


@router.get("/synix/review-actions/{action_id}", response_model=SynixReviewActionResponse)
async def get_review_action(action_id: UUID, user_id: UUID = Depends(get_current_user_id),
                            db: AsyncSession = Depends(get_db),
                            legacy_fixture: bool = Depends(legacy_browser_fixture_available)) -> SynixReviewActionResponse:
    require_legacy_synix_read(db, legacy_fixture)
    row = await _get_review_action(action_id, user_id, db)
    return review_response(row, available=await review_available(db, row))


@router.post("/synix/review-actions/{action_id}/decision", response_model=SynixReviewActionResponse)
async def decide_review_action(action_id: UUID, request: SynixReviewDecisionRequest,
                               user_id: UUID = Depends(get_current_user_id),
                               db: AsyncSession = Depends(get_db),
                               legacy_fixture: bool = Depends(legacy_browser_fixture_available)) -> SynixReviewActionResponse:
    if has_browser_authority(db) and not (legacy_fixture and _provider_status().mode == "mock"):
        raise HTTPException(409, "Review current Web proposals in Research access. Earlier decisions remain in history.")
    generation = await check_browser_ai_mode(db)
    proposal = await _get_review_action(action_id, user_id, db)
    try:
        refs = json.loads(proposal.context_json)
        reviewing_calendar = any(isinstance(ref, dict) and ref.get("kind") == "calendar_window" for ref in refs)
    except (ValueError, TypeError):
        reviewing_calendar = True
    # Same ordering as sync: Calendar fence precedes collection, receipt and row locks.
    await lock_calendar_writes(db, proposal.vault_id, reviewing=reviewing_calendar)
    if proposal.action_type == 'create_quest':
        from backend.quest_collections_lifecycle import lock_collection_lifecycle
        await lock_collection_lifecycle(db, proposal.vault_id)
    if proposal.action_type == 'create_knowledge_graph_link':
        from backend.api.v1.knowledge_graph import authorize_graph_write, graph_browser_actor
        actor = graph_browser_actor(db)
        if actor is not None:
            # Match manual Graph writes before locking the Vault or its endpoints.
            await authorize_graph_write(db, proposal.vault_id, actor)
    # The immutable action ID is also the stable decision operation ID. Both tabs
    # serialize here before row locking; a retry cannot create a second entity.
    receipt_id = f"synix-review:{action_id}"
    digest = _agent_digest(request.model_dump())
    receipt = await existing_operation(db, user_id, receipt_id)
    row = await _get_review_action(action_id, user_id, db, lock=True)
    await _get_agent_vault(row.vault_id, db, lock=True)
    await check_browser_ai_mode(db, generation, stable=True)
    available = await review_available(db, row, lock=True)
    if receipt is not None:
        if receipt.request_hash != digest:
            raise HTTPException(409, "This proposal already has a different recorded decision. Reload conversation history.")
        if request.decision == "accepted" and not available:
            raise HTTPException(409, "The proposal source is no longer available to AI.")
        return review_response(row, available=available)
    if row.status != "pending" or row.hlc_timestamp != request.expected_revision:
        raise HTTPException(409, "This proposal changed. Reload conversation history before deciding.")
    if request.decision == "accepted":
        if not available:
            raise HTTPException(409, "The proposal source is no longer available to AI. Dismiss it or request a new proposal.")
        row.created_entity_id = await stage_review_entity(db, row)
    row.status = request.decision
    row.hlc_timestamp = generate_server_hlc()
    row.updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    response = review_response(row, available=available)
    receipt_data = response.model_dump(mode="json")
    if request.decision == "accepted" and reviewing_calendar and row.action_type == "create_calendar_event":
        await db.flush()
        created = await db.get(CalendarEvent, row.created_entity_id)
        receipt_data["schedule_creation"] = {"entity_id": str(created.id), "revision": created.hlc_timestamp}
    db.add(BrowserOperationReceipt(user_id=user_id, operation_id=receipt_id, request_hash=digest,
        response_json=json.dumps(receipt_data, allow_nan=False)))
    try:
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Could not confirm the proposal decision. Retry the same decision; do not submit a different one.") from None
    return response


@router.get(
    "/conversations/{conversation_id}",
    response_model=ConversationWithMessagesResponse,
)
async def get_conversation_with_messages(
    conversation_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    legacy_fixture: bool = Depends(legacy_browser_fixture_available),
) -> ConversationWithMessagesResponse:
    """Get a single conversation with all its messages and citation sources."""
    require_legacy_synix_read(db, legacy_fixture)
    conv = await _get_synix_conversation(conversation_id, user_id, db)

    msg_stmt = (
        select(SynixMessageRow)
        .where(SynixMessageRow.conversation_id == conversation_id, SynixMessageRow.is_deleted.is_(False))
        .order_by(*_message_history_order())
    )
    messages = (await db.execute(msg_stmt)).scalars().all()

    return ConversationWithMessagesResponse(
        conversation=_to_conversation_response(conv),
        messages=await _to_message_responses_batched(messages, db),
    )
