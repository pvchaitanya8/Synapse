import json
import math
from datetime import datetime, timedelta, timezone
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import NotificationEvent, Quest, QuestCollection, QuestReminder, QuestSubtask, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.quests import (
    CreateQuestReminderRequest,
    CreateQuestRequest,
    CreateQuestSubtaskRequest,
    QuestAiProposalAction,
    QuestAiProposalRequest,
    QuestAiProposalResponse,
    QuestReminderResponse,
    QuestResponse,
    QuestSubtaskResponse,
    QuestWithDetailsResponse,
    UpdateQuestReminderRequest,
    UpdateQuestRequest,
    UpdateQuestSubtaskRequest,
)
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc
from backend.quest_recurrence import parse_rule, remaining_rule, occurrence_after
from backend.quest_ordering import lock_order_scope, next_quest_rank, validate_rank_write
from backend.config import settings
from backend.rate_limiter import limiter
from backend.ai.quest_proposals import CONTRACTS, call_quest_provider, review_quest_suggestions

VALID_STATUSES = {"backlog", "todo", "in_progress", "done"}
VALID_PRIORITIES = {"none", "low", "medium", "high", "urgent"}
VALID_ENERGY_LEVELS = {"low", "medium", "high"}
DEFAULT_COLLECTION_QUERY_VALUES = {"tasks", "__tasks", "default", "none", "null"}
QUEST_SOURCE_MODULE = "quests"
QUEST_ENTITY_TYPE = "quest"

router = APIRouter(
    tags=["quests"],
    dependencies=[Depends(set_rls_context)],
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _today_local_date() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def _tomorrow_due_iso() -> str:
    now = datetime.now(timezone.utc)
    tomorrow = datetime(now.year, now.month, now.day, tzinfo=timezone.utc) + timedelta(days=1)
    return tomorrow.isoformat()


def _parse_datetime(value: str, field_name: str) -> datetime:
    try:
        normalized = value.replace("Z", "+00:00")
        parsed = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be an ISO 8601 datetime.",
        ) from exc

    if parsed.tzinfo is None:
        return parsed
    return parsed.astimezone(timezone.utc).replace(tzinfo=None)


def _datetime_to_response(value: datetime) -> str:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc).isoformat()
    return value.astimezone(timezone.utc).isoformat()


def _parse_rrule(rrule: str) -> dict[str, str]:
    try:
        return parse_rule(rrule)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def _next_due_date(due_date: str, rrule: str) -> tuple[str | None, str | None]:
    parts = _parse_rrule(rrule)
    current = _parse_datetime(due_date, "due_date")
    try:
        next_due = occurrence_after(current, current, parts)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return (_datetime_to_response(next_due), remaining_rule(parts)) if next_due is not None else (None, None)


def _validate_status(value: str, field_name: str = "status") -> None:
    if value not in VALID_STATUSES:
        options = ", ".join(sorted(VALID_STATUSES))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {field_name}. Must be one of: {options}.",
        )


def _validate_priority(value: str, field_name: str = "priority") -> None:
    if value not in VALID_PRIORITIES:
        options = ", ".join(sorted(VALID_PRIORITIES))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {field_name}. Must be one of: {options}.",
        )


def _validate_energy_level(value: str, field_name: str = "energy_level") -> None:
    if value not in VALID_ENERGY_LEVELS:
        options = ", ".join(sorted(VALID_ENERGY_LEVELS))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {field_name}. Must be one of: {options}.",
        )


def _validate_estimate_minutes(value: int, field_name: str = "estimate_minutes") -> None:
    if value < 0 or value > 1440:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be between 0 and 1440.",
        )


def _validate_local_date(value: str, field_name: str = "my_day_date") -> None:
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must use YYYY-MM-DD.",
        ) from exc


def _validate_reminder_type(value: str, field_name: str = "reminder_type") -> None:
    from backend.quest_reminders import validate_reminder_type
    validate_reminder_type(value)


def _parse_uuid_field(value: str, field_name: str) -> UUID:
    try:
        return UUID(value)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name} must be a valid UUID.",
        ) from exc


def _quest_proposal_action(
    action_type: str,
    label: str,
    rationale: str,
    confidence: float,
    payload: dict[str, object | None],
) -> QuestAiProposalAction:
    return QuestAiProposalAction(
        type=action_type,
        label=label,
        rationale=rationale,
        confidence=confidence,
        payload=payload,
    )


def _quest_proposal_rank(quest: Quest) -> tuple[int, str]:
    due = quest.due_date or ""
    priority_score = {"urgent": 0, "high": 1, "medium": 2, "low": 3, "none": 4}.get(quest.priority, 4)
    star_score = 0 if quest.is_starred else 1
    due_score = 0 if due else 1
    return (due_score + star_score + priority_score, due or quest.updated_at.isoformat())


def _quest_signal_text(quest: Quest) -> str:
    return f"{quest.title} {quest.description or ''}".lower()


def _suggest_category_for_quest(quest: Quest) -> tuple[str, str, float] | None:
    text = _quest_signal_text(quest)
    if any(token in text for token in ("routine", "habit", "daily", "workout", "exercise", "journal", "meditat")):
        return ("Routine", "Routine language appears in the title or notes.", 0.72)
    if any(token in text for token in ("meeting", "appointment", "call", "interview", "event", "session")):
        return ("Event", "Calendar-like wording suggests this belongs with event work.", 0.7)
    if any(token in text for token in ("release", "launch", "ship", "milestone", "project", "proposal", "strategy")):
        return ("Main Quest", "The wording looks like high-leverage project work.", 0.74)
    if any(token in text for token in ("errand", "chore", "optional", "side quest", "cleanup")):
        return ("Side Quest", "The wording looks like supporting or optional work.", 0.68)
    return None


