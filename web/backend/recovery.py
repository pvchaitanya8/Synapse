"""Authorized recovery reads and reviewed edits of existing cloud entities."""
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Block, CalendarEvent, Canvas, CanvasEdge, CanvasNode, CaptureItem, Folder, Habit, Page, Quest, QuestAttachment, QuestCollection, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.recovery import RecoveryReadResponse
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.quest_link_projection import project_quest_links

router = APIRouter(tags=["recovery"], dependencies=[Depends(set_rls_context)], route_class=PrivateScopedVaultRoute)

# Lifecycle-sensitive fields are handled by their dedicated workflows, not generic merges.
EDITABLE = {
    "Page": {"title", "icon_emoji", "cover_image_url", "is_pinned", "exclude_from_ai"},
    "Block": {"content", "properties", "ordering_index"},
    "Canvas": {"title", "icon_emoji", "exclude_from_ai", "viewport_state"},
    "CanvasNode": {"content", "properties", "position_x", "position_y", "width", "height", "color"},
    "CanvasEdge": {"label", "style", "properties"},
    "Folder": {"name", "icon_emoji", "ordering_index"},
    "QuestCollection": {"name", "icon_emoji", "color", "ordering_index"},
    "Quest": {"title", "description", "priority", "start_date", "due_date", "category", "icon_emoji", "my_day_date", "estimate_minutes", "energy_level", "collection_id", "is_starred", "is_pinned", "exclude_from_ai", "ordering_index", "rrule", "status"},
    "QuestSubtask": {"title", "is_completed", "ordering_index"},
    "CaptureItem": {"body", "title", "color", "category_id", "is_pinned"},
    "Habit": {"name", "icon_emoji", "target_frequency", "target_count", "recurrence_rule", "timezone", "color"},
    "CalendarEvent": {"title", "description", "location", "color", "exclude_from_ai"},
}


def editable_fields(model_cls, record=None) -> list[str]:
    if model_cls is CanvasNode and record is not None and record.node_type not in {"sticky", "text", "shape", "drawing", "image", "page_reference", "section"}:
        return []
    return sorted(EDITABLE.get(model_cls.__name__, set()) & model_cls.model_fields.keys())


async def cloud_vault_for(db: AsyncSession, record, user_id: UUID) -> Vault:
    parent = record
    # Child records inherit the vault boundary from their authoritative parent.
    for _ in range(3):
        if isinstance(parent, Vault):
            break
        if getattr(parent, "vault_id", None):
            parent = (await db.execute(select(Vault).where(Vault.id == parent.vault_id))).scalar_one_or_none()
            break
        relation = next(((name, cls) for name, cls in (("page_id", Page), ("canvas_id", Canvas), ("quest_id", Quest), ("event_id", CalendarEvent), ("habit_id", Habit)) if getattr(parent, name, None)), None)
        if relation is None:
            raise HTTPException(404, "This item is unavailable for recovery.")
        name, cls = relation
        parent = (await db.execute(select(cls).where(cls.id == getattr(parent, name)))).scalar_one_or_none()
        if parent is None or parent.is_deleted:
            raise HTTPException(404, "This item is unavailable for recovery.")
    if not isinstance(parent, Vault) or parent.user_id != user_id or parent.vault_type != "cloud" or parent.is_deleted:
        raise HTTPException(404, "This item is unavailable for recovery.")
    return parent


@router.get("/recovery/{entity_type}/{entity_id}", response_model=RecoveryReadResponse)
async def read_recovery(entity_type: str, entity_id: UUID, response: Response, db: AsyncSession = Depends(get_db), user_id: UUID = Depends(get_current_user_id)) -> RecoveryReadResponse:
    from backend.api.v1.sync import ENTITY_MODELS, _normalize_entity_type
    model_cls = ENTITY_MODELS.get(_normalize_entity_type(entity_type))
    if model_cls is None:
        raise HTTPException(404, "This item is unavailable for recovery.")
    record = (await db.execute(select(model_cls).where(model_cls.id == entity_id))).scalar_one_or_none()
    response.headers["Cache-Control"] = "no-store"
    if record is None:
        return RecoveryReadResponse(state="missing", entity=None, revision=None, editable_fields=[])
    await cloud_vault_for(db, record, user_id)
    rendered = record.model_dump(mode="json")
    if isinstance(record, QuestCollection):
        rendered.pop("deletion_batch_id", None)
    if isinstance(record, QuestAttachment):
        projection = (await project_quest_links(db, [record])).get(record.id)
        if projection is not None:
            rendered["filename"] = projection["filename"]
    return RecoveryReadResponse(
        state="deleted" if record.is_deleted else "available",
        entity=rendered,
        revision=record.hlc_timestamp,
        editable_fields=editable_fields(model_cls, record),
    )


