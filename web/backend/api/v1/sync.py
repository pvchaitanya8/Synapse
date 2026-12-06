import hashlib
import json
import time
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from slowapi.util import get_remote_address
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import (
    Block,
    BrowserOperationReceipt,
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
    utc_now,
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
from backend.security.browser_session import has_browser_authority
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import hold_owned_vault_lifecycles
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.sync_utils import hlc_compare, validate_browser_hlc, validate_hlc_drift
from backend.browser_operations import batch_operation_hash, existing_operation, existing_operations, operation_hash

router = APIRouter(tags=["sync"], dependencies=[Depends(set_rls_context)])
pull_router = APIRouter(route_class=PrivateScopedVaultRoute)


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
    items = body.items if isinstance(body, PushRequest) else body.changes
    server_time_ms = int(time.time() * 1000)
    browser_write = has_browser_authority(db)
    accepted = 0
    rejected: list[RejectedSyncItem] = []
    atomic_request = isinstance(body, PushRequest) and body.atomic
    atomic_savepoint = None
    batch_receipt: tuple[str, str] | None = None
    completion_evidence: tuple[UUID, str, UUID | None, bool] | None = None
    calendar_events_to_refresh: set[UUID] = set()
    calendar_reminders_to_rearm: set[UUID] = set()
    quests_to_refresh: set[UUID] = set()
    habits_to_refresh: set[UUID] = set()
    written_habits: set[UUID] = set()
    calendar_deletion_batches: dict[UUID, str] = {}
    deleted_collections: set[UUID] = set()

    async def refresh_calendar(event_ids: set[UUID], rearm_ids: set[UUID]) -> None:
        from backend.calendar_reminders import refresh_event_reminders
        from backend.api.v1.calendar_events import cancel_calendar_reminders
        for event_id in sorted(event_ids, key=str):
            event = await db.get(CalendarEvent, event_id)
            if event is not None:
                if event.is_deleted:
                    await cancel_calendar_reminders(db, event)
                else:
                    await refresh_event_reminders(db, event, rearm_ids=rearm_ids)

    async def refresh_quests(quest_ids: set[UUID]) -> None:
        from backend.quest_reminders import refresh_quest_reminders
        for quest_id in sorted(quest_ids, key=str):
            quest = await db.get(Quest, quest_id)
            if quest is not None:
                await refresh_quest_reminders(db, quest)

    completion_marked = any(item.operation == 'COMPLETE_QUEST' for item in items)
    if completion_marked and not atomic_request:
        return PushResponse(rejected=[_rejected_item(item, 'Quest completion requires an atomic batch') for item in items])
    page_restore_marked = any(item.operation.upper() == 'RESTORE_PAGE' for item in items)
    if page_restore_marked and not atomic_request:
        return PushResponse(rejected=[_rejected_item(item, 'Page restore requires an atomic batch') for item in items])
    capture_triage_marked = any(item.operation.upper() == 'TRIAGE_CAPTURE' for item in items)
    if capture_triage_marked and not atomic_request:
        return PushResponse(rejected=[_rejected_item(item, 'Capture filing requires an atomic batch') for item in items])

    vault_ids: set[UUID] = set()
    for item in items:
        if _normalize_entity_type(item.entity_type) == "vault":
            try:
                vault_ids.add(UUID(item.entity_id))
            except ValueError:
                continue  # Rejected by the existing item validation below.
    await hold_owned_vault_lifecycles(db, current_user_id, vault_ids)
    from backend.calendar_write_locks import lock_sync_calendar_writes
    await lock_sync_calendar_writes(db, items, ENTITY_MODELS, _normalize_entity_type, _parse_payload)
    from backend.quest_collections_lifecycle import lock_sync_collection_lifecycles, detach_deleted_collections
    await lock_sync_collection_lifecycles(db, items, ENTITY_MODELS, _normalize_entity_type, _parse_payload)
    from backend.quest_subtasks import lock_sync_quest_parents
    await lock_sync_quest_parents(db, items, ENTITY_MODELS, _normalize_entity_type, _parse_payload)
    from backend.habit_sync import lock_habit_parents
    await lock_habit_parents(db, items, _normalize_entity_type, _parse_payload)
    from backend.page_write_locks import lock_sync_page_parents
    await lock_sync_page_parents(db, items, ENTITY_MODELS, _normalize_entity_type, _parse_payload)

    if atomic_request:
        if not body.items:
            return PushResponse(rejected=[])
        if not body.operation_id or len(body.operation_id) > 128:
            return PushResponse(rejected=[
                _rejected_item(item, "atomic writes require a valid operation id") for item in body.items
            ])
        batch_operation_id = f"batch:{hashlib.sha256(body.operation_id.encode()).hexdigest()}"
        digest = batch_operation_hash(body)
        receipt = await existing_operation(db, current_user_id, batch_operation_id)
        if receipt is not None:
            await db.commit()
            if receipt.request_hash == digest:
                return PushResponse(accepted=len(body.items))
            return PushResponse(rejected=[
                _rejected_item(item, "operation id already used with different content") for item in body.items
            ])
        if browser_write:
            try:
                for item in items:
                    validate_browser_hlc(item.hlc_timestamp)
            except HTTPException as exc:
                return PushResponse(rejected=[_rejected_item(item, str(exc.detail)) for item in items])
        batch_receipt = (batch_operation_id, digest)
        atomic_savepoint = await db.begin_nested()
        try:
            from backend.quest_completion_sync import validate_completion_batch
            completion_evidence = await validate_completion_batch(db, body, current_user_id)
            from backend.page_restore_sync import validate_page_restore_batch
            page_restore_rows = await validate_page_restore_batch(db, body, current_user_id)
            from backend.capture_triage_sync import validate_capture_triage_batch
            capture_filing = await validate_capture_triage_batch(db, body, current_user_id)
        except (HTTPException, ValueError, TypeError, OverflowError, SQLAlchemyError) as exc:
            if page_restore_marked and isinstance(exc, SQLAlchemyError):
                await db.rollback()
                raise HTTPException(503, 'Sync storage is temporarily unavailable. Retry the unchanged operation.') from exc
            await atomic_savepoint.rollback()
            reason = str(exc.detail) if isinstance(exc, HTTPException) else (
                'Page restore is invalid; review the saved page' if page_restore_marked
                else 'Atomic operation is invalid; review the saved data'
            )
            return PushResponse(rejected=[_rejected_item(item, reason) for item in items])

        if page_restore_rows is not None:
            # Page/source/member revisions were checked while holding the shared
            # parent lock. These homogeneous children need one flush, not N nested
            # transactions; the outer savepoint owns the entire backup/replacement.
            try:
                receipts = await existing_operations(db, current_user_id, [item.id for item in items])
                for item in items:
                    digest = operation_hash(item)
                    receipt = receipts.get(item.id)
                    if receipt is not None:
                        if receipt.request_hash != digest:
                            raise HTTPException(409, 'operation id already used with different content')
                        # Only the original whole-batch receipt may acknowledge
                        # this lifecycle. Reusing a member cannot skip replacement.
                        raise HTTPException(409, 'Member operation already acknowledged. Retry the original restore operation.')
                    validate_hlc_drift(item.hlc_timestamp, server_time_ms)
                    payload = dict(_parse_payload(item.payload))
                    entity_id = UUID(item.entity_id)
                    saved = page_restore_rows.get(entity_id) if item.entity_type == 'block' else None
                    if saved is not None and hlc_compare(item.hlc_timestamp, saved.hlc_timestamp) <= 0:
                        raise HTTPException(409, 'revision conflict: incoming revision must advance')
                    if item.entity_type == 'page_version':
                        from backend.page_version_sync import validate_page_version
                        await validate_page_version(db, None, payload, deleting=False)
                        db.add(_create_model_instance(PageVersion, entity_id, payload, item.hlc_timestamp))
                    elif saved is None:
                        db.add(_create_model_instance(Block, entity_id, payload, item.hlc_timestamp))
                    else:
                        if item.operation == 'DELETE':
                            payload = {'is_deleted': True, 'updated_at': utc_now()}
                        _apply_payload(saved, payload, item.hlc_timestamp)
                    db.add(BrowserOperationReceipt(user_id=current_user_id, operation_id=item.id, request_hash=digest))
                db.add(BrowserOperationReceipt(user_id=current_user_id, operation_id=batch_receipt[0], request_hash=batch_receipt[1]))
                await db.flush()
                await atomic_savepoint.commit()
                await db.commit()
            except SQLAlchemyError as exc:
                await db.rollback()
                raise HTTPException(503, 'Sync storage is temporarily unavailable. Retry the unchanged operation.') from exc
            except (HTTPException, ValueError, TypeError, OverflowError) as exc:
                await atomic_savepoint.rollback()
                reason = str(exc.detail) if isinstance(exc, HTTPException) else 'Page restore is invalid; review the saved page'
                return PushResponse(rejected=[_rejected_item(item, reason) for item in items])
            return PushResponse(accepted=len(items))

    for item_index, item in enumerate(items):
        revision_write = isinstance(body, PushRequest) and 'expected_hlc' in item.model_fields_set
        if getattr(request.state, 'browser_session', False) and not revision_write:
            rejected.append(_rejected_item(item, "browser writes require expected_hlc"))
            continue
        model_cls = ENTITY_MODELS.get(_normalize_entity_type(item.entity_type))
        if model_cls is None:
            rejected.append(_rejected_item(item, "unsupported entity type"))
            continue
        authored_page = item.operation.upper() == "AUTHOR_PAGE"
        if authored_page and (
            model_cls is not Page or not revision_write or item.expected_hlc is not None
            or item.recovery or atomic_request or not getattr(request.state, 'browser_session', False)
        ):
            rejected.append(_rejected_item(item, "Author a new blank Page through the protected browser."))
            continue
        if item.link_revisions is not None and (not revision_write or model_cls is not QuestAttachment
            or item.operation.upper() != 'UPSERT'):
            rejected.append(_rejected_item(item, 'Reviewed link revisions require a revision-checked relationship creation'))
            continue
        capture_restore = item.operation.upper() == "RESTORE" and model_cls is CaptureItem
        if capture_restore and (not revision_write or item.recovery):
            rejected.append(_rejected_item(item, "Capture restore requires its explicit revision-checked workflow"))
            continue
        calendar_restore = item.operation.upper() == "RESTORE" and not capture_restore
        if calendar_restore and (model_cls is not CalendarEvent or not atomic_request or not revision_write):
            rejected.append(_rejected_item(item, "Calendar restore requires a revision-checked atomic operation"))
            continue

        try:
            entity_id = UUID(item.entity_id)
        except ValueError:
            rejected.append(_rejected_item(item, "invalid entity_id"))
            continue

        try:
            payload = dict(_parse_payload(item.payload))
        except HTTPException as exc:
            rejected.append(_rejected_item(item, str(exc.detail)))
            continue

        if '_quest_completion' in payload and not atomic_request:
            rejected.append(_rejected_item(item, 'Quest completion requires an atomic batch'))
            continue
        if '_page_restore' in payload and not atomic_request:
            rejected.append(_rejected_item(item, 'Page restore requires an atomic batch'))
            continue

        ownership_error = _validate_user_owned_payload(model_cls, payload, current_user_id)
        if ownership_error is not None:
            rejected.append(_rejected_item(item, ownership_error))
            continue
        if model_cls is Vault and str(payload.get("vault_type", "")).lower() == "local":
            rejected.append(_rejected_item(item, "local vaults are device-only and cannot sync"))
            continue
        if model_cls is Vault:
            # Legacy/native sync cannot opt collaborators into a new role policy.
            payload.pop("role_policy_version", None)
        if model_cls is CaptureItem:
            # Archive and restore use a separate reviewed route.
            payload.pop("archived_at", None)
        if model_cls is Page:
            # Clients may echo server metadata, but cannot assign it to a Page.
            payload.pop("ai_lineage_known", None)
        if authored_page and (
            payload.get("is_deleted") is not False or payload.get("word_count") != 0
            or payload.get("cover_image_url") or payload.get("banner_url")
        ):
            rejected.append(_rejected_item(item, "Author an empty Page before adding other content."))
            continue
        if model_cls is QuestCollection:
            # Deletion history is recorded by the server, never client input.
            payload.pop("deletion_batch_id", None)

        browser_graph_write = model_cls is KnowledgeGraphEdge and has_browser_authority(db)
        try:
            async with db.begin_nested():
                if browser_graph_write:
                    if not revision_write or atomic_request or len(items) != 1 or item.operation.upper() not in {"UPSERT", "DELETE"}:
                        raise HTTPException(400, "Graph relationship changes require their own revision-checked request.")
                    from backend.api.v1.knowledge_graph import authorize_graph_write, validate_owned_graph_edge
                    graph_vault = UUID(str(payload.get("vault_id")))
                    await authorize_graph_write(db, graph_vault, current_user_id)
                digest = None
                if revision_write:
                    if not item.id or len(item.id) > 128:
                        rejected.append(_rejected_item(item, "invalid operation id"))
                        continue
                    digest = operation_hash(item)
                    receipt = await existing_operation(db, current_user_id, item.id)
                    if receipt is not None:
                        if receipt.request_hash != digest:
                            rejected.append(_rejected_item(item, "operation id already used with different content"))
                        else:
                            accepted += 1
                        continue
                if browser_write and not atomic_request:
                    validate_browser_hlc(item.hlc_timestamp)
                validate_hlc_drift(item.hlc_timestamp, server_time_ms)
                if model_cls in {QuestReminder, QuestSubtask, QuestAttachment}:
                    parent_id = (await db.execute(select(model_cls.quest_id).where(
                        model_cls.id == entity_id,
                    ))).scalar_one_or_none()
                    if parent_id is None:
                        missing_attachment_delete = model_cls is QuestAttachment and item.operation.upper() == 'DELETE' and payload.get('quest_id') is None
                        if not missing_attachment_delete:
                            parent_id = UUID(str(payload.get('quest_id')))
                    if parent_id is not None:
                        await db.execute(select(Quest.id).where(Quest.id == parent_id).with_for_update())
                if model_cls is CalendarEventReminder:
                    # Match the scheduler/event-edit lock order: parent, reminder, notification.
                    parent_id = (await db.execute(select(CalendarEventReminder.event_id).where(
                        CalendarEventReminder.id == entity_id,
                    ))).scalar_one_or_none()
                    if parent_id is None:
                        parent_id = UUID(str(payload.get('event_id')))
                    await db.execute(select(CalendarEvent.id).where(CalendarEvent.id == parent_id).with_for_update())
                if model_cls is HabitCompletion and revision_write:
                    parent_id = (await db.execute(select(HabitCompletion.habit_id).where(HabitCompletion.id == entity_id))).scalar_one_or_none()
                    parent_id = parent_id or UUID(str(payload.get('habit_id')))
                    await db.execute(select(Habit.id).where(Habit.id == parent_id).with_for_update())
                if model_cls is PageVersion:
                    parent_id = (await db.execute(select(PageVersion.page_id).where(PageVersion.id == entity_id))).scalar_one_or_none()
                    missing_delete = parent_id is None and item.operation.upper() == 'DELETE' and payload.get('page_id') is None
                    if not missing_delete:
                        parent_id = parent_id or UUID(str(payload.get('page_id')))
                    if parent_id is not None:
                        await db.execute(select(Page.id).where(Page.id == parent_id).with_for_update())
                if model_cls is CalendarEvent:
                    external_id = (await db.execute(select(CalendarEvent.external_id).where(CalendarEvent.id == entity_id))).scalar_one_or_none()
                    external_id = external_id or payload.get("external_id")
                    if isinstance(external_id, str) and external_id.startswith("recurrence-exception:"):
                        try:
                            parent_id = UUID(external_id.split(":", 2)[1])
                        except (ValueError, IndexError):
                            raise HTTPException(400, "The recurrence exception identity is invalid.")
                        await db.execute(select(CalendarEvent.id).where(CalendarEvent.id == parent_id).with_for_update())
                capture_tag_checked = False
                capture_link_identity = None
                if model_cls is EntityTag:
                    # Browser and native tag changes hold the Capture before a link row.
                    prior_link = await db.get(EntityTag, entity_id)
                    is_capture_link = payload.get("entity_type") == "q_card" or (
                        prior_link is not None and prior_link.entity_type == "q_card"
                    )
                    if is_capture_link and (prior_link is not None or item.operation.upper() != "DELETE"):
                        from backend.capture_tags import validate_capture_tag_sync
                        try:
                            await validate_capture_tag_sync(db, current_user_id, prior_link, payload,
                                removing=item.operation.upper() == "DELETE" or payload.get("is_deleted") is True)
                        except HTTPException as failure:
                            rejected.append(_rejected_item(item, str(failure.detail)))
                            continue
                        capture_tag_checked = True
                        if prior_link is not None:
                            capture_link_identity = (prior_link.entity_type, prior_link.entity_id, prior_link.tag_id)
                stmt = select(model_cls).where(model_cls.id == entity_id).with_for_update()
                if model_cls is EntityTag:
                    stmt = stmt.execution_options(populate_existing=True)
                existing = (await db.execute(stmt)).scalar_one_or_none()

                if calendar_restore and (existing is None or not existing.is_deleted or payload.get("is_deleted") is not False):
                    rejected.append(_rejected_item(item, "Only a deleted Calendar event can be restored"))
                    continue

                if revision_write:
                    actual_hlc = existing.hlc_timestamp if existing is not None else None
                    if actual_hlc != item.expected_hlc:
                        rejected.append(_rejected_item(item, "revision conflict: reload and review your changes"))
                        continue

                if existing is not None and hlc_compare(item.hlc_timestamp, existing.hlc_timestamp) <= 0:
                    if revision_write:
                        rejected.append(_rejected_item(item, "revision conflict: incoming revision must advance"))
                        continue
                    accepted += 1
                    continue

                if browser_graph_write:
                    source = (str(payload.get("source_entity_type")), UUID(str(payload.get("source_entity_id"))))
                    target = (str(payload.get("target_entity_type")), UUID(str(payload.get("target_entity_id"))))
                    relation = str(payload.get("edge_type"))
                    remove = item.operation.upper() == "DELETE"
                    if (remove != (payload.get("is_deleted") is True)
                        or (remove and (existing is None or relation != existing.edge_type))
                        or (existing is not None and (existing.is_deleted or existing.vault_id != graph_vault
                            or source != (existing.source_entity_type, existing.source_entity_id)
                            or target != (existing.target_entity_type, existing.target_entity_id)))):
                        raise HTTPException(409, "The graph relationship changed. Review it again.")
                    await validate_owned_graph_edge(db, graph_vault, current_user_id, *source, *target,
                                                    relation, entity_id, removing=remove)

                if model_cls is EntityTag and existing is not None and (existing.entity_type == "q_card" or capture_tag_checked):
                    if not capture_tag_checked or capture_link_identity != (existing.entity_type, existing.entity_id, existing.tag_id):
                        rejected.append(_rejected_item(item, "Capture tag changed before the operation. Reload it."))
                        continue
                if model_cls is Tag and existing is not None and "vault_id" in payload:
                    supplied_vault = UUID(str(payload["vault_id"]))
                    if supplied_vault != existing.vault_id:
                        rejected.append(_rejected_item(item, "A tag keeps its original Vault."))
                        continue
                    payload["vault_id"] = supplied_vault

                if model_cls is CaptureItem and not (existing is None and item.operation.upper() == 'DELETE'):
                    from backend.capture_restore import normalized_capture_write
                    try:
                        payload = await normalized_capture_write(db, existing, payload, current_user_id, entity_id,
                            restoring=capture_restore, revision_write=revision_write,
                            triaging=item.operation.upper() == 'TRIAGE_CAPTURE')
                    except HTTPException as failure:
                        if not {"category_id", "vault_id"} & payload.keys():
                            raise
                        rejected.append(_rejected_item(item, str(failure.detail)))
                        continue

                if model_cls in {Quest, QuestCollection} and not (existing is None and item.operation.upper() == 'DELETE'):
                    if 'is_deleted' in payload and type(payload['is_deleted']) is not bool:
                        rejected.append(_rejected_item(item, 'is_deleted must be a boolean'))
                        continue
                    saved_vault = existing.vault_id if existing is not None else None
                    proposed_vault = UUID(str(payload.get('vault_id', saved_vault)))
                    if saved_vault is not None and saved_vault != proposed_vault:
                        rejected.append(_rejected_item(item, 'Quest entities cannot move between vaults'))
                        continue
                    vault = (await db.execute(select(Vault).where(
                        Vault.id == proposed_vault, Vault.is_deleted.is_(False), Vault.vault_type == 'cloud',
                    ))).scalar_one_or_none()
                    if vault is None:
                        rejected.append(_rejected_item(item, 'Cloud vault is unavailable'))
                        continue
                    if model_cls is Quest and payload.get('is_deleted') is not True and item.operation.upper() != 'DELETE':
                        collection_id = payload.get('collection_id', getattr(existing, 'collection_id', None))
                        if collection_id is not None:
                            collection = (await db.execute(select(QuestCollection).where(
                                QuestCollection.id == UUID(str(collection_id)), QuestCollection.vault_id == proposed_vault,
                            ))).scalar_one_or_none()
                            if collection is None or collection.is_deleted:
                                # A native causal batch may echo the just-deleted
                                # collection. Retain its other fields and detach
                                # after all items, at a newer server revision.
                                causal_delete = not revision_write and collection is not None and collection.id in deleted_collections
                                if not causal_delete:
                                    rejected.append(_rejected_item(item, 'Collection is unavailable; move the quest to Tasks or an active collection'))
                                    continue
                    if model_cls is QuestCollection and item.operation.upper() == 'DELETE':
                        payload['is_deleted'] = True
                    elif model_cls is QuestCollection and payload.get('is_deleted') is not True:
                        name = payload.get('name', getattr(existing, 'name', None))
                        changed_name = existing is None or name != existing.name
                        if changed_name and (not isinstance(name, str) or not name.strip()):
                            rejected.append(_rejected_item(item, 'Collection name is required'))
                            continue

                if model_cls is Block and existing is not None and (
                    item.operation.upper() == 'DELETE' or payload.get('is_deleted') is True
                ):
                    # A later deletion must not replace newer content with a stale
                    # full-record payload from an offline client.
                    payload = {'is_deleted': True, 'updated_at': utc_now()}

                if model_cls is PageVersion and not (existing is None and item.operation.upper() == 'DELETE'):
                    from backend.page_version_sync import validate_page_version
                    try:
                        await validate_page_version(db, existing, payload,
                            deleting=item.operation.upper() == 'DELETE' or payload.get('is_deleted') is True)
                    except HTTPException as exc:
                        rejected.append(_rejected_item(item, str(exc.detail)))
                        continue

                quest_details_write = (
                    revision_write and model_cls is Quest and existing is not None
                    and not existing.is_deleted and payload.get('is_deleted') is not True
                    and not completion_marked
                )
                if model_cls is QuestSubtask:
                    # Clients may omit/echo server metadata, never forge its provenance.
                    payload.pop('deleted_with_quest', None)
                if revision_write and (item.recovery or quest_details_write):
                    from backend.recovery import validate_recovery_write
                    if quest_details_write and not item.recovery:
                        # Completion time belongs to the server lifecycle, not an ordinary editor.
                        payload['completed_at'] = existing.completed_at
                    payload = await validate_recovery_write(db, model_cls, existing, payload, current_user_id, allow_unchanged=atomic_request)
                    if item.recovery and atomic_request and model_cls is QuestAttachment:
                        # This type has no editable recovery fields. The validator
                        # proved an authorized, unchanged, revision-checked sibling.
                        # Do not run link-write canonicalization or advance its HLC.
                        if digest is not None:
                            db.add(BrowserOperationReceipt(user_id=current_user_id, operation_id=item.id, request_hash=digest))
                            await db.flush()
                        accepted += 1
                        continue

                if model_cls in {Quest, QuestCollection, QuestSubtask} and not (existing is None and item.operation.upper() == "DELETE"):
                    from backend.quest_ordering import validate_rank_write
                    try:
                        validate_rank_write(existing, payload)
                    except HTTPException as exc:
                        rejected.append(_rejected_item(item, str(exc.detail)))
                        continue

                if model_cls is CalendarEvent:
                    from backend.api.v1.calendar_events import (
                        has_recurrence_identity, requires_recurrence_review, validate_synced_calendar_event,
                    )
                    if has_browser_authority(db) and (
                        (existing is not None and requires_recurrence_review(existing))
                        or (has_recurrence_identity(payload.get("external_id")) and payload.get("external_id") != getattr(existing, "external_id", None))
                    ):
                        raise HTTPException(409, "Review changes to the recurring event before saving.")
                    if existing is None and payload.get("is_deleted") is True:
                        external_id = payload.get("external_id")
                        parent_id = str(external_id).split(":", 2)[1] if isinstance(external_id, str) and external_id.startswith("recurrence-exception:") else None
                        parent_in_batch = atomic_request and any(
                            _normalize_entity_type(prior.entity_type) == "calendar_event"
                            and prior.entity_id == parent_id
                            and "expected_hlc" in prior.model_fields_set
                            for prior in items[:item_index]
                        )
                        if not parent_in_batch:
                            rejected.append(_rejected_item(item, "recurrence cancellation requires an atomic parent revision"))
                            continue
                    await validate_synced_calendar_event(db, existing, payload, allow_restore=calendar_restore)
                    if existing is not None and not existing.is_deleted and payload.get("is_deleted") is True and existing.recurrence_rule and atomic_request and revision_write:
                        from backend.calendar_restore import deletion_cohort
                        calendar_deletion_batches.update(await deletion_cohort(db, existing, items, item_index))
                    # Older clients omit server metadata; newer clients may echo it,
                    # but cannot forge, clear, or overwrite it with a stale copy.
                    payload.pop("deletion_batch_id", None)
                if model_cls is CalendarEventReminder:
                    from backend.calendar_reminders import validate_synced_reminder
                    await validate_synced_reminder(db, existing, payload)
                if model_cls is QuestReminder:
                    from backend.quest_reminders import validate_synced_reminder as validate_quest_reminder
                    await validate_quest_reminder(db, existing, payload)
                if model_cls is QuestAttachment and not (existing is None and item.operation.upper() == 'DELETE'):
                    from backend.quest_links import validate_synced_attachment
                    try:
                        await validate_synced_attachment(db, existing, payload, current_user_id,
                            deleting=item.operation.upper() == 'DELETE', link_revisions=item.link_revisions)
                    except HTTPException as exc:
                        # A bad link must not abort an older client's unrelated outbox items.
                        rejected.append(_rejected_item(item, str(exc.detail)))
                        continue
                if model_cls is QuestSubtask and not (existing is None and item.operation.upper() == 'DELETE'):
                    from backend.quest_subtasks import validate_synced_subtask
                    await validate_synced_subtask(db, existing, payload, deleting=item.operation.upper() == 'DELETE')
                    if item.operation.upper() == 'DELETE':
                        payload['is_deleted'] = True
                if model_cls is Quest and payload.get('is_deleted') is not True and 'rrule' in payload:
                    if payload['rrule'] is not None and (existing is None or payload['rrule'] != existing.rrule):
                        from backend.api.v1.quests import _parse_rrule
                        _parse_rrule(payload['rrule'])
                if model_cls is Quest and existing is not None:
                    from backend.quest_completion_effects import guard_recorded_completion_projection
                    try:
                        await guard_recorded_completion_projection(db, existing, payload)
                    except HTTPException as exc:
                        # Preserve unrelated valid items in an older client's
                        # outbox while retaining its unsafe completion echo.
                        rejected.append(_rejected_item(item, str(exc.detail)))
                        continue
                    from backend.quest_reminders import adopt_legacy_reminders as adopt_quest_reminders
                    await adopt_quest_reminders(db, existing)

                affected_habits: set[UUID] = set()
                if not revision_write and model_cls in {Habit, HabitCompletion}:
                    from backend.habit_sync import guard_legacy_session_history
                    try:
                        await guard_legacy_session_history(db, model_cls, existing, payload, current_user_id, entity_id)
                    except HTTPException as exc:
                        # A retained old client's unsafe Habit item must not
                        # poison unrelated valid items in its outbox batch.
                        rejected.append(_rejected_item(item, str(exc.detail)))
                        continue
                if revision_write and model_cls is Habit and not (existing is None and item.operation.upper() == 'DELETE'):
                    from backend.habit_sync import validate_habit
                    await validate_habit(db, existing, payload, current_user_id, deleting=item.operation.upper() == 'DELETE')
                    affected_habits.add(entity_id)
                if revision_write and model_cls is HabitCompletion and not (existing is None and item.operation.upper() == 'DELETE'):
                    from backend.habit_sync import validate_completion
                    payload['id'] = str(entity_id)
                    affected_habits.add(await validate_completion(db, existing, payload, current_user_id, deleting=item.operation.upper() == 'DELETE'))

                capture_schedule_changed = model_cls is CaptureItem and (existing is None
                    or payload.get('reminder_at', existing.reminder_at) != existing.reminder_at
                    or payload.get('is_deleted', existing.is_deleted) != existing.is_deleted)
                if existing is None:
                    if item.operation.upper() == "DELETE":
                        # A no-op acknowledgment must remain a no-op on a delayed retry,
                        # even if another operation subsequently creates this ID.
                        if digest is not None:
                            db.add(BrowserOperationReceipt(user_id=current_user_id, operation_id=item.id, request_hash=digest))
                            await db.flush()
                        accepted += 1
                        continue
                    created = _create_model_instance(model_cls, entity_id, payload, item.hlc_timestamp)
                    if authored_page:
                        created.ai_lineage_known = True
                    if model_cls is QuestCollection and created.is_deleted:
                        created.deletion_batch_id = uuid4()
                    if model_cls is QuestSubtask and created.is_deleted:
                        created.deleted_with_quest = False
                    db.add(created)
                    if revision_write and model_cls is Quest and created.status == 'done' \
                            and not created.is_deleted and not completion_marked:
                        from backend.quest_completion_effects import finish_default_transition
                        await finish_default_transition(db, created, 'todo', current_user_id)
                else:
                    previous_status = getattr(existing, "status", None)
                    previously_deleted = existing.is_deleted
                    _apply_payload(existing, payload, item.hlc_timestamp)
                    if model_cls is QuestCollection:
                        if not existing.is_deleted:
                            existing.deletion_batch_id = None
                        elif not previously_deleted:
                            existing.deletion_batch_id = uuid4()
                    if model_cls is QuestSubtask:
                        if not existing.is_deleted:
                            existing.deleted_with_quest = None
                        elif not previously_deleted or item.operation.upper() == 'DELETE':
                            existing.deleted_with_quest = False
                    if model_cls is CalendarEvent and not previously_deleted and existing.is_deleted:
                        existing.deletion_batch_id = calendar_deletion_batches.get(entity_id)
                    if model_cls is Quest and previously_deleted != existing.is_deleted:
                        from backend.api.v1.quests import sync_quest_trash_relations
                        await sync_quest_trash_relations(db, existing)
                    if revision_write and (item.recovery or quest_details_write):
                        from backend.recovery import after_recovery_write
                        await after_recovery_write(db, existing, previous_status)

                if digest is not None:
                    db.add(BrowserOperationReceipt(user_id=current_user_id, operation_id=item.id, request_hash=digest))
                await db.flush()
                if capture_schedule_changed:
                    from backend.api.v1.capture import _sync_capture_notification_event
                    capture = await db.get(CaptureItem, entity_id)
                    if capture is not None:
                        await _sync_capture_notification_event(db, capture, utc_now())
                        await db.flush()
                if model_cls is QuestCollection:
                    collection = await db.get(QuestCollection, entity_id)
                    if collection is not None and collection.is_deleted:
                        deleted_collections.add(entity_id)
                affected_events: set[UUID] = set()
                affected_quests: set[UUID] = set()
                rearm_ids: set[UUID] = set()
                if model_cls is CalendarEvent:
                    affected_events.add(entity_id)
                    external_id = payload.get('external_id', getattr(existing, 'external_id', None))
                    if isinstance(external_id, str) and external_id.startswith('recurrence-exception:'):
                        affected_events.add(UUID(external_id.split(':', 2)[1]))
                elif model_cls is CalendarEventReminder:
                    affected_events.add(UUID(str(payload.get('event_id', getattr(existing, 'event_id', None)))))
                    if payload.get('reminder_type', getattr(existing, 'reminder_type', None)) != 'email':
                        rearm_ids.add(entity_id)
                if model_cls is Quest:
                    affected_quests.add(entity_id)
                elif model_cls is QuestReminder:
                    affected_quests.add(UUID(str(payload.get('quest_id', getattr(existing, 'quest_id', None)))))
                if atomic_request:
                    calendar_events_to_refresh.update(affected_events)
                    calendar_reminders_to_rearm.update(rearm_ids)
                    quests_to_refresh.update(affected_quests)
                    habits_to_refresh.update(affected_habits)
                    if model_cls is Habit:
                        written_habits.add(entity_id)
                else:
                    await refresh_calendar(affected_events, rearm_ids)
                    await refresh_quests(affected_quests)
                    if affected_habits:
                        from backend.habit_sync import refresh_habits
                        await refresh_habits(db, affected_habits, {entity_id} if model_cls is Habit else set())
                    await db.flush()
        except HTTPException as exc:
            if not revision_write:
                raise
            rejected.append(_rejected_item(item, str(exc.detail)))
            continue
        except (SQLAlchemyError, TypeError, ValueError):
            rejected.append(_rejected_item(item, "payload violates the entity contract"))
            continue

        accepted += 1

    if atomic_request and atomic_savepoint is not None:
        if not rejected:
            try:
                await refresh_calendar(calendar_events_to_refresh, calendar_reminders_to_rearm)
                await refresh_quests(quests_to_refresh)
                if habits_to_refresh:
                    from backend.habit_sync import refresh_habits
                    await refresh_habits(db, habits_to_refresh, written_habits)
                await detach_deleted_collections(db, deleted_collections)
                await db.flush()
                if completion_evidence is not None:
                    from uuid import NAMESPACE_URL, uuid5
                    from backend.quest_completion_effects import record_effect, RewardBasis
                    quest_id, previous_status, successor_id, created_successor = completion_evidence
                    quest = await db.get(Quest, quest_id)
                    following = await db.get(Quest, successor_id) if successor_id else None
                    transition_id = uuid5(NAMESPACE_URL, f'synapse:completion:{current_user_id}:{body.operation_id}')
                    await record_effect(db, current_user_id, transition_id, quest, previous_status, following, RewardBasis(),
                                        created_successor=created_successor)
            except (HTTPException, SQLAlchemyError, TypeError, ValueError):
                rejected.extend(_rejected_item(item, 'Reminder scheduling failed; atomic operation was not saved') for item in items)
        if rejected:
            await atomic_savepoint.rollback()
            rejected_ids = {item.outbox_id for item in rejected}
            rejected.extend(
                _rejected_item(item, "atomic operation aborted because another item was rejected")
                for item in items
                if str(getattr(item, "id", "")) not in rejected_ids
            )
            accepted = 0
        else:
            try:
                if capture_filing is not None:
                    db.add(capture_filing)
                if batch_receipt is not None:
                    db.add(BrowserOperationReceipt(
                        user_id=current_user_id,
                        operation_id=batch_receipt[0],
                        request_hash=batch_receipt[1],
                    ))
                    await db.flush()
                await atomic_savepoint.commit()
            except SQLAlchemyError as exc:
                # The acknowledgment and entity writes have one durability boundary.
                await db.rollback()
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail='Sync storage is temporarily unavailable. Retry the unchanged operation.',
                ) from exc

    if not atomic_request:
        await detach_deleted_collections(db, deleted_collections)

    try:
        await db.commit()
    except SQLAlchemyError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Sync storage is temporarily unavailable.",
        ) from exc

    return PushResponse(accepted=accepted, rejected=rejected)


@pull_router.get("/pull", response_model=PullResponse)
async def pull_sync(
    since_hlc: str | None = None,
    limit: int | None = None,
    db: AsyncSession = Depends(get_db),
) -> PullResponse:
    from backend.quest_reminders import reconcile_quest_reminders
    await reconcile_quest_reminders(db)
    await db.commit()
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
    # Ordinary Web uses grant-bound Synix history. Legacy conversation
    # metadata stays in native sync custody and is not part of that history.
    synix_conversations = [] if has_browser_authority(db) else (await db.execute(synix_conversation_query)).scalars().all()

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

    from backend.quest_link_projection import project_quest_links
    link_projection = await project_quest_links(db, [item for item_type, item in all_items if item_type == "quest_attachments"])
    for item_type, item in all_items:
        rendered = item.model_dump(mode="json")
        if item_type == "quest_collections":
            rendered.pop("deletion_batch_id", None)
        if item_type == "quest_attachments":
            rendered.update(link_projection.get(item.id, {}))
        response_data[item_type].append(rendered)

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


router.include_router(pull_router)