def _suggest_priority_for_quest(quest: Quest) -> tuple[str, str, float] | None:
    text = _quest_signal_text(quest)
    if any(token in text for token in ("urgent", "asap", "blocked", "critical", "deadline")):
        return ("urgent", "Urgency language suggests this should be treated as urgent.", 0.82)
    if any(token in text for token in ("important", "release", "launch", "client", "review")):
        return ("high", "Impact language suggests this should be elevated.", 0.74)
    return None


def _reminder_before_due(due_date: str) -> str | None:
    try:
        due = _parse_datetime(due_date, "due_date")
    except HTTPException:
        return None
    return _datetime_to_response(due - timedelta(hours=1))


def _to_quest_response(quest: Quest) -> QuestResponse:
    return QuestResponse(
        id=str(quest.id),
        vault_id=str(quest.vault_id),
        collection_id=str(quest.collection_id) if quest.collection_id else None,
        title=quest.title,
        description=quest.description,
        status=quest.status,
        priority=quest.priority,
        start_date=quest.start_date,
        due_date=quest.due_date,
        category=quest.category,
        icon_emoji=quest.icon_emoji,
        my_day_date=quest.my_day_date,
        estimate_minutes=quest.estimate_minutes,
        energy_level=quest.energy_level,
        completed_at=quest.completed_at,
        ordering_index=quest.ordering_index,
        is_pinned=quest.is_pinned,
        is_starred=quest.is_starred,
        rrule=quest.rrule,
        exclude_from_ai=quest.exclude_from_ai,
        hlc_timestamp=quest.hlc_timestamp,
        is_deleted=quest.is_deleted,
        created_at=quest.created_at.isoformat(),
        updated_at=quest.updated_at.isoformat(),
    )


def _to_quest_subtask_response(subtask: QuestSubtask) -> QuestSubtaskResponse:
    return QuestSubtaskResponse(
        id=str(subtask.id),
        quest_id=str(subtask.quest_id),
        title=subtask.title,
        is_completed=subtask.is_completed,
        ordering_index=subtask.ordering_index,
        hlc_timestamp=subtask.hlc_timestamp,
        is_deleted=subtask.is_deleted,
        created_at=subtask.created_at.isoformat(),
        updated_at=subtask.updated_at.isoformat(),
    )


def _quest_notification_payload(quest: Quest) -> str:
    return json.dumps(
        {
            "title": quest.title,
            "body": quest.description or "",
            "action": "open_entity",
            "entity_type": QUEST_ENTITY_TYPE,
        },
        separators=(",", ":"),
        sort_keys=True,
    )


async def _get_quest_notification_event(db: AsyncSession, quest_id: UUID) -> NotificationEvent | None:
    stmt = select(NotificationEvent).where(
        NotificationEvent.source_module == QUEST_SOURCE_MODULE,
        NotificationEvent.source_entity_id == quest_id,
        NotificationEvent.is_deleted.is_(False),
        NotificationEvent.status != 'cancelled',
    ).order_by(NotificationEvent.created_at.asc()).limit(1)
    return (await db.execute(stmt)).scalar_one_or_none()


async def _cancel_quest_notification_event(db: AsyncSession, quest_id: UUID, now: datetime) -> None:
    from backend.quest_reminders import adopt_legacy_reminders, project_reminder
    from backend.sync_utils import stamp_sync_record
    quest = await db.get(Quest, quest_id)
    if quest is None:
        return
    await adopt_legacy_reminders(db, quest)
    reminders = (await db.execute(select(QuestReminder).where(QuestReminder.quest_id == quest_id))).scalars().all()
    for reminder in reminders:
        if not reminder.is_deleted:
            reminder.is_deleted = True
            stamp_sync_record(reminder, now)
        await project_reminder(db, quest, reminder)


async def _refresh_quest_notification_payload(db: AsyncSession, quest: Quest, now: datetime) -> None:
    from backend.quest_reminders import refresh_quest_reminders
    await refresh_quest_reminders(db, quest)


def _to_quest_reminder_response(reminder: QuestReminder) -> QuestReminderResponse:
    return QuestReminderResponse(
        id=str(reminder.id),
        quest_id=str(reminder.quest_id),
        remind_at=reminder.remind_at,
        reminder_type=reminder.reminder_type,
        is_triggered=reminder.is_triggered,
        hlc_timestamp=reminder.hlc_timestamp,
        is_deleted=reminder.is_deleted,
        created_at=reminder.created_at.isoformat(),
        updated_at=reminder.updated_at.isoformat(),
    )


async def _ensure_vault_exists(db: AsyncSession, vault_id: UUID) -> Vault:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    return vault


async def _ensure_collection_in_vault(
    db: AsyncSession,
    collection_id: UUID,
    vault_id: UUID,
) -> QuestCollection:
    stmt = select(QuestCollection).where(
        QuestCollection.id == collection_id,
        QuestCollection.vault_id == vault_id,
        QuestCollection.is_deleted.is_(False),
    )
    collection = (await db.execute(stmt)).scalar_one_or_none()
    if collection is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest collection not found.")
    return collection


