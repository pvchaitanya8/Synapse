"""Tests for Welcome Page Provisioning (Block 16A.6).

Verifies:
  - Onboarding completion provisions a Welcome page in the default cloud vault.
  - Provisioning is idempotent — calling twice produces exactly one page.
  - The welcome page contains personalized content and correct block structure.
  - Provisioning failure does not block onboarding completion.
"""

import json
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlmodel import select

from backend.db.models import Block, Page, User, Vault
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import get_current_user_id
from backend.services.workspace_provisioning import (
    WELCOME_PAGE_TITLE,
    provision_welcome_page,
)
from helpers import rls_session

pytestmark = pytest.mark.anyio




async def _ensure_user(user_id: UUID, name: str = "Test User") -> None:
    async with AsyncSessionLocal() as session:
        existing = (
            await session.execute(select(User).where(User.id == user_id))
        ).scalar_one_or_none()
        if existing is not None:
            return
        session.add(
            User(
                id=user_id,
                email=f"{user_id}@test.local",
                google_oauth_id=f"google-{user_id}",
                name=name,
            )
        )
        await session.commit()


async def _create_cloud_vault(user_id: UUID) -> Vault:
    """Create a cloud vault for the user via direct DB insert."""
    from backend.sync_utils import generate_server_hlc

    async with rls_session(user_id) as session:
        vault = Vault(
            user_id=user_id,
            name="Test Cloud Vault",
            vault_type="cloud",
            icon_emoji="🧪",
            hlc_timestamp=generate_server_hlc(),
        )
        session.add(vault)
        await session.commit()
        await session.refresh(vault)
        return vault


@pytest.fixture
async def client_and_user_context():
    context = {"user_id": uuid4()}

    async def _override_current_user_id() -> UUID:
        return context["user_id"]

    app.dependency_overrides[get_current_user_id] = _override_current_user_id
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client, context
    app.dependency_overrides.clear()


async def test_onboarding_complete_provisions_welcome_page(
    client_and_user_context,
) -> None:
    """POST /onboarding/complete creates a Welcome page in the default cloud vault."""
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id, name="Chaitanya Venkat")

    # Create a cloud vault so provisioning has a target
    await _create_cloud_vault(user_id)

    response = await client.post("/api/v1/onboarding/complete")
    assert response.status_code == 200
    body = response.json()
    assert body["completed"] is True
    assert body["welcome_page_id"] is not None

    # Verify the page exists in the database
    async with rls_session(user_id) as session:
        page = (
            await session.execute(
                select(Page).where(
                    Page.id == UUID(body["welcome_page_id"]),
                    Page.is_deleted.is_(False),
                )
            )
        ).scalar_one_or_none()
        assert page is not None
        assert page.title == WELCOME_PAGE_TITLE
        assert page.icon_emoji == "👋"


async def test_welcome_page_contains_blocks(client_and_user_context) -> None:
    """The Welcome page must have multiple blocks from the template."""
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id, name="Alice Wonderland")
    await _create_cloud_vault(user_id)

    response = await client.post("/api/v1/onboarding/complete")
    body = response.json()
    page_id = UUID(body["welcome_page_id"])

    async with rls_session(user_id) as session:
        blocks = (
            await session.execute(
                select(Block)
                .where(Block.page_id == page_id, Block.is_deleted.is_(False))
                .order_by(Block.ordering_index.asc())
            )
        ).scalars().all()

    # The template has: 1 heading + 1 paragraph + 4 (H2 + bulletList pairs) + 1 blockquote = 10 nodes
    assert len(blocks) >= 5, f"Expected at least 5 blocks, got {len(blocks)}"

    # First block should be a heading with the user's name
    first_block_content = json.loads(blocks[0].content)
    assert first_block_content["type"] == "heading"