async def validate_recovery_write(db: AsyncSession, model_cls, existing, payload: dict, user_id: UUID, *, allow_unchanged: bool = False) -> dict:
    if existing is None or existing.is_deleted or payload.get("is_deleted"):
        raise HTTPException(409, "Restore this item through Trash before recovering edits.")
    vault = await cloud_vault_for(db, existing, user_id)
    allowed = set(editable_fields(model_cls, existing))
    before = existing.model_dump(mode="json")
    candidate = dict(payload)
    if model_cls is QuestAttachment and allow_unchanged and candidate.get("filename", before["filename"]) != before["filename"]:
        projection = (await project_quest_links(db, [existing])).get(existing.id)
        if projection is not None and candidate["filename"] == projection["filename"]:
            # A current server-owned display projection is not an edit to the
            # retained row. Preserve it as a revision-checked read-only sibling.
            candidate["filename"] = before["filename"]
    validated_record = model_cls.model_validate({**before, **candidate})
    # PostgreSQL stores naive UTC; equivalent browser ISO instants must not look like edits.
    for key, value in validated_record.model_dump().items():
        if isinstance(value, datetime) and value.tzinfo is not None:
            setattr(validated_record, key, value.astimezone(timezone.utc).replace(tzinfo=None))
    normalized = validated_record.model_dump(mode="json")
    ignored = {"hlc_timestamp", "updated_at"}
    changed = {key for key, value in normalized.items() if value != before.get(key)} - ignored
    if changed - allowed:
        raise HTTPException(422, "Some changes require the item's dedicated editing workflow. Keep the saved values for read-only fields.")
    if not allowed:
        # Atomic reviews retain read-only siblings as revision-checked no-ops.
        # They cannot introduce structural changes or regenerate opaque content.
        if allow_unchanged and not changed:
            return model_cls.model_validate(normalized).model_dump()
        raise HTTPException(422, "This item type does not support reviewed recovery yet. Export the draft to preserve your work.")
    for field in ("title", "name"):
        if model_cls is CaptureItem and field == "title":
            continue
        if field in changed and (not isinstance(normalized[field], str) or not normalized[field].strip()):
            raise HTTPException(422, f"{field} cannot be blank.")
    if model_cls is CaptureItem:
        if existing.archived_at is not None and "category_id" in changed:
            raise HTTPException(409, "Restore the archived Capture before changing its category.")
        from backend.schemas.capture import UpdateCaptureRequest
        from pydantic import ValidationError
        try:
            validated = UpdateCaptureRequest.model_validate({key: normalized[key] for key in allowed if key in changed})
        except ValidationError as exc:
            raise HTTPException(422, "Enter valid Capture text, category and color.") from exc
        if not normalized['title'].strip() and not normalized['body'].strip():
            raise HTTPException(422, "Add a title or content before saving this capture.")
        if "category_id" in changed and validated.category_id is not None:
            from backend.capture_tags import validate_capture_category
            await validate_capture_category(db, user_id, existing.vault_id, validated.category_id)
        normalized.update(validated.model_dump(mode="json", exclude_unset=True))
    if model_cls is Quest:
        from backend.quest_completion_effects import guard_unreviewed_reopen
        await guard_unreviewed_reopen(db, existing, normalized["status"])
        from backend.api.v1.quests import _validate_status, _validate_priority, _validate_energy_level, _validate_estimate_minutes, _validate_local_date, _parse_datetime, _parse_rrule, _ensure_collection_in_vault
        _validate_status(normalized["status"])
        _validate_priority(normalized["priority"])
        for key in ("start_date", "due_date"):
            if key in changed and normalized.get(key) is not None:
                _parse_datetime(normalized[key], key)
        for key, validator in (("energy_level", _validate_energy_level), ("estimate_minutes", _validate_estimate_minutes), ("my_day_date", _validate_local_date), ("rrule", _parse_rrule)):
            if normalized.get(key) is not None:
                validator(normalized[key])
        if normalized.get("collection_id"):
            await _ensure_collection_in_vault(db, UUID(normalized["collection_id"]), vault.id)
        normalized["completed_at"] = utc_now().isoformat() if normalized["status"] == "done" and existing.status != "done" else None if normalized["status"] != "done" else existing.completed_at
    if model_cls.__name__ in {"Quest", "QuestCollection", "QuestSubtask"}:
        from backend.quest_ordering import validate_rank_write
        validate_rank_write(existing, normalized)
    if model_cls is CanvasNode:
        if normalized["width"] <= 0 or normalized["height"] <= 0:
            raise HTTPException(422, "Canvas object dimensions must be positive.")
    if model_cls is Block or model_cls is CanvasNode:
        import hashlib
        normalized["content_hash"] = hashlib.sha256(normalized["content"].encode()).hexdigest()
    # Convert date/time/UUID fields using the model before assigning ORM attributes.
    return model_cls.model_validate(normalized).model_dump()


async def after_recovery_write(db: AsyncSession, record, previous_status: str | None):
    if isinstance(record, Quest):
        from backend.api.v1.quests import _refresh_quest_notification_payload
        now = utc_now()
        if record.status == "done" and previous_status != "done":
            from backend.quest_completion_effects import finish_default_transition
            vault = await db.get(Vault, record.vault_id)
            await finish_default_transition(db, record, previous_status or 'todo', vault.user_id)
        await _refresh_quest_notification_payload(db, record, now)
