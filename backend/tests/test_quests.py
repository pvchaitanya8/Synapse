import json
from datetime import datetime
from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.db.models import NotificationEvent, Quest, QuestReminder, QuestSubtask, User
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.notifications import _transition_due_notification_events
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


async def _create_vault(client: httpx.AsyncClient, name: str = "Quest Vault") -> dict:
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


async def _create_collection(client: httpx.AsyncClient, vault_id: str, name: str = "Main") -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/quest-collections",
        json={"name": name, "icon_emoji": None, "color": "#3366ff"},
    )
    assert response.status_code == 201
    return response.json()


async def _create_quest(
    client: httpx.AsyncClient,
    vault_id: str,
    title: str = "Ship migration",
    collection_id: str | None = None,
) -> dict:
    payload = {"title": title}
    if collection_id is not None:
        payload["collection_id"] = collection_id
    response = await client.post(f"/api/v1/vaults/{vault_id}/quests", json=payload)
    assert response.status_code == 201
    return response.json()


async def test_create_collection_and_quest_defaults_to_todo(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Create Vault")

    collection = await _create_collection(client, vault["id"], name="Sprint")
    assert UUID(collection["id"])
    assert collection["vault_id"] == vault["id"]
    assert collection["name"] == "Sprint"

    quest = await _create_quest(client, vault["id"], title="Implement feature", collection_id=collection["id"])
    assert UUID(quest["id"])
    assert quest["vault_id"] == vault["id"]
    assert quest["collection_id"] == collection["id"]
    assert quest["status"] == "todo"
    assert quest["completed_at"] is None
    assert quest["is_starred"] is False
    assert quest["rrule"] is None


async def test_quest_star_and_rrule_round_trip_through_rest_and_sync(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Schema Vault")

    create_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/quests",
        json={
            "title": "Review recurring quest schema",
            "start_date": "2026-06-01T00:00:00Z",
            "due_date": "2026-06-07T00:00:00Z",
            "category": "Main Quest",
            "icon_emoji": "!",
            "my_day_date": "2026-06-10",
            "estimate_minutes": 45,
            "energy_level": "high",
            "is_starred": True,
            "rrule": "FREQ=WEEKLY;BYDAY=MO",
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    assert created["start_date"] == "2026-06-01T00:00:00Z"
    assert created["due_date"] == "2026-06-07T00:00:00Z"
    assert created["category"] == "Main Quest"
    assert created["icon_emoji"] == "!"
    assert created["my_day_date"] == "2026-06-10"
    assert created["estimate_minutes"] == 45
    assert created["energy_level"] == "high"
    assert created["is_starred"] is True
    assert created["rrule"] == "FREQ=WEEKLY;BYDAY=MO"

    update_resp = await client.patch(
        f"/api/v1/quests/{created['id']}",
        json={
            "start_date": None,
            "category": "Side Quest",
            "icon_emoji": "SQ",
            "my_day_date": None,
            "estimate_minutes": 30,
            "energy_level": "medium",
            "is_starred": False,
            "rrule": None,
        },
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()
    assert updated["start_date"] is None
    assert updated["category"] == "Side Quest"
    assert updated["icon_emoji"] == "SQ"
    assert updated["my_day_date"] is None
    assert updated["estimate_minutes"] == 30
    assert updated["energy_level"] == "medium"
    assert updated["is_starred"] is False
    assert updated["rrule"] is None

    set_again_resp = await client.patch(
        f"/api/v1/quests/{created['id']}",
        json={"is_starred": True, "rrule": "FREQ=DAILY;INTERVAL=2"},
    )
    assert set_again_resp.status_code == 200

    detail_resp = await client.get(f"/api/v1/quests/{created['id']}")
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert detail["quest"]["category"] == "Side Quest"
    assert detail["quest"]["icon_emoji"] == "SQ"
    assert detail["quest"]["is_starred"] is True
    assert detail["quest"]["rrule"] == "FREQ=DAILY;INTERVAL=2"

    category_resp = await client.get(f"/api/v1/vaults/{vault['id']}/quests", params={"category": "Side Quest"})
    assert category_resp.status_code == 200
    assert [item["id"] for item in category_resp.json()] == [created["id"]]

    pull_resp = await client.get("/api/v1/sync/pull")
    assert pull_resp.status_code == 200
    pulled_quest = next(item for item in pull_resp.json()["quests"] if item["id"] == created["id"])
    assert pulled_quest["category"] == "Side Quest"
    assert pulled_quest["icon_emoji"] == "SQ"
    assert pulled_quest["my_day_date"] is None
    assert pulled_quest["estimate_minutes"] == 30
    assert pulled_quest["energy_level"] == "medium"
    assert pulled_quest["is_starred"] is True
    assert pulled_quest["rrule"] == "FREQ=DAILY;INTERVAL=2"


async def test_quest_planning_fields_validate_and_filter_my_day(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Planning Vault")

    invalid_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/quests",
        json={"title": "Bad planning fields", "my_day_date": "06-10-2026", "estimate_minutes": -1, "energy_level": "extreme"},
    )
    assert invalid_resp.status_code == 400

    create_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/quests",
        json={
            "title": "Persist My Day",
            "my_day_date": "2026-06-10",
            "estimate_minutes": 25,
            "energy_level": "low",
        },
    )
    assert create_resp.status_code == 201
    quest = create_resp.json()
    assert quest["my_day_date"] == "2026-06-10"
    assert quest["estimate_minutes"] == 25
    assert quest["energy_level"] == "low"

    my_day_resp = await client.get(f"/api/v1/vaults/{vault['id']}/quests", params={"my_day_date": "2026-06-10"})
    assert my_day_resp.status_code == 200
    assert [item["id"] for item in my_day_resp.json()] == [quest["id"]]

    clear_resp = await client.patch(
        f"/api/v1/quests/{quest['id']}",
        json={"my_day_date": None, "estimate_minutes": None, "energy_level": None},
    )
    assert clear_resp.status_code == 200
    cleared = clear_resp.json()
    assert cleared["my_day_date"] is None
    assert cleared["estimate_minutes"] is None
    assert cleared["energy_level"] is None


async def test_quest_ai_proposals_are_review_only(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest AI Vault")
    quest = await _create_quest(client, vault["id"], title="Prepare release checklist")

    proposal_resp = await client.post(
        "/api/v1/quests/ai/proposals",
        json={"intent": "break_into_subtasks", "quest_id": quest["id"]},
    )
    assert proposal_resp.status_code == 200
    proposal = proposal_resp.json()
    assert proposal["summary"] == "3 reviewable proposal(s) generated."
    assert {action["type"] for action in proposal["actions"]} == {"create_subtask"}

    detail_resp = await client.get(f"/api/v1/quests/{quest['id']}")
    assert detail_resp.status_code == 200
    assert detail_resp.json()["subtasks"] == []

    schedule_resp = await client.post(
        "/api/v1/quests/ai/proposals",
        json={"intent": "suggest_schedule", "quest_id": quest["id"]},
    )
    assert schedule_resp.status_code == 200
    schedule = schedule_resp.json()
    assert {action["type"] for action in schedule["actions"]} == {
        "update_quest",
        "suggest_category",
        "create_reminder",
    }
    update_action = next(action for action in schedule["actions"] if action["type"] == "update_quest")
    assert update_action["payload"]["fields"]["priority"] == "high"
    category_action = next(action for action in schedule["actions"] if action["type"] == "suggest_category")
    assert category_action["payload"]["fields"]["category"] == "Main Quest"

    detail_after_schedule_resp = await client.get(f"/api/v1/quests/{quest['id']}")
    assert detail_after_schedule_resp.status_code == 200
    detail_after_schedule = detail_after_schedule_resp.json()
    assert detail_after_schedule["quest"]["priority"] == "none"
    assert detail_after_schedule["quest"]["category"] is None
    assert detail_after_schedule["reminders"] == []


async def test_patch_quest_done_then_todo_toggles_completed_at(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Status Vault")
    quest = await _create_quest(client, vault["id"], title="Status transitions")

    done_resp = await client.patch(f"/api/v1/quests/{quest['id']}", json={"status": "done"})
    assert done_resp.status_code == 200
    done_body = done_resp.json()
    assert done_body["status"] == "done"
    assert isinstance(done_body["completed_at"], str)
    assert done_body["completed_at"]

    todo_resp = await client.patch(f"/api/v1/quests/{quest['id']}", json={"status": "todo"})
    assert todo_resp.status_code == 200
    todo_body = todo_resp.json()
    assert todo_body["status"] == "todo"
    assert todo_body["completed_at"] is None


async def test_subtask_and_reminder_create_and_soft_delete(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Child Rows Vault")
    quest = await _create_quest(client, vault["id"], title="Track child entities")

    subtask_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/subtasks",
        json={"title": "Write SQL migration"},
    )
    assert subtask_resp.status_code == 201
    subtask = subtask_resp.json()
    subtask_id = UUID(subtask["id"])
    assert subtask["quest_id"] == quest["id"]
    assert subtask["is_completed"] is False

    toggle_resp = await client.patch(
        f"/api/v1/quest-subtasks/{subtask['id']}",
        json={"is_completed": True},
    )
    assert toggle_resp.status_code == 200
    assert toggle_resp.json()["is_completed"] is True

    reminder_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/reminders",
        json={"remind_at": "2026-04-11T09:00:00Z", "reminder_type": "notification"},
    )
    assert reminder_resp.status_code == 201
    reminder = reminder_resp.json()
    reminder_id = UUID(reminder["id"])
    assert reminder["quest_id"] == quest["id"]

    update_quest_resp = await client.patch(
        f"/api/v1/quests/{quest['id']}",
        json={"title": "Track child entities precisely", "description": "Notification payload refresh"},
    )
    assert update_quest_resp.status_code == 200

    delete_subtask_resp = await client.delete(f"/api/v1/quest-subtasks/{subtask['id']}")
    assert delete_subtask_resp.status_code == 204

    delete_reminder_resp = await client.delete(f"/api/v1/quest-reminders/{reminder['id']}")
    assert delete_reminder_resp.status_code == 204

    async with rls_session(context["user_id"]) as session:
        db_subtask = (await session.execute(select(QuestSubtask).where(QuestSubtask.id == subtask_id))).scalar_one_or_none()
        db_reminder = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == reminder_id))
        ).scalar_one_or_none()

    assert db_subtask is not None
    assert db_subtask.is_deleted is True
    assert db_reminder is not None
    assert db_reminder.source_module == "quests"
    assert str(db_reminder.source_entity_id) == quest["id"]
    assert db_reminder.status == "cancelled"
    assert json.loads(db_reminder.payload)["title"] == "Track child entities precisely"

    async with rls_session(context["user_id"]) as session:
        legacy_reminder = (
            await session.execute(select(QuestReminder).where(QuestReminder.id == reminder_id))
        ).scalar_one_or_none()

    assert legacy_reminder is None


async def test_delete_and_restore_quest_cascades_subtasks_and_cancels_notification(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Delete Vault")
    quest = await _create_quest(client, vault["id"], title="Soft delete me")
    quest_id = UUID(quest["id"])
    subtask_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/subtasks",
        json={"title": "Cascade me"},
    )
    assert subtask_resp.status_code == 201
    subtask_id = UUID(subtask_resp.json()["id"])

    reminder_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/reminders",
        json={"remind_at": "2026-04-11T09:00:00Z"},
    )
    assert reminder_resp.status_code == 201
    reminder_id = UUID(reminder_resp.json()["id"])

    response = await client.delete(f"/api/v1/quests/{quest_id}")
    assert response.status_code == 204

    async with rls_session(context["user_id"]) as session:
        db_quest = (await session.execute(select(Quest).where(Quest.id == quest_id))).scalar_one_or_none()
        db_subtask = (await session.execute(select(QuestSubtask).where(QuestSubtask.id == subtask_id))).scalar_one_or_none()
        db_reminder = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == reminder_id))
        ).scalar_one_or_none()

    assert db_quest is not None
    assert db_quest.is_deleted is True
    assert db_subtask is not None
    assert db_subtask.is_deleted is True
    assert db_reminder is not None
    assert db_reminder.status == "cancelled"

    restore_resp = await client.post(f"/api/v1/quests/{quest_id}/restore")
    assert restore_resp.status_code == 200
    assert restore_resp.json()["is_deleted"] is False

    async with rls_session(context["user_id"]) as session:
        restored_quest = (await session.execute(select(Quest).where(Quest.id == quest_id))).scalar_one_or_none()
        restored_subtask = (await session.execute(select(QuestSubtask).where(QuestSubtask.id == subtask_id))).scalar_one_or_none()

    assert restored_quest is not None
    assert restored_quest.is_deleted is False
    assert restored_subtask is not None
    assert restored_subtask.is_deleted is False


