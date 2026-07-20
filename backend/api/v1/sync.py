import json
import time
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from slowapi.util import get_remote_address
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import (
    Block,
    Canvas,
    CanvasEdge,
    CanvasNode,
    CalendarEvent,
    CalendarEventReminder,
    CaptureItem,
    EntityTag,
    Folder,
    Habit,
    HabitCompletion,
    KnowledgeGraphEdge,
    Page,
    PageVersion,
    Quest,
    QuestAttachment,
    QuestCollection,
    QuestReminder,
    QuestSubtask,
    SynixConversation,
    Tag,
    TimeBlock,
    Vault,
)
from backend.db.session import get_db
from backend.rate_limiter import limiter
from backend.schemas.sync import (
    PullResponse,
    PushRequest,
    PushResponse,
    RejectedSyncItem,
)
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import hlc_compare, validate_hlc_drift

router = APIRouter(tags=["sync"], dependencies=[Depends(set_rls_context)])


class LegacySyncChange(BaseModel):
    entity_type: str
    entity_id: str
    operation: str
    hlc_timestamp: str
    payload: dict | None = None


class LegacyPushRequest(BaseModel):
    device_id: str
    changes: list[LegacySyncChange]


ENTITY_MODELS: dict[
    str,
    type[
        Vault
        | Folder
        | Page
        | Canvas
        | Block
        | CanvasNode
        | CanvasEdge
        | QuestCollection
        | Quest
        | QuestSubtask
        | QuestReminder
        | QuestAttachment
        | CalendarEvent
        | CalendarEventReminder
        | TimeBlock
        | Tag
        | EntityTag
        | KnowledgeGraphEdge
        | PageVersion
        | CaptureItem
        | Habit
        | HabitCompletion
        | SynixConversation
    ],
] = {
    "vault": Vault,
    "folder": Folder,
    "page": Page,
    "canvas": Canvas,
    "block": Block,
    "canvasnode": CanvasNode,
    "canvas_node": CanvasNode,
    "canvasedge": CanvasEdge,
    "canvas_edge": CanvasEdge,
    "quest_collection": QuestCollection,
    "questcollection": QuestCollection,
    "quest": Quest,
    "quest_subtask": QuestSubtask,
    "quest_reminder": QuestReminder,
    "quest_attachment": QuestAttachment,
    "questattachment": QuestAttachment,
    "calendar_event": CalendarEvent,
    "calendar_event_reminder": CalendarEventReminder,
    "time_block": TimeBlock,
    "tag": Tag,
    "entity_tag": EntityTag,
    "entitytag": EntityTag,
    "knowledge_graph_edge": KnowledgeGraphEdge,
    "knowledgegraphedge": KnowledgeGraphEdge,
    "page_version": PageVersion,
    "pageversion": PageVersion,
    "capture_item": CaptureItem,
    "captureitem": CaptureItem,
    "habit": Habit,
    "habit_completion": HabitCompletion,
    "habitcompletion": HabitCompletion,
    "synix_conversation": SynixConversation,
    "synixconversation": SynixConversation,
}


def _normalize_entity_type(entity_type: str) -> str:
    return entity_type.strip().lower().replace("-", "_")


def _parse_payload(payload: dict[str, Any] | str | None) -> dict[str, Any]:
    if payload is None:
        return {}
    if isinstance(payload, dict):
        return payload
    if isinstance(payload, str):
        try:
            loaded = json.loads(payload)
        except json.JSONDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid payload JSON for push item: {exc.msg}",
            ) from exc
        if not isinstance(loaded, dict):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Payload JSON must decode to an object.",
            )
        return loaded
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Payload must be a JSON object, JSON string, or null.",
    )


def _apply_payload(existing: Any, payload: dict[str, Any], incoming_hlc: str) -> None:
    model_fields = getattr(existing.__class__, "model_fields", {})
    for field_name in model_fields:
        if field_name == "id":
            continue
        if field_name in payload:
            setattr(existing, field_name, payload[field_name])
    existing.hlc_timestamp = incoming_hlc


