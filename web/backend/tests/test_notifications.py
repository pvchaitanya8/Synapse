import asyncio
import json
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.db.models import NotificationEvent, User
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.notifications import _transition_due_notification_events
from backend.security.auth import get_current_user_id
from backend.sync_utils import generate_server_hlc
from backend.tests.test_databank_collections import account, browser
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


async def _create_vault(client: httpx.AsyncClient, name: str = "Notification Vault") -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": None},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _insert_notification(user_id: UUID, vault_id: UUID, title: str, created_at: datetime,
                               *, priority: str = "normal", legacy_dismissed: bool = False,
                               source_id: UUID | None = None) -> NotificationEvent:
    async with rls_session(user_id) as session:
        event = NotificationEvent(
            vault_id=vault_id,
            source_module="system",
            source_entity_id=source_id or uuid4(),
            fire_at=created_at + timedelta(minutes=5),
            priority=priority,
            status="scheduled",
            is_read=legacy_dismissed,
            is_dismissed=legacy_dismissed,
            payload=json.dumps(
                {
                    "title": title,
                    "body": "Check the notification center.",
                    "action": "open_entity",
                    "entity_type": "page",
                },
                separators=(",", ":"),
            ),
            hlc_timestamp=generate_server_hlc(),
            created_at=created_at,
            updated_at=created_at,
        )
        session.add(event)
        await session.commit()
        await session.refresh(event)
        return event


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


async def test_list_notifications_returns_current_user_events_sorted(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client)

    older = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=1)
    newer = older + timedelta(minutes=30)
    await _insert_notification(context["user_id"], UUID(vault["id"]), "Older", older)
    newer_event = await _insert_notification(context["user_id"], UUID(vault["id"]), "Newer", newer)

    response = await client.get("/api/v1/notifications")

    assert response.status_code == 200, response.text
    data = response.json()
    assert [item["payload"]["title"] for item in data[:2]] == ["Newer", "Older"]
    assert data[0]["id"] == str(newer_event.id)
    assert data[0]["is_read"] is False
    assert data[0]["is_dismissed"] is False
    assert data[0]["source_module"] == "system"
    assert datetime.fromisoformat(data[0]["created_at"]) == newer.replace(tzinfo=timezone.utc)


async def test_patch_notification_marks_read_and_dismissed(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client)
    event = await _insert_notification(
        context["user_id"],
        UUID(vault["id"]),
        "Dismiss me",
        datetime.now(timezone.utc).replace(tzinfo=None),
    )

    response = await client.patch(
        f"/api/v1/notifications/{event.id}",
        json={"is_read": True, "is_dismissed": True},
    )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["is_read"] is True
    assert data["is_dismissed"] is True
    assert data["status"] == "dismissed"

    async with rls_session(context["user_id"]) as session:
        updated = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == event.id))
        ).scalar_one()
    assert updated.is_read is True
    assert updated.is_dismissed is True
    assert updated.is_deleted is False


async def test_patch_notification_rejects_other_user_scope(client_and_user_context) -> None:
    client, context = client_and_user_context
    other_user_id = uuid4()
    await _ensure_user(context["user_id"])
    await _ensure_user(other_user_id)
    user_vault = await _create_vault(client, "Visible Vault")

    async def _override_other_user_id() -> UUID:
        return other_user_id

    app.dependency_overrides[get_current_user_id] = _override_other_user_id
    other_vault = await _create_vault(client, "Other Vault")
    event = await _insert_notification(
        other_user_id,
        UUID(other_vault["id"]),
        "Private",
        datetime.now(timezone.utc).replace(tzinfo=None),
    )

    async def _override_current_user_id() -> UUID:
        return context["user_id"]

    app.dependency_overrides[get_current_user_id] = _override_current_user_id
    response = await client.patch(f"/api/v1/notifications/{event.id}", json={"is_read": True})

    assert response.status_code == 404
    assert user_vault["name"] == "Visible Vault"


async def test_dismiss_all_marks_current_user_notifications_read_and_dismissed(client_and_user_context) -> None:
    client, context = client_and_user_context
    other_user_id = uuid4()
    await _ensure_user(context["user_id"])
    await _ensure_user(other_user_id)
    vault = await _create_vault(client, "Dismiss All Vault")
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    first = await _insert_notification(context["user_id"], UUID(vault["id"]), "First", now)
    second = await _insert_notification(context["user_id"], UUID(vault["id"]), "Second", now + timedelta(minutes=1))

    async def _override_other_user_id() -> UUID:
        return other_user_id

    app.dependency_overrides[get_current_user_id] = _override_other_user_id
    other_vault = await _create_vault(client, "Other Dismiss Vault")
    other_event = await _insert_notification(other_user_id, UUID(other_vault["id"]), "Other", now)

    async def _override_current_user_id() -> UUID:
        return context["user_id"]

    app.dependency_overrides[get_current_user_id] = _override_current_user_id
    response = await client.post("/api/v1/notifications/dismiss-all")

    assert response.status_code == 204, response.text

    async with rls_session(context["user_id"]) as session:
        current_events = (
            await session.execute(
                select(NotificationEvent).where(NotificationEvent.id.in_([first.id, second.id]))
            )
        ).scalars().all()
    assert {event.id for event in current_events} == {first.id, second.id}
    assert all(event.is_read for event in current_events)
    assert all(event.is_dismissed for event in current_events)
    assert all(event.status == "dismissed" for event in current_events)

    async with rls_session(other_user_id) as session:
        untouched = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == other_event.id))
        ).scalar_one()
    assert untouched.is_read is False
    assert untouched.is_dismissed is False
    assert untouched.status == "scheduled"


