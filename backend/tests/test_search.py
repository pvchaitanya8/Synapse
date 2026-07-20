import json
from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.db.models import User
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import get_current_user_id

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


async def _create_vault(client: httpx.AsyncClient, name: str = "Search Vault") -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": None},
    )
    assert response.status_code == 201
    return response.json()


async def _create_page(client: httpx.AsyncClient, vault_id: str, title: str) -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/pages",
        json={"title": title, "folder_id": None, "icon_emoji": None},
    )
    assert response.status_code == 201
    return response.json()


async def _create_block(client: httpx.AsyncClient, page_id: str, text: str) -> dict:
    content = json.dumps(
        {
            "type": "doc",
            "content": [{"type": "paragraph", "content": [{"type": "text", "text": text}]}],
        },
        separators=(",", ":"),
    )
    response = await client.post(
        f"/api/v1/pages/{page_id}/blocks",
        json={"block_type": "text", "content": content, "ordering_index": "b0", "properties": None},
    )
    assert response.status_code == 201
    return response.json()


async def _create_quest(
    client: httpx.AsyncClient,
    vault_id: str,
    title: str,
    *,
    description: str | None = None,
    status: str = "todo",
    due_date: str | None = None,
) -> dict:
    payload: dict = {"title": title, "status": status}
    if description is not None:
        payload["description"] = description
    if due_date is not None:
        payload["due_date"] = due_date
    response = await client.post(f"/api/v1/vaults/{vault_id}/quests", json=payload)
    assert response.status_code == 201
    return response.json()


async def _create_calendar_event(
    client: httpx.AsyncClient,
    vault_id: str,
    title: str,
    *,
    description: str | None = None,
    location: str | None = None,
    start_time: str = "2026-06-01T09:00:00Z",
    end_time: str = "2026-06-01T10:00:00Z",
) -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/calendar-events",
        json={
            "title": title,
            "description": description,
            "location": location,
            "start_time": start_time,
            "end_time": end_time,
            "timezone": "UTC",
        },
    )
    assert response.status_code == 201
    return response.json()


async def test_global_search_returns_cross_module_results_with_predictable_ranking(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client)

    exact_page = await _create_page(client, vault["id"], "Project Atlas")
    body_page = await _create_page(client, vault["id"], "Research Notes")
    await _create_block(client, body_page["id"], "Meeting notes for Project Atlas launch planning.")
    quest = await _create_quest(
        client,
        vault["id"],
        "Review roadmap",
        description="Project Atlas backlog needs sequencing.",
    )
    subtask_response = await client.post(
        f"/api/v1/quests/{quest['id']}/subtasks",
        json={"title": "Prepare Project Atlas checklist"},
    )
    assert subtask_response.status_code == 201
    capture_response = await client.post(
        "/api/v1/captures",
        json={
            "vault_id": vault["id"],
            "title": "Quick note",
            "body": "- [ ] Project Atlas follow-up",
            "audio_transcription": "Project Atlas voice memo",
        },
    )
    assert capture_response.status_code == 201
    await _create_calendar_event(
        client,
        vault["id"],
        "Planning Session",
        description="Discuss Project Atlas risks.",
        location="Atlas room",
    )

    response = await client.get(f"/api/v1/vaults/{vault['id']}/search", params={"query": "Project Atlas"})

    assert response.status_code == 200
    body = response.json()
    result_types = {item["entity_type"] for item in body["results"]}
    assert {"page", "block", "quest", "q_card", "calendar_event"}.issubset(result_types)
    assert body["results"][0]["entity_type"] == "page"
    assert body["results"][0]["entity_id"] == exact_page["id"]
    assert "title" in body["results"][0]["match_fields"]
    assert body["results"][0]["score"] > next(
        item["score"] for item in body["results"] if item["entity_type"] == "block"
    )


async def test_search_filters_by_entity_type_status_and_tag(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Filter Vault")

    tagged_page = await _create_page(client, vault["id"], "Research Protocol")
    untagged_page = await _create_page(client, vault["id"], "Research Backlog")
    del untagged_page
    tag_response = await client.post(f"/api/v1/vaults/{vault['id']}/tags", json={"name": "Research"})
    assert tag_response.status_code == 201
    tag = tag_response.json()
    apply_tag_response = await client.post(
        f"/api/v1/tags/{tag['id']}/entities",
        json={"entity_type": "page", "entity_id": tagged_page["id"]},
    )
    assert apply_tag_response.status_code == 201

    done_quest = await _create_quest(client, vault["id"], "Research Quest Done", status="done")
    await _create_quest(client, vault["id"], "Research Quest Todo", status="todo")

    tagged_response = await client.get(
        f"/api/v1/vaults/{vault['id']}/search",
        params={"query": "Research", "entity_type": "page", "tag_id": tag["id"]},
    )
    assert tagged_response.status_code == 200
    tagged_results = tagged_response.json()["results"]
    assert [item["entity_id"] for item in tagged_results] == [tagged_page["id"]]
    assert tagged_results[0]["metadata"]["tags"] == ["Research"]

    status_response = await client.get(
        f"/api/v1/vaults/{vault['id']}/search",
        params={"query": "Research", "entity_type": "quest", "status": "done"},
    )
    assert status_response.status_code == 200
    status_results = status_response.json()["results"]
    assert [item["entity_id"] for item in status_results] == [done_quest["id"]]
    assert status_results[0]["metadata"]["status"] == "done"


async def test_search_filters_calendar_results_by_date_window(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Date Filter Vault")

    included = await _create_calendar_event(
        client,
        vault["id"],
        "Review Launch Plan",
        description="Windowed search target",
        start_time="2026-06-10T09:00:00Z",
        end_time="2026-06-10T10:00:00Z",
    )
    await _create_calendar_event(
        client,
        vault["id"],
        "Review Launch Retrospective",
        description="Outside the requested date window",
        start_time="2026-07-10T09:00:00Z",
        end_time="2026-07-10T10:00:00Z",
    )

    response = await client.get(
        f"/api/v1/vaults/{vault['id']}/search",
        params={
            "query": "Review Launch",
            "entity_type": "calendar_event",
            "start": "2026-06-01T00:00:00Z",
            "end": "2026-06-30T23:59:59Z",
        },
    )

    assert response.status_code == 200
    results = response.json()["results"]
    assert [item["entity_id"] for item in results] == [included["id"]]
    assert results[0]["metadata"]["start_time"] == "2026-06-10T09:00:00Z"