async def test_recurring_quest_completion_creates_next_occurrence(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Recurrence Vault")

    create_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/quests",
        json={
            "title": "Recurring check",
            "due_date": "2026-04-11T09:00:00Z",
            "rrule": "FREQ=DAILY;INTERVAL=2;COUNT=3",
        },
    )
    assert create_resp.status_code == 201
    quest = create_resp.json()

    reminder_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/reminders",
        json={"remind_at": "2026-04-11T08:30:00Z", "reminder_type": "notification"},
    )
    assert reminder_resp.status_code == 201, reminder_resp.text
    original_reminder_id = UUID(reminder_resp.json()["id"])

    done_resp = await client.patch(f"/api/v1/quests/{quest['id']}", json={"status": "done"})
    assert done_resp.status_code == 200
    assert done_resp.json()["status"] == "done"

    list_resp = await client.get(f"/api/v1/vaults/{vault['id']}/quests")
    assert list_resp.status_code == 200
    active_quests = list_resp.json()
    next_quest = next(item for item in active_quests if item["id"] != quest["id"] and item["title"] == "Recurring check")
    assert next_quest["status"] == "todo"
    assert next_quest["due_date"] == "2026-04-13T09:00:00+00:00"
    assert next_quest["rrule"] == "FREQ=DAILY;INTERVAL=2;COUNT=2"

    async with rls_session(context["user_id"]) as session:
        original_event = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == original_reminder_id))
        ).scalar_one()
        next_event = (
            await session.execute(
                select(NotificationEvent).where(
                    NotificationEvent.source_module == "quests",
                    NotificationEvent.source_entity_id == UUID(next_quest["id"]),
                    NotificationEvent.is_deleted.is_(False),
                )
            )
        ).scalar_one()

    assert original_event.status == "cancelled"
    assert next_event.status == "scheduled"
    assert next_event.fire_at == datetime(2026, 4, 13, 8, 30)
    assert next_event.is_read is False
    assert next_event.is_dismissed is False
    assert json.loads(next_event.payload)["title"] == "Recurring check"


