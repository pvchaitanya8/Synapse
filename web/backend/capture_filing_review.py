"""Read a filing's current cloud cohort without importing or replaying retained work."""
import hashlib
import json
import re
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import batch_operation_hash, operation_hash
from backend.db.models import Block, BrowserOperationReceipt, CaptureItem, Page, Quest, Vault
from backend.schemas.capture import CaptureFilingReviewResponse
from backend.schemas.sync import PushRequest

MAX_REVIEW_BYTES = 4 * 1024 * 1024
HLC = re.compile(r'[0-9]{13}:[0-9]{6}:[^:\s]+')


def filing_manifest(capture_id: UUID, user_id: UUID, body: PushRequest) -> tuple[UUID, list[dict]]:
    from backend.api.v1.sync import _normalize_entity_type, _parse_payload
    if len(body.model_dump_json().encode('utf-8')) > MAX_REVIEW_BYTES:
        raise HTTPException(413, 'The retained filing is too large for cloud inspection. Keep or export it.')
    if not body.atomic or len(body.items) not in {2, 3} or not body.operation_id:
        raise HTTPException(422, 'Inspection requires the original complete atomic Capture filing.')
    try:
        operation_id = UUID(body.operation_id)
        identities = [UUID(item.entity_id) for item in body.items]
        outbox_ids = [UUID(item.id) for item in body.items]
        if len(set(identities)) != len(identities) or len(set(outbox_ids)) != len(outbox_ids) \
                or operation_id in outbox_ids:
            raise ValueError('duplicate identities')
        values = [dict(_parse_payload(item.payload)) for item in body.items]
        json.dumps(values, allow_nan=False)
        root = body.items[0]
        source = values[0]
        vault_id = UUID(str(source.get('vault_id')))
        target_type = source.get('triaged_to_type')
        kinds = ['capture_item', 'page', 'block'] if target_type == 'page' else ['capture_item', 'quest']
        if identities[0] != capture_id or UUID(str(source.get('user_id'))) != user_id \
                or target_type not in {'page', 'quest'} or source.get('is_triaged') is not True \
                or source.get('is_deleted') is not False or root.operation != 'TRIAGE_CAPTURE' \
                or [_normalize_entity_type(item.entity_type) for item in body.items] != kinds \
                or UUID(str(source.get('triaged_to_id'))) != identities[1] \
                or not isinstance(root.expected_hlc, str) \
                or not HLC.fullmatch(root.expected_hlc):
            raise ValueError('invalid source')
        for index, (item, value) in enumerate(zip(body.items, values)):
            if UUID(str(value.get('id'))) != identities[index] \
                    or 'expected_hlc' not in item.model_fields_set or item.recovery \
                    or item.link_revisions is not None \
                    or not HLC.fullmatch(item.hlc_timestamp) \
                    or value.get('hlc_timestamp') != item.hlc_timestamp:
                raise ValueError('invalid member')
            if index and (item.operation != 'UPSERT' or item.expected_hlc is not None):
                raise ValueError('destination is not new')
        if UUID(str(values[1].get('vault_id'))) != vault_id \
                or (target_type == 'page' and UUID(str(values[2].get('page_id'))) != identities[1]):
            raise ValueError('retargeted destination')
    except (ValueError, TypeError, AttributeError, KeyError) as exc:
        raise HTTPException(422, 'Inspection requires the original filing identities, scope and revisions.') from exc
    return vault_id, values


def _row(model, *conditions):
    return select(func.to_jsonb(model.__table__.table_valued())).where(*conditions).scalar_subquery()