def _create_model_instance(model_cls: type[Any], entity_id: UUID, payload: dict[str, Any], incoming_hlc: str) -> Any:
    model_fields = getattr(model_cls, "model_fields", {})
    create_data = {key: value for key, value in payload.items() if key in model_fields}
    create_data["id"] = entity_id
    create_data["hlc_timestamp"] = incoming_hlc
    return model_cls(**create_data)


def _validate_user_owned_payload(
    model_cls: type[Any],
    payload: dict[str, Any],
    current_user_id: UUID,
) -> str | None:
    model_fields = getattr(model_cls, "model_fields", {})
    if "user_id" not in model_fields:
        return None

    payload_user_id = payload.get("user_id")
    if payload_user_id is None:
        payload["user_id"] = current_user_id
        return None

    try:
        normalized_user_id = UUID(str(payload_user_id))
    except (TypeError, ValueError):
        return "invalid user_id"

    if normalized_user_id != current_user_id:
        return "user_id does not match the authenticated account"

    payload["user_id"] = current_user_id
    return None


def _rejected_item(item: Any, reason: str) -> RejectedSyncItem:
    return RejectedSyncItem(
        outbox_id=str(getattr(item, "id", "")),
        entity_type=str(item.entity_type),
        entity_id=str(item.entity_id),
        reason=reason,
    )


@router.post("/push", response_model=PushResponse)
@limiter.limit("120/minute", key_func=get_remote_address)
async def push_sync(
    request: Request,
    body: PushRequest | LegacyPushRequest,
    db: AsyncSession = Depends(get_db),
    current_user_id: UUID = Depends(get_current_user_id),
) -> PushResponse:
    del request
    items = body.items if isinstance(body, PushRequest) else body.changes
    server_time_ms = int(time.time() * 1000)
    accepted = 0
    rejected: list[RejectedSyncItem] = []

    for item in items:
        validate_hlc_drift(item.hlc_timestamp, server_time_ms)
        model_cls = ENTITY_MODELS.get(_normalize_entity_type(item.entity_type))
        if model_cls is None:
            rejected.append(_rejected_item(item, "unsupported entity type"))
            continue

        try:
            entity_id = UUID(item.entity_id)
        except ValueError:
            rejected.append(_rejected_item(item, "invalid entity_id"))
            continue

        try:
            payload = _parse_payload(item.payload)
        except HTTPException as exc:
            rejected.append(_rejected_item(item, str(exc.detail)))
            continue

        ownership_error = _validate_user_owned_payload(model_cls, payload, current_user_id)
        if ownership_error is not None:
            rejected.append(_rejected_item(item, ownership_error))
            continue
        if model_cls is Vault and str(payload.get("vault_type", "")).lower() == "local":
            rejected.append(_rejected_item(item, "local vaults are device-only and cannot sync"))
            continue

        try:
            async with db.begin_nested():
                stmt = select(model_cls).where(model_cls.id == entity_id)
                existing = (await db.execute(stmt)).scalar_one_or_none()

                if existing is not None and hlc_compare(item.hlc_timestamp, existing.hlc_timestamp) <= 0:
                    accepted += 1
                    continue

                if existing is None:
                    if item.operation.upper() == "DELETE":
                        accepted += 1
                        continue
                    db.add(_create_model_instance(model_cls, entity_id, payload, item.hlc_timestamp))
                else:
                    _apply_payload(existing, payload, item.hlc_timestamp)

                await db.flush()
        except (SQLAlchemyError, TypeError, ValueError):
            rejected.append(_rejected_item(item, "payload violates the entity contract"))
            continue

        accepted += 1

    try:
        await db.commit()
    except SQLAlchemyError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Sync storage is temporarily unavailable.",
        ) from exc

    return PushResponse(accepted=accepted, rejected=rejected)