async def test_non_completed_recurring_quest_reminder_fires_each_daily_occurrence(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Reminder Loop Vault")

    create_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/quests",
        json={
            "title": "Unfinished daily quest",
            "due_date": "2026-05-15T14:00:00Z",
            "rrule": "FREQ=DAILY;INTERVAL=1",
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    quest = create_resp.json()

    reminder_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/reminders",
        json={"remind_at": "2026-05-15T13:30:00Z", "reminder_type": "notification"},
    )
    assert reminder_resp.status_code == 201, reminder_resp.text
    reminder_id = UUID(reminder_resp.json()["id"])

    fire_times = [
        datetime(2026, 5, 15, 13, 31),
        datetime(2026, 5, 16, 13, 31),
        datetime(2026, 5, 17, 13, 31),
    ]
    expected_next_fire = [
        datetime(2026, 5, 16, 13, 30),
        datetime(2026, 5, 17, 13, 30),
        datetime(2026, 5, 18, 13, 30),
    ]

    for fired_at, next_fire_at in zip(fire_times, expected_next_fire, strict=True):
        async with AsyncSessionLocal() as session:
            fired_count = await _transition_due_notification_events(session, fired_at, context["user_id"])
        assert fired_count == 1

        async with rls_session(context["user_id"]) as session:
            event = (
                await session.execute(select(NotificationEvent).where(NotificationEvent.id == reminder_id))
            ).scalar_one()

        assert event.status == "scheduled"
        assert event.fire_at == next_fire_at
        assert event.is_read is False
        assert event.is_dismissed is False


async def test_sync_pull_returns_new_quest_entities(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Quest Sync Vault")

    collection = await _create_collection(client, vault["id"], name="Sync Collection")
    quest = await _create_quest(client, vault["id"], title="Sync quest", collection_id=collection["id"])

    subtask_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/subtasks",
        json={"title": "Sync subtask"},
    )
    assert subtask_resp.status_code == 201
    subtask = subtask_resp.json()

    reminder_resp = await client.post(
        f"/api/v1/quests/{quest['id']}/reminders",
        json={"remind_at": "2026-04-11T10:30:00Z"},
    )
    assert reminder_resp.status_code == 201
    reminder = reminder_resp.json()

    pull_resp = await client.get("/api/v1/sync/pull")
    assert pull_resp.status_code == 200
    body = pull_resp.json()

    assert collection["id"] in {item["id"] for item in body["quest_collections"]}
    assert quest["id"] in {item["id"] for item in body["quests"]}
    assert subtask["id"] in {item["id"] for item in body["quest_subtasks"]}
    async with rls_session(context["user_id"]) as session:
        notification = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == UUID(reminder["id"])))
        ).scalar_one_or_none()

    assert notification is not None
    assert notification.source_module == "quests"
    assert notification.status == "scheduled"


async def test_rls_hides_user_a_quest_from_user_b(client_and_user_context) -> None:
    client, context = client_and_user_context
    user_a = context["user_id"]
    await _ensure_user(user_a)
    vault = await _create_vault(client, name="Quest RLS Vault")
    quest = await _create_quest(client, vault["id"], title="Private quest")

    user_b = uuid4()
    await _ensure_user(user_b)
    context["user_id"] = user_b

    response = await client.get(f"/api/v1/quests/{quest['id']}")
    assert response.status_code == 404