async def test_scheduler_transitions_due_notification_events_to_fired(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, "Scheduler Vault")
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    due_event = await _insert_notification(
        context["user_id"],
        UUID(vault["id"]),
        "Due",
        now - timedelta(minutes=10),
    )
    future_event = await _insert_notification(
        context["user_id"],
        UUID(vault["id"]),
        "Future",
        now + timedelta(hours=1),
    )

    async with AsyncSessionLocal() as session:
        fired_count = await _transition_due_notification_events(session, now, context["user_id"])

    assert fired_count >= 1

    async with rls_session(context["user_id"]) as session:
        due = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == due_event.id))
        ).scalar_one()
        future = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == future_event.id))
        ).scalar_one()

    assert due.status == "fired"
    assert due.is_deleted is False
    assert future.status == "scheduled"


async def test_browser_critical_acknowledgment_is_explicit_current_and_idempotent():
    actor, vault, owner_token = await account()
    _, _, foreign_token = await account()
    _, _, locked_token = await account(unlocked=False)
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    normal = await _insert_notification(actor, vault, "Ordinary lab reminder", now)
    critical = await _insert_notification(actor, vault, "Critical lab reminder", now, priority="critical", legacy_dismissed=True)
    root = "/api/v1/notifications"
    alert = f"{root}/{critical.id}"
    ack = alert + "/acknowledgment"
    fire_at = critical.fire_at.isoformat()
    data = {"fire_at": fire_at}
    async with browser(owner_token) as owner, browser(foreign_token) as foreign, browser(locked_token) as locked:
        assert (await foreign.get(ack, params=data)).status_code == 404
        assert (await foreign.post(ack, json=data)).status_code == 404
        assert (await locked.post(ack, json=data)).status_code == 423
        listing = await owner.get(root)
        assert listing.status_code == 200 and listing.headers["cache-control"] == "private, no-store"
        assert all(not row["is_read"] and not row["is_dismissed"] for row in listing.json())
        no_source, = [row for row in listing.json() if row["id"] == str(critical.id)]
        assert no_source["source_entity_id"] is None and no_source["payload"]["action"] == "none"
        assert "Critical lab reminder" not in listing.text
        assert (await owner.patch(alert, json={"is_read": True})).status_code == 409
        assert (await owner.patch(alert, json={"is_dismissed": True})).status_code == 409
        assert (await owner.post(root + "/mark-all-read")).status_code == 204
        rows = {row["id"]: row for row in (await owner.get(root)).json()}
        assert rows[str(normal.id)]["is_read"] is True
        assert rows[str(critical.id)]["is_read"] is False
        assert (await owner.post(root + "/dismiss-all")).status_code == 204
        rows = {row["id"]: row for row in (await owner.get(root)).json()}
        assert rows[str(normal.id)]["is_dismissed"] is True
        assert rows[str(critical.id)]["is_dismissed"] is False
        absent = await owner.get(ack, params=data)
        assert absent.status_code == 200 and absent.json()["acknowledged_at"] is None
        first, same = await asyncio.gather(owner.post(ack, json=data), owner.post(ack, json=data))
        assert first.status_code == same.status_code == 200
        assert first.json() == same.json() == (await owner.get(ack, params=data)).json()
        assert first.json()["acknowledged_at"] and set(first.json()) == {"id", "fire_at", "acknowledged_at"}

        async with rls_session(actor) as db:
            row = await db.get(NotificationEvent, critical.id)
            row.fire_at += timedelta(days=1)
            new_time = row.fire_at.isoformat()
            await db.commit()
        assert (await owner.get(ack, params=data)).status_code == 409
        assert (await owner.post(ack, json=data)).status_code == 409
        next_receipt = await owner.get(ack, params={"fire_at": new_time})
        assert next_receipt.status_code == 200 and next_receipt.json()["acknowledged_at"] is None
        reopened, = [row for row in (await owner.get(root)).json() if row["id"] == str(critical.id)]
        assert not reopened["is_read"] and not reopened["is_dismissed"]


async def test_browser_critical_alert_retires_deleted_source_metadata():
    actor, vault, token = await account()
    _, _, foreign_token = await account()
    name = "Private detector observation"
    async with browser(token) as owner, browser(foreign_token) as foreign:
        created = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": name})
        assert created.status_code == 201, created.text
        source = UUID(created.json()["id"])
        event = await _insert_notification(actor, vault, name, datetime.now(timezone.utc).replace(tzinfo=None),
                                           priority="critical", source_id=source)
        path = f"/api/v1/notifications/{event.id}"
        current = await owner.get(path)
        assert current.status_code == 200 and current.headers["cache-control"] == "private, no-store"
        assert current.json()["payload"]["title"] == name and current.json()["source_entity_id"] == str(source)
        assert (await foreign.get(path)).status_code == 404
        assert (await owner.delete(f"/api/v1/pages/{source}")).status_code == 204
        retired = await owner.get(path)
        assert retired.status_code == 200 and name not in retired.text and str(source) not in retired.text
        row = retired.json()
        assert row["payload"]["action"] == "none" and row["source_entity_id"] is None and not row["is_read"]
        acknowledged = await owner.post(path + "/acknowledgment", json={"fire_at": row["fire_at"]})
        assert acknowledged.status_code == 200 and acknowledged.json()["acknowledged_at"]
