import json
from uuid import UUID, uuid4
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest
from sqlmodel import select

import backend.api.v1.habits as habits_api
from backend.db.models import Habit, HabitCompletion, NotificationEvent, User
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.notifications import _habit_frequency_rrule, _transition_due_notification_events
from backend.security.auth import get_current_user_id
from helpers import rls_session

pytestmark = pytest.mark.anyio

REFERENCE_TODAY = date(2026, 5, 20)


def _pin_habit_clock(monkeypatch: pytest.MonkeyPatch, day: date) -> None:
    fixed_now = datetime.combine(day, datetime.min.time()).replace(hour=12, tzinfo=timezone.utc)
    monkeypatch.setattr(habits_api, "_aware_utc_now", lambda: fixed_now)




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


async def _create_habit(
    client: httpx.AsyncClient,
    name: str = "Morning Run",
    **kwargs,
) -> dict:
    payload = {"name": name, **kwargs}
    response = await client.post("/api/v1/habits", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


async def _create_vault(client: httpx.AsyncClient, name: str = "Habit Vault") -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": None},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _iso_noon(day: date) -> str:
    return datetime(day.year, day.month, day.day, 12, 0, tzinfo=timezone.utc).isoformat()


def _shift_month(day: date, delta: int) -> date:
    absolute_month = day.year * 12 + (day.month - 1) + delta
    year = absolute_month // 12
    month = absolute_month % 12 + 1
    return date(year, month, 1)


async def _complete_habit(
    client: httpx.AsyncClient,
    habit_id: str,
    completed_at: str | None = None,
    timezone_name: str | None = None,
) -> httpx.Response:
    payload = {}
    if completed_at is not None:
        payload["completed_at"] = completed_at
    if timezone_name is not None:
        payload["timezone"] = timezone_name
    return await client.post(f"/api/v1/habits/{habit_id}/complete", json=payload)


# ── 1. test_create_habit ──────────────────────────────────────────────────────


async def test_create_habit(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(
        client,
        name="Read 30 min",
        target_frequency="daily",
        target_count=1,
        color="#FF5500",
    )

    assert UUID(habit["id"])
    assert habit["user_id"] == str(context["user_id"])
    assert habit["name"] == "Read 30 min"
    assert habit["target_frequency"] == "daily"
    assert habit["target_count"] == 1
    assert habit["timezone"] == "UTC"
    assert habit["color"] == "#FF5500"
    assert habit["current_streak"] == 0
    assert habit["longest_streak"] == 0
    assert habit["total_completions"] == 0
    assert habit["is_deleted"] is False
    assert habit["hlc_timestamp"]
    assert habit["created_at"]
    assert habit["updated_at"]


# ── 2. test_list_habits_empty ─────────────────────────────────────────────────


async def test_list_habits_empty(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    response = await client.get("/api/v1/habits")
    assert response.status_code == 200
    assert response.json() == []


# ── 3. test_list_habits ──────────────────────────────────────────────────────


async def test_list_habits(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Evening Walk")

    response = await client.get("/api/v1/habits")
    assert response.status_code == 200
    body = response.json()
    assert len(body) >= 1
    assert habit["id"] in {h["id"] for h in body}


# ── 4. test_get_habit ─────────────────────────────────────────────────────────


async def test_get_habit(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Meditate")

    response = await client.get(f"/api/v1/habits/{habit['id']}")
    assert response.status_code == 200
    body = response.json()
    assert body["id"] == habit["id"]
    assert body["name"] == "Meditate"


# ── 5. test_get_habit_not_found ───────────────────────────────────────────────


async def test_get_habit_not_found(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    response = await client.get(f"/api/v1/habits/{uuid4()}")
    assert response.status_code == 404


# ── 6. test_update_habit ──────────────────────────────────────────────────────


async def test_update_habit(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Old Name")

    response = await client.patch(
        f"/api/v1/habits/{habit['id']}",
        json={"name": "New Name"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["name"] == "New Name"
    assert body["id"] == habit["id"]


# ── 7. test_update_habit_no_fields ────────────────────────────────────────────


async def test_update_habit_no_fields(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="No Update Habit")

    response = await client.patch(
        f"/api/v1/habits/{habit['id']}",
        json={},
    )
    assert response.status_code == 400


# ── 8. test_delete_habit ──────────────────────────────────────────────────────


async def test_delete_habit(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Delete Me")

    delete_resp = await client.delete(f"/api/v1/habits/{habit['id']}")
    assert delete_resp.status_code == 204

    get_resp = await client.get(f"/api/v1/habits/{habit['id']}")
    assert get_resp.status_code == 404

    # Verify soft-delete in DB
    async with rls_session(context["user_id"]) as session:
        db_habit = (
            await session.execute(select(Habit).where(Habit.id == UUID(habit["id"])))
        ).scalar_one_or_none()

    assert db_habit is not None
    assert db_habit.is_deleted is True


# ── 9. test_complete_habit ────────────────────────────────────────────────────


async def test_complete_habit(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Complete Me")

    response = await _complete_habit(client, habit["id"])
    assert response.status_code == 200
    body = response.json()
    assert body["current_streak"] == 1
    assert body["total_completions"] == 1
    assert body["longest_streak"] == 1


# ── 10. test_complete_habit_twice_same_day ────────────────────────────────────


async def test_complete_habit_twice_same_day(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Double Complete")

    first = await _complete_habit(client, habit["id"])
    assert first.status_code == 200

    second = await _complete_habit(client, habit["id"])
    assert second.status_code == 400


# ── 11. test_get_streaks ─────────────────────────────────────────────────────


async def test_get_streaks(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Streak Habit")

    # Complete once to have data
    await _complete_habit(client, habit["id"])

    response = await client.get(f"/api/v1/habits/{habit['id']}/streaks")
    assert response.status_code == 200
    body = response.json()
    assert body["habit_id"] == habit["id"]
    assert body["current_streak"] == 1
    assert body["longest_streak"] == 1
    assert body["total_completions"] == 1
    assert body["last_completed_date"] is not None
    assert body["timezone"] == "UTC"


async def test_daily_streak_counts_consecutive_days_and_tolerates_today_pending(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _pin_habit_clock(monkeypatch, REFERENCE_TODAY)
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Daily Chain", timezone="UTC")
    today = REFERENCE_TODAY
    for day in [today - timedelta(days=2), today - timedelta(days=1)]:
        response = await _complete_habit(client, habit["id"], _iso_noon(day))
        assert response.status_code == 200

    streak = await client.get(f"/api/v1/habits/{habit['id']}/streaks")
    assert streak.status_code == 200
    assert streak.json()["current_streak"] == 2
    assert streak.json()["longest_streak"] == 2

    response = await _complete_habit(client, habit["id"], _iso_noon(today))
    assert response.status_code == 200
    assert response.json()["current_streak"] == 3
    assert response.json()["longest_streak"] == 3


async def test_daily_streak_drops_after_missed_day(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _pin_habit_clock(monkeypatch, REFERENCE_TODAY)
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Missed Daily", timezone="UTC")
    response = await _complete_habit(client, habit["id"], _iso_noon(REFERENCE_TODAY - timedelta(days=2)))
    assert response.status_code == 200

    streak = await client.get(f"/api/v1/habits/{habit['id']}/streaks")
    assert streak.status_code == 200
    assert streak.json()["current_streak"] == 0
    assert streak.json()["longest_streak"] == 1


async def test_weekly_target_count_streak_uses_successful_weeks(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _pin_habit_clock(monkeypatch, REFERENCE_TODAY)
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(
        client,
        name="Weekly Twice",
        target_frequency="weekly",
        target_count=2,
        timezone="UTC",
    )
    this_week_start = REFERENCE_TODAY - timedelta(days=REFERENCE_TODAY.weekday())
    two_weeks_ago = this_week_start - timedelta(days=14)
    last_week = this_week_start - timedelta(days=7)

    for day in [two_weeks_ago, two_weeks_ago + timedelta(days=1), last_week, last_week + timedelta(days=1)]:
        response = await _complete_habit(client, habit["id"], _iso_noon(day))
        assert response.status_code == 200

    streak = await client.get(f"/api/v1/habits/{habit['id']}/streaks")
    assert streak.status_code == 200
    body = streak.json()
    assert body["current_streak"] == 2
    assert body["longest_streak"] == 2
    assert body["total_completions"] == 4


async def test_custom_monthly_rrule_streak_uses_monthly_periods(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _pin_habit_clock(monkeypatch, REFERENCE_TODAY)
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(
        client,
        name="Monthly Review",
        target_frequency="custom",
        target_count=1,
        recurrence_rule="FREQ=MONTHLY",
        timezone="UTC",
    )
    two_months_ago = _shift_month(REFERENCE_TODAY, -2)
    last_month = _shift_month(REFERENCE_TODAY, -1)

    for day in [two_months_ago, last_month]:
        response = await _complete_habit(client, habit["id"], _iso_noon(day))
        assert response.status_code == 200

    streak = await client.get(f"/api/v1/habits/{habit['id']}/streaks")
    assert streak.status_code == 200
    assert streak.json()["current_streak"] == 2
    assert streak.json()["longest_streak"] == 2


async def test_custom_habit_without_rrule_does_not_default_to_daily() -> None:
    habit = Habit(
        user_id=uuid4(),
        vault_id=uuid4(),
        name="Custom without cadence",
        target_frequency="custom",
        target_count=1,
        recurrence_rule=None,
        timezone="UTC",
        hlc_timestamp="0000000000000:000000:test",
    )

    assert _habit_frequency_rrule(habit) is None


async def test_late_night_completion_uses_habit_timezone_date(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Late Night", timezone="America/Los_Angeles")
    first = await _complete_habit(client, habit["id"], "2026-05-14T06:30:00Z")
    assert first.status_code == 200
    second = await _complete_habit(client, habit["id"], "2026-05-14T07:30:00Z")
    assert second.status_code == 200

    async with rls_session(context["user_id"]) as session:
        rows = (
            await session.execute(
                select(HabitCompletion)
                .where(HabitCompletion.habit_id == UUID(habit["id"]))
                .order_by(HabitCompletion.completed_date.asc())
            )
        ).scalars().all()

    assert [row.completed_date for row in rows] == ["2026-05-13", "2026-05-14"]
    assert [row.period_key for row in rows] == ["2026-05-13", "2026-05-14"]


async def test_same_local_day_duplicate_guard_uses_timezone(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Duplicate Local Day", timezone="America/Los_Angeles")
    first = await _complete_habit(client, habit["id"], "2026-05-14T06:30:00Z")
    assert first.status_code == 200
    duplicate = await _complete_habit(client, habit["id"], "2026-05-14T06:45:00Z")
    assert duplicate.status_code == 400


async def test_completion_rejects_client_timezone_mismatch(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Timezone Guard", timezone="America/Los_Angeles")
    response = await _complete_habit(
        client,
        habit["id"],
        "2026-05-14T06:30:00Z",
        timezone_name="UTC",
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "completion timezone must match the habit timezone."


async def test_habit_reminder_creates_updates_and_cancels_notification_event(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client)
    habit = await _create_habit(client, name="Reminder Habit", vault_id=vault["id"])

    created = await client.post(
        f"/api/v1/habits/{habit['id']}/reminder",
        json={"remind_at": "2026-05-15T09:00:00+05:30", "reminder_type": "notification"},
    )
    assert created.status_code == 200, created.text
    reminder_id = created.json()["id"]

    async with rls_session(context["user_id"]) as session:
        event = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == UUID(reminder_id)))
        ).scalar_one()

    assert event.vault_id == UUID(vault["id"])
    assert event.source_module == "habits"
    assert event.source_entity_id == UUID(habit["id"])
    assert event.status == "scheduled"
    assert event.fire_at == datetime(2026, 5, 15, 3, 30)
    payload = json.loads(event.payload)
    assert payload["action"] == "open_entity"
    assert payload["entity_type"] == "habit"
    assert payload["title"] == "Reminder Habit"

    updated = await client.post(
        f"/api/v1/habits/{habit['id']}/reminder",
        json={"remind_at": "2026-05-16T12:00:00Z", "reminder_type": "email"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["id"] == reminder_id
    assert updated.json()["reminder_type"] == "email"

    async with rls_session(context["user_id"]) as session:
        events = (
            await session.execute(
                select(NotificationEvent).where(NotificationEvent.source_entity_id == UUID(habit["id"]))
            )
        ).scalars().all()

    assert len(events) == 1
    assert events[0].priority == "low"
    assert events[0].fire_at == datetime(2026, 5, 16, 12, 0)

    deleted = await client.delete(f"/api/v1/habits/{habit['id']}/reminder")
    assert deleted.status_code == 204

    async with rls_session(context["user_id"]) as session:
        cancelled = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == UUID(reminder_id)))
        ).scalar_one()

    assert cancelled.status == "cancelled"


async def test_habit_completion_does_not_cancel_daily_reminder(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Habit Reminder Completion Vault")
    habit = await _create_habit(
        client,
        name="Daily reminder survives completion",
        vault_id=vault["id"],
        target_frequency="daily",
        target_count=1,
    )

    reminder = await client.post(
        f"/api/v1/habits/{habit['id']}/reminder",
        json={"remind_at": "2026-05-15T09:00:00Z", "reminder_type": "notification"},
    )
    assert reminder.status_code == 200, reminder.text
    reminder_id = UUID(reminder.json()["id"])

    completed = await _complete_habit(client, habit["id"], "2026-05-15T07:00:00Z")
    assert completed.status_code == 200, completed.text

    async with rls_session(context["user_id"]) as session:
        event = (
            await session.execute(select(NotificationEvent).where(NotificationEvent.id == reminder_id))
        ).scalar_one()

    assert event.status == "scheduled"
    assert event.fire_at == datetime(2026, 5, 15, 9, 0)
    assert event.source_entity_id == UUID(habit["id"])


async def test_daily_habit_reminder_fires_and_reschedules_for_three_days(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Habit Reminder Loop Vault")
    habit = await _create_habit(
        client,
        name="New York daily reminder",
        vault_id=vault["id"],
        target_frequency="daily",
        target_count=1,
        timezone="America/New_York",
    )

    reminder = await client.post(
        f"/api/v1/habits/{habit['id']}/reminder",
        json={"remind_at": "2026-05-15T09:00:00-04:00", "reminder_type": "notification"},
    )
    assert reminder.status_code == 200, reminder.text
    reminder_id = UUID(reminder.json()["id"])

    fire_times = [
        datetime(2026, 5, 15, 13, 1),
        datetime(2026, 5, 16, 13, 1),
        datetime(2026, 5, 17, 13, 1),
    ]
    expected_next_fire = [
        datetime(2026, 5, 16, 13, 0),
        datetime(2026, 5, 17, 13, 0),
        datetime(2026, 5, 18, 13, 0),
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


async def test_missed_habit_day_and_target_count_do_not_duplicate_or_cancel_reminder(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Habit Missed Day Vault")
    habit = await _create_habit(
        client,
        name="Two-a-day habit",
        vault_id=vault["id"],
        target_frequency="daily",
        target_count=2,
    )

    reminder = await client.post(
        f"/api/v1/habits/{habit['id']}/reminder",
        json={"remind_at": "2026-05-16T09:00:00Z", "reminder_type": "notification"},
    )
    assert reminder.status_code == 200, reminder.text

    completed = await _complete_habit(client, habit["id"], "2026-05-14T07:00:00Z")
    assert completed.status_code == 200, completed.text
    streak = await client.get(f"/api/v1/habits/{habit['id']}/streaks")
    assert streak.status_code == 200

    async with rls_session(context["user_id"]) as session:
        events = (
            await session.execute(
                select(NotificationEvent).where(
                    NotificationEvent.source_module == "habits",
                    NotificationEvent.source_entity_id == UUID(habit["id"]),
                    NotificationEvent.is_deleted.is_(False),
                )
            )
        ).scalars().all()

    assert len(events) == 1
    assert events[0].status == "scheduled"
    assert events[0].fire_at == datetime(2026, 5, 16, 9, 0)


async def test_habit_reminder_requires_vault(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    habit = await _create_habit(client, name="No Vault Reminder")

    response = await client.post(
        f"/api/v1/habits/{habit['id']}/reminder",
        json={"remind_at": "2026-05-15T09:00:00Z"},
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "vault_id is required when setting a habit reminder."


async def test_create_habit_validates_frequency_count_timezone_and_custom_rrule(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    bad_frequency = await client.post("/api/v1/habits", json={"name": "Bad", "target_frequency": "hourly"})
    assert bad_frequency.status_code == 400

    bad_count = await client.post("/api/v1/habits", json={"name": "Bad", "target_count": 0})
    assert bad_count.status_code == 400

    bad_timezone = await client.post("/api/v1/habits", json={"name": "Bad", "timezone": "Mars/Base"})
    assert bad_timezone.status_code == 400

    missing_rrule = await client.post("/api/v1/habits", json={"name": "Bad", "target_frequency": "custom"})
    assert missing_rrule.status_code == 400


async def test_sync_pull_returns_habits_and_completions(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    habit = await _create_habit(client, name="Sync Habit", timezone="UTC")
    completed = await _complete_habit(client, habit["id"])
    assert completed.status_code == 200

    response = await client.get("/api/v1/sync/pull")
    assert response.status_code == 200
    body = response.json()
    assert habit["id"] in {item["id"] for item in body["habits"]}
    completions = [item for item in body["habit_completions"] if item["habit_id"] == habit["id"]]
    assert len(completions) == 1
    assert completions[0]["timezone"] == "UTC"
    assert completions[0]["period_key"]


# ── 12. test_rls_other_user_cannot_read ───────────────────────────────────────


async def test_rls_other_user_cannot_read(client_and_user_context) -> None:
    client, context = client_and_user_context
    user_a = context["user_id"]
    await _ensure_user(user_a)

    habit = await _create_habit(client, name="Private Habit")

    # Switch to user B
    user_b = uuid4()
    await _ensure_user(user_b)
    context["user_id"] = user_b

    response = await client.get(f"/api/v1/habits/{habit['id']}")
    assert response.status_code == 404


# ── 13. test_rls_other_user_cannot_delete ─────────────────────────────────────


async def test_rls_other_user_cannot_delete(client_and_user_context) -> None:
    client, context = client_and_user_context
    user_a = context["user_id"]
    await _ensure_user(user_a)

    habit = await _create_habit(client, name="Cannot Delete This")

    # Switch to user B
    user_b = uuid4()
    await _ensure_user(user_b)
    context["user_id"] = user_b

    response = await client.delete(f"/api/v1/habits/{habit['id']}")
    assert response.status_code == 404
