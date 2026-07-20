import json
from datetime import datetime
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlmodel import select

from backend.db.models import NotificationEvent, User
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.notifications import _transition_due_notification_events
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


async def _create_vault(client: httpx.AsyncClient, name: str = "Capture Vault") -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": None},
    )
    assert response.status_code == 201
    return response.json()


async def _get_notification_event_for_capture(user_id: UUID, capture_id: str) -> NotificationEvent:
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("SELECT set_config('app.current_user_id', :uid, false)"),
            {"uid": str(user_id)},
        )
        event = (
            await session.execute(
                select(NotificationEvent).where(NotificationEvent.source_entity_id == UUID(capture_id))
            )
        ).scalar_one()
        return event


@pytest.fixture
async def client_and_user_context() -> tuple[httpx.AsyncClient, dict]:
    context = {"user_id": uuid4()}

    async def _override_current_user_id() -> UUID:
        return context["user_id"]

    app.dependency_overrides[get_current_user_id] = _override_current_user_id
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client, context
    app.dependency_overrides.clear()


async def test_create_capture_item(client_and_user_context: tuple[httpx.AsyncClient, dict]) -> None:
    client, user_info = client_and_user_context
    await _ensure_user(user_info["user_id"])
    payload = {
        "title": "My first capture",
        "body": "Some quick note here",
    }

    res = await client.post("/api/v1/captures", json=payload)
    assert res.status_code == 201
    data = res.json()
    assert data["title"] == "My first capture"
    assert data["body"] == "Some quick note here"
    assert data["source"] == "manual"
    assert data["user_id"] == str(user_info["user_id"])
    assert not data["is_triaged"]


async def test_list_inbox_captures(client_and_user_context: tuple[httpx.AsyncClient, dict]) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    res1 = await client.post("/api/v1/captures", json={"title": "Untriaged capture"})
    assert res1.status_code == 201
    cap1_id = res1.json()["id"]

    res2 = await client.post("/api/v1/captures", json={"title": "Triaged capture"})
    assert res2.status_code == 201
    cap2_id = res2.json()["id"]
    triage_mark = await client.patch(f"/api/v1/captures/{cap2_id}", json={"is_triaged": True})
    assert triage_mark.status_code == 200

    inbox_res = await client.get("/api/v1/captures/inbox")
    assert inbox_res.status_code == 200
    inbox_data = inbox_res.json()

    inbox_ids = [capture["id"] for capture in inbox_data]
    assert cap1_id in inbox_ids
    assert cap2_id not in inbox_ids


async def test_capture_metadata_fields_round_trip(client_and_user_context: tuple[httpx.AsyncClient, dict]) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, "Metadata Capture Vault")

    create_res = await client.post(
        "/api/v1/captures",
        json={
            "title": "Metadata capture",
            "body": "- [ ] follow up",
            "vault_id": vault["id"],
            "color": "blue",
            "is_pinned": True,
            "reminder_at": "2026-05-11T09:30:00Z",
            "audio_url": "asset://voice-note.webm",
            "audio_transcription": "follow up",
        },
    )
    assert create_res.status_code == 201
    created = create_res.json()
    assert created["color"] == "blue"
    assert created["is_pinned"] is True
    assert created["reminder_at"].startswith("2026-05-11T09:30:00")
    assert created["audio_url"] == "asset://voice-note.webm"
    assert created["audio_transcription"] == "follow up"

    update_res = await client.patch(
        f"/api/v1/captures/{created['id']}",
        json={
            "color": "green",
            "is_pinned": False,
            "reminder_at": None,
            "audio_url": None,
            "audio_transcription": None,
        },
    )
    assert update_res.status_code == 200
    updated = update_res.json()
    assert updated["color"] == "green"
    assert updated["is_pinned"] is False
    assert updated["reminder_at"] is None
    assert updated["audio_url"] is None
    assert updated["audio_transcription"] is None


async def test_capture_reminder_creates_notification_event(
    client_and_user_context: tuple[httpx.AsyncClient, dict],
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, "Reminder Vault")

    create_res = await client.post(
        "/api/v1/captures",
        json={
            "title": "Remember this",
            "body": "Follow up on the Q Card",
            "vault_id": vault["id"],
            "reminder_at": "2026-05-11T09:30:00Z",
        },
    )
    assert create_res.status_code == 201
    capture_id = create_res.json()["id"]

    async with AsyncSessionLocal() as session:
        await session.execute(
            text("SELECT set_config('app.current_user_id', :uid, false)"),
            {"uid": str(context["user_id"])},
        )
        event = (
            await session.execute(
                select(NotificationEvent).where(
                    NotificationEvent.vault_id == UUID(vault["id"]),
                    NotificationEvent.source_module == "q_cards",
                    NotificationEvent.source_entity_id == UUID(capture_id),
                )
            )
        ).scalar_one_or_none()

    assert event is not None
    assert event.status == "scheduled"
    assert event.priority == "normal"
    assert event.fire_at.isoformat().startswith("2026-05-11T09:30:00")
    payload = json.loads(event.payload)
    assert payload == {
        "action": "open_entity",
        "body": "Follow up on the Q Card",
        "entity_type": "q_card",
        "title": "Remember this",
    }


