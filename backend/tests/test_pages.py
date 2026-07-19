import hashlib
import json
from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.db.models import Block, Page, User, Vault
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import get_current_user_id
from helpers import rls_session

pytestmark = pytest.mark.anyio




async def _ensure_user(user_id: UUID) -> None:
    async with AsyncSessionLocal() as session:
        existing = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
        if existing is not None:
            return
        session.add(
            User(
                id=user_id,
                email=f"{user_id}@test.local",
                google_oauth_id=f"google-{user_id}",
                name="Test User",
            )
        )
        await session.commit()


async def _create_vault(client: httpx.AsyncClient, name: str = "Vault A") -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": "📚"},
    )
    assert response.status_code == 201
    return response.json()


async def _create_page(client: httpx.AsyncClient, vault_id: str, title: str = "Test Page") -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/pages",
        json={"title": title, "folder_id": None, "icon_emoji": None},
    )
    assert response.status_code == 201
    return response.json()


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


async def test_post_pages_creates_seed_block(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client)
    page = await _create_page(client, vault["id"], title="Seed Block Page")

    async with rls_session(context["user_id"]) as session:
        stmt = select(Block).where(Block.page_id == UUID(page["id"]), Block.is_deleted.is_(False))
        blocks = (await session.execute(stmt)).scalars().all()

    assert len(blocks) == 1
    assert blocks[0].block_type == "text"
    assert blocks[0].ordering_index == "a0"


