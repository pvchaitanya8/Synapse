"""Revision-checked, all-or-nothing page snapshot restoration over sync.

The backup is the first batch member. Its metadata binds the reviewed page,
source version and complete active block set. This is not a generic recovery
merge: opaque block content/properties are copied as whole fields.
"""
import hashlib
import json
import re
from datetime import datetime, timezone
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator
from sqlalchemy import func, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Block, BrowserOperationReceipt, Page, PageVersion, Vault
from backend.schemas.page_versions import PageRestorePreviewResponse, PageRestoreRecoveryResponse, PageRestoreReviewResponse
from backend.schemas.sync import PushRequest, SyncOutboxItem

HLC_PATTERN = r'^\d{13}:\d{6}:[^:\s]+$'
MAX_RESTORE_BLOCKS = 5000


class PageRestoreMetadata(BaseModel):
    model_config = ConfigDict(extra='forbid')

    version: StrictInt = Field(ge=1, le=1)
    page_id: UUID
    page_hlc: str = Field(pattern=HLC_PATTERN, max_length=128)
    source_version_id: UUID
    source_hlc: str = Field(pattern=HLC_PATTERN, max_length=128)
    block_revisions: dict[UUID, str] = Field(max_length=MAX_RESTORE_BLOCKS)

    @field_validator('block_revisions')
    @classmethod
    def valid_block_revisions(cls, values: dict[UUID, str]) -> dict[UUID, str]:
        if any(len(value) > 128 or not re.fullmatch(HLC_PATTERN, value) for value in values.values()):
            raise ValueError('Block revisions must be valid HLCs.')
        return values


def _payload(item: SyncOutboxItem) -> dict:
    try:
        value = json.loads(item.payload) if isinstance(item.payload, str) else item.payload
    except ValueError as exc:
        raise HTTPException(422, 'Page restore payloads must contain valid JSON objects.') from exc
    if not isinstance(value, dict):
        raise HTTPException(422, 'Page restore payloads must be objects.')
    return value


def _snapshot(value: str, page_id: UUID) -> list[dict]:
    from backend.api.v1.page_versions import MAX_VERSION_SNAPSHOT_BYTES
    if not isinstance(value, str) or len(value.encode('utf-8')) > MAX_VERSION_SNAPSHOT_BYTES:
        raise HTTPException(422, 'Page snapshot is unavailable or too large to restore.')
    try:
        rows = json.loads(value)
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, 'This legacy snapshot needs export and manual recovery.') from exc
    if not isinstance(rows, list) or len(rows) > MAX_RESTORE_BLOCKS:
        raise HTTPException(422, 'This snapshot is not a supported block list.')
    seen: set[UUID] = set()
    for row in rows:
        if not isinstance(row, dict):
            raise HTTPException(422, 'Snapshot blocks must retain their saved identities.')
        if set(row) - set(Block.model_fields):
            raise HTTPException(422, 'Unrecognized snapshot fields are read-only. Export this version for manual recovery.')
        try:
            block_id = UUID(str(row.get('id')))
            if 'page_id' in row and UUID(str(row['page_id'])) != page_id:
                raise ValueError('wrong page')
        except (ValueError, TypeError) as exc:
            raise HTTPException(422, 'This snapshot has missing or invalid block identities.') from exc
        if block_id in seen or row.get('is_deleted', False) is not False:
            raise HTTPException(422, 'Snapshot block identities must be unique and active.')
        if not isinstance(row.get('block_type'), str) or not row['block_type'].strip():
            raise HTTPException(422, 'This snapshot has an unsupported block description.')
        if not isinstance(row.get('content'), str) or row.get('properties') is not None and not isinstance(row['properties'], str):
            raise HTTPException(422, 'Snapshot content and properties must be retained as whole text fields.')
        seen.add(block_id)
    return rows


def _body_fields(row: dict) -> tuple:
    if not isinstance(row.get('block_type'), str) or not isinstance(row.get('content'), str):
        raise HTTPException(422, 'Restored blocks must include their whole-field content and type.')
    return row['block_type'], row['content'], row.get('properties')


def _immutable_block_fields(payload: dict, saved: Block) -> None:
    for name in ('id', 'page_id'):
        if name in payload and UUID(str(payload[name])) != getattr(saved, name):
            raise HTTPException(422, f'Page restore cannot change a block {name}.')
    if 'created_at' in payload:
        try:
            created_at = datetime.fromisoformat(payload['created_at'])
        except (ValueError, TypeError) as exc:
            raise HTTPException(422, 'Page restore requires the original block creation time.') from exc
        if created_at.tzinfo is not None:
            created_at = created_at.astimezone(timezone.utc).replace(tzinfo=None)
        if created_at != saved.created_at:
            raise HTTPException(422, 'Page restore cannot change a block created_at.')