async def _next_quest_ordering_index(
    db: AsyncSession,
    vault_id: UUID,
    collection_id: UUID | None,
) -> str:
    await lock_order_scope(db, f"quests:{vault_id}:{collection_id}")
    stmt = select(Quest).where(Quest.vault_id == vault_id, Quest.is_deleted.is_(False))
    if collection_id is None:
        stmt = stmt.where(Quest.collection_id.is_(None))
    else:
        stmt = stmt.where(Quest.collection_id == collection_id)

    stmt = stmt.order_by(Quest.ordering_index.desc()).limit(1)
    last_quest = (await db.execute(stmt)).scalar_one_or_none()
    return next_quest_rank(last_quest.ordering_index if last_quest else None)


async def _ensure_quest_for_mutation(db: AsyncSession, quest_id: UUID) -> Quest:
    stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(False)).with_for_update()
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")
    return quest


async def _next_subtask_ordering_index(db: AsyncSession, quest_id: UUID) -> str:
    await lock_order_scope(db, f"subtasks:{quest_id}")
    stmt = (
        select(QuestSubtask)
        .where(QuestSubtask.quest_id == quest_id, QuestSubtask.is_deleted.is_(False))
        .order_by(QuestSubtask.ordering_index.desc())
        .limit(1)
    )
    last_subtask = (await db.execute(stmt)).scalar_one_or_none()
    return next_quest_rank(last_subtask.ordering_index if last_subtask else None)


async def _create_next_recurring_quest_notification(
    db: AsyncSession,
    quest: Quest,
    next_quest: Quest,
    now: datetime,
) -> None:
    from backend.quest_reminders import adopt_legacy_reminders, project_reminder
    await adopt_legacy_reminders(db, quest)
    reminders = (await db.execute(select(QuestReminder).where(
        QuestReminder.quest_id == quest.id, QuestReminder.is_deleted.is_(False),
    ))).scalars().all()
    current_due = _parse_datetime(quest.due_date or "", "due_date")
    next_due = _parse_datetime(next_quest.due_date or "", "due_date")
    for reminder in reminders:
        job = await db.get(NotificationEvent, reminder.id)
        if reminder.reminder_type != 'notification' or job is not None and job.status == 'cancelled':
            continue
        # Keep the configured offset, including multiple independent reminders.
        try:
            metadata = json.loads(job.payload) if job else {}
        except (ValueError, TypeError):
            metadata = {}
        seconds = metadata.get('reminder_offset_seconds') if isinstance(metadata, dict) else None
        offset = timedelta(seconds=seconds) if type(seconds) in (int, float) and math.isfinite(seconds) \
            else _parse_datetime(reminder.remind_at, 'remind_at') - current_due
        try:
            remind_at = _datetime_to_response(next_due + offset)
        except OverflowError as exc:
            raise HTTPException(400, 'Recurring reminder date is outside the supported range.') from exc
        following = QuestReminder(quest_id=next_quest.id, remind_at=remind_at,
            reminder_type=reminder.reminder_type, hlc_timestamp=generate_server_hlc(), updated_at=now)
        db.add(following)
        await project_reminder(db, next_quest, following)


async def _create_next_recurring_quest(db: AsyncSession, quest: Quest, now: datetime) -> Quest | None:
    if not quest.rrule or not quest.due_date:
        return None

    next_due_date, next_rrule = _next_due_date(quest.due_date, quest.rrule)
    if next_due_date is None or next_rrule is None:
        return None

    next_quest = Quest(
        vault_id=quest.vault_id,
        collection_id=quest.collection_id,
        title=quest.title,
        description=quest.description,
        status="todo",
        priority=quest.priority,
        start_date=None,
        due_date=next_due_date,
        category=quest.category,
        icon_emoji=quest.icon_emoji,
        my_day_date=None,
        estimate_minutes=quest.estimate_minutes,
        energy_level=quest.energy_level,
        completed_at=None,
        ordering_index=await _next_quest_ordering_index(db, quest.vault_id, quest.collection_id),
        is_pinned=quest.is_pinned,
        exclude_from_ai=quest.exclude_from_ai,
        is_starred=quest.is_starred,
        rrule=next_rrule,
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )
    db.add(next_quest)
    await db.flush()
    await _create_next_recurring_quest_notification(db, quest, next_quest, now)
    return next_quest


@router.get("/vaults/{vault_id}/quests", response_model=list[QuestResponse])
async def list_quests(
    vault_id: UUID,
    status_filter: str | None = Query(default=None, alias="status"),
    collection_id: str | None = Query(default=None),
    category: str | None = Query(default=None),
    my_day_date: str | None = Query(default=None),
    priority_filter: str | None = Query(default=None, alias="priority"),
    db: AsyncSession = Depends(get_db),
) -> list[QuestResponse]:
    await _ensure_vault_exists(db, vault_id)

    if status_filter is not None:
        _validate_status(status_filter)
    if priority_filter is not None:
        _validate_priority(priority_filter)
    if my_day_date is not None:
        _validate_local_date(my_day_date)

    collection_uuid: UUID | None = None
    filter_default_collection = False
    if collection_id is not None:
        normalized_collection_id = collection_id.strip().lower()
        if normalized_collection_id in DEFAULT_COLLECTION_QUERY_VALUES:
            filter_default_collection = True
        else:
            collection_uuid = _parse_uuid_field(collection_id, "collection_id")
            await _ensure_collection_in_vault(db, collection_uuid, vault_id)

    stmt = select(Quest).where(Quest.vault_id == vault_id, Quest.is_deleted.is_(False))
    if status_filter is not None:
        stmt = stmt.where(Quest.status == status_filter)
    if priority_filter is not None:
        stmt = stmt.where(Quest.priority == priority_filter)
    if category is not None:
        normalized_category = category.strip()
        if normalized_category:
            stmt = stmt.where(Quest.category == normalized_category)
    if my_day_date is not None:
        stmt = stmt.where(Quest.my_day_date == my_day_date)
    if filter_default_collection:
        stmt = stmt.where(Quest.collection_id.is_(None))
    elif collection_uuid is not None:
        stmt = stmt.where(Quest.collection_id == collection_uuid)

    stmt = stmt.order_by(Quest.ordering_index.asc(), Quest.created_at.asc())
    quests = (await db.execute(stmt)).scalars().all()
    return [_to_quest_response(quest) for quest in quests]