async def test_capture_reminder_update_and_clear_updates_notification_event(
    client_and_user_context: tuple[httpx.AsyncClient, dict],
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, "Reminder Update Vault")

    create_res = await client.post(
        "/api/v1/captures",
        json={
            "title": "Original reminder",
            "body": "Original body",
            "vault_id": vault["id"],
            "reminder_at": "2026-05-11T09:30:00Z",
        },
    )
    assert create_res.status_code == 201
    capture_id = create_res.json()["id"]

    update_res = await client.patch(
        f"/api/v1/captures/{capture_id}",
        json={
            "title": "Updated reminder",
            "body": "Updated body",
            "reminder_at": "2026-05-12T10:45:00Z",
        },
    )
    assert update_res.status_code == 200

    event = await _get_notification_event_for_capture(context["user_id"], capture_id)

    assert event.status == "scheduled"
    assert event.fire_at.isoformat().startswith("2026-05-12T10:45:00")
    assert json.loads(event.payload)["title"] == "Updated reminder"

    clear_res = await client.patch(f"/api/v1/captures/{capture_id}", json={"reminder_at": None})
    assert clear_res.status_code == 200

    cancelled = await _get_notification_event_for_capture(context["user_id"], capture_id)

    assert cancelled.status == "cancelled"


async def test_delete_capture_cancels_notification_event(
    client_and_user_context: tuple[httpx.AsyncClient, dict],
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, "Reminder Delete Vault")

    create_res = await client.post(
        "/api/v1/captures",
        json={
            "title": "Delete reminder",
            "vault_id": vault["id"],
            "reminder_at": "2026-05-11T09:30:00Z",
        },
    )
    assert create_res.status_code == 201
    capture_id = create_res.json()["id"]

    delete_res = await client.delete(f"/api/v1/captures/{capture_id}")
    assert delete_res.status_code == 204

    event = await _get_notification_event_for_capture(context["user_id"], capture_id)

    assert event.status == "cancelled"


async def test_q_card_reminder_fires_once_without_reschedule(
    client_and_user_context: tuple[httpx.AsyncClient, dict],
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, "Reminder One Shot Vault")

    create_res = await client.post(
        "/api/v1/captures",
        json={
            "title": "One shot Q Card",
            "body": "Fire exactly once",
            "vault_id": vault["id"],
            "reminder_at": "2026-05-11T09:30:00Z",
        },
    )
    assert create_res.status_code == 201
    capture_id = create_res.json()["id"]

    async with AsyncSessionLocal() as session:
        fired = await _transition_due_notification_events(
            session,
            datetime(2026, 5, 11, 9, 31, 0),
            context["user_id"],
        )
        assert fired == 1

        await session.execute(
            text("SELECT set_config('app.current_user_id', :uid, false)"),
            {"uid": str(context["user_id"])},
        )
        event = (
            await session.execute(
                select(NotificationEvent).where(NotificationEvent.source_entity_id == UUID(capture_id))
            )
        ).scalar_one()

        assert event.source_module == "q_cards"
        assert event.status == "fired"
        assert event.fire_at.isoformat().startswith("2026-05-11T09:30:00")

        second_fired = await _transition_due_notification_events(
            session,
            datetime(2026, 5, 12, 9, 31, 0),
            context["user_id"],
        )
        await session.refresh(event)

        assert second_fired == 0
        assert event.status == "fired"


async def test_triage_to_page(client_and_user_context: tuple[httpx.AsyncClient, dict]) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, "Triage Vault")
    vault_id = vault["id"]

    cap_res = await client.post("/api/v1/captures", json={"title": "Idea to Page", "body": "Body content"})
    assert cap_res.status_code == 201
    cap_id = cap_res.json()["id"]

    triage_payload = {
        "target_type": "page",
        "vault_id": vault_id,
    }
    t_res = await client.post(f"/api/v1/captures/{cap_id}/triage", json=triage_payload)
    assert t_res.status_code == 200
    t_data = t_res.json()
    assert t_data["target_type"] == "page"
    page_id = t_data["target_id"]

    p_res = await client.get(f"/api/v1/pages/{page_id}")
    assert p_res.status_code == 200
    assert p_res.json()["page"]["title"] == "Idea to Page"

    cap_check = (await client.get("/api/v1/captures")).json()
    updated_cap = next(c for c in cap_check if c["id"] == cap_id)
    assert updated_cap["is_triaged"] is True
    assert updated_cap["triaged_to_type"] == "page"
    assert updated_cap["triaged_to_id"] == page_id


