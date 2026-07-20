from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func
from sqlmodel import select

from backend.db.models import CanvasEdge, User
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import get_current_user_id

pytestmark = pytest.mark.anyio




async def _ensure_user(user_id: UUID) -> None:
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
                name="Test User",
            )
        )
        await session.commit()


async def _create_vault(
    client: httpx.AsyncClient, name: str = "Knowledge Graph Vault"
) -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": None},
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


async def _create_page(client: httpx.AsyncClient, vault_id: str, title: str) -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/pages",
        json={"title": title, "folder_id": None, "icon_emoji": None},
    )
    assert response.status_code == 201
    return response.json()


async def _create_tag(client: httpx.AsyncClient, vault_id: str, name: str) -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/tags",
        json={"name": name},
    )
    assert response.status_code == 201
    return response.json()


async def _create_quest(client: httpx.AsyncClient, vault_id: str, title: str) -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/quests",
        json={"title": title},
    )
    assert response.status_code == 201
    return response.json()


async def _create_calendar_event(
    client: httpx.AsyncClient, vault_id: str, title: str
) -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/calendar-events",
        json={
            "title": title,
            "start_time": "2026-06-01T09:00:00Z",
            "end_time": "2026-06-01T10:00:00Z",
            "timezone": "UTC",
        },
    )
    assert response.status_code == 201
    return response.json()


async def _create_q_card(client: httpx.AsyncClient, vault_id: str, title: str) -> dict:
    response = await client.post(
        "/api/v1/captures",
        json={"vault_id": vault_id, "title": title, "body": "Graph q-card body"},
    )
    assert response.status_code == 201
    return response.json()


async def _count_canvas_edges() -> int:
    async with AsyncSessionLocal() as session:
        result = await session.execute(select(func.count()).select_from(CanvasEdge))
        return int(result.scalar_one())


async def test_tag_crud(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="KG Tag CRUD Vault")

    created = await _create_tag(client, vault["id"], name="Architecture")
    assert UUID(created["id"])
    assert created["vault_id"] == vault["id"]
    assert created["name"] == "Architecture"

    list_resp = await client.get(f"/api/v1/vaults/{vault['id']}/tags")
    assert list_resp.status_code == 200
    listed_ids = {item["id"] for item in list_resp.json()}
    assert created["id"] in listed_ids

    patch_resp = await client.patch(
        f"/api/v1/tags/{created['id']}",
        json={"name": "Core Architecture", "color": "#3A86FF"},
    )
    assert patch_resp.status_code == 200
    updated = patch_resp.json()
    assert updated["name"] == "Core Architecture"
    assert updated["color"] == "#3A86FF"

    delete_resp = await client.delete(f"/api/v1/tags/{created['id']}")
    assert delete_resp.status_code == 204

    list_after_delete_resp = await client.get(f"/api/v1/vaults/{vault['id']}/tags")
    assert list_after_delete_resp.status_code == 200
    listed_ids_after_delete = {item["id"] for item in list_after_delete_resp.json()}
    assert created["id"] not in listed_ids_after_delete


async def test_tag_duplicate_name_conflict(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="KG Duplicate Vault")

    first_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/tags",
        json={"name": "Priority"},
    )
    assert first_resp.status_code == 201

    second_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/tags",
        json={"name": "Priority"},
    )
    assert second_resp.status_code == 409


async def test_entity_tag_application_to_page(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="KG Entity Tag Vault")
    page = await _create_page(client, vault["id"], title="Entity Tag Page")
    tag = await _create_tag(client, vault["id"], name="Research")

    apply_resp = await client.post(
        f"/api/v1/tags/{tag['id']}/entities",
        json={"entity_type": "page", "entity_id": page["id"]},
    )
    assert apply_resp.status_code == 201
    entity_tag = apply_resp.json()
    assert entity_tag["tag_id"] == tag["id"]
    assert entity_tag["entity_type"] == "page"
    assert entity_tag["entity_id"] == page["id"]

    list_entity_tags_resp = await client.get(f"/api/v1/entities/page/{page['id']}/tags")
    assert list_entity_tags_resp.status_code == 200
    listed_ids = {item["id"] for item in list_entity_tags_resp.json()}
    assert tag["id"] in listed_ids


async def test_knowledge_graph_rejects_self_reference(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="KG Self Ref Vault")
    page = await _create_page(client, vault["id"], title="Self Ref Page")

    response = await client.post(
        f"/api/v1/vaults/{vault['id']}/graph-edges",
        json={
            "source_entity_type": "page",
            "source_entity_id": page["id"],
            "target_entity_type": "page",
            "target_entity_id": page["id"],
            "edge_type": "related_to",
        },
    )
    assert response.status_code == 400


