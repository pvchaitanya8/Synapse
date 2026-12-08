import json
from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.config import settings
from backend.db.models import User
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import get_current_user_id
from backend.tests.test_databank_collections import account, browser, collection_path, operation
from backend.tests.test_time_block_review import path as time_block_path, schedule
from backend.tests.test_web_vault_roles import grant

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


async def test_owned_browser_search_hides_and_restores_collection_record_and_blocks():
    _, vault, token = await account()
    record, collection = uuid4(), uuid4()
    route = collection_path(vault, collection)
    query = f"/api/v1/vaults/{vault}/search"
    async with browser(token) as client:
        assert (await client.put(route, json=operation(name="Optics specimens"))).status_code == 200
        assert (await client.put(f"{route}/records/{record}", json=operation(
            title="Calibrated aperture", expected_schema_revision=1,
        ))).status_code == 200
        block = await _create_block(client, str(record), "Calibrated aperture observation")
        params = {"query": "Calibrated aperture"}
        before = await client.get(query, params=params)
        assert before.status_code == 200, before.text
        assert before.headers["cache-control"] == "private, no-store"
        expected = {("page", str(record)), ("block", block["id"])}
        assert {(row["entity_type"], row["entity_id"]) for row in before.json()["results"]} == expected
        for kind, identity in expected:
            targeted = await client.get(query, params={**params, "entity_type": kind, "target_id": identity, "limit": 1})
            assert targeted.status_code == 200, targeted.text
            item, = targeted.json()["results"]
            assert item["entity_id"] == identity and item["revision"]
            if kind == "block":
                assert item["parent"]["entity_id"] == str(record) and item["parent"]["revision"]
        other = await _create_page(client, str(vault), "Calibrated aperture outside selected results")
        validation = [("query", params["query"]), *[("validate_result", f"{kind}:{identity}") for kind, identity in sorted(expected)]]
        verified = await client.get(query, params=validation)
        assert verified.status_code == 200 and verified.headers["cache-control"] == "private, no-store"
        assert {(row["entity_type"], row["entity_id"]) for row in verified.json()["results"]} == expected
        assert other["id"] not in verified.text
        wrong_kind = await client.get(query, params={**params, "validate_result": f"quest:{record}"})
        assert wrong_kind.status_code == 200 and wrong_kind.json()["total"] == 0
        too_many = await client.get(query, params=validation + [("limit", "1")])
        assert too_many.status_code == 422
        archived = await client.post(f"{route}/lifecycle", json=operation(expected_revision=1, is_deleted=True))
        assert archived.status_code == 200, archived.text
        hidden = await client.get(query, params=params)
        assert hidden.status_code == 200 and hidden.json()["total"] == 1 and other["id"] in hidden.text
        retired = await client.get(query, params=validation)
        assert retired.status_code == 200 and retired.json() == {**params, "total": 0, "results": []}
        checked = await client.get(query, params={**params, "entity_type": "page", "target_id": str(record)})
        assert checked.status_code == 200 and checked.json()["results"] == []
        restored = await client.post(f"{route}/lifecycle", json=operation(expected_revision=2, is_deleted=False))
        assert restored.status_code == 200, restored.text
        again = await client.get(query, params=params)
        assert {(row["entity_type"], row["entity_id"]) for row in again.json()["results"]} == expected | {("page", other["id"])}


async def test_time_block_search_revalidates_only_current_private_results(monkeypatch):
    owner_id, vault, owner_token = await account()
    viewer_id, other_vault, other_token = await account()
    _, _, locked_token = await account(unlocked=False)
    block_id, other_block_id = uuid4(), uuid4()
    query = f"/api/v1/vaults/{vault}/search"
    payload = {"query": "Aperture alignment", "entity_type": "time_block"}

    async def create_block(client, scoped_vault, block):
        proposal = schedule(title="Aperture alignment")
        route = time_block_path(scoped_vault, block)
        preview = await client.post(route + "/preview", json=proposal)
        assert preview.status_code == 200, preview.text
        confirmed = await client.post(route + "/confirm", json={**proposal, "preview_digest": preview.json()["preview_digest"]})
        assert confirmed.status_code == 200, confirmed.text

    async with browser(owner_token) as owner, browser(other_token) as other, browser(locked_token) as locked:
        await create_block(owner, vault, block_id)
        await create_block(other, other_vault, other_block_id)
        edited = await owner.patch(f"/api/v1/time-blocks/{block_id}", json={
            "notes": "Calibrated crystal specimen", "is_completed": True,
        })
        assert edited.status_code == 200
        found = await owner.get(query, params=payload)
        assert found.status_code == 200 and found.headers["cache-control"] == "private, no-store"
        result, = found.json()["results"]
        assert found.json()["total"] == 1
        assert result["entity_id"] == str(block_id) and result["revision"] == edited.json()["hlc_timestamp"]
        assert result["source_module"] == "calendar" and result["metadata"]["status"] == "completed"
        assert result["metadata"]["start_time"] == "2026-11-03T04:30:00Z"
        browsed = await owner.get(query, params={"entity_type": "time_block"})
        assert browsed.status_code == 200
        assert [row["entity_id"] for row in browsed.json()["results"]] == [str(block_id)]
        notes = await owner.get(query, params={**payload, "query": "crystal specimen"})
        assert notes.json()["results"][0]["snippet"] == "Calibrated crystal specimen"
        assert (await owner.get(query, params={**payload, "target_id": str(other_block_id)})).json()["results"] == []
        assert (await owner.get(query, params={**payload, "start": "2026-11-04T00:00:00Z"})).json()["results"] == []
        assert (await other.get(query, params=payload)).status_code == 404
        assert (await locked.get(query, params=payload)).status_code == 423
        monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
        await grant(owner_id, vault, viewer_id, "viewer")
        omitted = await other.get(query, params=payload)
        assert omitted.status_code == 200 and omitted.json()["total"] == 0
        validation = {"query": payload["query"], "validate_result": f"time_block:{block_id}"}
        assert (await owner.get(query, params=validation)).json()["results"] == [result]
        legacy = await owner.post(f"/api/v1/vaults/{vault}/time-blocks", json={
            "title": "Legacy midnight alignment", "start_time": "2026-11-02T23:30:00-05:00", "end_time": "2026-11-03T00:15:00-05:00",
        })
        assert legacy.status_code == 201, legacy.text
        matching_instant = {"query": "Legacy midnight", "entity_type": "time_block",
                            "start": "2026-11-03T00:00:00Z", "end": "2026-11-03T05:00:00Z"}
        matching = await owner.get(query, params=matching_instant)
        assert matching.status_code == 200 and [row["entity_id"] for row in matching.json()["results"]] == [legacy.json()["id"]]
        assert (await owner.get(query, params={**matching_instant, "start": "unknown"})).status_code == 422
        assert (await owner.delete(f"/api/v1/time-blocks/{block_id}")).status_code == 204
        assert (await owner.get(query, params=validation)).json()["results"] == []
        target = {"entity_type": "time_block", "target_id": str(block_id)}
        assert (await owner.get(query, params=target)).json()["results"] == []
