import json
import re
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Block, Folder, Page, Vault, utc_now
from backend.db.session import get_db
from backend.page_authoring import stage_page
from backend.schemas.pages import (
    BlockResponse,
    CreatePageRequest,
    PageBacklinkResponse,
    PageResponse,
    PageWithBlocksResponse,
    UpdatePageRequest,
)
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import ScopedVaultRoute, opt_in_web_vault
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    tags=["pages"],
    route_class=ScopedVaultRoute,
    dependencies=[Depends(set_rls_context)],
)

MAX_PAGE_TITLE_LENGTH = 200
WIKILINK_PATTERN = re.compile(r"\[\[([^\]\n]{1,120})\]\]")
MAX_BACKLINK_SNIPPET_LENGTH = 180


def _normalize_page_title(title: str) -> str:
    normalized = title.strip()
    if not normalized:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Page title cannot be blank.",
        )
    if len(normalized) > MAX_PAGE_TITLE_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Page title must be {MAX_PAGE_TITLE_LENGTH} characters or fewer.",
        )
    return normalized


def _normalize_wikilink_title(title: str) -> str:
    return " ".join(title.strip().split())


def _extract_text(value: object) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, list):
        chunks: list[str] = []
        for item in value:
            chunks.extend(_extract_text(item))
        return chunks
    if isinstance(value, dict):
        chunks: list[str] = []
        for item in value.values():
            chunks.extend(_extract_text(item))
        return chunks
    return []


def _extract_block_text(content: str) -> str:
    try:
        parsed = json.loads(content)
    except json.JSONDecodeError:
        return content
    return " ".join(_extract_text(parsed))


def _extract_wikilink_titles(text: str) -> list[str]:
    return [_normalize_wikilink_title(match.group(1)) for match in WIKILINK_PATTERN.finditer(text)]


def _create_backlink_snippet(text: str, target_title: str) -> str:
    collapsed_text = " ".join(text.split())
    if len(collapsed_text) <= MAX_BACKLINK_SNIPPET_LENGTH:
        return collapsed_text

    match_start = collapsed_text.lower().find(f"[[{target_title.lower()}]]")
    if match_start < 0:
        match_start = collapsed_text.lower().find(target_title.lower())
    if match_start < 0:
        return f"{collapsed_text[: MAX_BACKLINK_SNIPPET_LENGTH - 1].rstrip()}…"

    half_window = MAX_BACKLINK_SNIPPET_LENGTH // 2
    start = max(0, match_start - half_window)
    end = min(len(collapsed_text), start + MAX_BACKLINK_SNIPPET_LENGTH)
    start = max(0, end - MAX_BACKLINK_SNIPPET_LENGTH)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(collapsed_text) else ""
    return f"{prefix}{collapsed_text[start:end].strip()}{suffix}"


def _to_page_response(page: Page) -> PageResponse:
    return PageResponse(
        id=str(page.id),
        vault_id=str(page.vault_id),
        folder_id=str(page.folder_id) if page.folder_id else None,
        title=page.title,
        icon_emoji=page.icon_emoji,
        cover_image_url=page.cover_image_url,
        emoji=page.emoji,
        banner_url=page.banner_url,
        exclude_from_ai=page.exclude_from_ai,
        is_pinned=page.is_pinned,
        word_count=page.word_count,
        hlc_timestamp=page.hlc_timestamp,
        is_deleted=page.is_deleted,
        created_at=page.created_at.isoformat(),
        updated_at=page.updated_at.isoformat(),
    )


def _to_block_response(block: Block) -> BlockResponse:
    return BlockResponse(
        id=str(block.id),
        page_id=str(block.page_id),
        block_type=block.block_type,
        content=block.content,
        content_hash=block.content_hash,
        ordering_index=block.ordering_index,
        properties=block.properties,
        hlc_timestamp=block.hlc_timestamp,
        is_deleted=block.is_deleted,
        created_at=block.created_at.isoformat(),
        updated_at=block.updated_at.isoformat(),
    )