@router.post(
    "/vaults/{vault_id}/quests",
    response_model=QuestResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_quest(
    vault_id: UUID,
    payload: CreateQuestRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestResponse:
    quest = await stage_quest(vault_id, payload, db)
    await db.commit()
    await db.refresh(quest)
    return _to_quest_response(quest)


async def stage_quest(vault_id: UUID, payload: CreateQuestRequest, db: AsyncSession) -> Quest:
    """Validate and stage a quest in the caller's transaction."""
    await _ensure_vault_exists(db, vault_id)
    from backend.quest_collections_lifecycle import lock_collection_lifecycle
    await lock_collection_lifecycle(db, vault_id)
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="title cannot be blank.")
    _validate_status(payload.status)
    _validate_priority(payload.priority)
    if payload.my_day_date is not None:
        _validate_local_date(payload.my_day_date)
    if payload.estimate_minutes is not None:
        _validate_estimate_minutes(payload.estimate_minutes)
    if payload.energy_level is not None:
        _validate_energy_level(payload.energy_level)
    if payload.rrule is not None:
        _parse_rrule(payload.rrule)

    collection_uuid: UUID | None = None
    if payload.collection_id is not None:
        collection_uuid = _parse_uuid_field(payload.collection_id, "collection_id")
        await _ensure_collection_in_vault(db, collection_uuid, vault_id)

    now = utc_now()
    quest = Quest(
        vault_id=vault_id,
        collection_id=collection_uuid,
        title=title,
        description=payload.description,
        status=payload.status,
        priority=payload.priority,
        start_date=payload.start_date,
        due_date=payload.due_date,
        category=payload.category,
        icon_emoji=payload.icon_emoji,
        my_day_date=payload.my_day_date,
        estimate_minutes=payload.estimate_minutes,
        energy_level=payload.energy_level,
        completed_at=_utc_now_iso() if payload.status == "done" else None,
        ordering_index=await _next_quest_ordering_index(db, vault_id, collection_uuid),
        is_starred=payload.is_starred,
        rrule=payload.rrule,
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )

    db.add(quest)
    if quest.status == 'done':
        vault = await _ensure_vault_exists(db, vault_id)
        if vault.vault_type == 'cloud':
            from backend.quest_completion_effects import finish_default_transition
            await finish_default_transition(db, quest, 'todo', vault.user_id)
    return quest


async def _quest_ai_context(db: AsyncSession, payload: QuestAiProposalRequest, vault_id: UUID, today: str) -> dict:
    # Reused after the slow provider call so revoked privacy and stale revisions fail closed.
    vault = (await db.execute(select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
                              .execution_options(populate_existing=True))).scalar_one_or_none()
    if vault is None or vault.vault_type != "cloud":
        raise HTTPException(403, "AI requires an accessible cloud vault.")
    stmt = select(Quest).where(Quest.vault_id == vault_id, Quest.is_deleted.is_(False), Quest.exclude_from_ai.is_(False))
    if payload.quest_id:
        stmt = stmt.where(Quest.id == _parse_uuid_field(payload.quest_id, "quest_id"))
    elif payload.intent == "plan_my_day":
        stmt = stmt.where(Quest.status != "done", (Quest.my_day_date.is_(None) | (Quest.my_day_date != today)))
    else:
        stmt = stmt.where(Quest.id == UUID(int=0))
    rows = (await db.execute(stmt.order_by(Quest.due_date.asc().nullslast(), Quest.id).limit(50)
                             .execution_options(populate_existing=True))).scalars().all()
    if payload.quest_id and not rows:
        raise HTTPException(403, "This quest is unavailable or excluded from AI.")
    fields = ("title", "description", "status", "priority", "due_date", "category", "estimate_minutes", "energy_level", "my_day_date")
    quests = [{"id": str(row.id), "revision": row.hlc_timestamp,
               **{field: getattr(row, field) for field in fields}} for row in rows]
    for row in quests:
        row["title"] = row["title"][:300]
        row["description"] = (row["description"] or "")[:1000 if payload.intent == "plan_my_day" else 8000]
    steps, reminders = [], []
    if payload.quest_id:
        quest_id = rows[0].id
        step_rows = (await db.execute(select(QuestSubtask).where(QuestSubtask.quest_id == quest_id, QuestSubtask.is_deleted.is_(False))
                                     .order_by(QuestSubtask.id).execution_options(populate_existing=True))).scalars().all()
        reminder_rows = (await db.execute(select(QuestReminder).where(QuestReminder.quest_id == quest_id, QuestReminder.is_deleted.is_(False))
                                         .order_by(QuestReminder.id).execution_options(populate_existing=True))).scalars().all()
        if len(step_rows) > 100 or len(reminder_rows) > 100:
            raise HTTPException(422, "This task has too many steps or reminders for AI planning. Use its detail controls.")
        steps = [{"id": str(row.id), "title": row.title[:300], "revision": row.hlc_timestamp} for row in step_rows]
        reminders = [{"id": str(row.id), "remind_at": row.remind_at, "revision": row.hlc_timestamp} for row in reminder_rows]
    return {"vault_id": str(vault_id), "today": today, "timezone": payload.timezone,
            "quests": quests, "steps": steps, "reminders": reminders, "text": (payload.text or "")[:8000]}


@router.post("/quests/ai/proposals", response_model=QuestAiProposalResponse)
@limiter.limit("15/minute")
async def propose_quest_ai_actions(
    payload: QuestAiProposalRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> QuestAiProposalResponse:
    intent = payload.intent.strip().lower()
    if intent not in CONTRACTS:
        raise HTTPException(400, "Unsupported quest AI proposal intent.")
    payload.intent = intent
    try:
        client_timezone = ZoneInfo(payload.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(400, "timezone must be a valid IANA timezone.") from None
    today = datetime.now(client_timezone).date().isoformat()
    if intent in {"break_into_subtasks", "suggest_schedule"} and not payload.quest_id:
        raise HTTPException(400, "quest_id is required for this action.")
    if intent == "quick_create" and not (payload.text or "").strip():
        raise HTTPException(400, "text is required for quick_create.")
    actions: list[QuestAiProposalAction] = []

    quest: Quest | None = None
    vault: Vault | None = None
    if payload.quest_id is not None:
        quest_uuid = _parse_uuid_field(payload.quest_id, "quest_id")
        quest = (await db.execute(select(Quest).where(Quest.id == quest_uuid, Quest.is_deleted.is_(False)))).scalar_one_or_none()
        if quest is None:
            raise HTTPException(404, "Quest not found.")
        vault = await _ensure_vault_exists(db, quest.vault_id)
        if payload.vault_id and _parse_uuid_field(payload.vault_id, "vault_id") != quest.vault_id:
            raise HTTPException(400, "Quest does not belong to the supplied vault.")
        if quest.exclude_from_ai:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Quest is excluded from AI.")
    elif payload.vault_id is not None:
        vault_uuid = _parse_uuid_field(payload.vault_id, "vault_id")
        vault = await _ensure_vault_exists(db, vault_uuid)
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="quest_id or vault_id is required.")

    if vault.vault_type == "local":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="AI proposals are unavailable for local vaults.")

    if payload.mode == "ai" and not settings.llm_mock_enabled:
        context = await _quest_ai_context(db, payload, vault.id, today)
        if intent == "plan_my_day" and not context["quests"]:
            return QuestAiProposalResponse(summary="No eligible open quests need adding to My Day.", actions=[], source="none")
        provider_context = {**context, "now": datetime.now(client_timezone).isoformat(),
                            "scope": "At most 50 eligible tasks; calendar availability is not included."}
        result = await call_quest_provider(intent, provider_context)
        if context != await _quest_ai_context(db, payload, vault.id, today):
            raise HTTPException(409, "Quest context changed while generating suggestions. Request fresh suggestions; no changes were made.")
        return review_quest_suggestions(result, context)

    if intent == "plan_my_day":
        if quest is not None:
            if quest.status != "done" and quest.my_day_date != today:
                actions.append(
                    _quest_proposal_action(
                        "add_my_day",
                        "Add to My Day",
                        "This quest is still active and can be placed into today's focus list.",
                        0.86,
                        {"quest_id": str(quest.id), "my_day_date": today},
                    )
                )
        else:
            stmt = select(Quest).where(
                Quest.vault_id == vault.id,
                Quest.is_deleted.is_(False),
                Quest.status != "done",
                Quest.exclude_from_ai.is_(False),
            )
            candidates = sorted((await db.execute(stmt)).scalars().all(), key=_quest_proposal_rank)
            for candidate in candidates[:5]:
                if candidate.my_day_date == today:
                    continue
                actions.append(
                    _quest_proposal_action(
                        "add_my_day",
                        f"Focus: {candidate.title}",
                        "Selected from open quests using due date, priority, and importance.",
                        0.78,
                        {"quest_id": str(candidate.id), "my_day_date": today},
                    )
                )

    elif intent == "break_into_subtasks" and quest is not None:
        base_title = quest.title.strip()
        actions.extend(
            [
                _quest_proposal_action(
                    "create_subtask",
                    "Clarify the outcome",
                    "A clear finish line makes the quest easier to complete.",
                    0.82,
                    {"quest_id": str(quest.id), "title": f"Define the done state for {base_title}"},
                ),
                _quest_proposal_action(
                    "create_subtask",
                    "Do the main work",
                    "This captures the central execution step without over-planning.",
                    0.76,
                    {"quest_id": str(quest.id), "title": f"Complete the core work for {base_title}"},
                ),
                _quest_proposal_action(
                    "create_subtask",
                    "Review and close",
                    "A final review step reduces unfinished follow-up work.",
                    0.74,
                    {"quest_id": str(quest.id), "title": f"Review and close {base_title}"},
                ),
            ]
        )

    elif intent == "suggest_schedule" and quest is not None:
        fields: dict[str, object | None] = {}
        suggested_due_date = quest.due_date
        if quest.due_date is None:
            suggested_due_date = _tomorrow_due_iso()
            fields["due_date"] = suggested_due_date
        if quest.priority == "none":
            priority_signal = _suggest_priority_for_quest(quest)
            fields["priority"] = priority_signal[0] if priority_signal else "medium"
        if quest.energy_level is None:
            fields["energy_level"] = "medium"
        if quest.estimate_minutes is None:
            fields["estimate_minutes"] = 30
        if fields:
            actions.append(
                _quest_proposal_action(
                    "update_quest",
                    "Set a practical schedule",
                    "Adds a near-term due date plus moderate effort metadata for planning.",
                    0.72,
                    {"quest_id": str(quest.id), "fields": fields},
                )
            )
        if quest.category is None:
            category_signal = _suggest_category_for_quest(quest)
            if category_signal is not None:
                category, rationale, confidence = category_signal
                actions.append(
                    _quest_proposal_action(
                        "suggest_category",
                        f"Classify as {category}",
                        rationale,
                        confidence,
                        {"quest_id": str(quest.id), "fields": {"category": category}},
                    )
                )
        existing_reminder = await _get_quest_notification_event(db, quest.id)
        reminder_at = _reminder_before_due(suggested_due_date) if suggested_due_date else None
        if existing_reminder is None and reminder_at is not None:
            actions.append(
                _quest_proposal_action(
                    "create_reminder",
                    "Remind before due time",
                    "Adds a one-hour warning before the planned due time.",
                    0.76,
                    {"quest_id": str(quest.id), "remind_at": reminder_at, "reminder_type": "notification"},
                )
            )

    elif intent == "quick_create":
        title = (payload.text or "").strip()
        if not title:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="text is required for quick_create.")
        actions.append(
            _quest_proposal_action(
                "create_quest",
                f"Create quest: {title}",
                "Converted the supplied text into a reviewable quest draft.",
                0.7,
                {
                    "vault_id": str(vault.id),
                    "title": title,
                    "description": None,
                    "status": "todo",
                    "priority": "none",
                    "collection_id": None,
                },
            )
        )
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported quest AI proposal intent.")

    summary = "No safe proposals found." if not actions else f"{len(actions)} reviewable proposal(s) generated."
    return QuestAiProposalResponse(summary=summary, actions=actions,
                                   source="mock" if payload.mode == "ai" else "rules")