async def test_get_page_returns_blocks_ordered_by_ordering_index(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Ordering Vault")
    page = await _create_page(client, vault["id"], title="Ordering Page")

    create_one = await client.post(
        f"/api/v1/pages/{page['id']}/blocks",
        json={"block_type": "text", "content": "third", "ordering_index": "c0", "properties": None},
    )
    assert create_one.status_code == 201

    create_two = await client.post(
        f"/api/v1/pages/{page['id']}/blocks",
        json={"block_type": "text", "content": "second", "ordering_index": "b0", "properties": None},
    )
    assert create_two.status_code == 201

    response = await client.get(f"/api/v1/pages/{page['id']}")
    assert response.status_code == 200
    body = response.json()
    ordering = [block["ordering_index"] for block in body["blocks"]]
    assert ordering == sorted(ordering)


async def test_get_page_backlinks_returns_wikilink_source_blocks(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Backlink Vault")
    target_page = await _create_page(client, vault["id"], title="Target Page")
    source_page = await _create_page(client, vault["id"], title="Source Page")
    other_vault = await _create_vault(client, name="Other Backlink Vault")
    other_vault_page = await _create_page(client, other_vault["id"], title="External Source")

    rich_content = json.dumps(
        {
            "type": "doc",
            "content": [
                {
                    "type": "paragraph",
                    "content": [
                        {
                            "type": "text",
                            "text": "A source mentions [[Target Page]] and [[ target   page ]].",
                        }
                    ],
                }
            ],
        },
        separators=(",", ":"),
    )
    backlink_block = await client.post(
        f"/api/v1/pages/{source_page['id']}/blocks",
        json={
            "block_type": "text",
            "content": rich_content,
            "ordering_index": "b1",
            "properties": None,
        },
    )
    assert backlink_block.status_code == 201

    self_link_block = await client.post(
        f"/api/v1/pages/{target_page['id']}/blocks",
        json={
            "block_type": "text",
            "content": "Self links [[Target Page]] are not backlinks.",
            "ordering_index": "b2",
            "properties": None,
        },
    )
    assert self_link_block.status_code == 201

    cross_vault_block = await client.post(
        f"/api/v1/pages/{other_vault_page['id']}/blocks",
        json={
            "block_type": "text",
            "content": "Other vault links [[Target Page]] are excluded.",
            "ordering_index": "b3",
            "properties": None,
        },
    )
    assert cross_vault_block.status_code == 201

    response = await client.get(f"/api/v1/pages/{target_page['id']}/backlinks")

    assert response.status_code == 200
    body = response.json()
    assert len(body) == 1
    assert body[0]["source_page"]["id"] == source_page["id"]
    assert body[0]["block_id"] == backlink_block.json()["id"]
    assert body[0]["occurrence_count"] == 2
    assert "[[Target Page]]" in body[0]["snippet"]


async def test_patch_page_updates_visual_metadata_aliases(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Visual Meta Vault")
    page = await _create_page(client, vault["id"], title="Visual Meta Page")

    response = await client.patch(
        f"/api/v1/pages/{page['id']}",
        json={"emoji": "🧠", "banner_url": "vault-image://localhost/vault/banner.png"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["emoji"] == "🧠"
    assert body["icon_emoji"] == "🧠"
    assert body["banner_url"] == "vault-image://localhost/vault/banner.png"
    assert body["cover_image_url"] == "vault-image://localhost/vault/banner.png"

    cleared = await client.patch(
        f"/api/v1/pages/{page['id']}",
        json={"emoji": None, "banner_url": None},
    )

    assert cleared.status_code == 200
    cleared_body = cleared.json()
    assert cleared_body["emoji"] is None
    assert cleared_body["icon_emoji"] is None
    assert cleared_body["banner_url"] is None
    assert cleared_body["cover_image_url"] is None


async def test_page_title_metadata_rejects_blank_titles(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Title Guard Vault")

    create_response = await client.post(
        f"/api/v1/vaults/{vault['id']}/pages",
        json={"title": "   ", "folder_id": None, "icon_emoji": None},
    )
    assert create_response.status_code == 400
    assert create_response.json()["detail"] == "Page title cannot be blank."

    page = await _create_page(client, vault["id"], title="Valid Title")
    update_response = await client.patch(
        f"/api/v1/pages/{page['id']}",
        json={"title": "   "},
    )
    assert update_response.status_code == 400
    assert update_response.json()["detail"] == "Page title cannot be blank."


async def test_page_title_metadata_is_trimmed(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Title Trim Vault")

    page_response = await client.post(
        f"/api/v1/vaults/{vault['id']}/pages",
        json={"title": "  Trimmed Title  ", "folder_id": None, "icon_emoji": None},
    )
    assert page_response.status_code == 201
    assert page_response.json()["title"] == "Trimmed Title"

    update_response = await client.patch(
        f"/api/v1/pages/{page_response.json()['id']}",
        json={"title": "  Updated Title  "},
    )
    assert update_response.status_code == 200
    assert update_response.json()["title"] == "Updated Title"


async def test_post_blocks_computes_sha256_content_hash(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Hash Vault")
    page = await _create_page(client, vault["id"], title="Hash Page")
    content = "Hello sync world"

    response = await client.post(
        f"/api/v1/pages/{page['id']}/blocks",
        json={
            "block_type": "text",
            "content": content,
            "ordering_index": "b1",
            "properties": None,
        },
    )

    assert response.status_code == 201
    body = response.json()
    assert body["content_hash"] == hashlib.sha256(content.encode()).hexdigest()


async def test_post_blocks_with_json_rich_text_computes_sha256_content_hash(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="JSON Hash Vault")
    page = await _create_page(client, vault["id"], title="JSON Hash Page")
    json_content = json.dumps(
        {
            "type": "doc",
            "content": [
                {
                    "type": "paragraph",
                    "content": [{"type": "text", "text": "TipTap rich text block"}],
                }
            ],
        },
        separators=(",", ":"),
    )

    response = await client.post(
        f"/api/v1/pages/{page['id']}/blocks",
        json={
            "block_type": "text",
            "content": json_content,
            "ordering_index": "b2",
            "properties": None,
        },
    )

    assert response.status_code == 201
    body = response.json()
    assert body["content_hash"] == hashlib.sha256(json_content.encode()).hexdigest()


async def test_patch_block_recomputes_content_hash_for_updated_json_content(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="JSON Rehash Vault")
    page = await _create_page(client, vault["id"], title="JSON Rehash Page")
    json_content_v1 = json.dumps(
        {
            "type": "doc",
            "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "Draft version"}]}
            ],
        },
        separators=(",", ":"),
    )
    json_content_v2 = json.dumps(
        {
            "type": "doc",
            "content": [
                {"type": "heading", "attrs": {"level": 2}, "content": [{"type": "text", "text": "Final Title"}]},
                {"type": "paragraph", "content": [{"type": "text", "text": "Updated body copy"}]},
            ],
        },
        separators=(",", ":"),
    )

    created = await client.post(
        f"/api/v1/pages/{page['id']}/blocks",
        json={
            "block_type": "text",
            "content": json_content_v1,
            "ordering_index": "b3",
            "properties": None,
        },
    )
    assert created.status_code == 201
    created_body = created.json()
    block_id = created_body["id"]

    response = await client.patch(
        f"/api/v1/blocks/{block_id}",
        json={"content": json_content_v2},
    )

    assert response.status_code == 200
    body = response.json()
    expected_old_hash = hashlib.sha256(json_content_v1.encode()).hexdigest()
    expected_new_hash = hashlib.sha256(json_content_v2.encode()).hexdigest()
    assert created_body["content_hash"] == expected_old_hash
    assert body["content_hash"] == expected_new_hash
    assert body["content_hash"] != expected_old_hash


async def test_delete_page_soft_deletes_page(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Delete Page Vault")
    page = await _create_page(client, vault["id"], title="Delete Me")
    page_id = UUID(page["id"])

    response = await client.delete(f"/api/v1/pages/{page_id}")
    assert response.status_code == 204

    async with rls_session(context["user_id"]) as session:
        db_page = (await session.execute(select(Page).where(Page.id == page_id))).scalar_one_or_none()

    assert db_page is not None
    assert db_page.is_deleted is True


async def test_sync_pull_since_hlc_returns_only_newer_entities(client_and_user_context) -> None:
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id)

    older_page_id = uuid4()
    newer_page_id = uuid4()

    async with rls_session(user_id) as session:
        vault = Vault(
            user_id=user_id,
            name="Sync Vault",
            vault_type="cloud",
            icon_emoji=None,
            hlc_timestamp="001",
        )
        session.add(vault)
        await session.flush()

        session.add(
            Page(
                id=older_page_id,
                vault_id=vault.id,
                folder_id=None,
                title="Older Page",
                hlc_timestamp="003",
            )
        )
        session.add(
            Page(
                id=newer_page_id,
                vault_id=vault.id,
                folder_id=None,
                title="Newer Page",
                hlc_timestamp="009",
            )
        )
        await session.commit()

    response = await client.get("/api/v1/sync/pull", params={"since_hlc": "005"})
    assert response.status_code == 200
    body = response.json()

    page_ids = {item["id"] for item in body["pages"]}
    assert str(newer_page_id) in page_ids
    assert str(older_page_id) not in page_ids
