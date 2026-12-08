"""Bounded excerpts from current, explicitly granted ordinary Cloud sources."""
import json
import re
from uuid import UUID

from sqlalchemy import and_, func, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.ai.synix_source_contract import MAX_SOURCES, EligibleSource, EligibleSourceCatalogue, SourceCategory, SourceEvidence
from backend.db.databank import DatabankCollection, DatabankRecord
from backend.db.models import Block, Page, SynixSourceGrant

MAX_EXCERPT = 640
MAX_BLOCK_BYTES = 16_000
MAX_CATALOGUE = 24


def eligible_text(value: str) -> str:
    """Extract authored text without embedded metadata or attachments."""
    try:
        root = json.loads(value)
    except json.JSONDecodeError:
        # Some retained text blocks predate the rich document encoding.
        return "" if value.lstrip().startswith(("{", "[")) else re.sub(r"\s+", " ", value).strip()[:MAX_EXCERPT]
    except RecursionError:
        return ""
    chunks: list[str] = []

    def walk(node: object, depth: int) -> None:
        if not isinstance(node, dict) or depth > 32 or len(chunks) >= 128:
            return
        kind = node.get("type")
        if not isinstance(kind, str):
            return
        if kind == "text" and isinstance(node.get("text"), str):
            chunks.append(node["text"])
        elif kind in {"doc", "paragraph", "heading", "blockquote", "bulletList",
                      "orderedList", "listItem", "taskList", "taskItem", "codeBlock"}:
            children = node.get("content")
            if isinstance(children, list):
                for child in children[:128]:
                    walk(child, depth + 1)

    if isinstance(root, dict) and root.get("type") == "doc":
        walk(root, 0)
    return re.sub(r"\s+", " ", " ".join(chunks)).strip()[:MAX_EXCERPT]


async def enabled_source_categories(db: AsyncSession, vault: UUID, actor: UUID) -> set[str]:
    grant = select(SynixSourceGrant.category).where(
        SynixSourceGrant.vault_id == vault, SynixSourceGrant.user_id == actor, SynixSourceGrant.enabled.is_(True),
    )
    return set((await db.execute(grant)).scalars())


def eligible_pages(vault: UUID, categories: set[str]):
    # Resolve the canonical Page identity first. A collection record cannot
    # fall back to the ordinary Page grant when its collection is retired.
    title = func.left(Page.title, 240).label("title")
    paths = []
    if "page" in categories:
        paths.append(and_(DatabankRecord.page_id.is_(None), Page.ai_lineage_known.is_(True)))
    if "collection_record" in categories:
        paths.append(and_(DatabankRecord.ai_lineage_known.is_(True), DatabankCollection.is_deleted.is_(False)))
    if not paths:
        return None
    return (select(Page.id.label("id"), title, Page.hlc_timestamp.label("page_revision"),
        DatabankRecord.collection_id, DatabankCollection.revision.label("collection_revision"),
        DatabankRecord.revision.label("record_revision")).select_from(Page)
        .outerjoin(DatabankRecord, and_(DatabankRecord.page_id == Page.id, DatabankRecord.vault_id == Page.vault_id))
        .outerjoin(DatabankCollection, and_(DatabankCollection.id == DatabankRecord.collection_id,
                                           DatabankCollection.vault_id == Page.vault_id))
        .where(Page.vault_id == vault, Page.is_deleted.is_(False), Page.exclude_from_ai.is_(False), or_(*paths)))


async def source_catalogue(db: AsyncSession, vault: UUID, actor: UUID, term: str,
                           selected: list[UUID]) -> EligibleSourceCatalogue:
    query = eligible_pages(vault, await enabled_source_categories(db, vault, actor))
    if query is None:
        return EligibleSourceCatalogue(matches=[], selected=[], partial=False)

    def item(row) -> EligibleSource:
        return EligibleSource(id=row["id"], title=row["title"],
                              kind="collection_record" if row["collection_id"] else "page")

    # Revalidate the named selections independently of the search term and cap.
    saved = (await db.execute(query.where(Page.id.in_(selected)))).mappings().all() if selected else []
    needle = term.strip().lower()
    if needle:
        query = query.where(func.strpos(func.lower(Page.title), needle) > 0)
    matches = (await db.execute(query.order_by(func.lower(Page.title), Page.id).limit(MAX_CATALOGUE + 1))).mappings().all()
    return EligibleSourceCatalogue(matches=[item(row) for row in matches[:MAX_CATALOGUE]],
                                   selected=[item(row) for row in saved], partial=len(matches) > MAX_CATALOGUE)


async def current_sources(db: AsyncSession, vault: UUID, actor: UUID, ids: list[UUID]) -> list[SourceEvidence]:
    if not ids or len(ids) > MAX_SOURCES or len(set(ids)) != len(ids):
        raise ValueError("Choose up to eight different sources.")
    query = eligible_pages(vault, await enabled_source_categories(db, vault, actor))
    if query is None:
        return []
    # The scoped operation holds its Vault order. Also lock the canonical
    # parents because ordinary block and Page writes lock a Page directly.
    await db.execute(select(Page.id).where(Page.id.in_(ids), Page.vault_id == vault)
                     .order_by(Page.id).with_for_update(read=True))
    pages = (await db.execute(query.where(Page.id.in_(ids)))).mappings().all()
    by_identity = {page["id"]: page for page in pages}
    sources: list[SourceEvidence] = []
    for identity in ids:
        if (page := by_identity.get(identity)) is None:
            continue
        blocks = (await db.execute(select(Block.id, Block.hlc_timestamp, Block.content).where(
            Block.page_id == identity, Block.is_deleted.is_(False),
            Block.block_type.in_(("text", "heading", "quote", "code", "list", "bulleted_list", "numbered_list")),
            func.octet_length(Block.content) <= MAX_BLOCK_BYTES,
        ).order_by(Block.ordering_index, Block.id).limit(8))).all()
        match = next(((block, excerpt) for block in blocks if (excerpt := eligible_text(block.content))), None)
        sources.append(SourceEvidence(kind="collection_record" if page["collection_id"] else "page",
            id=identity, title=page["title"], page_revision=page["page_revision"],
            collection_id=page["collection_id"], collection_revision=page["collection_revision"],
            record_revision=page["record_revision"],
            block_id=match[0].id if match else None, block_revision=match[0].hlc_timestamp if match else None,
            excerpt=match[1] if match else ""))
    return sources