@router.get("/quests/{quest_id}", response_model=QuestWithDetailsResponse)
async def get_quest(quest_id: UUID, db: AsyncSession = Depends(get_db)) -> QuestWithDetailsResponse:
    quest_stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(False)).with_for_update()
    quest = (await db.execute(quest_stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")

    from backend.quest_reminders import adopt_legacy_reminders
    await adopt_legacy_reminders(db, quest)

    subtask_stmt = (
        select(QuestSubtask)
        .where(QuestSubtask.quest_id == quest_id, QuestSubtask.is_deleted.is_(False))
        .order_by(QuestSubtask.ordering_index.asc(), QuestSubtask.created_at.asc())
    )
    reminder_stmt = (
        select(QuestReminder)
        .where(
            QuestReminder.quest_id == quest_id,
            QuestReminder.is_deleted.is_(False),
        )
        .order_by(QuestReminder.remind_at.asc(), QuestReminder.created_at.asc())
    )

    subtasks = (await db.execute(subtask_stmt)).scalars().all()
    reminders = (await db.execute(reminder_stmt)).scalars().all()
    await db.commit()

    return QuestWithDetailsResponse(
        quest=_to_quest_response(quest),
        subtasks=[_to_quest_subtask_response(subtask) for subtask in subtasks],
        reminders=[_to_quest_reminder_response(reminder) for reminder in reminders],
    )


@router.patch("/quests/{quest_id}", response_model=QuestResponse)
async def update_quest(
    quest_id: UUID,
    payload: UpdateQuestRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestResponse:
    from backend.quest_collections_lifecycle import lock_entity_collection_lifecycle
    await lock_entity_collection_lifecycle(db, Quest, quest_id)
    stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(False)).with_for_update()
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    from backend.quest_reminders import adopt_legacy_reminders
    await adopt_legacy_reminders(db, quest)
    previous_status = quest.status

    if payload.status is not None:
        from backend.quest_completion_effects import guard_unreviewed_reopen
        await guard_unreviewed_reopen(db, quest, payload.status)

    if "title" in payload.model_fields_set:
        if payload.title is None or not payload.title.strip():
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="title cannot be blank.")
        quest.title = payload.title.strip()

    if "description" in payload.model_fields_set:
        quest.description = payload.description

    status_changed_to_done = False
    if "status" in payload.model_fields_set:
        if payload.status is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="status cannot be null.")
        _validate_status(payload.status)
        if payload.status != quest.status:
            if payload.status == "done":
                quest.completed_at = _utc_now_iso()
                status_changed_to_done = True
            else:
                quest.completed_at = None
        quest.status = payload.status

    if "priority" in payload.model_fields_set:
        if payload.priority is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="priority cannot be null.")
        _validate_priority(payload.priority)
        quest.priority = payload.priority

    if "start_date" in payload.model_fields_set:
        quest.start_date = payload.start_date

    if "due_date" in payload.model_fields_set:
        quest.due_date = payload.due_date

    if "category" in payload.model_fields_set:
        quest.category = payload.category

    if "icon_emoji" in payload.model_fields_set:
        quest.icon_emoji = payload.icon_emoji

    if "my_day_date" in payload.model_fields_set:
        if payload.my_day_date is not None:
            _validate_local_date(payload.my_day_date)
        quest.my_day_date = payload.my_day_date

    if "estimate_minutes" in payload.model_fields_set:
        if payload.estimate_minutes is not None:
            _validate_estimate_minutes(payload.estimate_minutes)
        quest.estimate_minutes = payload.estimate_minutes

    if "energy_level" in payload.model_fields_set:
        if payload.energy_level is not None:
            _validate_energy_level(payload.energy_level)
        quest.energy_level = payload.energy_level

    if "collection_id" in payload.model_fields_set:
        if payload.collection_id is None:
            quest.collection_id = None
        else:
            collection_uuid = _parse_uuid_field(payload.collection_id, "collection_id")
            await _ensure_collection_in_vault(db, collection_uuid, quest.vault_id)
            quest.collection_id = collection_uuid

    if "ordering_index" in payload.model_fields_set:
        if payload.ordering_index is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="ordering_index cannot be null.",
            )
        validate_rank_write(quest, {"ordering_index": payload.ordering_index})
        quest.ordering_index = payload.ordering_index

    if "is_pinned" in payload.model_fields_set:
        if payload.is_pinned is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="is_pinned cannot be null.")
        quest.is_pinned = payload.is_pinned

    if "is_starred" in payload.model_fields_set:
        if payload.is_starred is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="is_starred cannot be null.")
        quest.is_starred = payload.is_starred

    if "rrule" in payload.model_fields_set:
        if payload.rrule is not None:
            _parse_rrule(payload.rrule)
        quest.rrule = payload.rrule

    if "exclude_from_ai" in payload.model_fields_set:
        if payload.exclude_from_ai is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="exclude_from_ai cannot be null.",
            )
        quest.exclude_from_ai = payload.exclude_from_ai

    quest.hlc_timestamp = generate_server_hlc()
    now = utc_now()
    quest.updated_at = now
    if status_changed_to_done:
        from backend.quest_completion_effects import finish_default_transition
        vault = await _ensure_vault_exists(db, quest.vault_id)
        await finish_default_transition(db, quest, previous_status, vault.user_id)
    await _refresh_quest_notification_payload(db, quest, now)

    await db.commit()
    await db.refresh(quest)
    return _to_quest_response(quest)


