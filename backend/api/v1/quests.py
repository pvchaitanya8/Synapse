import json
from calendar import monthrange
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from py_lexorank import LexoRankKey
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import NotificationEvent, Quest, QuestCollection, QuestSubtask, Vault, utc_now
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

VALID_STATUSES = {"backlog", "todo", "in_progress", "done"}
VALID_PRIORITIES = {"none", "low", "medium", "high", "urgent"}
VALID_ENERGY_LEVELS = {"low", "medium", "high"}
VALID_REMINDER_TYPES = {"notification", "email"}
DEFAULT_COLLECTION_QUERY_VALUES = {"tasks", "__tasks", "default", "none", "null"}
QUEST_SOURCE_MODULE = "quests"
QUEST_ENTITY_TYPE = "quest"
WEEKDAY_INDEX = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}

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
    parts: dict[str, str] = {}
    for raw_part in rrule.split(";"):
        if not raw_part:
            continue
        if "=" not in raw_part:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid RRULE segment.")
        key, value = raw_part.split("=", 1)
        parts[key.upper()] = value.upper()

    freq = parts.get("FREQ")
    if freq not in {"DAILY", "WEEKLY", "MONTHLY"}:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE FREQ must be DAILY, WEEKLY, or MONTHLY.")

    if "INTERVAL" in parts:
        try:
            interval = int(parts["INTERVAL"])
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE INTERVAL must be a positive integer.") from exc
        if interval < 1:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE INTERVAL must be a positive integer.")

    if "COUNT" in parts:
        try:
            count = int(parts["COUNT"])
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE COUNT must be a positive integer.") from exc
        if count < 1:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE COUNT must be a positive integer.")

    if "BYDAY" in parts:
        days = parts["BYDAY"].split(",")
        if not days or any(day not in WEEKDAY_INDEX for day in days):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE BYDAY contains an unsupported weekday.")

    if "UNTIL" in parts:
        try:
            datetime.strptime(parts["UNTIL"], "%Y%m%dT%H%M%SZ")
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="RRULE UNTIL must use YYYYMMDDTHHMMSSZ.") from exc

    return parts


def _serialize_rrule(parts: dict[str, str]) -> str | None:
    if "COUNT" in parts:
        count = int(parts["COUNT"])
        if count <= 1:
            return None
        parts = {**parts, "COUNT": str(count - 1)}

    order = ["FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL"]
    return ";".join(f"{key}={parts[key]}" for key in order if key in parts)


def _add_months(value: datetime, months: int) -> datetime:
    month_index = value.month - 1 + months
    year = value.year + month_index // 12
    month = month_index % 12 + 1
    day = min(value.day, monthrange(year, month)[1])
    return value.replace(year=year, month=month, day=day)


def _next_due_date(due_date: str, rrule: str) -> tuple[str | None, str | None]:
    parts = _parse_rrule(rrule)
    current = _parse_datetime(due_date, "due_date")
    interval = int(parts.get("INTERVAL", "1"))
    freq = parts["FREQ"]

    if freq == "DAILY":
        next_due = current + timedelta(days=interval)
    elif freq == "MONTHLY":
        next_due = _add_months(current, interval)
    else:
        byday = [WEEKDAY_INDEX[day] for day in parts.get("BYDAY", "").split(",") if day]
        if not byday:
            next_due = current + timedelta(weeks=interval)
        else:
            candidates: list[datetime] = []
            for week_offset in range(0, max(interval, 1) + 2):
                base = current + timedelta(weeks=week_offset)
                week_start = base - timedelta(days=base.weekday())
                candidates.extend(week_start + timedelta(days=day) for day in byday)
            future = sorted(candidate for candidate in candidates if candidate > current)
            next_due = future[0] if future else current + timedelta(weeks=interval)

    if "UNTIL" in parts:
        until = datetime.strptime(parts["UNTIL"], "%Y%m%dT%H%M%SZ")
        if next_due > until:
            return None, None

    return _datetime_to_response(next_due), _serialize_rrule(parts)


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
    if value not in VALID_REMINDER_TYPES:
        options = ", ".join(sorted(VALID_REMINDER_TYPES))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {field_name}. Must be one of: {options}.",
        )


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
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def _cancel_quest_notification_event(db: AsyncSession, quest_id: UUID, now: datetime) -> None:
    event = await _get_quest_notification_event(db, quest_id)
    if event is None:
        return

    event.status = "cancelled"
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = now


