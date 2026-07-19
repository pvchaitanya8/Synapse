import json
from datetime import datetime
from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.db.models import CalendarEvent, NotificationEvent, TimeBlock, User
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


async def _create_vault(client: httpx.AsyncClient, name: str = "Calendar Vault") -> dict:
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


async def _create_calendar_event(
    client: httpx.AsyncClient,
    vault_id: str,
    title: str = "Team Standup",
    start_time: str = "2026-04-10T09:00:00Z",
    end_time: str = "2026-04-10T09:30:00Z",
    is_all_day: bool = False,
    timezone: str = "UTC",
    recurrence_rule: str | None = None,
) -> dict:
    payload = {
        "title": title,
        "start_time": start_time,
        "end_time": end_time,
        "is_all_day": is_all_day,
        "timezone": timezone,
    }
    if recurrence_rule is not None:
        payload["recurrence_rule"] = recurrence_rule
    response = await client.post(f"/api/v1/vaults/{vault_id}/calendar-events", json=payload)
    assert response.status_code == 201
    return response.json()


async def _create_time_block(
    client: httpx.AsyncClient,
    vault_id: str,
    title: str = "Deep Work",
    start_time: str = "2026-04-10T10:00:00Z",
    end_time: str = "2026-04-10T12:00:00Z",
    quest_id: str | None = None,
    page_id: str | None = None,
) -> dict:
    payload: dict = {
        "title": title,
        "start_time": start_time,
        "end_time": end_time,
    }
    if quest_id is not None:
        payload["quest_id"] = quest_id
    if page_id is not None:
        payload["page_id"] = page_id
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/time-blocks",
        json=payload,
    )
    assert response.status_code == 201
    return response.json()