async def sync_quest_trash_relations(db: AsyncSession, quest: Quest) -> None:
    """Apply the task's lifecycle inside the caller's revision/receipt transaction."""
    now = utc_now()
    from backend.sync_utils import stamp_sync_record
    stmt = select(QuestSubtask).where(
        QuestSubtask.quest_id == quest.id,
        QuestSubtask.is_deleted.is_(not quest.is_deleted),
    )
    if not quest.is_deleted:
        stmt = stmt.where(QuestSubtask.deleted_with_quest.is_(True))
    subtasks = (await db.execute(stmt)).scalars().all()
    for subtask in subtasks:
        subtask.is_deleted = quest.is_deleted
        subtask.deleted_with_quest = True if quest.is_deleted else None
        stamp_sync_record(subtask, now)
    if quest.is_deleted:
        await _cancel_quest_notification_event(db, quest.id, now)


@router.delete("/quests/{quest_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_quest(quest_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(False)).with_for_update()
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")

    now = utc_now()
    quest.is_deleted = True
    from backend.sync_utils import stamp_sync_record
    stamp_sync_record(quest, now)

    await sync_quest_trash_relations(db, quest)

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/quests/{quest_id}/restore", response_model=QuestResponse)
async def restore_quest(quest_id: UUID, db: AsyncSession = Depends(get_db)) -> QuestResponse:
    from backend.quest_collections_lifecycle import lock_entity_collection_lifecycle
    await lock_entity_collection_lifecycle(db, Quest, quest_id)
    stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(True)).with_for_update()
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deleted quest not found.")

    if quest.collection_id is not None:
        collection = (await db.execute(select(QuestCollection.id).where(
            QuestCollection.id == quest.collection_id, QuestCollection.vault_id == quest.vault_id,
            QuestCollection.is_deleted.is_(False),
        ))).scalar_one_or_none()
        if collection is None:
            quest.collection_id = None  # Repair legacy tombstones, not the deleted collection.

    now = utc_now()
    quest.is_deleted = False
    from backend.sync_utils import stamp_sync_record
    stamp_sync_record(quest, now)
    await sync_quest_trash_relations(db, quest)

    await db.commit()
    await db.refresh(quest)
    return _to_quest_response(quest)