async def read_capture_filing_review(db: AsyncSession, capture_id: UUID, user_id: UUID,
                                    body: PushRequest) -> CaptureFilingReviewResponse:
    """One PostgreSQL statement supplies rows, tombstones and account receipts together."""
    from backend.api.v1.capture import _to_capture_response
    from backend.api.v1.pages import _to_page_response
    from backend.api.v1.blocks import _to_block_response
    from backend.api.v1.quests import _to_quest_response

    vault_id, requested = filing_manifest(capture_id, user_id, body)
    target_id = UUID(body.items[1].entity_id)
    kind = requested[0]['triaged_to_type']
    receipt_key = f'batch:{hashlib.sha256(body.operation_id.encode()).hexdigest()}'
    receipt_ids = [receipt_key, *[item.id for item in body.items]]
    receipt_rows = select(func.coalesce(func.jsonb_agg(func.to_jsonb(
        BrowserOperationReceipt.__table__.table_valued())), func.jsonb_build_array())).where(
            BrowserOperationReceipt.user_id == user_id,
            BrowserOperationReceipt.operation_id.in_(receipt_ids)).scalar_subquery()
    # RLS remains active. Visible wrong-vault membership is rejected below, not
    # returned as absence or content belonging to the submitted manifest.
    statement = select(
        _row(Vault, Vault.id == vault_id, Vault.user_id == user_id,
             Vault.vault_type == 'cloud', Vault.is_deleted.is_(False)),
        _row(CaptureItem, CaptureItem.id == capture_id, CaptureItem.user_id == user_id),
        _row(Page, Page.id == target_id) if kind == 'page' else _row(Page, Page.id.is_(None)),
        _row(Block, Block.id == UUID(body.items[2].entity_id)) if kind == 'page' else _row(Block, Block.id.is_(None)),
        _row(Quest, Quest.id == target_id) if kind == 'quest' else _row(Quest, Quest.id.is_(None)),
        receipt_rows,
    )
    vault, source, page, block, quest, receipts = (await db.execute(statement)).one()
    if vault is None:
        raise HTTPException(404, 'The original cloud vault is unavailable for filing inspection.')
    if any(row and str(row.get('vault_id')) != str(vault_id) for row in (source, page, quest)) \
            or (block and str(block.get('page_id')) != str(target_id)):
        raise HTTPException(422, 'A saved filing member moved outside its original scope. No content was imported.')
    expected_hashes = {item.id: operation_hash(item) for item in body.items}
    expected_hashes[receipt_key] = batch_operation_hash(body)
    for receipt in receipts:
        if receipt['request_hash'] != expected_hashes[receipt['operation_id']]:
            raise HTTPException(409, 'This operation identity belongs to different content. Keep or export the original request.')
    acknowledged = any(receipt['operation_id'] == receipt_key for receipt in receipts)
    if acknowledged and len(receipts) != len(receipt_ids):
        raise HTTPException(409, 'The filing receipt set is incomplete. Keep the original request for inspection.')
    reason = None
    if not acknowledged and receipts:
        reason = 'Only part of this filing has a receipt. The original cohort needs review; do not replay it.'
    elif not source or source['is_deleted']:
        reason = 'The original Capture is missing or in Trash. Inspection does not restore it.'
    elif not acknowledged and source['is_triaged']:
        reason = 'The Capture was already filed by another operation. Keep its current destination.'
    elif not acknowledged and (page or block or quest):
        reason = 'A proposed destination identity already exists. Review it before preparing another filing.'
    unavailable = not acknowledged and reason is not None
    result = CaptureFilingReviewResponse(operation_id=body.operation_id, vault_id=str(vault_id),
        capture_id=str(capture_id), state='acknowledged' if acknowledged else 'unavailable' if unavailable else 'review',
        conflict=not acknowledged and bool(reason or source['hlc_timestamp'] != body.items[0].expected_hlc),
        reason=reason,
        capture=_to_capture_response(CaptureItem.model_validate(source)) if source else None,
        page=_to_page_response(Page.model_validate(page)) if page else None,
        block=_to_block_response(Block.model_validate(block)) if block else None,
        quest=_to_quest_response(Quest.model_validate(quest)) if quest else None)
    if len(result.model_dump_json().encode('utf-8')) > MAX_REVIEW_BYTES:
        raise HTTPException(413, 'Saved filing content is too large for inspection. Keep or export the retained request.')
    return result
