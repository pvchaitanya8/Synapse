"""Versioned completion evidence and exact, reviewed reversal helpers."""
import json
import math
from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import (
    NotificationEvent, Quest, QuestAttachment, QuestCompletionEffect, QuestReminder,
    QuestSubtask, User, utc_now,
)


class RewardBasis(BaseModel):
    model_config = ConfigDict(extra="forbid")
    basis: Literal["difficulty", "duration"] = "difficulty"
    effort: Literal["light", "standard", "demanding"] = "standard"
    completed_minutes: int | None = Field(default=None, ge=1, le=1440, strict=True)
    activity_weight: Decimal = Field(default=Decimal("1"), ge=0, le=1000000, max_digits=13, decimal_places=6)

    @model_validator(mode="after")
    def one_basis(self):
        if (self.basis == "duration") != (self.completed_minutes is not None):
            raise ValueError("Confirm completed minutes only when duration is the selected basis.")
        return self

    def snapshot(self) -> dict:
        base = self.completed_minutes if self.basis == "duration" else {"light": 10, "standard": 20, "demanding": 40}[self.effort]
        amount = Decimal(base) * self.activity_weight
        return {"version": 1, **self.model_dump(mode="json"), "award": format(amount, "f")}


async def active_effect(db: AsyncSession, quest_id: UUID) -> QuestCompletionEffect | None:
    return (await db.execute(select(QuestCompletionEffect).where(
        QuestCompletionEffect.quest_id == quest_id, QuestCompletionEffect.reversed_at.is_(None),
    ).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()


async def guard_unreviewed_reopen(db: AsyncSession, quest: Quest, next_status: str) -> None:
    if quest.status == "done" and next_status != "done" and await active_effect(db, quest.id) is not None:
        raise HTTPException(409, "Review Undo completion before changing this completed task's status.")


async def guard_recorded_completion_projection(db: AsyncSession, quest: Quest, payload: dict) -> None:
    """Sync echoes, including Trash/restore, cannot rewrite earned history."""
    from backend.api.v1.quests import _parse_datetime
    effect = await active_effect(db, quest.id)
    if effect is None:
        return
    supplied = payload.get('completed_at', effect.completed_at)
    if payload.get('status', quest.status) != 'done' or not isinstance(supplied, str) \
            or _parse_datetime(supplied, 'completed_at') != _parse_datetime(effect.completed_at, 'completed_at'):
        raise HTTPException(409, 'Review Undo completion before changing recorded completion history.')
    # An equivalent offset spelling must not strand exact snapshot matching.
    payload['completed_at'] = effect.completed_at


async def finish_default_transition(db: AsyncSession, quest: Quest, previous_status: str,
                                    actor: UUID, operation_id: UUID | None = None) -> Quest | None:
    """One completion owner for supported REST/revisioned recovery ingress."""
    from uuid import uuid4
    from backend.api.v1.quests import _create_next_recurring_quest, _refresh_quest_notification_payload
    if quest.status != 'done' or previous_status == 'done' or quest.is_deleted:
        return None
    following = await retained_successor(db, quest)
    created_successor = following is None
    if following is None:
        following = await _create_next_recurring_quest(db, quest, utc_now())
    await _refresh_quest_notification_payload(db, quest, utc_now())
    await record_effect(db, actor, operation_id or uuid4(), quest, previous_status, following, RewardBasis(),
                        created_successor=created_successor)
    return following


async def successor_footprint(db: AsyncSession, quest: Quest) -> dict:
    """Identities/revisions only; no second copy of the successor's content."""
    result = {"quest": {str(quest.id): quest.hlc_timestamp}}
    for model, key in [(QuestSubtask, "steps"), (QuestReminder, "reminders"), (QuestAttachment, "attachments")]:
        rows = (await db.execute(select(model).where(model.quest_id == quest.id).order_by(model.id).limit(1001).with_for_update())).scalars().all()
        if len(rows) > 1000:
            result['over_limit'] = True
        result[key] = {str(row.id): row.hlc_timestamp for row in rows}
    jobs = (await db.execute(select(NotificationEvent).where(NotificationEvent.source_module == "quests",
        NotificationEvent.source_entity_id == quest.id).order_by(NotificationEvent.id).limit(1001).with_for_update())).scalars().all()
    if len(jobs) > 1000:
        result['over_limit'] = True
    result["notifications"] = {str(row.id): row.hlc_timestamp for row in jobs}
    return result


async def record_effect(db: AsyncSession, actor: UUID, operation_id: UUID, quest: Quest,
                        previous_status: str, successor: Quest | None, reward: RewardBasis,
                        *, created_successor: bool = True) -> QuestCompletionEffect:
    if quest.status != "done" or quest.completed_at is None or previous_status not in {'backlog', 'todo', 'in_progress'}:
        raise HTTPException(409, "A completion transition could not be established.")
    await db.flush()
    # A deliberately retained occurrence is not owned by this new completion;
    # it must always be kept on reversal and needs no copied effect footprint.
    footprint = await successor_footprint(db, successor) if successor and created_successor else None
    if footprint and footprint.get('over_limit'):
        raise HTTPException(409, "The next occurrence has too many related records for one completion review. Review its work before completing again.")
    effect = QuestCompletionEffect(id=operation_id, user_id=actor, vault_id=quest.vault_id,
        quest_id=quest.id, completed_revision=quest.hlc_timestamp, completed_at=quest.completed_at,
        previous_status=previous_status, rule_snapshot=json.dumps(reward.snapshot(), sort_keys=True),
        award=Decimal(reward.snapshot()["award"]),
        effects_json=json.dumps({"successor_id": str(successor.id) if successor else None,
            "owns_successor": created_successor,
            "successor": footprint}, sort_keys=True))
    db.add(effect)
    await db.flush()
    return effect


async def retained_successor(db: AsyncSession, quest: Quest) -> Quest | None:
    """Recompletion reuses the explicitly kept next occurrence, not a clone."""
    # Keep records a deliberate identity relationship. Neither rescheduling the
    # successor nor editing/clearing either task's recurrence undoes that choice.
    effects = (await db.execute(select(QuestCompletionEffect).where(
        QuestCompletionEffect.quest_id == quest.id, QuestCompletionEffect.vault_id == quest.vault_id,
        QuestCompletionEffect.retained_successor.is_(True),
    ).order_by(QuestCompletionEffect.created_at.desc(), QuestCompletionEffect.id.desc()).limit(1001))).scalars().all()
    if len(effects) > 1000:
        raise HTTPException(409, "This task has extensive retained recurrence history. Review it before another completion.")
    for effect in effects:
        successor_id = json.loads(effect.effects_json)["successor_id"]
        if not successor_id:
            continue
        successor = (await db.execute(select(Quest).where(Quest.id == UUID(successor_id),
            Quest.vault_id == quest.vault_id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
        if successor is not None and not successor.is_deleted:
            return successor
    return None


async def progression_summary(db: AsyncSession, actor: UUID) -> dict:
    # xp_total is a retained legacy offset. Never fabricate its missing history
    # or overwrite it when introducing the new, versioned transition ledger.
    user = await db.get(User, actor)
    if user is None:
        raise HTTPException(404, "Progression is unavailable.")
    net, count = (await db.execute(select(func.coalesce(func.sum(QuestCompletionEffect.award), 0),
        func.count()).where(QuestCompletionEffect.user_id == actor,
            QuestCompletionEffect.reversed_at.is_(None)))).one()
    from backend.db.models import HabitSessionEffect
    habit_net, habit_count = (await db.execute(select(func.coalesce(func.sum(HabitSessionEffect.award), 0),
        func.count()).where(HabitSessionEffect.user_id == actor, HabitSessionEffect.reversed_at.is_(None)))).one()
    net = Decimal(net) + Decimal(habit_net)
    count += habit_count
    total = Decimal(user.xp_total) + net
    # Integer square-root gives a safe bound without float rounding at a level
    # threshold; Decimal comparisons below retain fractional activity weights.
    level = max(1, (1 + math.isqrt(max(0, int(total)) // 50 * 4 + 1)) // 2)
    while Decimal(50 * level * (level + 1)) <= total:
        level += 1
    while level > 1 and Decimal(50 * (level - 1) * level) > total:
        level -= 1
    return {"rule_version": 1, "legacy_xp": str(user.xp_total), "recorded_net_xp": format(net, "f"),
        "total_xp": format(total, "f"), "level": level, "recorded_completions": count,
        "history": "Legacy totals retained; detailed history covers recorded transitions only."}
