"""Transactional idempotency for revision-aware browser writes."""
import hashlib
import json
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import BrowserOperationReceipt
from backend.schemas.sync import PushRequest, SyncOutboxItem


def operation_hash(item: SyncOutboxItem) -> str:
    data = item.model_dump(mode="json", exclude={"id"})
    if data.get("link_revisions") is None:
        data.pop("link_revisions", None)
    if isinstance(data["payload"], str):
        data["payload"] = json.loads(data["payload"])
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def batch_operation_hash(request: PushRequest) -> str:
    data = request.model_dump(mode="json", exclude={"operation_id"})
    for item in data["items"]:
        if item.get("link_revisions") is None:
            item.pop("link_revisions", None)
        if isinstance(item["payload"], str):
            item["payload"] = json.loads(item["payload"])
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


async def existing_operation(db: AsyncSession, user_id: UUID, operation_id: str) -> BrowserOperationReceipt | None:
    # Serialize even before a receipt exists; row locks alone cannot lock a missing row.
    lock_key = int.from_bytes(hashlib.sha256(f"{user_id}:{operation_id}".encode()).digest()[:8], "big", signed=True)
    await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": lock_key})
    return (await db.execute(select(BrowserOperationReceipt).where(
        BrowserOperationReceipt.user_id == user_id,
        BrowserOperationReceipt.operation_id == operation_id,
    ))).scalar_one_or_none()


async def existing_operations(db: AsyncSession, user_id: UUID, operation_ids: list[str]) -> dict[str, BrowserOperationReceipt]:
    """Lock a homogeneous atomic cohort before reading missing/existing receipts."""
    keys = sorted({int.from_bytes(hashlib.sha256(f'{user_id}:{operation_id}'.encode()).digest()[:8],
        'big', signed=True) for operation_id in operation_ids})
    if not keys:
        return {}
    # One round trip, with deterministic acquisition order even before rows exist.
    await db.execute(text('SELECT pg_advisory_xact_lock(key) FROM '
        '(SELECT unnest(CAST(:keys AS bigint[])) AS key ORDER BY key) AS locks'), {'keys': keys})
    rows = (await db.execute(select(BrowserOperationReceipt).where(
        BrowserOperationReceipt.user_id == user_id, BrowserOperationReceipt.operation_id.in_(operation_ids),
    ))).scalars().all()
    return {row.operation_id: row for row in rows}