async def test_create_calendar_event_defaults_to_manual_source(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Create Vault")

    event = await _create_calendar_event(client, vault["id"], title="Sprint Planning")
    assert UUID(event["id"])
    assert event["vault_id"] == vault["id"]
    assert event["title"] == "Sprint Planning"
    assert event["source"] == "manual"
    assert event["is_all_day"] is False
    assert event["timezone"] == "UTC"
    assert event["start_time"] == "2026-04-10T09:00:00Z"
    assert event["end_time"] == "2026-04-10T09:30:00Z"
    assert event["is_deleted"] is False


async def test_create_calendar_event_normalizes_timezone_aware_boundaries(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Timezone Vault")

    event = await _create_calendar_event(
        client,
        vault["id"],
        title="LA Breakfast",
        start_time="2026-04-10T09:00:00",
        end_time="2026-04-10T10:00:00",
        timezone="America/Los_Angeles",
    )

    assert event["timezone"] == "America/Los_Angeles"
    assert event["start_time"] == "2026-04-10T16:00:00Z"
    assert event["end_time"] == "2026-04-10T17:00:00Z"

    async with rls_session(context["user_id"]) as session:
        db_event = (
            await session.execute(select(CalendarEvent).where(CalendarEvent.id == UUID(event["id"])))
        ).scalar_one()

    assert db_event.timezone == "America/Los_Angeles"
    assert db_event.start_time == "2026-04-10T16:00:00Z"


async def test_create_all_day_event(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal All Day Vault")

    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Team Offsite",
        start_time="2026-04-10T00:00:00Z",
        end_time="2026-04-11T00:00:00Z",
        is_all_day=True,
    )
    assert event["is_all_day"] is True
    assert event["title"] == "Team Offsite"
    assert event["timezone"] == "UTC"
    assert event["start_time"] == "2026-04-10T00:00:00Z"
    assert event["end_time"] == "2026-04-11T00:00:00Z"


async def test_all_day_event_uses_local_date_midnight_boundaries(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal All Day TZ Vault")

    event = await _create_calendar_event(
        client,
        vault["id"],
        title="LA Offsite",
        start_time="2026-04-10T15:00:00Z",
        end_time="2026-04-11T15:00:00Z",
        is_all_day=True,
        timezone="America/Los_Angeles",
    )

    assert event["is_all_day"] is True
    assert event["timezone"] == "America/Los_Angeles"
    assert event["start_time"] == "2026-04-10T07:00:00Z"
    assert event["end_time"] == "2026-04-11T07:00:00Z"


async def test_all_day_event_rejects_same_date_boundary(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Bad All Day Vault")

    response = await client.post(
        f"/api/v1/vaults/{vault['id']}/calendar-events",
        json={
            "title": "Bad all day",
            "start_time": "2026-04-10T00:00:00",
            "end_time": "2026-04-10T23:59:59",
            "is_all_day": True,
            "timezone": "UTC",
        },
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "all-day end_time date must be after start_time date."


async def test_update_event_timezone_renormalizes_boundaries(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Update TZ Vault")
    event = await _create_calendar_event(client, vault["id"], title="Move TZ")

    response = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={
            "start_time": "2026-04-10T09:00:00",
            "end_time": "2026-04-10T10:30:00",
            "timezone": "Asia/Kolkata",
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["timezone"] == "Asia/Kolkata"
    assert body["start_time"] == "2026-04-10T03:30:00Z"
    assert body["end_time"] == "2026-04-10T05:00:00Z"


async def test_update_all_day_event_preserves_local_midnight_boundaries(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal All Day Update Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Conference",
        start_time="2026-11-01",
        end_time="2026-11-03",
        is_all_day=True,
        timezone="America/Los_Angeles",
    )

    response = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={
            "title": "Conference updated",
            "start_time": "2026-11-02",
            "end_time": "2026-11-04",
            "is_all_day": True,
            "timezone": "America/Los_Angeles",
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["title"] == "Conference updated"
    assert body["is_all_day"] is True
    assert body["timezone"] == "America/Los_Angeles"
    assert body["start_time"] == "2026-11-02T08:00:00Z"
    assert body["end_time"] == "2026-11-04T08:00:00Z"


async def test_update_all_day_event_rejects_same_local_date(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal All Day Invalid Update Vault")
    event = await _create_calendar_event(client, vault["id"], title="Invalid all day target")

    response = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={
            "start_time": "2026-04-10",
            "end_time": "2026-04-10",
            "is_all_day": True,
            "timezone": "UTC",
        },
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "all-day end_time date must be after start_time date."


async def test_update_event_rejects_invalid_time_window(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Validate Vault")

    event = await _create_calendar_event(client, vault["id"])

    bad_resp = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={"end_time": "2026-04-10T08:00:00Z"},
    )
    assert bad_resp.status_code == 400
    assert "end_time must be after start_time" in bad_resp.json()["detail"]


async def test_create_event_rejects_invalid_timezone(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Invalid TZ Vault")

    response = await client.post(
        f"/api/v1/vaults/{vault['id']}/calendar-events",
        json={
            "title": "Bad timezone",
            "start_time": "2026-04-10T09:00:00",
            "end_time": "2026-04-10T10:00:00",
            "timezone": "Mars/Base",
        },
    )

    assert response.status_code == 400
    assert "timezone must be a valid IANA timezone" in response.json()["detail"]


async def test_create_calendar_event_rejects_invalid_rrule(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Invalid RRULE Vault")

    response = await client.post(
        f"/api/v1/vaults/{vault['id']}/calendar-events",
        json={
            "title": "Invalid recurrence",
            "start_time": "2026-04-10T09:00:00Z",
            "end_time": "2026-04-10T10:00:00Z",
            "recurrence_rule": "FREQ=YEARLY",
        },
    )

    assert response.status_code == 400
    assert "RRULE FREQ" in response.json()["detail"]


async def test_recurring_event_occurrences_expand_within_range(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Occurrence Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="MWF Focus",
        start_time="2026-04-06T09:00:00Z",
        end_time="2026-04-06T10:00:00Z",
        recurrence_rule="FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=4",
    )

    response = await client.get(
        f"/api/v1/calendar-events/{event['id']}/occurrences",
        params={"start": "2026-04-06T00:00:00Z", "end": "2026-04-13T00:00:00Z"},
    )

    assert response.status_code == 200, response.text
    occurrences = response.json()
    assert [item["occurrence_start"] for item in occurrences] == [
        "2026-04-06T09:00:00Z",
        "2026-04-08T09:00:00Z",
        "2026-04-10T09:00:00Z",
    ]
    assert all(item["root_event_id"] == event["id"] for item in occurrences)


async def test_recurrence_all_edit_updates_root_series(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal All Edit Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Daily Sync",
        recurrence_rule="FREQ=DAILY;INTERVAL=1",
    )

    response = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={"title": "Updated Daily Sync", "recurrence_edit_mode": "all"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["id"] == event["id"]
    assert body["title"] == "Updated Daily Sync"
    assert body["recurrence_rule"] == "FREQ=DAILY;INTERVAL=1"


async def test_recurrence_this_edit_creates_override_for_occurrence(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal This Edit Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Daily Review",
        start_time="2026-04-10T09:00:00Z",
        end_time="2026-04-10T09:30:00Z",
        recurrence_rule="FREQ=DAILY;COUNT=3",
    )

    response = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={
            "title": "Special Review",
            "recurrence_edit_mode": "this",
            "occurrence_start": "2026-04-11T09:00:00Z",
        },
    )

    assert response.status_code == 200, response.text
    override = response.json()
    assert override["id"] != event["id"]
    assert override["title"] == "Special Review"
    assert override["start_time"] == "2026-04-11T09:00:00Z"
    assert override["recurrence_rule"] is None
    assert override["external_id"].startswith(f"recurrence-exception:{event['id']}:")

    occurrences_resp = await client.get(
        f"/api/v1/calendar-events/{event['id']}/occurrences",
        params={"start": "2026-04-10T00:00:00Z", "end": "2026-04-13T00:00:00Z"},
    )
    assert occurrences_resp.status_code == 200
    occurrences = occurrences_resp.json()
    assert [item["title"] for item in occurrences] == ["Daily Review", "Special Review", "Daily Review"]
    assert [item["is_override"] for item in occurrences] == [False, True, False]


async def test_recurrence_this_and_future_edit_splits_series(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Future Edit Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Daily Standup",
        start_time="2026-04-10T09:00:00Z",
        end_time="2026-04-10T09:30:00Z",
        recurrence_rule="FREQ=DAILY;INTERVAL=1",
    )

    response = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={
            "title": "Late Standup",
            "start_time": "2026-04-12T10:00:00Z",
            "end_time": "2026-04-12T10:30:00Z",
            "recurrence_edit_mode": "this_and_future",
            "occurrence_start": "2026-04-12T09:00:00Z",
        },
    )

    assert response.status_code == 200, response.text
    split = response.json()
    assert split["id"] != event["id"]
    assert split["title"] == "Late Standup"
    assert split["start_time"] == "2026-04-12T10:00:00Z"
    assert split["recurrence_rule"] == "FREQ=DAILY;INTERVAL=1"
    assert split["external_id"].startswith(f"recurrence-split:{event['id']}:")

    root_resp = await client.get(f"/api/v1/calendar-events/{event['id']}")
    assert root_resp.status_code == 200
    root = root_resp.json()["event"]
    assert root["recurrence_rule"] == "FREQ=DAILY;INTERVAL=1;UNTIL=20260412T085959Z"


async def test_create_event_reminder_computes_remind_at(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Reminder Vault")

    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Reminder Target",
        start_time="2026-04-10T14:00:00Z",
        end_time="2026-04-10T15:00:00Z",
    )

    reminder_resp = await client.post(
        f"/api/v1/calendar-events/{event['id']}/reminders",
        json={"offset_minutes": 15, "reminder_type": "notification"},
    )
    assert reminder_resp.status_code == 201
    reminder = reminder_resp.json()
    assert UUID(reminder["id"])
    assert reminder["event_id"] == event["id"]
    assert reminder["offset_minutes"] == 15
    assert "13:45" in reminder["remind_at"]

    async with rls_session(context["user_id"]) as session:
        notification = (
            await session.execute(
                select(NotificationEvent).where(
                    NotificationEvent.source_module == "calendar",
                    NotificationEvent.source_entity_id == UUID(event["id"]),
                )
            )
        ).scalar_one()

    assert str(notification.id) == reminder["id"]
    assert notification.vault_id == UUID(vault["id"])
    assert notification.status == "scheduled"
    assert notification.priority == "normal"
    assert "13:45" in notification.fire_at.isoformat()
    payload = json.loads(notification.payload)
    assert payload["action"] == "open_entity"
    assert payload["entity_type"] == "calendar_event"
    assert payload["offset_minutes"] == 15
    assert payload["title"] == "Reminder Target"


async def test_event_reminder_updates_existing_notification_event(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Reminder Update Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Reminder Update",
        start_time="2026-04-10T14:00:00Z",
        end_time="2026-04-10T15:00:00Z",
    )

    create_resp = await client.post(
        f"/api/v1/calendar-events/{event['id']}/reminders",
        json={"offset_minutes": 15, "reminder_type": "notification"},
    )
    assert create_resp.status_code == 201
    reminder_id = create_resp.json()["id"]

    update_resp = await client.patch(
        f"/api/v1/calendar-event-reminders/{reminder_id}",
        json={"offset_minutes": 45, "reminder_type": "email"},
    )

    assert update_resp.status_code == 200, update_resp.text
    updated = update_resp.json()
    assert updated["id"] == reminder_id
    assert updated["offset_minutes"] == 45
    assert updated["reminder_type"] == "email"
    assert "13:15" in updated["remind_at"]

    async with rls_session(context["user_id"]) as session:
        notifications = (
            await session.execute(
                select(NotificationEvent).where(
                    NotificationEvent.source_module == "calendar",
                    NotificationEvent.source_entity_id == UUID(event["id"]),
                )
            )
        ).scalars().all()

    assert len(notifications) == 1
    assert notifications[0].priority == "low"
    assert json.loads(notifications[0].payload)["offset_minutes"] == 45


async def test_update_calendar_event_refreshes_notification_payload_and_fire_time(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Reminder Refresh Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Original Title",
        start_time="2026-04-10T14:00:00Z",
        end_time="2026-04-10T15:00:00Z",
    )
    reminder_resp = await client.post(
        f"/api/v1/calendar-events/{event['id']}/reminders",
        json={"offset_minutes": 30},
    )
    assert reminder_resp.status_code == 201

    patch_resp = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={
            "title": "Updated Title",
            "start_time": "2026-04-10T16:00:00Z",
            "end_time": "2026-04-10T17:00:00Z",
        },
    )
    assert patch_resp.status_code == 200

    async with rls_session(context["user_id"]) as session:
        notification = (
            await session.execute(
                select(NotificationEvent).where(
                    NotificationEvent.source_module == "calendar",
                    NotificationEvent.source_entity_id == UUID(event["id"]),
                )
            )
        ).scalar_one()

    assert "15:30" in notification.fire_at.isoformat()
    assert json.loads(notification.payload)["title"] == "Updated Title"


async def test_delete_calendar_event_cancels_notification_event(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Reminder Delete Vault")
    event = await _create_calendar_event(client, vault["id"], title="Delete Reminder Target")
    reminder_resp = await client.post(
        f"/api/v1/calendar-events/{event['id']}/reminders",
        json={"offset_minutes": 30},
    )
    assert reminder_resp.status_code == 201

    delete_resp = await client.delete(f"/api/v1/calendar-events/{event['id']}")
    assert delete_resp.status_code == 204

    async with rls_session(context["user_id"]) as session:
        notification = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == UUID(reminder_resp.json()["id"])))
        ).scalar_one()

    assert notification.status == "cancelled"


async def test_delete_event_reminder_cancels_notification_event(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Reminder Cancel Vault")
    event = await _create_calendar_event(client, vault["id"], title="Cancel Reminder Target")
    reminder_resp = await client.post(
        f"/api/v1/calendar-events/{event['id']}/reminders",
        json={"offset_minutes": 30},
    )
    assert reminder_resp.status_code == 201
    reminder_id = reminder_resp.json()["id"]

    delete_resp = await client.delete(f"/api/v1/calendar-event-reminders/{reminder_id}")
    assert delete_resp.status_code == 204

    detail_resp = await client.get(f"/api/v1/calendar-events/{event['id']}")
    assert detail_resp.status_code == 200
    assert detail_resp.json()["reminders"] == []

    async with rls_session(context["user_id"]) as session:
        notification = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == UUID(reminder_id)))
        ).scalar_one()

    assert notification.status == "cancelled"


async def test_recurring_event_reminder_reschedules_with_timezone_wall_clock(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Reminder Loop Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="NY Daily Standup",
        start_time="2026-05-15T09:00:00",
        end_time="2026-05-15T09:30:00",
        timezone="America/New_York",
        recurrence_rule="FREQ=DAILY;INTERVAL=1",
    )
    reminder_resp = await client.post(
        f"/api/v1/calendar-events/{event['id']}/reminders",
        json={"offset_minutes": 30, "reminder_type": "notification"},
    )
    assert reminder_resp.status_code == 201

    expected_fire_times = [
        "2026-05-16T12:30:00",
        "2026-05-17T12:30:00",
        "2026-05-18T12:30:00",
    ]

    async with rls_session(context["user_id"]) as session:
        notification = (
            await session.execute(
                select(NotificationEvent).where(NotificationEvent.id == UUID(reminder_resp.json()["id"]))
            )
        ).scalar_one()
        assert notification.source_module == "calendar"
        assert notification.source_entity_id == UUID(event["id"])
        assert notification.fire_at.isoformat().startswith("2026-05-15T12:30:00")

        for day, expected_fire_at in enumerate(expected_fire_times, start=15):
            fired = await _transition_due_notification_events(
                session,
                datetime(2026, 5, day, 12, 31, 0),
                context["user_id"],
            )
            assert fired == 1
            await session.refresh(notification)
            assert notification.status == "scheduled"
            assert notification.fire_at.isoformat().startswith(expected_fire_at)


async def test_recurring_event_reminder_skips_exception_occurrence(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Reminder Exception Vault")
    event = await _create_calendar_event(
        client,
        vault["id"],
        title="Daily Review",
        start_time="2026-05-15T09:00:00",
        end_time="2026-05-15T09:30:00",
        timezone="America/New_York",
        recurrence_rule="FREQ=DAILY;INTERVAL=1",
    )
    override_resp = await client.patch(
        f"/api/v1/calendar-events/{event['id']}",
        json={
            "title": "Shifted Review",
            "recurrence_edit_mode": "this",
            "occurrence_start": "2026-05-16T13:00:00Z",
        },
    )
    assert override_resp.status_code == 200, override_resp.text
    assert override_resp.json()["external_id"].startswith(f"recurrence-exception:{event['id']}:")

    reminder_resp = await client.post(
        f"/api/v1/calendar-events/{event['id']}/reminders",
        json={"offset_minutes": 30, "reminder_type": "notification"},
    )
    assert reminder_resp.status_code == 201

    async with rls_session(context["user_id"]) as session:
        notification = (
            await session.execute(
                select(NotificationEvent).where(NotificationEvent.id == UUID(reminder_resp.json()["id"]))
            )
        ).scalar_one()
        fired = await _transition_due_notification_events(
            session,
            datetime(2026, 5, 15, 12, 31, 0),
            context["user_id"],
        )

        assert fired == 1
        await session.refresh(notification)
        assert notification.status == "scheduled"
        assert notification.fire_at.isoformat().startswith("2026-05-17T12:30:00")


async def test_create_time_block_with_quest_link(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="TB Quest Link Vault")

    quest_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/quests",
        json={"title": "Linked Quest"},
    )
    assert quest_resp.status_code == 201
    quest = quest_resp.json()

    block = await _create_time_block(
        client,
        vault["id"],
        title="Focus on quest",
        quest_id=quest["id"],
    )
    assert block["quest_id"] == quest["id"]
    assert block["page_id"] is None
    assert block["is_completed"] is False


async def test_time_block_rejects_both_quest_and_page(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="TB Exclusive Vault")

    quest_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/quests",
        json={"title": "Quest for TB"},
    )
    assert quest_resp.status_code == 201
    quest = quest_resp.json()

    page_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/pages",
        json={"title": "Page for TB"},
    )
    assert page_resp.status_code == 201
    page = page_resp.json()

    bad_resp = await client.post(
        f"/api/v1/vaults/{vault['id']}/time-blocks",
        json={
            "title": "Invalid block",
            "start_time": "2026-04-10T10:00:00Z",
            "end_time": "2026-04-10T11:00:00Z",
            "quest_id": quest["id"],
            "page_id": page["id"],
        },
    )
    assert bad_resp.status_code == 400
    assert "mutually exclusive" in bad_resp.json()["detail"]


async def test_delete_calendar_event_soft_deletes(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Delete Vault")

    event = await _create_calendar_event(client, vault["id"], title="Delete me")
    event_id = UUID(event["id"])

    delete_resp = await client.delete(f"/api/v1/calendar-events/{event_id}")
    assert delete_resp.status_code == 204

    async with rls_session(context["user_id"]) as session:
        db_event = (
            await session.execute(select(CalendarEvent).where(CalendarEvent.id == event_id))
        ).scalar_one_or_none()

    assert db_event is not None
    assert db_event.is_deleted is True


async def test_date_range_query_filters_events(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Range Vault")

    await _create_calendar_event(
        client,
        vault["id"],
        title="April 10 Event",
        start_time="2026-04-10T09:00:00Z",
        end_time="2026-04-10T10:00:00Z",
    )
    await _create_calendar_event(
        client,
        vault["id"],
        title="April 12 Event",
        start_time="2026-04-12T09:00:00Z",
        end_time="2026-04-12T10:00:00Z",
    )

    range_resp = await client.get(
        f"/api/v1/vaults/{vault['id']}/calendar-events",
        params={"start": "2026-04-10T00:00:00Z", "end": "2026-04-10T23:59:59Z"},
    )
    assert range_resp.status_code == 200
    events = range_resp.json()

    titles = {e["title"] for e in events}
    assert "April 10 Event" in titles
    assert "April 12 Event" not in titles


async def test_sync_pull_returns_calendar_entities(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Cal Sync Vault")

    event = await _create_calendar_event(client, vault["id"], title="Sync event")

    block = await _create_time_block(client, vault["id"], title="Sync block")

    pull_resp = await client.get("/api/v1/sync/pull")
    assert pull_resp.status_code == 200
    body = pull_resp.json()

    assert event["id"] in {item["id"] for item in body["calendar_events"]}
    synced_event = next(item for item in body["calendar_events"] if item["id"] == event["id"])
    assert synced_event["timezone"] == "UTC"
    assert block["id"] in {item["id"] for item in body["time_blocks"]}


async def test_rls_hides_user_a_event_from_user_b(client_and_user_context) -> None:
    client, context = client_and_user_context
    user_a = context["user_id"]
    await _ensure_user(user_a)
    vault = await _create_vault(client, name="Cal RLS Vault")
    event = await _create_calendar_event(client, vault["id"], title="Private event")

    user_b = uuid4()
    await _ensure_user(user_b)
    context["user_id"] = user_b

    response = await client.get(f"/api/v1/calendar-events/{event['id']}")
    assert response.status_code == 404
