"""Explicit Capture restoration, separate from generic recovery edits."""
from uuid import UUID
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import CaptureItem
from backend.recovery import cloud_vault_for
from backend.capture_tags import require_capture_tag_move, validate_capture_category


async def validate_capture_restore(
    db: AsyncSession, existing: CaptureItem | None, payload: dict, user_id: UUID,
) -> None:
    if existing is None or not existing.is_deleted or payload.get('is_deleted') is not False:
        raise HTTPException(409, 'Only a deleted Capture can be restored. Refresh Trash.')
    if existing.user_id != user_id:
        raise HTTPException(404, 'This Capture is unavailable.')
    await cloud_vault_for(db, existing, user_id)
    # Restoration does not approve content, relationship, media or ownership edits.
    # Old reminders must stay off, including reminders already in the past.
    before = existing.model_dump(mode='json')
    allowed = {'is_deleted', 'reminder_at', 'hlc_timestamp', 'updated_at'}
    if payload.get('reminder_at') is not None or any(
        key not in allowed and value != before.get(key) for key, value in payload.items()
    ):
        raise HTTPException(422, 'Restore the saved Capture without changes. Set a new reminder after restore.')


async def normalized_capture_write(
    db: AsyncSession, existing: CaptureItem | None, payload: dict, user_id: UUID,
    entity_id: UUID, *, restoring: bool = False, revision_write: bool = False, triaging: bool = False,
) -> dict:
    """Keep UUIDs/datetimes typed before SQL writes and notification side effects."""
    if 'id' in payload and UUID(str(payload['id'])) != entity_id:
        raise HTTPException(422, 'The Capture identity does not match this request.')
    before = existing.model_dump() if existing is not None else {}
    record = CaptureItem.model_validate({**before, **payload, 'id': entity_id})
    category_changed = record.category_id != (existing.category_id if existing else None)
    if existing is not None and existing.archived_at is not None and category_changed:
        raise HTTPException(409, "Restore the archived Capture before changing its category.")
    vault_changed = existing is not None and record.vault_id != existing.vault_id
    if not revision_write and vault_changed:
        await require_capture_tag_move(db, entity_id, existing.vault_id)
    if record.category_id and (category_changed or vault_changed):
        await validate_capture_category(db, user_id, record.vault_id, record.category_id)
    for field, value in record.model_dump().items():
        if isinstance(value, datetime) and value.tzinfo is not None:
            setattr(record, field, value.astimezone(timezone.utc).replace(tzinfo=None))
    if restoring:
        unknown = set(payload) - CaptureItem.model_fields.keys()
        if unknown:
            raise HTTPException(422, 'Restore the saved Capture without changes.')
        await validate_capture_restore(db, existing, record.model_dump(mode='json'), user_id)
    elif revision_write:
        if existing is not None and existing.is_deleted:
            raise HTTPException(409, 'Restore this Capture through Trash before editing it')
        if existing is not None and record.vault_id != existing.vault_id:
            raise HTTPException(422, 'Captures cannot move between vaults through editing.')
        await cloud_vault_for(db, record, user_id)
        if not triaging and any(getattr(record, field) != (getattr(existing, field) if existing else
            False if field == 'is_triaged' else None) for field in ('is_triaged', 'triaged_to_type', 'triaged_to_id')):
            raise HTTPException(422, 'File Captures through the reviewed atomic filing workflow.')
    return record.model_dump()