def _backup_matches(row: dict, saved: Block) -> bool:
    if set(row) != set(Block.model_fields):
        return False
    validated = Block.model_validate(row)
    # Native JSON uses timezone offsets; PostgreSQL stores naive UTC timestamps.
    for field in ('created_at', 'updated_at'):
        value = getattr(validated, field)
        if value.tzinfo is not None:
            setattr(validated, field, value.astimezone(timezone.utc).replace(tzinfo=None))
    return validated.model_dump() == saved.model_dump()


async def _authorized_page(db: AsyncSession, page_id: UUID, user_id: UUID) -> Page:
    page = (await db.execute(select(Page).join(Vault, Vault.id == Page.vault_id).where(
        Page.id == page_id, Page.is_deleted.is_(False), Vault.user_id == user_id,
        Vault.vault_type == 'cloud', Vault.is_deleted.is_(False),
    ).with_for_update(of=Page).execution_options(populate_existing=True))).scalar_one_or_none()
    if page is None:
        raise HTTPException(404, 'The original cloud page is unavailable. Use Trash to restore deleted pages.')
    return page


async def read_page_restore_preview(db: AsyncSession, page_id: UUID, version_id: UUID, user_id: UUID) -> PageRestorePreviewResponse:
    from backend.api.v1.blocks import _to_block_response
    from backend.api.v1.pages import _to_page_response
    from backend.api.v1.page_versions import _to_page_version_response
    page = await _authorized_page(db, page_id, user_id)
    source = (await db.execute(select(PageVersion).where(PageVersion.id == version_id)
        .with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if source is None or source.is_deleted or source.page_id != page.id:
        raise HTTPException(404, 'The selected page version is unavailable.')
    unavailable_reason = None
    try:
        desired = _snapshot(source.content_snapshot, page.id)
    except HTTPException as exc:
        unavailable_reason = str(exc.detail)
        desired = []
    target_ids = {UUID(row['id']) for row in desired}
    blocks = (await db.execute(select(Block).where(Block.page_id == page.id,
        or_(Block.is_deleted.is_(False), Block.id.in_(target_ids)))
        .order_by(Block.ordering_index, Block.id))).scalars().all()
    highest = (await db.execute(select(func.max(PageVersion.version_number)).where(PageVersion.page_id == page.id))).scalar_one_or_none()
    return PageRestorePreviewResponse(page=_to_page_response(page), source=_to_page_version_response(source),
        blocks=[_to_block_response(block) for block in blocks], next_version_number=(highest or 0) + 1,
        snapshot_supported=unavailable_reason is None, unavailable_reason=unavailable_reason)


def _review_context(page_id: UUID, version_id: UUID, body: PushRequest) -> PageRestoreMetadata:
    if not body.atomic or not body.operation_id or len(body.operation_id) > 128 or not 1 <= len(body.items) <= MAX_RESTORE_BLOCKS * 2 + 1:
        raise HTTPException(422, 'Restore review requires the complete original operation.')
    root = body.items[0]
    if root.operation != 'RESTORE_PAGE' or root.entity_type != 'page_version' or any(
        item.operation == 'RESTORE_PAGE' or item.entity_type != 'block' for item in body.items[1:]
    ):
        raise HTTPException(422, 'Restore review requires its original backup-first request.')
    try:
        metadata = PageRestoreMetadata.model_validate(_payload(root).get('_page_restore'))
    except ValueError as exc:
        raise HTTPException(422, 'The original restore review context is invalid.') from exc
    if metadata.page_id != page_id or metadata.source_version_id != version_id:
        raise HTTPException(422, 'This operation belongs to a different Page or source version.')
    # Even read-only requests must not let opaque JSON strings break receipt hashing.
    for item in body.items:
        _payload(item)
    return metadata


async def _recovery_page(db: AsyncSession, page_id: UUID, user_id: UUID) -> Page:
    page = (await db.execute(select(Page).join(Vault, Vault.id == Page.vault_id).where(
        Page.id == page_id, Vault.user_id == user_id, Vault.vault_type == 'cloud',
        Vault.is_deleted.is_(False),
    ).with_for_update(of=Page).execution_options(populate_existing=True))).scalar_one_or_none()
    if page is None:
        raise HTTPException(404, 'The original cloud Page is unavailable. Export or discard this request.')
    return page


async def _acknowledged(db: AsyncSession, user_id: UUID, body: PushRequest) -> bool:
    from backend.browser_operations import batch_operation_hash
    receipt_key = f'batch:{hashlib.sha256(body.operation_id.encode()).hexdigest()}'
    receipt = (await db.execute(select(BrowserOperationReceipt).where(
        BrowserOperationReceipt.user_id == user_id, BrowserOperationReceipt.operation_id == receipt_key,
    ))).scalar_one_or_none()
    if receipt is not None:
        if receipt.request_hash != batch_operation_hash(body):
            raise HTTPException(409, 'This operation ID already belongs to different content. Export the original request.')
        return True
    return False


async def read_page_restore_review(db: AsyncSession, page_id: UUID, version_id: UUID,
                                  user_id: UUID, body: PushRequest) -> PageRestoreReviewResponse:
    """Inspect exact account receipts before current revisions; never apply a restore."""
    metadata = _review_context(page_id, version_id, body)
    page = await _recovery_page(db, page_id, user_id)
    if await _acknowledged(db, user_id, body):
        return PageRestoreReviewResponse(state='acknowledged')
    if page.is_deleted:
        return PageRestoreReviewResponse(state='unavailable', reason='The original Page is in Trash. Restore it before reviewing this request.')
    try:
        preview = await read_page_restore_preview(db, page_id, version_id, user_id)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        return PageRestoreReviewResponse(state='unavailable', reason=str(exc.detail))
    if not preview.snapshot_supported:
        return PageRestoreReviewResponse(state='unavailable', reason=preview.unavailable_reason)
    manifest = {UUID(block.id): block.hlc_timestamp for block in preview.blocks if not block.is_deleted}
    conflict = (preview.page.hlc_timestamp != metadata.page_hlc or preview.source.hlc_timestamp != metadata.source_hlc
        or manifest != metadata.block_revisions or preview.next_version_number != _payload(body.items[0]).get('version_number'))
    return PageRestoreReviewResponse(state='review', preview=preview, conflict=conflict)


async def read_page_restore_recovery(db: AsyncSession, page_id: UUID, version_id: UUID,
                                    user_id: UUID, body: PushRequest) -> PageRestoreRecoveryResponse:
    """Hold the Page writer lock while reading current rows and explicit absences."""
    from backend.api.v1.blocks import _to_block_response
    from backend.api.v1.pages import _to_page_response
    from backend.api.v1.page_versions import _to_page_version_response
    _review_context(page_id, version_id, body)
    root = body.items[0]
    try:
        block_ids = {UUID(item.entity_id) for item in body.items[1:]}
        version_ids = {version_id, UUID(root.entity_id)}
        if len(block_ids) != len(body.items) - 1 or len(version_ids) != 2:
            raise ValueError('duplicate identities')
        for item in body.items:
            payload = _payload(item)
            if UUID(str(payload.get('id'))) != UUID(item.entity_id) or UUID(str(payload.get('page_id'))) != page_id:
                raise ValueError('wrong membership')
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(422, 'Recovery members must keep their original unique Page identities.') from exc
    if root.expected_hlc is not None or any(
        item.operation not in {'UPSERT', 'DELETE'} for item in body.items[1:]
    ) or any('expected_hlc' not in item.model_fields_set or item.recovery or item.link_revisions is not None for item in body.items):
        raise HTTPException(422, 'Recovery requires the original reviewed restore, not generic recovery edits.')
    page = await _recovery_page(db, page_id, user_id)
    acknowledged = await _acknowledged(db, user_id, body)
    # Query IDs separately to reject visible foreign membership without returning it.
    for model, ids in ((Block, block_ids), (PageVersion, version_ids)):
        foreign = (await db.execute(select(model.id).where(model.id.in_(ids), model.page_id != page_id))).first()
        if foreign is not None:
            raise HTTPException(422, 'A recovery member belongs to a different Page.')
    blocks = (await db.execute(select(Block).where(Block.page_id == page_id,
        or_(Block.is_deleted.is_(False), Block.id.in_(block_ids)))
        .order_by(Block.ordering_index, Block.id).limit(MAX_RESTORE_BLOCKS * 2 + 1))).scalars().all()
    if len(blocks) > MAX_RESTORE_BLOCKS * 2 or sum(not block.is_deleted for block in blocks) > MAX_RESTORE_BLOCKS:
        raise HTTPException(413, 'The current Page is too large for safe recovery. Keep or export the retained request.')
    versions = (await db.execute(select(PageVersion).where(PageVersion.page_id == page_id,
        PageVersion.id.in_(version_ids)).order_by(PageVersion.id))).scalars().all()
    highest = (await db.execute(select(func.max(PageVersion.version_number)).where(PageVersion.page_id == page_id))).scalar_one_or_none()
    saved_block_ids = {block.id for block in blocks}
    saved_version_ids = {version.id for version in versions}
    result = PageRestoreRecoveryResponse(operation_id=body.operation_id, acknowledged=acknowledged,
        page=_to_page_response(page), blocks=[_to_block_response(block) for block in blocks],
        block_revisions={str(block.id): block.hlc_timestamp for block in blocks if not block.is_deleted},
        missing_block_ids=sorted(str(identity) for identity in block_ids - saved_block_ids),
        versions=[_to_page_version_response(version) for version in versions],
        missing_version_ids=sorted(str(identity) for identity in version_ids - saved_version_ids),
        next_version_number=(highest or 0) + 1)
    if len(result.model_dump_json().encode('utf-8')) > 8 * 1024 * 1024:
        raise HTTPException(413, 'The current Page is too large for safe recovery. Keep or export the retained request.')
    return result


async def validate_page_restore_batch(db: AsyncSession, body: PushRequest, user_id: UUID) -> dict[UUID, Block] | None:
    roots = [item for item in body.items if item.operation.upper() == 'RESTORE_PAGE']
    marked = [item for item in body.items if '_page_restore' in _payload(item)] if roots else []
    if not roots:
        # Metadata cannot grant restore privileges without the dedicated operation.
        for item in body.items:
            value = json.loads(item.payload) if isinstance(item.payload, str) else item.payload
            if isinstance(value, dict) and '_page_restore' in value:
                raise HTTPException(422, 'Page restore requires its dedicated atomic operation.')
        return
    if not body.atomic or len(roots) != 1 or len(marked) != 1 or body.items[0] is not roots[0] or marked[0] is not roots[0]:
        raise HTTPException(422, 'Page restore requires one backup-first atomic batch.')
    root = roots[0]
    if root.entity_type != 'page_version' or root.expected_hlc is not None:
        raise HTTPException(422, 'Page restore must create a new backup version.')
    if any('expected_hlc' not in item.model_fields_set or item.recovery for item in body.items):
        raise HTTPException(422, 'Page restore requires reviewed revisions, not generic recovery writes.')
    if any(item.link_revisions is not None for item in body.items):
        raise HTTPException(422, 'Quest link review context cannot authorize a Page restore.')
    item_ids = [item.id for item in body.items]
    if len(set(item_ids)) != len(item_ids) or any(not value or len(value) > 128 or value.startswith('batch:') for value in item_ids):
        raise HTTPException(422, 'Page restore requires unique item operation IDs outside the reserved batch namespace.')
    backup = _payload(root)
    if set(backup) - set(PageVersion.model_fields) - {'_page_restore'}:
        raise HTTPException(422, 'Unrecognized backup fields cannot be written by a restore.')
    metadata = PageRestoreMetadata.model_validate(backup.get('_page_restore'))
    if any(not isinstance(revision, str) or len(revision) > 128 or not re.fullmatch(HLC_PATTERN, revision)
           for revision in metadata.block_revisions.values()):
        raise HTTPException(422, 'Page restore block revisions must be valid HLCs.')
    page = await _authorized_page(db, metadata.page_id, user_id)
    if page.hlc_timestamp != metadata.page_hlc:
        raise HTTPException(409, 'The page changed. Review the newer saved page before restoring.')
    source = (await db.execute(select(PageVersion).where(PageVersion.id == metadata.source_version_id)
        .with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if source is None or source.is_deleted or source.page_id != page.id:
        raise HTTPException(404, 'The selected page version is unavailable.')
    if source.hlc_timestamp != metadata.source_hlc:
        raise HTTPException(409, 'The source version changed. Review it again before restoring.')
    desired = _snapshot(source.content_snapshot, page.id)
    target_ids = {UUID(row['id']) for row in desired}
    blocks = (await db.execute(select(Block).where(Block.page_id == page.id,
        or_(Block.is_deleted.is_(False), Block.id.in_(target_ids))).order_by(Block.id)
        .with_for_update().execution_options(populate_existing=True))).scalars().all()
    active = {block.id: block for block in blocks if not block.is_deleted}
    if {block_id: block.hlc_timestamp for block_id, block in active.items()} != metadata.block_revisions:
        raise HTTPException(409, 'The page blocks changed. Review the complete saved page before restoring.')
    if UUID(str(backup.get('id'))) != UUID(root.entity_id) or UUID(str(backup.get('page_id'))) != page.id:
        raise HTTPException(422, 'The backup must belong to the reviewed page.')
    if backup.get('is_deleted') is not False or backup.get('created_by') != 'auto' or backup.get('title') != page.title:
        raise HTTPException(422, 'Page restore must retain a complete automatic backup of the current page.')
    if await db.get(PageVersion, UUID(root.entity_id)) is not None:
        raise HTTPException(409, 'This backup identity already exists. Retry the original operation instead.')
    highest = (await db.execute(select(func.max(PageVersion.version_number)).where(PageVersion.page_id == page.id))).scalar_one_or_none()
    if type(backup.get('version_number')) is not int or backup['version_number'] != (highest or 0) + 1:
        raise HTTPException(409, 'Page history changed. Review it again before restoring.')
    backup_rows = _snapshot(backup.get('content_snapshot'), page.id)
    if len(backup_rows) != len(active):
        raise HTTPException(422, 'The backup must include every current block.')
    if [UUID(row['id']) for row in backup_rows] != [block.id for block in sorted(active.values(), key=lambda block: (block.ordering_index, str(block.id)))]:
        raise HTTPException(422, 'The backup must preserve the complete saved block order.')
    for row in backup_rows:
        saved = active.get(UUID(row['id']))
        if saved is None or not _backup_matches(row, saved):
            raise HTTPException(422, 'The backup must match the complete saved page, without altering opaque fields.')
    targets = {UUID(row['id']): row for row in desired}
    expected_ids = set(active) | set(targets)
    members = body.items[1:]
    if len(members) != len(expected_ids) or {UUID(item.entity_id) for item in members} != expected_ids:
        raise HTTPException(422, 'Page restore must write exactly the reviewed replacement and its tombstones.')
    saved_by_id = {block.id: block for block in blocks}
    absent_ids = set(targets) - set(saved_by_id)
    foreign_ids = set((await db.execute(select(Block.id).where(Block.id.in_(absent_ids))))
        .scalars().all()) if absent_ids else set()
    ranks: dict[UUID, str] = {}
    for item in members:
        if item.entity_type != 'block' or item.operation not in {'UPSERT', 'DELETE'}:
            raise HTTPException(422, 'Only the backup and this page blocks may be written by a restore.')
        block_id = UUID(item.entity_id)
        payload = _payload(item)
        if set(payload) - set(Block.model_fields):
            raise HTTPException(422, 'Unrecognized block fields are read-only during restore.')
        if UUID(str(payload.get('id'))) != block_id or UUID(str(payload.get('page_id'))) != page.id:
            raise HTTPException(422, 'Restored blocks must keep their saved page and identity.')
        saved = saved_by_id.get(block_id)
        if block_id in foreign_ids:
            raise HTTPException(422, 'A saved block identity belongs to another page.')
        if item.expected_hlc != (saved.hlc_timestamp if saved else None):
            raise HTTPException(409, 'A restored block changed. Review the saved page again.')
        if saved is not None:
            _immutable_block_fields(payload, saved)
        if block_id in targets:
            if 'properties' not in payload:
                raise HTTPException(422, 'Restored properties require an explicit whole-field value, including null.')
            if item.operation != 'UPSERT' or payload.get('is_deleted') is not False or _body_fields(payload) != _body_fields(targets[block_id]):
                raise HTTPException(422, 'The replacement must exactly match the selected snapshot.')
            rank = payload.get('ordering_index')
            if not isinstance(rank, str) or not rank.strip():
                raise HTTPException(422, 'Restored blocks need stable ordering.')
            ranks[block_id] = rank
        elif item.operation != 'DELETE' or payload.get('is_deleted') is not True or _body_fields(payload) != (saved.block_type, saved.content, saved.properties) or payload.get('ordering_index') != saved.ordering_index:
            raise HTTPException(422, 'Removed blocks must retain their saved content as tombstones.')
        if payload.get('content_hash') != hashlib.sha256(payload['content'].encode('utf-8')).hexdigest():
            raise HTTPException(422, 'Restored block content hashes must match their whole-field content.')
    ordered = [ranks[UUID(row['id'])] for row in desired]
    if ordered != sorted(set(ordered)):
        raise HTTPException(422, 'Restored ordering must preserve the selected snapshot sequence.')
    return saved_by_id