async def _refresh_quest_notification_payload(db: AsyncSession, quest: Quest, now: datetime) -> None:
    event = await _get_quest_notification_event(db, quest.id)
    if event is None or event.status == "cancelled":
        return

    event.vault_id = quest.vault_id
    event.payload = _quest_notification_payload(quest)
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = now


async def _sync_quest_notification_event(
    db: AsyncSession,
    quest: Quest,
    remind_at: str | None,
    reminder_type: str,
    now: datetime,
) -> NotificationEvent | None:
    if remind_at is None or quest.is_deleted:
        await _cancel_quest_notification_event(db, quest.id, now)
        return None

    fire_at = _parse_datetime(remind_at, "remind_at")
    event = await _get_quest_notification_event(db, quest.id)
    if event is None:
        event = NotificationEvent(
            vault_id=quest.vault_id,
            source_module=QUEST_SOURCE_MODULE,
            source_entity_id=quest.id,
            fire_at=fire_at,
            priority="normal" if reminder_type == "notification" else "low",
            status="scheduled",
            payload=_quest_notification_payload(quest),
            hlc_timestamp=generate_server_hlc(),
            updated_at=now,
        )
        db.add(event)
        await db.flush()
        return event

    event.vault_id = quest.vault_id
    event.fire_at = fire_at
    event.priority = "normal" if reminder_type == "notification" else "low"
    event.status = "scheduled"
    event.payload = _quest_notification_payload(quest)
    event.is_read = False
    event.is_dismissed = False
    event.hlc_timestamp = generate_server_hlc()
    event.updated_at = now
    return event


def _to_quest_reminder_response(reminder: NotificationEvent) -> QuestReminderResponse:
    return QuestReminderResponse(
        id=str(reminder.id),
        quest_id=str(reminder.source_entity_id),
        remind_at=_datetime_to_response(reminder.fire_at),
        reminder_type="notification",
        is_triggered=reminder.status == "fired",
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
    stmt = select(Quest).where(Quest.vault_id == vault_id, Quest.is_deleted.is_(False))
    if collection_id is None:
        stmt = stmt.where(Quest.collection_id.is_(None))
    else:
        stmt = stmt.where(Quest.collection_id == collection_id)

    stmt = stmt.order_by(Quest.ordering_index.desc()).limit(1)
    last_quest = (await db.execute(stmt)).scalar_one_or_none()
    if last_quest is None:
        return LexoRankKey.init_for_empty_list()
    return LexoRankKey.insert_after(last_quest.ordering_index)


async def _ensure_quest_for_mutation(db: AsyncSession, quest_id: UUID) -> Quest:
    stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(False))
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")
    return quest


async def _next_subtask_ordering_index(db: AsyncSession, quest_id: UUID) -> str:
    stmt = (
        select(QuestSubtask)
        .where(QuestSubtask.quest_id == quest_id, QuestSubtask.is_deleted.is_(False))
        .order_by(QuestSubtask.ordering_index.desc())
        .limit(1)
    )
    last_subtask = (await db.execute(stmt)).scalar_one_or_none()
    if last_subtask is None:
        return LexoRankKey.init_for_empty_list()
    return LexoRankKey.insert_after(last_subtask.ordering_index)