async def test_knowledge_graph_bidirectional_read_for_connected_pages(
    client_and_user_context,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="KG Bidirectional Vault")
    page_a = await _create_page(client, vault["id"], title="Page A")
    page_b = await _create_page(client, vault["id"], title="Page B")

    create_edge_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/graph-edges",
        json={
            "source_entity_type": "page",
            "source_entity_id": page_a["id"],
            "target_entity_type": "page",
            "target_entity_id": page_b["id"],
            "edge_type": "related_to",
        },
    )
    assert create_edge_resp.status_code == 201
    edge = create_edge_resp.json()

    list_a_resp = await client.get(f"/api/v1/graph-edges/entity/page/{page_a['id']}")
    assert list_a_resp.status_code == 200
    edge_ids_from_a = {item["id"] for item in list_a_resp.json()}
    assert edge["id"] in edge_ids_from_a

    list_b_resp = await client.get(f"/api/v1/graph-edges/entity/page/{page_b['id']}")
    assert list_b_resp.status_code == 200
    edge_ids_from_b = {item["id"] for item in list_b_resp.json()}
    assert edge["id"] in edge_ids_from_b


async def test_knowledge_graph_accepts_multi_entity_edges_and_rejects_cross_vault_edges(
    client_and_user_context,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault_a = await _create_vault(client, name="KG Multi Entity Vault A")
    vault_b = await _create_vault(client, name="KG Multi Entity Vault B")
    page_a = await _create_page(client, vault_a["id"], title="Page A")
    quest = await _create_quest(client, vault_a["id"], title="Graph Quest")
    event = await _create_calendar_event(client, vault_a["id"], title="Graph Event")
    q_card = await _create_q_card(client, vault_a["id"], title="Graph Q Card")
    page_b = await _create_page(client, vault_b["id"], title="Page B")

    canvas_edge_count_before = await _count_canvas_edges()
    edge_payloads = [
        {
            "source_entity_type": "page",
            "source_entity_id": page_a["id"],
            "target_entity_type": "quest",
            "target_entity_id": quest["id"],
            "edge_type": "references",
        },
        {
            "source_entity_type": "quest",
            "source_entity_id": quest["id"],
            "target_entity_type": "calendar_event",
            "target_entity_id": event["id"],
            "edge_type": "blocks",
        },
        {
            "source_entity_type": "q_card",
            "source_entity_id": q_card["id"],
            "target_entity_type": "page",
            "target_entity_id": page_a["id"],
            "edge_type": "related_to",
        },
    ]

    created_edges = []
    for payload in edge_payloads:
        response = await client.post(
            f"/api/v1/vaults/{vault_a['id']}/graph-edges", json=payload
        )
        assert response.status_code == 201
        created_edges.append(response.json())

    list_resp = await client.get(f"/api/v1/vaults/{vault_a['id']}/graph-edges")
    assert list_resp.status_code == 200
    listed_edges = list_resp.json()
    listed_ids = {item["id"] for item in listed_edges}
    assert {item["id"] for item in created_edges}.issubset(listed_ids)

    quest_entity_resp = await client.get(
        f"/api/v1/graph-edges/entity/quest/{quest['id']}"
    )
    assert quest_entity_resp.status_code == 200
    quest_edge_types = {
        (item["source_entity_type"], item["target_entity_type"])
        for item in quest_entity_resp.json()
    }
    assert ("page", "quest") in quest_edge_types
    assert ("quest", "calendar_event") in quest_edge_types

    canvas_entity_resp = await client.post(
        f"/api/v1/vaults/{vault_a['id']}/graph-edges",
        json={
            "source_entity_type": "canvas",
            "source_entity_id": page_a["id"],
            "target_entity_type": "page",
            "target_entity_id": page_a["id"],
            "edge_type": "related_to",
        },
    )
    assert canvas_entity_resp.status_code == 422
    assert await _count_canvas_edges() == canvas_edge_count_before

    cross_vault_resp = await client.post(
        f"/api/v1/vaults/{vault_a['id']}/graph-edges",
        json={
            "source_entity_type": "page",
            "source_entity_id": page_a["id"],
            "target_entity_type": "page",
            "target_entity_id": page_b["id"],
            "edge_type": "related_to",
        },
    )
    assert cross_vault_resp.status_code == 404
    assert cross_vault_resp.json()["detail"] == "Target page not found in route vault."


async def test_knowledge_graph_rejects_duplicate_page_edges(
    client_and_user_context,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="KG Duplicate Vault")
    page_a = await _create_page(client, vault["id"], title="Page A")
    page_b = await _create_page(client, vault["id"], title="Page B")

    payload = {
        "source_entity_type": "page",
        "source_entity_id": page_a["id"],
        "target_entity_type": "page",
        "target_entity_id": page_b["id"],
        "edge_type": "related_to",
    }

    first_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/graph-edges", json=payload
    )
    assert first_resp.status_code == 201

    duplicate_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/graph-edges", json=payload
    )
    assert duplicate_resp.status_code == 409
    assert (
        duplicate_resp.json()["detail"]
        == "A graph edge between these entities already exists."
    )