async def _ensure_vault_exists(db: AsyncSession, vault_id: UUID) -> Vault:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    return vault


@router.get("/vaults/{vault_id}/pages", response_model=list[PageResponse])
async def list_pages(
    vault_id: UUID,
    response: Response,
    folder_id: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> list[PageResponse]:
    response.headers["Cache-Control"] = "private, no-store"
    await opt_in_web_vault(db, vault_id, user_id)
    await _ensure_vault_exists(db, vault_id)

    stmt = select(Page).where(Page.vault_id == vault_id, Page.is_deleted.is_(False))
    if folder_id is not None:
        try:
            folder_uuid = UUID(folder_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="folder_id must be a valid UUID.",
            ) from exc
        stmt = stmt.where(Page.folder_id == folder_uuid)

    pages = (await db.execute(stmt.order_by(Page.created_at.asc()))).scalars().all()
    return [_to_page_response(page) for page in pages]


@router.post(
    "/vaults/{vault_id}/pages",
    response_model=PageResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_page(
    vault_id: UUID,
    payload: CreatePageRequest,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> PageResponse:
    await opt_in_web_vault(db, vault_id, user_id, "create")
    await _ensure_vault_exists(db, vault_id)

    folder_uuid: UUID | None = None
    if payload.folder_id is not None:
        try:
            folder_uuid = UUID(payload.folder_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="folder_id must be a valid UUID.",
            ) from exc

        folder_stmt = select(Folder).where(
            Folder.id == folder_uuid,
            Folder.vault_id == vault_id,
            Folder.is_deleted.is_(False),
        )
        folder = (await db.execute(folder_stmt)).scalar_one_or_none()
        if folder is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")

    page = await stage_page(
        db,
        vault_id=vault_id,
        folder_id=folder_uuid,
        title=_normalize_page_title(payload.title),
        icon_emoji=payload.icon_emoji or payload.emoji,
        emoji=payload.emoji or payload.icon_emoji,
        banner_url=payload.banner_url,
        authored_blank=True,
    )
    await db.flush()
    await db.commit()
    return _to_page_response(page)


@router.get("/pages/{page_id}", response_model=PageWithBlocksResponse)
async def get_page(
    page_id: UUID, response: Response, vault_id: UUID | None = Query(default=None),
    db: AsyncSession = Depends(get_db), user_id: UUID = Depends(get_current_user_id),
) -> PageWithBlocksResponse:
    response.headers["Cache-Control"] = "private, no-store"
    await opt_in_web_vault(db, vault_id, user_id)
    page_stmt = select(Page).where(Page.id == page_id, Page.is_deleted.is_(False))
    if vault_id is not None:
        page_stmt = page_stmt.where(Page.vault_id == vault_id)
    page = (await db.execute(page_stmt)).scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found.")

    block_stmt = (
        select(Block)
        .where(Block.page_id == page_id, Block.is_deleted.is_(False))
        .order_by(Block.ordering_index.asc())
    )
    blocks = (await db.execute(block_stmt)).scalars().all()

    return PageWithBlocksResponse(
        page=_to_page_response(page),
        blocks=[_to_block_response(block) for block in blocks],
    )


@router.get("/pages/{page_id}/backlinks", response_model=list[PageBacklinkResponse])
async def list_page_backlinks(
    page_id: UUID, response: Response, vault_id: UUID | None = Query(default=None),
    db: AsyncSession = Depends(get_db), user_id: UUID = Depends(get_current_user_id),
) -> list[PageBacklinkResponse]:
    response.headers["Cache-Control"] = "private, no-store"
    await opt_in_web_vault(db, vault_id, user_id)
    page_stmt = select(Page).where(Page.id == page_id, Page.is_deleted.is_(False))
    if vault_id is not None:
        page_stmt = page_stmt.where(Page.vault_id == vault_id)
    target_page = (await db.execute(page_stmt)).scalar_one_or_none()
    if target_page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found.")

    target_title = _normalize_wikilink_title(target_page.title)
    if not target_title:
        return []
    comparable_title = target_title.lower()

    source_stmt = (
        select(Block, Page)
        .join(Page, Block.page_id == Page.id)
        .where(
            Page.vault_id == target_page.vault_id,
            Page.id != target_page.id,
            Page.is_deleted.is_(False),
            Block.is_deleted.is_(False),
        )
        .order_by(Page.updated_at.desc(), Block.ordering_index.asc())
    )
    rows = (await db.execute(source_stmt)).all()

    backlinks: list[PageBacklinkResponse] = []
    seen_blocks: set[UUID] = set()
    for block, source_page in rows:
        if block.id in seen_blocks:
            continue
        block_text = _extract_block_text(block.content)
        matched_titles = [
            title for title in _extract_wikilink_titles(block_text)
            if title.lower() == comparable_title
        ]
        if not matched_titles:
            continue

        seen_blocks.add(block.id)
        backlinks.append(
            PageBacklinkResponse(
                source_page=_to_page_response(source_page),
                block_id=str(block.id),
                block_type=block.block_type,
                snippet=_create_backlink_snippet(block_text, target_title),
                occurrence_count=len(matched_titles),
            )
        )

    return backlinks


@router.patch("/pages/{page_id}", response_model=PageResponse)
async def update_page(
    page_id: UUID,
    payload: UpdatePageRequest,
    vault_id: UUID | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> PageResponse:
    capability = "manage" if payload.exclude_from_ai is not None else "edit"
    await opt_in_web_vault(db, vault_id, user_id, capability)
    page_stmt = select(Page).where(Page.id == page_id, Page.is_deleted.is_(False)).with_for_update()
    if vault_id is not None:
        page_stmt = page_stmt.where(Page.vault_id == vault_id)
    page = (await db.execute(page_stmt)).scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found.")

    folder_field_provided = "folder_id" in payload.model_fields_set
    has_other_updates = any(
        [
            payload.title is not None,
            payload.icon_emoji is not None,
            "emoji" in payload.model_fields_set,
            "banner_url" in payload.model_fields_set,
            payload.is_pinned is not None,
            payload.exclude_from_ai is not None,
        ]
    )
    if not folder_field_provided and not has_other_updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if payload.title is not None:
        page.title = _normalize_page_title(payload.title)
    if payload.icon_emoji is not None:
        page.icon_emoji = payload.icon_emoji
        page.emoji = payload.icon_emoji
    if "emoji" in payload.model_fields_set:
        page.emoji = payload.emoji
        page.icon_emoji = payload.emoji
    if "banner_url" in payload.model_fields_set:
        page.banner_url = payload.banner_url
        page.cover_image_url = payload.banner_url
    if payload.is_pinned is not None:
        page.is_pinned = payload.is_pinned
    if payload.exclude_from_ai is not None:
        page.exclude_from_ai = payload.exclude_from_ai

    if folder_field_provided:
        if payload.folder_id is None:
            page.folder_id = None
        else:
            try:
                folder_uuid = UUID(payload.folder_id)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="folder_id must be a valid UUID.",
                ) from exc

            folder_stmt = select(Folder).where(
                Folder.id == folder_uuid,
                Folder.vault_id == page.vault_id,
                Folder.is_deleted.is_(False),
            )
            folder = (await db.execute(folder_stmt)).scalar_one_or_none()
            if folder is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Folder not found.",
                )
            page.folder_id = folder.id

    page.hlc_timestamp = generate_server_hlc()
    page.updated_at = utc_now()

    await db.commit()
    return _to_page_response(page)


@router.delete("/pages/{page_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_page(page_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    stmt = select(Page).where(Page.id == page_id, Page.is_deleted.is_(False)).with_for_update()
    page = (await db.execute(stmt)).scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found.")

    page.is_deleted = True
    page.hlc_timestamp = generate_server_hlc()
    page.updated_at = utc_now()

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