@router.post(
    "/quests/{quest_id}/subtasks",
    response_model=QuestSubtaskResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_quest_subtask(
    quest_id: UUID,
    payload: CreateQuestSubtaskRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestSubtaskResponse:
    from backend.quest_subtasks import lock_subtask_parent, validate_synced_subtask
    quest = await lock_subtask_parent(db, quest_id)
    await validate_synced_subtask(db, None, {'quest_id': str(quest_id), 'title': payload.title})

    now = utc_now()
    subtask = QuestSubtask(
        quest_id=quest.id,
        title=payload.title,
        ordering_index=await _next_subtask_ordering_index(db, quest.id),
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )

    db.add(subtask)
    await db.commit()
    await db.refresh(subtask)
    return _to_quest_subtask_response(subtask)


@router.patch("/quest-subtasks/{subtask_id}", response_model=QuestSubtaskResponse)
async def update_quest_subtask(
    subtask_id: UUID,
    payload: UpdateQuestSubtaskRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestSubtaskResponse:
    stmt = select(QuestSubtask).where(
        QuestSubtask.id == subtask_id,
        QuestSubtask.is_deleted.is_(False),
    )
    subtask = (await db.execute(stmt)).scalar_one_or_none()
    if subtask is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest subtask not found.")

    from backend.quest_subtasks import lock_subtask_parent, validate_synced_subtask
    await lock_subtask_parent(db, subtask.quest_id)
    subtask = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if subtask is None:
        raise HTTPException(404, 'Quest subtask not found.')
    await validate_synced_subtask(db, subtask, payload.model_dump(exclude_unset=True))

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if "title" in payload.model_fields_set:
        if payload.title is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="title cannot be null.")
        subtask.title = payload.title

    if "is_completed" in payload.model_fields_set:
        if payload.is_completed is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="is_completed cannot be null.")
        subtask.is_completed = payload.is_completed

    if "ordering_index" in payload.model_fields_set:
        if payload.ordering_index is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="ordering_index cannot be null.",
            )
        validate_rank_write(subtask, {"ordering_index": payload.ordering_index})
        subtask.ordering_index = payload.ordering_index

    from backend.sync_utils import stamp_sync_record
    stamp_sync_record(subtask, utc_now())

    await db.commit()
    await db.refresh(subtask)
    return _to_quest_subtask_response(subtask)