async def _create_next_recurring_quest_notification(
    db: AsyncSession,
    quest: Quest,
    next_quest: Quest,
    now: datetime,
) -> None:
    current_event = await _get_quest_notification_event(db, quest.id)
    if current_event is None or current_event.status == "cancelled":
        return

    current_due = _parse_datetime(quest.due_date or "", "due_date")
    next_due = _parse_datetime(next_quest.due_date or "", "due_date")
    reminder_offset = current_event.fire_at - current_due

    if current_event.status == "scheduled":
        current_event.status = "cancelled"
        current_event.hlc_timestamp = generate_server_hlc()
        current_event.updated_at = now

    db.add(
        NotificationEvent(
            vault_id=next_quest.vault_id,
            source_module=QUEST_SOURCE_MODULE,
            source_entity_id=next_quest.id,
            fire_at=next_due + reminder_offset,
            priority=current_event.priority,
            status="scheduled",
            payload=_quest_notification_payload(next_quest),
            is_read=False,
            is_dismissed=False,
            hlc_timestamp=generate_server_hlc(),
            updated_at=now,
        )
    )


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
    await _ensure_vault_exists(db, vault_id)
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
    await db.commit()
    await db.refresh(quest)
    return _to_quest_response(quest)


@router.post("/quests/ai/proposals", response_model=QuestAiProposalResponse)
async def propose_quest_ai_actions(
    payload: QuestAiProposalRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestAiProposalResponse:
    intent = payload.intent.strip().lower()
    today = _today_local_date()
    actions: list[QuestAiProposalAction] = []

    quest: Quest | None = None
    vault: Vault | None = None
    if payload.quest_id is not None:
        quest_uuid = _parse_uuid_field(payload.quest_id, "quest_id")
        quest = await _ensure_quest_for_mutation(db, quest_uuid)
        vault = await _ensure_vault_exists(db, quest.vault_id)
        if quest.exclude_from_ai:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Quest is excluded from AI.")
    elif payload.vault_id is not None:
        vault_uuid = _parse_uuid_field(payload.vault_id, "vault_id")
        vault = await _ensure_vault_exists(db, vault_uuid)
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="quest_id or vault_id is required.")

    if vault.vault_type == "local":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="AI proposals are unavailable for local vaults.")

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
    return QuestAiProposalResponse(summary=summary, actions=actions)


