"""Welcome Page Provisioning Service.

Provisions a \"Welcome to Synapse\" guide page in the user's default cloud vault
upon onboarding completion.  Idempotent — calling twice for the same user
produces exactly one welcome page.
"""

import hashlib
import json
import logging
from copy import deepcopy
from pathlib import Path
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Block, Page, Vault, utc_now
from backend.sync_utils import generate_server_hlc

logger = logging.getLogger(__name__)

WELCOME_PAGE_TITLE = "Welcome to Synapse"
_TEMPLATE_PATH = Path(__file__).resolve().parent.parent / "templates" / "welcome_page.json"


def _load_welcome_template() -> dict:
    """Load the TipTap JSON template from disk."""
    with open(_TEMPLATE_PATH, encoding="utf-8") as fh:
        return json.load(fh)


def _personalize(template: dict, first_name: str) -> dict:
    """Replace {first_name} placeholder in the template heading."""
    result = deepcopy(template)

    def visit(node):
        if isinstance(node, dict):
            if node.get("type") == "text" and isinstance(node.get("text"), str):
                node["text"] = node["text"].replace("{first_name}", first_name)
            for value in node.values():
                visit(value)
        elif isinstance(node, list):
            for value in node:
                visit(value)

    visit(result)
    return result


async def _get_user_first_name(user_id: UUID, db: AsyncSession) -> str:
    """Retrieve the user's display name and return the first token."""
    row = await db.execute(
        text("SELECT name FROM \"user\" WHERE id = :uid"),
        {"uid": str(user_id)},
    )
    result = row.scalar_one_or_none()
    if result is None:
        return "Friend"
    return result.split()[0] if result.strip() else "Friend"


async def _get_or_create_default_cloud_vault(
    user_id: UUID, db: AsyncSession
) -> Vault:
    """Return the user's first cloud vault, creating one if none exists."""
    stmt = (
        select(Vault)
        .where(
            Vault.user_id == user_id,
            Vault.vault_type == "cloud",
            Vault.is_deleted.is_(False),
        )
        .order_by(Vault.created_at.asc())
        .limit(1)
    )
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is not None:
        return vault

    vault = Vault(
        user_id=user_id,
        name="My Vault",
        vault_type="cloud",
        icon_emoji="🧠",
        hlc_timestamp=generate_server_hlc(),
    )
    db.add(vault)
    await db.flush()
    return vault


async def _welcome_page_exists(user_id: UUID, db: AsyncSession) -> bool:
    """Check if a Welcome page already exists for this user's cloud vaults."""
    stmt = text("""
        SELECT 1
        FROM page p
        JOIN vault v ON p.vault_id = v.id
        WHERE v.user_id = :uid
          AND v.vault_type = 'cloud'
          AND v.is_deleted = false
          AND p.title = :title
          AND p.is_deleted = false
        LIMIT 1
    """)
    result = await db.execute(stmt, {"uid": str(user_id), "title": WELCOME_PAGE_TITLE})
    return result.scalar_one_or_none() is not None


def _build_blocks_from_template(
    page_id: UUID, template: dict
) -> list[Block]:
    """Convert the TipTap document nodes into Block rows.

    Each top-level node in template["content"] becomes a separate block.
    This gives the page editor discrete syncable units.
    """
    blocks: list[Block] = []
    for idx, node in enumerate(template.get("content", [])):
        node_json = json.dumps(node, ensure_ascii=False, separators=(",", ":"))
        content_hash = hashlib.sha256(node_json.encode()).hexdigest()
        # Ordering index: use alphabetical fractional indexing (a0, a1, a2, …)
        ordering = f"a{idx}"
        block = Block(
            page_id=page_id,
            block_type=node.get("type", "paragraph"),
            content=node_json,
            content_hash=content_hash,
            ordering_index=ordering,
            hlc_timestamp=generate_server_hlc(),
        )
        blocks.append(block)
    return blocks


async def provision_welcome_page(user_id: UUID, db: AsyncSession) -> Page | None:
    """Provision the Welcome page for a user.  Idempotent.

    Returns the created Page, or None if it already exists.
    """
    # Serialize concurrent completions before checking for an existing guide.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                     {"key": f"welcome-page:{user_id}"})
    if await _welcome_page_exists(user_id, db):
        logger.info("Welcome page already exists for user %s — skipping.", user_id)
        return None

    first_name = await _get_user_first_name(user_id, db)
    vault = await _get_or_create_default_cloud_vault(user_id, db)

    template = _load_welcome_template()
    template = _personalize(template, first_name)

    # Compute word count from template text nodes
    raw_text = json.dumps(template, ensure_ascii=False)
    word_count = len(raw_text.split()) // 2  # rough estimate

    page_now = utc_now()
    page = Page(
        vault_id=vault.id,
        title=WELCOME_PAGE_TITLE,
        icon_emoji="👋",
        hlc_timestamp=generate_server_hlc(),
        word_count=word_count,
        updated_at=page_now,
    )
    db.add(page)
    await db.flush()  # materialise page.id before creating blocks

    blocks = _build_blocks_from_template(page.id, template)
    for block in blocks:
        db.add(block)

    await db.commit()
    await db.refresh(page)

    logger.info(
        "Provisioned welcome page %s with %d blocks for user %s.",
        page.id,
        len(blocks),
        user_id,
    )
    return page