@router.get("/pull", response_model=PullResponse)
async def pull_sync(
    since_hlc: str | None = None,
    limit: int | None = None,
    db: AsyncSession = Depends(get_db),
) -> PullResponse:
    vault_query = select(Vault)
    folder_query = select(Folder)
    page_query = select(Page)
    canvas_query = select(Canvas)
    block_query = select(Block)
    canvas_node_query = select(CanvasNode)
    canvas_edge_query = select(CanvasEdge)
    quest_collection_query = select(QuestCollection)
    quest_query = select(Quest)
    quest_subtask_query = select(QuestSubtask)
    quest_reminder_query = select(QuestReminder)
    quest_attachment_query = select(QuestAttachment)
    calendar_event_query = select(CalendarEvent)
    calendar_event_reminder_query = select(CalendarEventReminder)
    time_block_query = select(TimeBlock)
    tag_query = select(Tag)
    entity_tag_query = select(EntityTag)
    knowledge_graph_edge_query = select(KnowledgeGraphEdge)
    page_version_query = select(PageVersion)
    capture_item_query = select(CaptureItem)
    habit_query = select(Habit)
    habit_completion_query = select(HabitCompletion)
    synix_conversation_query = select(SynixConversation)

    if since_hlc is not None:
        vault_query = vault_query.where(Vault.hlc_timestamp > since_hlc)
        folder_query = folder_query.where(Folder.hlc_timestamp > since_hlc)
        page_query = page_query.where(Page.hlc_timestamp > since_hlc)
        canvas_query = canvas_query.where(Canvas.hlc_timestamp > since_hlc)
        block_query = block_query.where(Block.hlc_timestamp > since_hlc)
        canvas_node_query = canvas_node_query.where(CanvasNode.hlc_timestamp > since_hlc)
        canvas_edge_query = canvas_edge_query.where(CanvasEdge.hlc_timestamp > since_hlc)
        quest_collection_query = quest_collection_query.where(QuestCollection.hlc_timestamp > since_hlc)
        quest_query = quest_query.where(Quest.hlc_timestamp > since_hlc)
        quest_subtask_query = quest_subtask_query.where(QuestSubtask.hlc_timestamp > since_hlc)
        quest_reminder_query = quest_reminder_query.where(QuestReminder.hlc_timestamp > since_hlc)
        quest_attachment_query = quest_attachment_query.where(QuestAttachment.hlc_timestamp > since_hlc)
        calendar_event_query = calendar_event_query.where(CalendarEvent.hlc_timestamp > since_hlc)
        calendar_event_reminder_query = calendar_event_reminder_query.where(
            CalendarEventReminder.hlc_timestamp > since_hlc
        )
        time_block_query = time_block_query.where(TimeBlock.hlc_timestamp > since_hlc)
        tag_query = tag_query.where(Tag.hlc_timestamp > since_hlc)
        entity_tag_query = entity_tag_query.where(EntityTag.hlc_timestamp > since_hlc)
        knowledge_graph_edge_query = knowledge_graph_edge_query.where(
            KnowledgeGraphEdge.hlc_timestamp > since_hlc
        )
        page_version_query = page_version_query.where(PageVersion.hlc_timestamp > since_hlc)
        capture_item_query = capture_item_query.where(CaptureItem.hlc_timestamp > since_hlc)
        habit_query = habit_query.where(Habit.hlc_timestamp > since_hlc)
        habit_completion_query = habit_completion_query.where(HabitCompletion.hlc_timestamp > since_hlc)
        synix_conversation_query = synix_conversation_query.where(SynixConversation.hlc_timestamp > since_hlc)

    vaults = (await db.execute(vault_query)).scalars().all()
    folders = (await db.execute(folder_query)).scalars().all()
    pages = (await db.execute(page_query)).scalars().all()
    canvases = (await db.execute(canvas_query)).scalars().all()
    blocks = (await db.execute(block_query)).scalars().all()
    canvas_nodes = (await db.execute(canvas_node_query)).scalars().all()
    canvas_edges = (await db.execute(canvas_edge_query)).scalars().all()
    quest_collections = (await db.execute(quest_collection_query)).scalars().all()
    quests = (await db.execute(quest_query)).scalars().all()
    quest_subtasks = (await db.execute(quest_subtask_query)).scalars().all()
    quest_reminders = (await db.execute(quest_reminder_query)).scalars().all()
    quest_attachments = (await db.execute(quest_attachment_query)).scalars().all()
    calendar_events = (await db.execute(calendar_event_query)).scalars().all()
    calendar_event_reminders = (await db.execute(calendar_event_reminder_query)).scalars().all()
    time_blocks = (await db.execute(time_block_query)).scalars().all()
    tags = (await db.execute(tag_query)).scalars().all()
    entity_tags = (await db.execute(entity_tag_query)).scalars().all()
    knowledge_graph_edges = (await db.execute(knowledge_graph_edge_query)).scalars().all()
    page_versions = (await db.execute(page_version_query)).scalars().all()
    capture_items = (await db.execute(capture_item_query)).scalars().all()
    habits = (await db.execute(habit_query)).scalars().all()
    habit_completions = (await db.execute(habit_completion_query)).scalars().all()
    synix_conversations = (await db.execute(synix_conversation_query)).scalars().all()

    all_items = []
    all_items.extend(("vaults", item) for item in vaults)
    all_items.extend(("folders", item) for item in folders)
    all_items.extend(("pages", item) for item in pages)
    all_items.extend(("canvases", item) for item in canvases)
    all_items.extend(("blocks", item) for item in blocks)
    all_items.extend(("canvas_nodes", item) for item in canvas_nodes)
    all_items.extend(("canvas_edges", item) for item in canvas_edges)
    all_items.extend(("quest_collections", item) for item in quest_collections)
    all_items.extend(("quests", item) for item in quests)
    all_items.extend(("quest_subtasks", item) for item in quest_subtasks)
    all_items.extend(("quest_reminders", item) for item in quest_reminders)
    all_items.extend(("quest_attachments", item) for item in quest_attachments)
    all_items.extend(("calendar_events", item) for item in calendar_events)
    all_items.extend(("calendar_event_reminders", item) for item in calendar_event_reminders)
    all_items.extend(("time_blocks", item) for item in time_blocks)
    all_items.extend(("tags", item) for item in tags)
    all_items.extend(("entity_tags", item) for item in entity_tags)
    all_items.extend(("knowledge_graph_edges", item) for item in knowledge_graph_edges)
    all_items.extend(("page_versions", item) for item in page_versions)
    all_items.extend(("capture_items", item) for item in capture_items)
    all_items.extend(("habits", item) for item in habits)
    all_items.extend(("habit_completions", item) for item in habit_completions)
    all_items.extend(("synix_conversations", item) for item in synix_conversations)

    all_items.sort(key=lambda x: x[1].hlc_timestamp)

    has_more = False
    next_cursor = None

    if limit is not None and len(all_items) > limit:
        has_more = True
        all_items = all_items[:limit]
    
    if all_items:
        next_cursor = all_items[-1][1].hlc_timestamp

    response_data = {
        "vaults": [], "folders": [], "pages": [], "canvases": [], "blocks": [],
        "canvas_nodes": [], "canvas_edges": [], "quest_collections": [], "quests": [],
        "quest_subtasks": [], "quest_reminders": [], "quest_attachments": [], "calendar_events": [],
        "calendar_event_reminders": [], "time_blocks": [], "tags": [], "entity_tags": [],
        "knowledge_graph_edges": [], "page_versions": [], "capture_items": [],
        "habits": [], "habit_completions": [], "synix_conversations": [],
    }

    for item_type, item in all_items:
        response_data[item_type].append(item.model_dump(mode="json"))

    return PullResponse(
        vaults=response_data["vaults"],
        folders=response_data["folders"],
        pages=response_data["pages"],
        canvases=response_data["canvases"],
        blocks=response_data["blocks"],
        canvas_nodes=response_data["canvas_nodes"],
        canvas_edges=response_data["canvas_edges"],
        quest_collections=response_data["quest_collections"],
        quests=response_data["quests"],
        quest_subtasks=response_data["quest_subtasks"],
        quest_reminders=response_data["quest_reminders"],
        quest_attachments=response_data["quest_attachments"],
        calendar_events=response_data["calendar_events"],
        calendar_event_reminders=response_data["calendar_event_reminders"],
        time_blocks=response_data["time_blocks"],
        tags=response_data["tags"],
        entity_tags=response_data["entity_tags"],
        knowledge_graph_edges=response_data["knowledge_graph_edges"],
        page_versions=response_data["page_versions"],
        capture_items=response_data["capture_items"],
        habits=response_data["habits"],
        habit_completions=response_data["habit_completions"],
        synix_conversations=response_data["synix_conversations"],
        has_more=has_more,
        next_cursor=next_cursor,
    )