async def test_page_version_creation_and_ordering(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="KG Version Vault")
    page = await _create_page(client, vault["id"], title="Versioned Page")

    version1_resp = await client.post(
        f"/api/v1/pages/{page['id']}/versions",
        json={
            "title": "Version 1",
            "content_snapshot": "This is version 1.",
            "word_count": 50,
            "created_by": "user",
        },
    )
    assert version1_resp.status_code == 201
    version1 = version1_resp.json()

    version2_resp = await client.post(
        f"/api/v1/pages/{page['id']}/versions",
        json={
            "title": "Version 2",
            "content_snapshot": "This is version 2 with more content.",
            "word_count": 75,
            "created_by": "user",
        },
    )
    assert version2_resp.status_code == 201
    version2 = version2_resp.json()

    list_versions_resp = await client.get(f"/api/v1/pages/{page['id']}/versions")
    assert list_versions_resp.status_code == 200
    versions = list_versions_resp.json()
    assert len(versions) == 2
    assert versions[0]["id"] == version2["id"]
    assert versions[0]["version_number"] == 2
    assert versions[0]["word_count"] == 75
    assert versions[1]["id"] == version1["id"]
    assert versions[1]["version_number"] == 1
    assert versions[1]["word_count"] == 50


async def test_page_version_payload_validation(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Version Validation Vault")
    page = await _create_page(client, vault["id"], title="Version Validation Page")

    blank_title_resp = await client.post(
        f"/api/v1/pages/{page['id']}/versions",
        json={
            "title": "   ",
            "content_snapshot": "Valid snapshot",
            "word_count": 1,
            "created_by": "user",
        },
    )
    assert blank_title_resp.status_code == 400
    assert blank_title_resp.json()["detail"] == "Version title cannot be blank."

    blank_snapshot_resp = await client.post(
        f"/api/v1/pages/{page['id']}/versions",
        json={
            "title": "Valid title",
            "content_snapshot": "   ",
            "word_count": 1,
            "created_by": "user",
        },
    )
    assert blank_snapshot_resp.status_code == 400
    assert blank_snapshot_resp.json()["detail"] == "Version snapshot cannot be blank."

    negative_word_count_resp = await client.post(
        f"/api/v1/pages/{page['id']}/versions",
        json={
            "title": "Valid title",
            "content_snapshot": "Valid snapshot",
            "word_count": -1,
            "created_by": "user",
        },
    )
    assert negative_word_count_resp.status_code == 400
    assert (
        negative_word_count_resp.json()["detail"]
        == "Version word count cannot be negative."
    )


async def test_sync_pull_exposes_knowledge_graph_entities(
    client_and_user_context,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="KG Sync Vault")
    source_page = await _create_page(client, vault["id"], title="Sync Source Page")
    target_page = await _create_page(client, vault["id"], title="Sync Target Page")
    tag = await _create_tag(client, vault["id"], name="Sync Tag")

    entity_tag_resp = await client.post(
        f"/api/v1/tags/{tag['id']}/entities",
        json={"entity_type": "page", "entity_id": source_page["id"]},
    )
    assert entity_tag_resp.status_code == 201
    entity_tag = entity_tag_resp.json()

    edge_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/graph-edges",
        json={
            "source_entity_type": "page",
            "source_entity_id": source_page["id"],
            "target_entity_type": "page",
            "target_entity_id": target_page["id"],
            "edge_type": "related_to",
        },
    )
    assert edge_resp.status_code == 201
    edge = edge_resp.json()

    version1_resp = await client.post(
        f"/api/v1/pages/{source_page['id']}/versions",
        json={
            "title": "Sync V1",
            "content_snapshot": "Sync snapshot 1",
            "word_count": 50,
            "created_by": "user",
        },
    )
    assert version1_resp.status_code == 201
    version1 = version1_resp.json()

    version2_resp = await client.post(
        f"/api/v1/pages/{source_page['id']}/versions",
        json={
            "title": "Sync V2",
            "content_snapshot": "Sync snapshot 2",
            "word_count": 75,
            "created_by": "user",
        },
    )
    assert version2_resp.status_code == 201
    version2 = version2_resp.json()

    pull_resp = await client.get("/api/v1/sync/pull")
    assert pull_resp.status_code == 200
    payload = pull_resp.json()

    assert "tags" in payload
    assert "entity_tags" in payload
    assert "knowledge_graph_edges" in payload
    assert "page_versions" in payload

    assert tag["id"] in {item["id"] for item in payload["tags"]}
    assert entity_tag["id"] in {item["id"] for item in payload["entity_tags"]}
    assert edge["id"] in {item["id"] for item in payload["knowledge_graph_edges"]}
    version_ids = {item["id"] for item in payload["page_versions"]}
    assert version1["id"] in version_ids
    assert version2["id"] in version_ids