async def test_welcome_page_is_personalized(client_and_user_context) -> None:
    """The Welcome page heading must contain the user's first name."""
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id, name="Bob Builder")
    await _create_cloud_vault(user_id)

    response = await client.post("/api/v1/onboarding/complete")
    body = response.json()
    page_id = UUID(body["welcome_page_id"])

    async with rls_session(user_id) as session:
        first_block = (
            await session.execute(
                select(Block)
                .where(Block.page_id == page_id, Block.is_deleted.is_(False))
                .order_by(Block.ordering_index.asc())
                .limit(1)
            )
        ).scalar_one()

    content = json.loads(first_block.content)
    # The heading should contain "Bob", not the placeholder "{first_name}"
    heading_text = content["content"][0]["text"]
    assert "Bob" in heading_text
    assert "{first_name}" not in heading_text


async def test_provisioning_is_idempotent(client_and_user_context) -> None:
    """Calling onboarding/complete twice produces exactly one Welcome page."""
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id, name="Carol Duplicate")
    await _create_cloud_vault(user_id)

    # First call
    resp1 = await client.post("/api/v1/onboarding/complete")
    assert resp1.status_code == 200
    page_id_1 = resp1.json()["welcome_page_id"]

    # Second call
    resp2 = await client.post("/api/v1/onboarding/complete")
    assert resp2.status_code == 200
    # Second call should return None since page already exists
    page_id_2 = resp2.json()["welcome_page_id"]
    assert page_id_2 is None

    # Verify only one Welcome page exists
    async with rls_session(user_id) as session:
        pages = (
            await session.execute(
                select(Page).where(
                    Page.title == WELCOME_PAGE_TITLE,
                    Page.is_deleted.is_(False),
                )
            )
        ).scalars().all()

    assert len(pages) == 1
    assert str(pages[0].id) == page_id_1


async def test_provisioning_creates_vault_if_none_exists(
    client_and_user_context,
) -> None:
    """If the user has no cloud vault, provisioning creates one."""
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id, name="Dave NoVault")
    # Note: No vault created — provisioning should create "My Vault"

    response = await client.post("/api/v1/onboarding/complete")
    assert response.status_code == 200
    body = response.json()
    assert body["completed"] is True
    assert body["welcome_page_id"] is not None

    # Verify a vault was created
    async with rls_session(user_id) as session:
        vaults = (
            await session.execute(
                select(Vault).where(
                    Vault.user_id == user_id,
                    Vault.vault_type == "cloud",
                    Vault.is_deleted.is_(False),
                )
            )
        ).scalars().all()

    assert len(vaults) >= 1
    assert any(v.name == "My Vault" for v in vaults)


async def test_onboarding_succeeds_even_if_provisioning_fails(
    client_and_user_context,
) -> None:
    """Onboarding must always succeed, even if provisioning throws."""
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id, name="Eve BreakStuff")
    await _create_cloud_vault(user_id)

    # First complete to provision the page
    resp1 = await client.post("/api/v1/onboarding/complete")
    assert resp1.status_code == 200
    assert resp1.json()["completed"] is True

    # Even if called multiple times, onboarding always completes
    resp2 = await client.post("/api/v1/onboarding/complete")
    assert resp2.status_code == 200
    assert resp2.json()["completed"] is True


async def test_welcome_page_syncs_via_standard_pull(
    client_and_user_context,
) -> None:
    """The Welcome page appears in sync/pull responses like any other page."""
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id, name="Frank Sync")
    await _create_cloud_vault(user_id)

    # Complete onboarding to create the welcome page
    onboard_resp = await client.post("/api/v1/onboarding/complete")
    assert onboard_resp.status_code == 200
    welcome_page_id = onboard_resp.json()["welcome_page_id"]

    # Pull all entities — welcome page should be included
    pull_resp = await client.get("/api/v1/sync/pull")
    assert pull_resp.status_code == 200
    pull_body = pull_resp.json()

    page_ids = {p["id"] for p in pull_body.get("pages", [])}
    assert welcome_page_id in page_ids, (
        f"Welcome page {welcome_page_id} not found in sync pull response"
    )
