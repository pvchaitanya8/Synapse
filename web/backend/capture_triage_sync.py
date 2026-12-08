"""Reviewed Capture filing through the shared atomic sync/receipt owner."""
import hashlib
from uuid import UUID

from fastapi import HTTPException
from sqlmodel import select

from backend.capture_restore import normalized_capture_write
from backend.db.models import Block, CaptureFiling, CaptureItem, Folder, Page, Quest, QuestCollection
from backend.recovery import cloud_vault_for


def filing_evidence(source: CaptureItem, vault_id: UUID, target_type: str, target_id: UUID) -> CaptureFiling:
    return CaptureFiling(
        capture_id=source.id, user_id=source.user_id, vault_id=vault_id,
        source_revision=source.hlc_timestamp, page_id=target_id if target_type == "page" else None,
        quest_id=target_id if target_type == "quest" else None,
    )


async def validate_capture_triage_batch(db, body, user_id) -> CaptureFiling | None:
    from backend.api.v1.sync import _normalize_entity_type, _parse_payload

    roots = [item for item in body.items if item.operation.upper() == 'TRIAGE_CAPTURE']
    if not roots:
        return None
    if not body.atomic or len(roots) != 1 or body.items[0] is not roots[0]:
        raise HTTPException(422, 'Capture filing requires one source in an atomic batch.')
    root = roots[0]
    if _normalize_entity_type(root.entity_type) != 'capture_item':
        raise HTTPException(422, 'Capture filing requires a Capture source.')
    from backend.browser_operations import existing_operations
    if await existing_operations(db, user_id, [item.id for item in body.items]):
        raise HTTPException(409, 'A filing member was already acknowledged. Retry the original complete operation.')
    source = (await db.execute(select(CaptureItem).where(CaptureItem.id == UUID(root.entity_id),
        CaptureItem.user_id == user_id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if source is None or source.is_deleted:
        raise HTTPException(404, 'This Capture is unavailable. Restore it through Trash before filing.')
    if source.archived_at is not None:
        raise HTTPException(409, 'Restore this Capture from Archive before filing.')
    if source.is_triaged or source.hlc_timestamp != root.expected_hlc:
        raise HTTPException(409, 'revision conflict: Capture changed or was already filed. Review the saved Capture.')
    vault = await cloud_vault_for(db, source, user_id)
    payload = dict(_parse_payload(root.payload))
    filed = await normalized_capture_write(db, source, payload, user_id, source.id,
        revision_write=True, triaging=True)
    changed = {'is_triaged', 'triaged_to_type', 'triaged_to_id', 'hlc_timestamp', 'updated_at'}
    before = source.model_dump()
    if any(value != before.get(key) for key, value in filed.items() if key not in changed):
        raise HTTPException(422, 'Filing must preserve the reviewed Capture. Save content changes before filing.')
    target_type = filed['triaged_to_type']
    target_id = filed['triaged_to_id']
    if filed['is_triaged'] is not True or target_type not in {'page', 'quest'} or target_id is None:
        raise HTTPException(422, 'Capture filing has an invalid destination.')
    types = ['capture_item', 'page', 'block'] if target_type == 'page' else ['capture_item', 'quest']
    if [_normalize_entity_type(item.entity_type) for item in body.items] != types \
            or len({item.entity_id for item in body.items}) != len(body.items):
        raise HTTPException(422, 'Capture filing contains missing, duplicate or unrelated items.')
    if any('expected_hlc' not in item.model_fields_set or item.recovery for item in body.items):
        raise HTTPException(422, 'Filing requires original revisions and cannot use generic recovery.')
    for item in body.items[1:]:
        if item.operation.upper() != 'UPSERT' or item.expected_hlc is not None:
            raise HTTPException(422, 'Capture destinations must be new items.')
    destination = body.items[1]
    target = dict(_parse_payload(destination.payload))
    model = Page if target_type == 'page' else Quest
    if UUID(destination.entity_id) != target_id or str(target.get('id')) != str(target_id) \
            or str(target.get('vault_id')) != str(source.vault_id) or target.get('is_deleted') is not False \
            or target.get('title') != (source.title.strip() or 'Untitled Capture'):
        raise HTTPException(422, 'The destination must match the reviewed Capture and cloud vault.')
    if await db.get(model, target_id) is not None:
        raise HTTPException(409, 'revision conflict: The destination already exists. Retry the original filing operation.')
    if target_type == 'page':
        folder_id = target.get('folder_id')
        if folder_id:
            folder = (await db.execute(select(Folder).where(Folder.id == UUID(str(folder_id)),
                Folder.vault_id == source.vault_id, Folder.is_deleted.is_(False)).with_for_update())).scalar_one_or_none()
            if folder is None:
                raise HTTPException(422, 'The destination folder is unavailable.')
        block_item = body.items[2]
        block = dict(_parse_payload(block_item.payload))
        if str(block.get('id')) != block_item.entity_id or str(block.get('page_id')) != str(target_id) \
                or block.get('is_deleted') is not False or block.get('block_type') != 'text' \
                or block.get('content') != source.body or block.get('properties') is not None \
                or block.get('content_hash') != hashlib.sha256(source.body.encode()).hexdigest() \
                or block.get('ordering_index') != 'a0':
            raise HTTPException(422, 'The destination Page must contain the reviewed Capture text.')
        if await db.get(Block, UUID(block_item.entity_id)) is not None:
            raise HTTPException(409, 'revision conflict: The destination Block already exists.')
    else:
        if target.get('description') != source.body or target.get('status') != 'backlog' \
                or target.get('priority') != 'none' or target.get('completed_at') is not None:
            raise HTTPException(422, 'The destination Quest must contain the reviewed Capture text.')
        collection_id = target.get('collection_id')
        if collection_id:
            collection = (await db.execute(select(QuestCollection).where(QuestCollection.id == UUID(str(collection_id)),
                QuestCollection.vault_id == source.vault_id, QuestCollection.is_deleted.is_(False)))).scalar_one_or_none()
            if collection is None:
                raise HTTPException(422, 'The destination collection is unavailable.')
    return filing_evidence(source, vault.id, target_type, target_id)