@router.delete("/quest-subtasks/{subtask_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_quest_subtask(subtask_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    stmt = select(QuestSubtask).where(
        QuestSubtask.id == subtask_id,
        QuestSubtask.is_deleted.is_(False),
    )
    subtask = (await db.execute(stmt)).scalar_one_or_none()
    if subtask is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest subtask not found.")

    from backend.quest_subtasks import lock_subtask_parent
    await lock_subtask_parent(db, subtask.quest_id)
    subtask = (await db.execute(stmt.with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if subtask is None:
        raise HTTPException(404, 'Quest subtask not found.')

    subtask.is_deleted = True
    subtask.deleted_with_quest = False
    from backend.sync_utils import stamp_sync_record
    stamp_sync_record(subtask, utc_now())

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/quests/{quest_id}/reminders",
    response_model=QuestReminderResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_quest_reminder(
    quest_id: UUID,
    payload: CreateQuestReminderRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestReminderResponse:
    quest = await _ensure_quest_for_mutation(db, quest_id)
    _validate_reminder_type(payload.reminder_type)
    from backend.quest_reminders import project_reminder, reminder_instant, adopt_legacy_reminders, validate_synced_reminder
    if quest.status == 'done':
        raise HTTPException(400, 'Completed Quests cannot schedule reminders.')
    reminder_instant(payload.remind_at)
    await adopt_legacy_reminders(db, quest)
    now = utc_now()
    reminder = QuestReminder(quest_id=quest.id, remind_at=payload.remind_at, reminder_type=payload.reminder_type,
        hlc_timestamp=generate_server_hlc(), updated_at=now)
    await validate_synced_reminder(db, None, reminder.model_dump())
    db.add(reminder)
    await project_reminder(db, quest, reminder)
    await db.commit()
    await db.refresh(reminder)
    return _to_quest_reminder_response(reminder)


@router.patch("/quest-reminders/{reminder_id}", response_model=QuestReminderResponse)
async def update_quest_reminder(
    reminder_id: UUID,
    payload: UpdateQuestReminderRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestReminderResponse:
    from backend.quest_reminders import find_reminder, project_reminder, reminder_instant, validate_reminder_type, validate_synced_reminder
    from backend.sync_utils import stamp_sync_record
    quest, reminder = await find_reminder(db, reminder_id)
    if quest.status == 'done':
        raise HTTPException(400, 'Completed Quests cannot schedule reminders.')

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    remind_at = reminder.remind_at
    reminder_type = reminder.reminder_type

    if "remind_at" in payload.model_fields_set:
        if payload.remind_at is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="remind_at cannot be null.")
        remind_at = payload.remind_at

    if "reminder_type" in payload.model_fields_set:
        if payload.reminder_type is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="reminder_type cannot be null.",
            )
        reminder_type = payload.reminder_type

    validate_reminder_type(reminder_type, allow_legacy=reminder_type == reminder.reminder_type and remind_at == reminder.remind_at)
    reminder_instant(remind_at)
    await validate_synced_reminder(db, reminder, {'remind_at': remind_at, 'reminder_type': reminder_type})
    now = utc_now()
    reminder.remind_at = remind_at
    reminder.reminder_type = reminder_type
    stamp_sync_record(reminder, now)
    await project_reminder(db, quest, reminder)

    await db.commit()
    await db.refresh(reminder)
    return _to_quest_reminder_response(reminder)


@router.delete("/quest-reminders/{reminder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_quest_reminder(reminder_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    from backend.quest_reminders import find_reminder, project_reminder
    from backend.sync_utils import stamp_sync_record
    quest, reminder = await find_reminder(db, reminder_id)
    reminder.is_deleted = True
    stamp_sync_record(reminder, utc_now())
    await project_reminder(db, quest, reminder)

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
