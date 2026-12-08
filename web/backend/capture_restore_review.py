"""Read the original restore's receipts and current source in one RLS-scoped snapshot."""
import hashlib
import json
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import batch_operation_hash, operation_hash
from backend.capture_filing_review import HLC, _row
from backend.db.models import BrowserOperationReceipt, CaptureItem, Vault
from backend.schemas.capture import CaptureItemResponse, CaptureRestoreReviewResponse
from backend.schemas.sync import PushRequest

MAX_REVIEW_BYTES = 4 * 1024 * 1024


def restore_manifest(capture_id: UUID, user_id: UUID, body: PushRequest) -> UUID:
    from backend.api.v1.sync import _normalize_entity_type, _parse_payload

    if len(body.model_dump_json().encode('utf-8')) > MAX_REVIEW_BYTES:
        raise HTTPException(413, 'The retained restore is too large for inspection. Keep or export it.')
    if not body.atomic or len(body.items) != 1 or not body.operation_id:
        raise HTTPException(422, 'Inspection requires the original atomic Capture restore.')
    try:
        member = body.items[0]
        value = dict(_parse_payload(member.payload))
        json.dumps(value, allow_nan=False)
        CaptureItemResponse.model_validate(value)
        operation_id, outbox_id = UUID(body.operation_id), UUID(member.id)
        vault_id = UUID(str(value.get('vault_id')))
        if operation_id in {outbox_id, capture_id, user_id, vault_id} \
                or UUID(member.entity_id) != capture_id or UUID(str(value.get('id'))) != capture_id \
                or UUID(str(value.get('user_id'))) != user_id \
                or _normalize_entity_type(member.entity_type) != 'capture_item' \
                or member.operation != 'RESTORE' or member.recovery or member.link_revisions is not None \
                or value.get('is_deleted') is not False or value.get('reminder_at') is not None \
                or 'expected_hlc' not in member.model_fields_set \
                or not isinstance(member.expected_hlc, str) or not HLC.fullmatch(member.expected_hlc) \
                or not HLC.fullmatch(member.hlc_timestamp) or value.get('hlc_timestamp') != member.hlc_timestamp \
                or member.hlc_timestamp <= member.expected_hlc:
            raise ValueError('invalid restore binding')
    except (ValueError, TypeError, AttributeError, KeyError) as exc:
        raise HTTPException(422, 'Inspection requires the original restore identities, scope and revisions.') from exc
    return vault_id


async def read_capture_restore_review(db: AsyncSession, capture_id: UUID, user_id: UUID,
                                     body: PushRequest) -> CaptureRestoreReviewResponse:
    vault_id = restore_manifest(capture_id, user_id, body)
    member = body.items[0]
    batch_key = f'batch:{hashlib.sha256(body.operation_id.encode()).hexdigest()}'
    hashes = {batch_key: batch_operation_hash(body), member.id: operation_hash(member)}
    receipts_query = select(func.coalesce(func.jsonb_agg(func.to_jsonb(
        BrowserOperationReceipt.__table__.table_valued())), func.jsonb_build_array())).where(
            BrowserOperationReceipt.user_id == user_id,
            BrowserOperationReceipt.operation_id.in_(list(hashes))).scalar_subquery()
    statement = select(
        _row(Vault, Vault.id == vault_id, Vault.user_id == user_id,
             Vault.vault_type == 'cloud', Vault.is_deleted.is_(False)),
        _row(CaptureItem, CaptureItem.id == capture_id, CaptureItem.user_id == user_id),
        receipts_query,
    )
    vault, source, receipts = (await db.execute(statement)).one()
    if vault is None:
        raise HTTPException(404, 'The original cloud vault is unavailable for restore inspection.')
    if source and str(source.get('vault_id')) != str(vault_id):
        raise HTTPException(422, 'The saved Capture moved outside its original scope. Nothing was imported.')
    if any(receipt['request_hash'] != hashes[receipt['operation_id']] for receipt in receipts):
        raise HTTPException(409, 'This restore identity belongs to different content. Keep the original request.')
    if receipts and len(receipts) != 2:
        raise HTTPException(409, 'The restore receipt set is incomplete. Keep the original request for inspection.')
    if source:
        CaptureItemResponse.model_validate(source)
        if not HLC.fullmatch(source['hlc_timestamp']):
            raise HTTPException(409, 'The saved Capture revision cannot be verified. Keep the original request.')
    acknowledged = len(receipts) == 2
    reason = None if source else 'The original Capture is unavailable. Inspection does not recreate it.'
    result = CaptureRestoreReviewResponse(operation_id=body.operation_id, vault_id=str(vault_id),
        capture_id=str(capture_id), state='acknowledged' if acknowledged else 'review' if source else 'unavailable',
        conflict=not acknowledged and bool(not source or not source['is_deleted']
                                          or source['hlc_timestamp'] != member.expected_hlc),
        reason=reason, capture=source)
    if len(result.model_dump_json().encode('utf-8')) > MAX_REVIEW_BYTES:
        raise HTTPException(413, 'The saved Capture is too large for inspection. Keep or export the retained request.')
    return result
