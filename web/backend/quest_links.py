"""Sync must enforce the same Quest relationship and file authority as REST."""
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Quest, QuestAttachment, Vault
from backend.schemas.sync import QuestLinkRevisions


async def validate_synced_attachment(db: AsyncSession, existing: QuestAttachment | None,
    payload: dict, user_id: UUID, *, deleting: bool = False,
    link_revisions: QuestLinkRevisions | None = None) -> None:
    from backend.api.v1.quest_attachments import (
        LINK_MIME_TYPE, LINK_STORAGE_PREFIX, LINK_UPLOAD_STATUS,
        _parse_link_storage_key, _resolve_link_target,
    )

    if 'is_deleted' in payload and type(payload['is_deleted']) is not bool:
        raise HTTPException(422, 'is_deleted must be a boolean.')
    try:
        parent_id = UUID(str(payload.get('quest_id', existing.quest_id if existing else None)))
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, 'A valid parent Quest is required.') from exc
    if existing is not None and existing.quest_id != parent_id:
        raise HTTPException(422, 'Attachments cannot move between tasks.')
    deleting = deleting or payload.get('is_deleted') is True
    quest = (await db.execute(select(Quest).join(Vault, Vault.id == Quest.vault_id).where(
        Quest.id == parent_id, Vault.user_id == user_id, Vault.is_deleted.is_(False),
        Vault.vault_type == 'cloud',
    ).with_for_update(of=Quest))).scalar_one_or_none()
    if quest is None or quest.is_deleted and not deleting:
        raise HTTPException(404, 'The original cloud task is unavailable. Restore it through Trash first.')
    if link_revisions is not None:
        if existing is not None or deleting:
            raise HTTPException(422, 'Reviewed link revisions apply only to a new relationship.')
        if quest.hlc_timestamp != link_revisions.quest_hlc:
            raise HTTPException(409, 'The original task changed. Review its current version before creating the link.')
    if existing is not None and existing.user_id != user_id:
        raise HTTPException(404, 'Attachment is unavailable.')
    if existing is not None and existing.is_deleted and not deleting:
        raise HTTPException(409, 'This attachment is deleted. Add a new link instead of restoring it implicitly.')

    # The parent and object reference are immutable, including in tombstone payloads.
    for field in ('storage_key', 'mime_type'):
        if existing is not None and payload.get(field, getattr(existing, field)) != getattr(existing, field):
            raise HTTPException(422, 'An attachment reference cannot be changed. Add a new attachment instead.')
    payload['user_id'] = str(user_id)
    if deleting:
        payload['is_deleted'] = True
        return

    mime = payload.get('mime_type', existing.mime_type if existing else None)
    if mime != LINK_MIME_TYPE:
        if link_revisions is not None:
            raise HTTPException(422, 'Reviewed link revisions cannot authorize a file upload.')
        if existing is None:
            raise HTTPException(422, 'Cloud files must be created through the authorized upload workflow.')
        for field in ('filename', 'size_bytes'):
            if payload.get(field, getattr(existing, field)) != getattr(existing, field):
                raise HTTPException(422, 'File metadata cannot be replaced through sync.')
        state = payload.get('upload_status', existing.upload_status)
        if state not in {'pending_upload', 'cloud_r2'} or existing.upload_status == 'cloud_r2' and state != 'cloud_r2':
            raise HTTPException(422, 'Invalid cloud file upload state.')
        return

    key = payload.get('storage_key', existing.storage_key if existing else None)
    parsed = _parse_link_storage_key(key) if isinstance(key, str) else None
    try:
        target_id = UUID(parsed[1]) if parsed else None
    except (ValueError, TypeError):
        target_id = None
    if parsed is None or target_id is None or key != f'{LINK_STORAGE_PREFIX}{parsed[0]}/{target_id}':
        raise HTTPException(422, 'A canonical linked entity reference is required.')
    if payload.get('upload_status', LINK_UPLOAD_STATUS) != LINK_UPLOAD_STATUS or payload.get('size_bytes', 0) != 0:
        raise HTTPException(422, 'A linked item is not a file upload.')
    title = await _resolve_link_target(parsed[0], target_id, quest, db,
        expected_revision=link_revisions.target_hlc if link_revisions else None)
    duplicate = (await db.execute(select(QuestAttachment.id).where(
        QuestAttachment.quest_id == parent_id, QuestAttachment.user_id == user_id,
        QuestAttachment.storage_key == key, QuestAttachment.is_deleted.is_(False),
    ))).scalars().all()
    if any(item != (existing.id if existing else None) for item in duplicate):
        raise HTTPException(409, 'This item is already linked. Refresh the task instead of creating another link.')
    payload.update(filename=title, size_bytes=0, upload_status=LINK_UPLOAD_STATUS)
