"""Stage canonical Page nodes inside the caller's transaction."""

import hashlib
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import Block, Page, utc_now
from backend.sync_utils import generate_server_hlc


async def stage_page(
    db: AsyncSession,
    *,
    vault_id: UUID,
    title: str,
    page_id: UUID | None = None,
    folder_id: UUID | None = None,
    icon_emoji: str | None = None,
    emoji: str | None = None,
    banner_url: str | None = None,
    body: str = "",
    authored_blank: bool = False,
) -> Page:
    page = Page(
        vault_id=vault_id,
        folder_id=folder_id,
        title=title,
        icon_emoji=icon_emoji,
        emoji=emoji,
        banner_url=banner_url,
        cover_image_url=banner_url,
        ai_lineage_known=authored_blank and not body,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    if page_id is not None:
        page.id = page_id

    db.add(page)
    await db.flush()
    db.add(Block(
        page_id=page.id,
        block_type="text",
        content=body,
        content_hash=hashlib.sha256(body.encode()).hexdigest(),
        ordering_index="0|hzzzzz:",
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    ))
    return page
