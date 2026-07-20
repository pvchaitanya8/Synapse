from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.db.models import KnowledgeGraphEdge, QuestAttachment, User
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


async def _create_vault(client: httpx.AsyncClient, name: str = "Attachment Vault") -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": None},
    )
    assert response.status_code == 201
    return response.json()


async def _create_quest(client: httpx.AsyncClient, vault_id: str, title: str = "Quest with links") -> dict:
    response = await client.post(f"/api/v1/vaults/{vault_id}/quests", json={"title": title})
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


async def test_quest_links_crud_for_supported_entity_types_without_kg_edges(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client)
    quest = await _create_quest(client, vault["id"])

    page_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/pages",
        json={"title": "Launch notes", "folder_id": None, "icon_emoji": None},
    )
    assert page_resp.status_code == 201
    page = page_resp.json()

    canvas_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/canvases",
        json={"title": "Launch map", "folder_id": None, "icon_emoji": None},
    )
    assert canvas_resp.status_code == 201
    canvas = canvas_resp.json()

    event_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/calendar-events",
        json={
            "title": "Launch review",
            "start_time": "2026-05-12T09:00:00Z",
            "end_time": "2026-05-12T10:00:00Z",
        },
    )
    assert event_resp.status_code == 201
    event = event_resp.json()

    capture_resp = await client.post(
        "/api/v1/captures",
        json={
            "title": "Launch Q Card",
            "body": "Remember the rollout checklist",
            "source": "manual",
            "vault_id": vault["id"],
        },
    )
    assert capture_resp.status_code == 201
    q_card = capture_resp.json()

    targets = [
        ("page", page["id"], "Launch notes"),
        ("canvas", canvas["id"], "Launch map"),
        ("calendar_event", event["id"], "Launch review"),
        ("q_card", q_card["id"], "Launch Q Card"),
    ]

    created_ids: list[str] = []
    for target_type, target_id, expected_title in targets:
        response = await client.post(
            f"/api/v1/quests/{quest['id']}/links",
            json={"target_type": target_type, "target_id": target_id},
        )
        assert response.status_code == 201
        body = response.json()
        created_ids.append(body["id"])
        assert body["is_link"] is True
        assert body["linked_entity_type"] == target_type
        assert body["linked_entity_id"] == target_id
        assert body["linked_entity_title"] == expected_title
        assert body["mime_type"] == "application/x-synapse-link"
        assert body["upload_status"] == "linked"
        assert body["storage_key"] == f"synapse-link://{target_type}/{target_id}"

    duplicate_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/links",
        json={"target_type": "page", "target_id": page["id"]},
    )
    assert duplicate_resp.status_code == 201
    assert duplicate_resp.json()["id"] == created_ids[0]

    list_resp = await client.get(f"/api/v1/quests/{quest['id']}/links")
    assert list_resp.status_code == 200
    assert {item["linked_entity_type"] for item in list_resp.json()} == {"page", "canvas", "calendar_event", "q_card"}

    delete_resp = await client.delete(f"/api/v1/quests/{quest['id']}/attachments/{created_ids[0]}")
    assert delete_resp.status_code == 204

    after_delete_resp = await client.get(f"/api/v1/quests/{quest['id']}/links")
    assert after_delete_resp.status_code == 200
    assert {item["id"] for item in after_delete_resp.json()} == set(created_ids[1:])

    async with rls_session(context["user_id"]) as session:
        kg_edges = (await session.execute(select(KnowledgeGraphEdge))).scalars().all()
        link_rows = (
            await session.execute(
                select(QuestAttachment).where(
                    QuestAttachment.quest_id == UUID(quest["id"]),
                    QuestAttachment.mime_type == "application/x-synapse-link",
                )
            )
        ).scalars().all()

    assert kg_edges == []
    assert len(link_rows) == 4


async def test_quest_attachment_metadata_returns_existing_upload_endpoint(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client)
    quest = await _create_quest(client, vault["id"])

    response = await client.post(
        f"/api/v1/quests/{quest['id']}/attachments",
        json={
            "filename": "../launch-plan.md",
            "mime_type": "text/markdown",
            "size_bytes": 42,
        },
    )

    assert response.status_code == 201
    body = response.json()
    assert body["id"] == body["attachment"]["id"]
    assert body["attachment"]["filename"] == "launch-plan.md"
    assert body["attachment"]["storage_key"].endswith("/launch-plan.md")
    assert body["upload_url"].startswith(f"/api/v1/attachments/{body['id']}/upload-url")
    assert "content_type=text%2Fmarkdown" in body["upload_url"]

    patch_resp = await client.patch(
        f"/api/v1/quests/{quest['id']}/attachments/{body['id']}",
        json={"upload_status": "cloud_r2"},
    )
    assert patch_resp.status_code == 200
    assert patch_resp.json()["upload_status"] == "cloud_r2"


async def test_quest_link_rejects_entities_outside_quest_vault(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    source_vault = await _create_vault(client, name="Quest Vault")
    other_vault = await _create_vault(client, name="Other Vault")
    quest = await _create_quest(client, source_vault["id"])

    page_resp = await client.post(
        f"/api/v1/vaults/{other_vault['id']}/pages",
        json={"title": "Wrong vault page", "folder_id": None, "icon_emoji": None},
    )
    assert page_resp.status_code == 201

    link_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/links",
        json={"target_type": "page", "target_id": page_resp.json()["id"]},
    )
    assert link_resp.status_code == 404
