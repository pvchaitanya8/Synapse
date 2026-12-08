"""Domain checks for revision-aware Habit writes; legacy outbox shape stays compatible."""
from datetime import datetime
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError
from sqlmodel import select

from backend.db.models import Habit, HabitCompletion, Vault, utc_now


async def guard_legacy_session_history(db, model, existing, payload, actor, entity_id):
    """Old acknowledgments resolve first; new old-client writes cannot downgrade v2."""
    if model is Habit:
        parent_id = entity_id
    elif model is HabitCompletion:
        parent_id = existing.habit_id if existing else UUID(str(payload.get('habit_id')))
    else:
        return
    parent = (await db.execute(select(Habit).where(Habit.id == parent_id, Habit.user_id == actor)
        .with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if parent is not None and parent.history_version == 2:
        raise HTTPException(409, "This Habit uses reviewed versioned sessions. Update this client before changing its history.")
    if model is Habit:
        payload['history_version'] = 1


async def lock_habit_parents(db, items, normalize_type, parse_payload):
    parents = set()
    for item in items:
        if 'expected_hlc' not in item.model_fields_set:
            continue
        try:
            kind = normalize_type(item.entity_type)
            if kind == 'habit':
                parents.add(UUID(item.entity_id))
            elif kind in {'habit_completion', 'habitcompletion'}:
                saved_parent = (await db.execute(select(HabitCompletion.habit_id).where(
                    HabitCompletion.id == UUID(item.entity_id)))).scalar_one_or_none()
                proposed_parent = parse_payload(item.payload).get('habit_id')
                if saved_parent is not None:
                    parents.add(saved_parent)
                if proposed_parent is not None:
                    parents.add(UUID(str(proposed_parent)))
        except (ValueError, TypeError, HTTPException):
            continue  # The regular per-item validator supplies the correction.
    for parent_id in sorted(parents, key=str):
        await db.execute(select(Habit.id).where(Habit.id == parent_id).with_for_update())


async def validate_habit(db, existing, payload, user_id, *, deleting=False):
    from backend.api.v1.habits import _validate_habit_contract
    from backend.schemas.habits import CreateHabitRequest

    if existing is not None and existing.is_deleted:
        raise HTTPException(409, "A deleted habit cannot be edited or implicitly restored.")
    if existing is not None and existing.history_version == 2:
        for field in ('target_frequency', 'target_count', 'recurrence_rule', 'timezone'):
            if field in payload and payload[field] != getattr(existing, field):
                raise HTTPException(409, "Review a new schedule version before changing this Habit schedule.")
    payload['history_version'] = existing.history_version if existing is not None else 1
    merged = {**(existing.model_dump(mode="json") if existing is not None else {}), **payload}
    if 'is_deleted' in payload and type(payload['is_deleted']) is not bool:
        raise HTTPException(422, "is_deleted must be a boolean.")
    if isinstance(merged.get('target_count'), bool):
        raise HTTPException(422, "Target count must be a positive whole number.")
    vault_id = UUID(str(merged.get("vault_id")))
    if existing is not None and existing.vault_id != vault_id:
        raise HTTPException(422, "Habits cannot move between vaults.")
    vault = (await db.execute(select(Vault).where(Vault.id == vault_id, Vault.user_id == user_id,
        Vault.vault_type == 'cloud', Vault.is_deleted.is_(False)))).scalar_one_or_none()
    if vault is None:
        raise HTTPException(404, "Cloud vault is unavailable.")
    # A deletion payload is still a client-supplied full-row projection. Keep
    # retained counters before the tombstone fast path as well as ordinary edits.
    for key in ('current_streak', 'longest_streak', 'total_completions'):
        payload[key] = getattr(existing, key) if existing is not None else 0
    if deleting:
        payload['is_deleted'] = True
        return
    if payload.get('is_deleted') is True:
        raise HTTPException(422, "Use the dedicated habit deletion action.")
    try:
        fields = CreateHabitRequest.model_validate({**merged, 'vault_id': str(vault_id)})
    except ValidationError as exc:
        raise HTTPException(422, "Enter a valid habit name, frequency, and whole-number target.") from exc
    if not fields.name.strip() or fields.target_count > 2147483647:
        raise HTTPException(422, "Enter a habit name and a positive whole-number target within the supported range.")
    frequency, count, rule, timezone = _validate_habit_contract(fields.target_frequency, fields.target_count,
        fields.recurrence_rule, fields.timezone)
    payload.update(name=fields.name.strip(), target_frequency=frequency, target_count=count,
        recurrence_rule=rule, timezone=timezone)


async def validate_completion(db, existing, payload, user_id, *, deleting=False):
    from backend.api.v1.habits import _parse_completed_at, _local_date_for, _period_key_for_day, _effective_frequency

    if 'is_deleted' in payload and type(payload['is_deleted']) is not bool:
        raise HTTPException(422, "is_deleted must be a boolean.")
    habit_id = UUID(str(payload.get('habit_id', getattr(existing, 'habit_id', None))))
    habit = (await db.execute(select(Habit).where(Habit.id == habit_id, Habit.user_id == user_id).with_for_update())).scalar_one_or_none()
    if habit is None or habit.is_deleted:
        raise HTTPException(404, "The completion's habit is unavailable.")
    if habit.history_version == 2:
        raise HTTPException(409, "This Habit uses versioned sessions. Use its reviewed session and undo workflow; legacy history is retained.")
    if existing is not None and (existing.habit_id != habit_id or existing.is_deleted):
        raise HTTPException(409, "Completion history cannot be moved or implicitly restored.")
    vault = (await db.execute(select(Vault).where(Vault.id == habit.vault_id, Vault.user_id == user_id,
        Vault.vault_type == 'cloud', Vault.is_deleted.is_(False)))).scalar_one_or_none()
    if vault is None:
        raise HTTPException(404, "Cloud vault is unavailable.")
    if deleting:
        payload['is_deleted'] = True
        return habit_id
    if payload.get('is_deleted') is True:
        raise HTTPException(422, "Use the dedicated completion deletion action.")
    if payload.get('timezone', habit.timezone) != habit.timezone:
        raise HTTPException(422, "Completion timezone must match the habit timezone.")
    instant = payload.get('completed_at', getattr(existing, 'completed_at', None))
    if isinstance(instant, datetime):
        instant = instant.isoformat()
    if not isinstance(instant, str):
        raise HTTPException(422, "Completion requires an explicit ISO datetime.")
    completed_at = _parse_completed_at(instant)
    day = _local_date_for(completed_at, habit.timezone)
    if payload.get('completed_date') != day.isoformat():
        raise HTTPException(422, "Completion date must match its instant in the habit timezone.")
    if existing is not None and existing.completed_date != day.isoformat():
        raise HTTPException(422, "An existing completion cannot change its local day.")
    if existing is not None and existing.completed_at is not None and existing.completed_at != completed_at:
        raise HTTPException(422, "An existing completion cannot change its recorded instant.")
    duplicate = (await db.execute(select(HabitCompletion.id).where(HabitCompletion.habit_id == habit.id,
        HabitCompletion.completed_date == day.isoformat(), HabitCompletion.is_deleted.is_(False),
        HabitCompletion.id != UUID(str(payload['id']))))).scalar_one_or_none()
    if duplicate is not None:
        raise HTTPException(409, "Habit already has a completion for this local day.")
    payload.update(completed_at=completed_at, completed_date=day.isoformat(), timezone=habit.timezone,
        period_key=_period_key_for_day(day, _effective_frequency(habit)))
    return habit_id


async def refresh_habits(db, habit_ids, written_habit_ids):
    from backend.api.v1.habits import (_refresh_habit_streaks, _local_date_for,
        _refresh_habit_notification_payload, _cancel_habit_notification_event)
    for habit_id in sorted(habit_ids, key=str):
        habit = await db.get(Habit, habit_id)
        if habit is None:
            continue
        now = utc_now()
        if habit.is_deleted:
            await _cancel_habit_notification_event(db, habit.id, now)
        else:
            # A revision-aware parent write owns this revision, including its projections.
            # Child-only writes still advance the parent so future edits detect that change.
            await _refresh_habit_streaks(db, habit, _local_date_for(now, habit.timezone),
                preserve_revision=habit_id in written_habit_ids)
            await _refresh_habit_notification_payload(db, habit, now)