async def test_triage_to_page_rejects_folder_from_other_vault(
    client_and_user_context: tuple[httpx.AsyncClient, dict],
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    target_vault = await _create_vault(client, "Target Vault")
    other_vault = await _create_vault(client, "Other Vault")

    folder_res = await client.post(
        f"/api/v1/vaults/{other_vault['id']}/folders",
        json={"name": "Wrong vault"},
    )
    assert folder_res.status_code == 201

    cap_res = await client.post("/api/v1/captures", json={"title": "Cross vault page", "body": "Keep me safe"})
    assert cap_res.status_code == 201
    cap_id = cap_res.json()["id"]

    triage_res = await client.post(
        f"/api/v1/captures/{cap_id}/triage",
        json={
            "target_type": "page",
            "vault_id": target_vault["id"],
            "folder_id": folder_res.json()["id"],
        },
    )
    assert triage_res.status_code == 404

    cap_check = (await client.get("/api/v1/captures")).json()
    updated_cap = next(c for c in cap_check if c["id"] == cap_id)
    assert updated_cap["is_triaged"] is False
    assert updated_cap["triaged_to_type"] is None
    assert updated_cap["triaged_to_id"] is None


async def test_triage_to_quest(client_and_user_context: tuple[httpx.AsyncClient, dict]) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, "Quest Triage Vault")
    vault_id = vault["id"]

    cap_res = await client.post("/api/v1/captures", json={"title": "Idea to Quest", "body": "Finish docs."})
    assert cap_res.status_code == 201
    cap_id = cap_res.json()["id"]

    triage_payload = {
        "target_type": "quest",
        "vault_id": vault_id,
    }
    t_res = await client.post(f"/api/v1/captures/{cap_id}/triage", json=triage_payload)
    assert t_res.status_code == 200
    quest_id = t_res.json()["target_id"]

    cap_check = (await client.get("/api/v1/captures")).json()
    updated_cap = next(c for c in cap_check if c["id"] == cap_id)
    assert updated_cap["is_triaged"] is True
    assert updated_cap["triaged_to_type"] == "quest"
    assert updated_cap["triaged_to_id"] == quest_id


async def test_triage_to_quest_rejects_collection_from_other_vault(
    client_and_user_context: tuple[httpx.AsyncClient, dict],
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    target_vault = await _create_vault(client, "Quest Target Vault")
    other_vault = await _create_vault(client, "Quest Other Vault")

    collection_res = await client.post(
        f"/api/v1/vaults/{other_vault['id']}/quest-collections",
        json={"name": "Wrong vault"},
    )
    assert collection_res.status_code == 201

    cap_res = await client.post("/api/v1/captures", json={"title": "Cross vault quest", "body": "Do not file"})
    assert cap_res.status_code == 201
    cap_id = cap_res.json()["id"]

    triage_res = await client.post(
        f"/api/v1/captures/{cap_id}/triage",
        json={
            "target_type": "quest",
            "vault_id": target_vault["id"],
            "collection_id": collection_res.json()["id"],
        },
    )
    assert triage_res.status_code == 404

    cap_check = (await client.get("/api/v1/captures")).json()
    updated_cap = next(c for c in cap_check if c["id"] == cap_id)
    assert updated_cap["is_triaged"] is False
    assert updated_cap["triaged_to_type"] is None
    assert updated_cap["triaged_to_id"] is None


async def test_soft_delete_capture(client_and_user_context: tuple[httpx.AsyncClient, dict]) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    cap_res = await client.post("/api/v1/captures", json={"title": "Delete me"})
    assert cap_res.status_code == 201
    cap_id = cap_res.json()["id"]

    del_res = await client.delete(f"/api/v1/captures/{cap_id}")
    assert del_res.status_code == 204

    list_res = await client.get("/api/v1/captures")
    assert list_res.status_code == 200
    assert cap_id not in [capture["id"] for capture in list_res.json()]


async def test_sync_pull_capture(client_and_user_context: tuple[httpx.AsyncClient, dict]) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    cap_res = await client.post("/api/v1/captures", json={"title": "Sync test"})
    assert cap_res.status_code == 201
    cap_id = cap_res.json()["id"]

    sync_res = await client.get("/api/v1/sync/pull")
    assert sync_res.status_code == 200
    data = sync_res.json()
    assert "capture_items" in data

    pulled_ids = [capture["id"] for capture in data["capture_items"]]
    assert cap_id in pulled_ids
