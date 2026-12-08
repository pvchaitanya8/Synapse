"""Reviewed personal Habit rules, distinct sessions and exact original-operation undo."""
import base64
import hashlib
import json
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, tuple_
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, Habit, HabitCompletion, HabitLegacyBaseline, HabitScheduleVersion, HabitSessionEffect, utc_now
from backend.db.session import get_db
from backend.habit_history_rules import HabitSchedule, civil_day, day_state, next_period, period_key, period_start, period_state
from backend.habit_adherence import AdherenceLimit, adherence
from backend.quest_completion_effects import RewardBasis
from backend.security.auth import get_current_user_id
from backend.security.browser_session import hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import stamp_sync_record

class HabitHistoryRoute(PrivateScopedVaultRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def isolated(request: Request):
            try:
                return await handler(request)
            except SQLAlchemyError:
                # get_db rolls back before this boundary returns; never echo
                # driver details, bound values or an unverified saved outcome.
                return JSONResponse({"detail": "Habit storage is unavailable. Keep the original request for retry."},
                    status_code=503, headers={"Cache-Control": "private, no-store"})
        return isolated


router = APIRouter(tags=["habit-history"], route_class=HabitHistoryRoute, dependencies=[Depends(set_rls_context)])


class ScheduleChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    expected_revision: str = Field(min_length=1, max_length=200)
    effective_from: date
    configuration: HabitSchedule
    review_digest: str | None = Field(default=None, min_length=64, max_length=64)


class SessionChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    expected_revision: str = Field(min_length=1, max_length=200)
    schedule_id: UUID
    completed_at: AwareDatetime
    completed_date: date
    amount: Decimal = Field(gt=0, le=1000000000, max_digits=16, decimal_places=6)
    reward: RewardBasis = Field(default_factory=RewardBasis)
    review_digest: str | None = Field(default=None, min_length=64, max_length=64)

    @field_validator("amount", mode="before")
    @classmethod
    def numeric_amount(cls, value):
        if isinstance(value, bool):
            raise ValueError("Enter a positive recorded quantity.")
        return value


class UndoSession(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    expected_revision: str = Field(min_length=1, max_length=200)


def encoded(value: BaseModel | dict) -> str:
    if isinstance(value, BaseModel):
        value = value.model_dump(mode="json", exclude={"review_digest"})
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(kind: str, habit_id: UUID, body: BaseModel) -> str:
    return hashlib.sha256(f"{kind}:{habit_id}:{encoded(body)}".encode()).hexdigest()


async def private_habit(db: AsyncSession, actor: UUID, habit_id: UUID, *, write: bool, lock: bool = False) -> Habit:
    query = select(Habit).where(Habit.id == habit_id, Habit.user_id == actor, Habit.is_deleted.is_(False))
    row = (await db.execute(query)).scalar_one_or_none()
    if row is None or row.vault_id is None:
        raise HTTPException(404, "Private Habit is unavailable.")
    access = await require_web_vault(db, row.vault_id, actor, "manage" if write else "read", stable_read=not write)
    if access.role != "owner":
        raise HTTPException(404, "Private Habit is unavailable.")
    if lock:
        row = (await db.execute(query.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
        if row is None:
            raise HTTPException(404, "Private Habit is unavailable.")
    await hold_browser_authority(db)
    return row


async def versions(db: AsyncSession, habit: Habit) -> list[HabitScheduleVersion]:
    rows = (await db.execute(select(HabitScheduleVersion).where(HabitScheduleVersion.habit_id == habit.id,
        HabitScheduleVersion.user_id == habit.user_id).order_by(HabitScheduleVersion.version).limit(1001))).scalars().all()
    if len(rows) > 1000:
        raise HTTPException(409, "This Habit has extensive schedule history. A narrower version review is required.")
    return list(rows)


def version_response(row: HabitScheduleVersion) -> dict:
    return {"id": str(row.id), "version": row.version, "effective_from": row.effective_from.isoformat(),
        "configuration": json.loads(row.configuration)}


def receipt_key(kind: str, operation_id: UUID) -> str:
    # The target belongs in the digest, never in the operation namespace.
    namespace = "session-undo" if kind.startswith("session-undo:") else kind
    return f"habit-{namespace}:{operation_id}"


async def replay(db: AsyncSession, actor: UUID, habit_id: UUID, kind: str, body: BaseModel):
    operation = receipt_key(kind, body.operation_id)
    receipt = await existing_operation(db, actor, operation)
    conflicting_legacy = False
    if receipt is None and kind.startswith("session-undo:"):
        # Keep acknowledged old requests recoverable without rewriting receipts
        # or inventing a canonical target for any already-ambiguous old UUID.
        receipt = await db.get(BrowserOperationReceipt, (actor, f"habit-{kind}:{body.operation_id}"))
        if receipt is None:
            conflicting_legacy = (await db.execute(select(BrowserOperationReceipt.operation_id).where(
                BrowserOperationReceipt.user_id == actor,
                BrowserOperationReceipt.operation_id.like(f"habit-session-undo:%:{body.operation_id}"),
            ).limit(1))).scalar_one_or_none() is not None
    await hold_browser_authority(db)
    if conflicting_legacy:
        raise HTTPException(409, "This original Habit operation has different input.")
    if receipt:
        if receipt.request_hash != digest(kind, habit_id, body) or not receipt.response_json:
            raise HTTPException(409, "This original Habit operation has different input.")
        await private_habit(db, actor, habit_id, write=True, lock=True)
        return json.loads(receipt.response_json)
    return None


async def commit(db: AsyncSession, actor: UUID, habit: Habit, kind: str, body: BaseModel, acknowledgment: dict) -> dict:
    stamp_sync_record(habit, utc_now())
    acknowledgment["revision"] = habit.hlc_timestamp
    db.add(BrowserOperationReceipt(user_id=actor, operation_id=receipt_key(kind, body.operation_id),
        request_hash=digest(kind, habit.id, body), response_json=encoded(acknowledgment)))
    await hold_browser_authority(db)
    try:
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The Habit outcome could not be confirmed. Keep its original request and retry it.") from None
    return acknowledgment


def require_revision(habit: Habit, revision: str) -> None:
    if habit.hlc_timestamp != revision:
        raise HTTPException(409, "This Habit changed. Review the current schedule and history before approving again.")


@router.get("/habits/{habit_id}/session-profile")
async def session_profile(habit_id: UUID, db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    habit = await private_habit(db, actor, habit_id, write=False)
    rules = await versions(db, habit)
    baseline = await db.get(HabitLegacyBaseline, habit.id)
    legacy_count = (await db.execute(select(func.count()).select_from(HabitCompletion).where(
        HabitCompletion.habit_id == habit.id, HabitCompletion.is_deleted.is_(False)))).scalar_one()
    totals = (await db.execute(select(HabitSessionEffect.schedule_id, HabitSessionEffect.period_key,
        func.sum(HabitSessionEffect.amount), func.count()).where(HabitSessionEffect.habit_id == habit.id,
        HabitSessionEffect.user_id == actor, HabitSessionEffect.reversed_at.is_(None))
        .group_by(HabitSessionEffect.schedule_id, HabitSessionEffect.period_key).limit(10001))).all()
    try:
        derived = adherence(rules, {(identity, key): (Decimal(amount), count) for identity, key, amount, count in totals}, utc_now())
    except AdherenceLimit:
        # An unavailable metric must not strand schedule/session access.
        derived = {"state": "unavailable", "reason": "This Habit has extensive adherence history. Its records remain intact; the complete calculation requires a larger reviewed history lane."}
    await hold_browser_authority(db)
    return {"id": str(habit.id), "vault_id": str(habit.vault_id), "name": habit.name, "revision": habit.hlc_timestamp,
        "history_version": habit.history_version, "versions": [version_response(row) for row in rules],
        "adherence": derived,
        "legacy": {"completion_count": legacy_count, "current_streak": habit.current_streak,
            "longest_streak": habit.longest_streak,
            "retained_total": baseline.total_completions if baseline else habit.total_completions,
            "counter_provenance": baseline.provenance if baseline else "retained_current",
            "scope": "Retained counters and available legacy rows are separate. Missing legacy details and awards are not invented."}}


async def schedule_review(db: AsyncSession, habit: Habit, body: ScheduleChange) -> dict:
    require_revision(habit, body.expected_revision)
    rules = await versions(db, habit)
    if len(rules) >= 1000:
        raise HTTPException(409, "This Habit reached the supported schedule history limit. Existing versions remain available; no version was added.")
    if body.effective_from.year < 1900 or body.effective_from.year > 9998:
        raise HTTPException(422, "Choose a supported civil start date.")
    prior = (await db.execute(select(func.count(), func.min(HabitSessionEffect.completed_date),
        func.max(HabitSessionEffect.completed_date)).where(HabitSessionEffect.habit_id == habit.id,
        HabitSessionEffect.completed_date >= body.effective_from))).one()
    legacy_count = (await db.execute(select(func.count()).select_from(HabitCompletion).where(
        HabitCompletion.habit_id == habit.id, HabitCompletion.completed_date >= body.effective_from.isoformat()))).scalar_one()
    return {"review_digest": digest("schedule", habit.id, body), "next_version": max((row.version for row in rules), default=0) + 1,
        "effective_from": body.effective_from.isoformat(), "configuration": body.configuration.model_dump(mode="json"),
        "affected": {"recorded_sessions": prior[0], "first_recorded_date": str(prior[1]) if prior[1] else None,
            "last_recorded_date": str(prior[2]) if prior[2] else None, "legacy_completions": legacy_count},
        "notice": "A new schedule version changes planning from the selected date. Existing session dates, units, rule snapshots and awards remain intact. Legacy awards are not invented. Explicit rest/grace/pause dates change the inspected adherence rules, never create completions or XP."}


@router.post("/habits/{habit_id}/schedule/preview")
async def preview_schedule(habit_id: UUID, body: ScheduleChange, db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    habit = await private_habit(db, actor, habit_id, write=False)
    result = await schedule_review(db, habit, body)
    await hold_browser_authority(db)
    return result


@router.post("/habits/{habit_id}/schedule")
async def apply_schedule(habit_id: UUID, body: ScheduleChange, db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    habit = await private_habit(db, actor, habit_id, write=True, lock=True)
    previous = await replay(db, actor, habit_id, "schedule", body)
    if previous is not None:
        return previous
    habit = await private_habit(db, actor, habit_id, write=True, lock=True)
    preview = await schedule_review(db, habit, body)
    if body.review_digest != preview["review_digest"]:
        raise HTTPException(409, "Preview the final schedule before applying this version.")
    await preserve_legacy_baseline(db, habit)
    row = HabitScheduleVersion(id=body.operation_id, user_id=actor, habit_id=habit.id,
        version=preview["next_version"], effective_from=body.effective_from, configuration=encoded(body.configuration))
    db.add(row)
    habit.history_version = 2
    # Preserve v1 choices/counters. The versioned profile is the new source;
    # unsupported old clients cannot rewrite it via legacy schedule fields.
    return await commit(db, actor, habit, "schedule", body, {"operation_id": str(body.operation_id),
        "habit_id": str(habit.id), "schedule_id": str(row.id), "version": row.version})


async def session_review(db: AsyncSession, habit: Habit, body: SessionChange) -> dict:
    require_revision(habit, body.expected_revision)
    rules = await versions(db, habit)
    selected = next((row for row in rules if row.id == body.schedule_id), None)
    if habit.history_version != 2 or selected is None:
        raise HTTPException(409, "Review a versioned schedule before recording this session.")
    if not 1900 <= body.completed_at.year <= 9998:
        raise HTTPException(422, "Choose a supported recorded session date.")
    if body.completed_at.astimezone(timezone.utc).replace(tzinfo=None) > utc_now() + timedelta(minutes=5):
        raise HTTPException(422, "Record completed effort rather than a future session.")
    config = HabitSchedule.model_validate_json(selected.configuration)
    day = civil_day(body.completed_at, config)
    if body.completed_date != day:
        raise HTTPException(422, "The recorded civil date must match the session instant in its schedule timezone.")
    eligible = [row for row in rules if row.effective_from <= day]
    active = max(eligible, key=lambda row: (row.effective_from, row.version), default=None)
    if active is None or active.id != selected.id:
        raise HTTPException(409, "The schedule for this recorded date changed. Review its current version.")
    if config.unit == "sessions" and body.amount != Decimal("1"):
        raise HTTPException(422, "Record one distinct session at a time; use quantity or duration for measured amounts.")
    if body.reward.basis == "duration" and (config.unit != "minutes" or body.amount != Decimal(body.reward.completed_minutes)):
        raise HTTPException(422, "Duration reward requires the same deliberately confirmed completed minutes.")
    return {"review_digest": digest("session", habit.id, body), "schedule_id": str(selected.id),
        "version": selected.version, "completed_date": day.isoformat(), "timezone": config.timezone,
        "period_key": period_key(day, config.period), "unit": config.unit, "unit_label": config.unit_label,
        "amount": format(body.amount, "f"), "day_state": day_state(day, config),
        "reward": body.reward.snapshot(), "notice": "This distinct session earns only the selected versioned award, even below its period target. Undo reverses this session's award once. It does not rewrite other sessions or their civil dates."}


@router.post("/habits/{habit_id}/sessions/preview")
async def preview_session(habit_id: UUID, body: SessionChange, db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    habit = await private_habit(db, actor, habit_id, write=False)
    result = await session_review(db, habit, body)
    await hold_browser_authority(db)
    return result


async def preserve_legacy_baseline(db: AsyncSession, habit: Habit) -> HabitLegacyBaseline:
    # All callers hold the same parent lock before the first insert. Existing
    # v2 records retain their currently known total, with explicit provenance;
    # a missing pre-adoption value is never reconstructed from incomplete rows.
    baseline = await db.get(HabitLegacyBaseline, habit.id)
    if baseline is None:
        recorded = (await db.execute(select(func.count()).select_from(HabitSessionEffect).where(
            HabitSessionEffect.habit_id == habit.id, HabitSessionEffect.reversed_at.is_(None)))).scalar_one()
        snapshot = {key: getattr(habit, key) for key in ('target_frequency', 'target_count', 'recurrence_rule',
            'timezone', 'current_streak', 'longest_streak', 'total_completions')}
        baseline = HabitLegacyBaseline(habit_id=habit.id, user_id=habit.user_id,
            total_completions=habit.total_completions, recorded_sessions=recorded,
            provenance='before_adoption' if habit.history_version == 1 else 'retained_after_adoption',
            snapshot_json=encoded(snapshot))
        db.add(baseline)
        await db.flush()
    return baseline


async def refresh_count(db: AsyncSession, habit: Habit, baseline: HabitLegacyBaseline) -> None:
    recorded = (await db.execute(select(func.count()).select_from(HabitSessionEffect).where(
        HabitSessionEffect.habit_id == habit.id, HabitSessionEffect.reversed_at.is_(None)))).scalar_one()
    total = baseline.total_completions + recorded - baseline.recorded_sessions
    if total < 0:
        raise HTTPException(409, "The retained counter cannot be reconciled. Its original records remain unchanged.")
    habit.total_completions = total


@router.post("/habits/{habit_id}/sessions")
async def log_session(habit_id: UUID, body: SessionChange, db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    habit = await private_habit(db, actor, habit_id, write=True, lock=True)
    previous = await replay(db, actor, habit_id, "session", body)
    if previous is not None:
        return previous
    habit = await private_habit(db, actor, habit_id, write=True, lock=True)
    preview = await session_review(db, habit, body)
    if body.review_digest != preview["review_digest"]:
        raise HTTPException(409, "Preview the final session and award before recording it.")
    baseline = await preserve_legacy_baseline(db, habit)
    row = HabitSessionEffect(id=body.operation_id, user_id=actor, habit_id=habit.id, schedule_id=body.schedule_id,
        completed_at=body.completed_at.astimezone(timezone.utc).replace(tzinfo=None), completed_date=body.completed_date,
        timezone=preview["timezone"], period_key=preview["period_key"], unit=preview["unit"], amount=body.amount,
        rule_snapshot=encoded(body.reward.snapshot()), award=Decimal(preview["reward"]["award"]), revision=habit.hlc_timestamp)
    db.add(row)
    await db.flush()
    await refresh_count(db, habit, baseline)
    result = await commit(db, actor, habit, "session", body, {"operation_id": str(body.operation_id),
        "habit_id": str(habit.id), "session_id": str(row.id), "schedule_id": str(row.schedule_id),
        "award": format(row.award, "f"), "amount": format(row.amount, "f")})
    return result


@router.post("/habits/{habit_id}/sessions/{session_id}/undo")
async def undo_session(habit_id: UUID, session_id: UUID, body: UndoSession,
                       db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    habit = await private_habit(db, actor, habit_id, write=True, lock=True)
    # Include the target in receipt hashing, not only the surrounding Habit.
    kind = f"session-undo:{session_id}"
    previous = await replay(db, actor, habit_id, kind, body)
    if previous is not None:
        return previous
    habit = await private_habit(db, actor, habit_id, write=True, lock=True)
    row = (await db.execute(select(HabitSessionEffect).where(HabitSessionEffect.id == session_id,
        HabitSessionEffect.habit_id == habit.id, HabitSessionEffect.user_id == actor).with_for_update())).scalar_one_or_none()
    await hold_browser_authority(db)
    if row is None:
        raise HTTPException(404, "Recorded session is unavailable. Legacy awards will not be guessed.")
    if row.revision != body.expected_revision or row.reversed_at is not None:
        raise HTTPException(409, "This session changed or was already undone. Inspect current history.")
    baseline = await preserve_legacy_baseline(db, habit)
    row.reversed_at, row.undo_operation_id = utc_now(), body.operation_id
    await db.flush()
    await refresh_count(db, habit, baseline)
    return await commit(db, actor, habit, kind, body, {"operation_id": str(body.operation_id), "habit_id": str(habit.id),
        "session_id": str(row.id), "reversed_xp": format(row.award, "f")})


@router.get("/habits/{habit_id}/session-history")
async def session_history(habit_id: UUID, start: date, end: date, limit: int = Query(default=30, ge=1, le=100),
                          cursor: str | None = Query(default=None, max_length=600),
                          db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    if not timedelta(0) <= end - start <= timedelta(days=366) or end.year > 9998:
        raise HTTPException(422, "Choose a civil history interval of at most one year.")
    habit = await private_habit(db, actor, habit_id, write=False)
    rules = await versions(db, habit)
    rule_map = {row.id: row for row in rules}
    config_map = {row.id: HabitSchedule.model_validate_json(row.configuration) for row in rules}
    where = (HabitSessionEffect.habit_id == habit.id, HabitSessionEffect.user_id == actor,
        HabitSessionEffect.completed_date >= start, HabitSessionEffect.completed_date <= end)
    query = select(HabitSessionEffect).where(*where)
    scope = hashlib.sha256(f"{actor}:{habit_id}:{start}:{end}:{habit.hlc_timestamp}".encode()).hexdigest()
    if cursor:
        try:
            value = json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
            if set(value) != {"scope", "created", "id"} or value["scope"] != scope:
                raise ValueError()
            created = datetime.fromisoformat(value["created"])
            if created.tzinfo is not None:
                raise ValueError()
            query = query.where(tuple_(HabitSessionEffect.created_at, HabitSessionEffect.id) < (created, UUID(value["id"])))
        except (ValueError, TypeError, KeyError, UnicodeError):
            raise HTTPException(422, "The session cursor does not match this history interval.") from None
    rows = (await db.execute(query.order_by(HabitSessionEffect.created_at.desc(), HabitSessionEffect.id.desc()).limit(limit + 1))).scalars().all()
    page, next_cursor = rows[:limit], None
    if len(rows) > limit:
        last = page[-1]
        next_cursor = base64.urlsafe_b64encode(encoded({"scope": scope, "created": last.created_at.isoformat(), "id": str(last.id)}).encode()).decode()
    # Expand only the aggregate interval to complete boundary periods. This
    # also retains earned old-rule periods superseded by a reviewed version.
    first_day = min((period_start(start, config.period) for config in config_map.values()), default=start)
    last_day = max((next_period(period_start(end, config.period), config.period) - timedelta(days=1)
        for config in config_map.values()), default=end)
    totals = (await db.execute(select(HabitSessionEffect.schedule_id, HabitSessionEffect.period_key,
        func.sum(HabitSessionEffect.amount), func.count()).where(HabitSessionEffect.habit_id == habit.id,
        HabitSessionEffect.user_id == actor, HabitSessionEffect.completed_date >= first_day,
        HabitSessionEffect.completed_date <= last_day, HabitSessionEffect.reversed_at.is_(None))
        .group_by(HabitSessionEffect.schedule_id, HabitSessionEffect.period_key).limit(2001))).all()
    if len(totals) > 2000:
        raise HTTPException(409, "This interval has extensive rule history. Choose a narrower civil interval; no partial totals were published.")
    amounts = {(identity, key): (Decimal(amount), count) for identity, key, amount, count in totals}
    periods = {}
    for offset in range((end - start).days + 1):
        day = start + timedelta(days=offset)
        eligible = [row for row in rules if row.effective_from <= day]
        selected = max(eligible, key=lambda row: (row.effective_from, row.version), default=None)
        if selected:
            config = config_map[selected.id]
            periods[(selected.id, period_key(day, config.period))] = period_start(day, config.period)
    for identity, key in list(amounts):
        if identity not in rule_map:
            raise HTTPException(409, "A recorded schedule snapshot is unavailable. History was preserved.")
        config = config_map[identity]
        if config.period == "weekly":
            year, week = key.split("-W"); day = date.fromisocalendar(int(year), int(week), 1)
        elif config.period == "monthly":
            day = date.fromisoformat(key + "-01")
        else:
            day = date.fromisoformat(key)
        if day > end or next_period(day, config.period) <= start:
            del amounts[(identity, key)]
            continue
        periods[(identity, key)] = day
    projected = []
    ordered = sorted(rules, key=lambda row: (row.effective_from, row.version))
    retirements = {row.id: ordered[index + 1].effective_from if index + 1 < len(ordered) else None
        for index, row in enumerate(ordered)}
    for (identity, key), day in sorted(periods.items(), key=lambda item: (item[1], str(item[0][0]))):
        config = config_map[identity]
        amount, count = amounts.get((identity, key), (Decimal(0), 0))
        projected.append({"schedule_id": str(identity), "version": rule_map[identity].version, "period_key": key,
            "start": day.isoformat(), "end": (next_period(day, config.period) - timedelta(days=1)).isoformat(),
            "unit": config.unit, "unit_label": config.unit_label, "target": format(config.target, "f"),
            "amount": format(amount, "f"), "sessions": count,
            "state": period_state(day, config, amount, civil_day(utc_now(), config),
                effective_from=rule_map[identity].effective_from, retired_from=retirements[identity])})
    legacy = (await db.execute(select(HabitCompletion).where(HabitCompletion.habit_id == habit.id,
        HabitCompletion.completed_date >= start.isoformat(), HabitCompletion.completed_date <= end.isoformat())
        .order_by(HabitCompletion.completed_date.desc(), HabitCompletion.id).limit(101))).scalars().all()
    await hold_browser_authority(db)
    return {"items": [{"id": str(row.id), "schedule_id": str(row.schedule_id), "version": rule_map[row.schedule_id].version,
        "completed_at": row.completed_at.isoformat() + "Z", "completed_date": row.completed_date.isoformat(),
        "timezone": row.timezone, "unit": row.unit, "unit_label": config_map[row.schedule_id].unit_label,
        "amount": format(row.amount, "f"),
        "award": format(row.award, "f"), "reward": json.loads(row.rule_snapshot), "revision": row.revision,
        "reversed_at": row.reversed_at.isoformat() + "Z" if row.reversed_at else None} for row in page],
        "next_cursor": next_cursor, "periods": projected,
        "legacy": {"items": [{"id": str(row.id), "completed_date": row.completed_date, "timezone": row.timezone,
            "is_deleted": row.is_deleted, "award": None} for row in legacy[:100]], "more": len(legacy) > 100,
            "notice": "Retained legacy records have no verified award snapshot. Their XP will not be guessed or reversed here."},
        "streak_scope": "Period states retain their recorded rule version. The current and longest versioned adherence runs are derived in the schedule profile; legacy counters remain a separate historical snapshot."}