@router.get("/quests/{quest_id}", response_model=QuestWithDetailsResponse)
async def get_quest(quest_id: UUID, db: AsyncSession = Depends(get_db)) -> QuestWithDetailsResponse:
    quest_stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(False))
    quest = (await db.execute(quest_stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")

    subtask_stmt = (
        select(QuestSubtask)
        .where(QuestSubtask.quest_id == quest_id, QuestSubtask.is_deleted.is_(False))
        .order_by(QuestSubtask.ordering_index.asc(), QuestSubtask.created_at.asc())
    )
    reminder_stmt = (
        select(NotificationEvent)
        .where(
            NotificationEvent.source_module == QUEST_SOURCE_MODULE,
            NotificationEvent.source_entity_id == quest_id,
            NotificationEvent.is_deleted.is_(False),
            NotificationEvent.status != "cancelled",
        )
        .order_by(NotificationEvent.fire_at.asc(), NotificationEvent.created_at.asc())
    )

    subtasks = (await db.execute(subtask_stmt)).scalars().all()
    reminders = (await db.execute(reminder_stmt)).scalars().all()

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
    stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(False))
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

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
    await _refresh_quest_notification_payload(db, quest, now)

    if status_changed_to_done:
        await _create_next_recurring_quest(db, quest, now)

    await db.commit()
    await db.refresh(quest)
    return _to_quest_response(quest)


@router.delete("/quests/{quest_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_quest(quest_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(False))
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest not found.")

    now = utc_now()
    child_hlc = generate_server_hlc()
    subtask_stmt = select(QuestSubtask).where(QuestSubtask.quest_id == quest_id, QuestSubtask.is_deleted.is_(False))
    subtasks = (await db.execute(subtask_stmt)).scalars().all()
    for subtask in subtasks:
        subtask.is_deleted = True
        subtask.hlc_timestamp = child_hlc
        subtask.updated_at = now

    quest.is_deleted = True
    quest.hlc_timestamp = generate_server_hlc()
    quest.updated_at = now

    await _cancel_quest_notification_event(db, quest.id, now)

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/quests/{quest_id}/restore", response_model=QuestResponse)
async def restore_quest(quest_id: UUID, db: AsyncSession = Depends(get_db)) -> QuestResponse:
    stmt = select(Quest).where(Quest.id == quest_id, Quest.is_deleted.is_(True))
    quest = (await db.execute(stmt)).scalar_one_or_none()
    if quest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deleted quest not found.")

    now = utc_now()
    child_hlc = generate_server_hlc()
    subtask_stmt = select(QuestSubtask).where(QuestSubtask.quest_id == quest_id, QuestSubtask.is_deleted.is_(True))
    subtasks = (await db.execute(subtask_stmt)).scalars().all()
    for subtask in subtasks:
        subtask.is_deleted = False
        subtask.hlc_timestamp = child_hlc
        subtask.updated_at = now

    quest.is_deleted = False
    quest.hlc_timestamp = generate_server_hlc()
    quest.updated_at = now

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
    quest = await _ensure_quest_for_mutation(db, quest_id)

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

    await _ensure_quest_for_mutation(db, subtask.quest_id)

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
        subtask.ordering_index = payload.ordering_index

    subtask.hlc_timestamp = generate_server_hlc()
    subtask.updated_at = utc_now()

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

    await _ensure_quest_for_mutation(db, subtask.quest_id)

    subtask.is_deleted = True
    subtask.hlc_timestamp = generate_server_hlc()
    subtask.updated_at = utc_now()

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

    now = utc_now()
    reminder = await _sync_quest_notification_event(db, quest, payload.remind_at, payload.reminder_type, now)
    if reminder is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unable to create quest reminder.")
    await db.commit()
    await db.refresh(reminder)
    return _to_quest_reminder_response(reminder)


@router.patch("/quest-reminders/{reminder_id}", response_model=QuestReminderResponse)
async def update_quest_reminder(
    reminder_id: UUID,
    payload: UpdateQuestReminderRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestReminderResponse:
    stmt = select(NotificationEvent).where(
        NotificationEvent.id == reminder_id,
        NotificationEvent.source_module == QUEST_SOURCE_MODULE,
        NotificationEvent.is_deleted.is_(False),
    )
    reminder = (await db.execute(stmt)).scalar_one_or_none()
    if reminder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest reminder not found.")

    quest = await _ensure_quest_for_mutation(db, reminder.source_entity_id)

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    remind_at = _datetime_to_response(reminder.fire_at)
    reminder_type = "notification"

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
        _validate_reminder_type(payload.reminder_type)
        reminder_type = payload.reminder_type

    now = utc_now()
    synced = await _sync_quest_notification_event(db, quest, remind_at, reminder_type, now)
    if synced is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unable to update quest reminder.")

    await db.commit()
    await db.refresh(synced)
    return _to_quest_reminder_response(synced)


@router.delete("/quest-reminders/{reminder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_quest_reminder(reminder_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    stmt = select(NotificationEvent).where(
        NotificationEvent.id == reminder_id,
        NotificationEvent.source_module == QUEST_SOURCE_MODULE,
        NotificationEvent.is_deleted.is_(False),
    )
    reminder = (await db.execute(stmt)).scalar_one_or_none()
    if reminder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest reminder not found.")

    await _ensure_quest_for_mutation(db, reminder.source_entity_id)

    reminder.status = "cancelled"
    reminder.hlc_timestamp = generate_server_hlc()
    reminder.updated_at = utc_now()

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
