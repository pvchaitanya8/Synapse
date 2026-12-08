"""Explicit, revision-checked series restore; no scheduling or content edits."""
import hashlib
import json
import time
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.api.v1.calendar_events import (
    RECURRENCE_EXCEPTION_PREFIX, _ensure_vault_exists, _parse_utc_response,
    _to_calendar_event_response, _validate_recurrence_edit_request,
    cancel_calendar_reminders, validate_synced_calendar_event,
)
from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, CalendarEvent, utc_now
from backend.db.session import get_db
from backend.schemas.calendar import (
    CalendarRestoreOccurrence, CalendarSeriesRestoreReview, RestoreCalendarSeriesRequest,
    RestoreCalendarSeriesResponse, UpdateCalendarEventRequest,
)
from backend.schemas.sync import SyncOutboxItem
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import parse_hlc

router = APIRouter(tags=["calendar"], dependencies=[Depends(set_rls_context)])


async def _authorized_event(db: AsyncSession, event_id: UUID, *, lock: bool = False) -> CalendarEvent:
    query = select(CalendarEvent).where(CalendarEvent.id == event_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    event = (await db.execute(query)).scalar_one_or_none()
    if event is None:
        raise HTTPException(404, "Calendar event not found.")
    vault = await _ensure_vault_exists(db, event.vault_id)
    if vault.vault_type != "cloud":
        raise HTTPException(403, "Local vaults must be restored on their device.")
    return event


async def _exceptions(db: AsyncSession, root: CalendarEvent, *, lock: bool = False) -> list[CalendarEvent]:
    query = select(CalendarEvent).where(
        CalendarEvent.vault_id == root.vault_id,
        CalendarEvent.external_id.like(f"{RECURRENCE_EXCEPTION_PREFIX}:{root.id}:%"),
    ).order_by(CalendarEvent.id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    return list((await db.execute(query)).scalars().all())


def _state(root: CalendarEvent, row: CalendarEvent) -> str:
    if not row.is_deleted:
        return "active"
    if root.deletion_batch_id is None:
        return "unknown"
    return "deleted_with_series" if row.deletion_batch_id == root.deletion_batch_id else "previously_cancelled"


def _require_series(root: CalendarEvent) -> None:
    if not root.is_deleted:
        raise HTTPException(409, "This series is already active. Refresh Trash.")
    if not root.recurrence_rule or (root.external_id or "").startswith(f"{RECURRENCE_EXCEPTION_PREFIX}:"):
        raise HTTPException(409, "Review a deleted recurring series, not an individual occurrence.")


def _next_revision(previous: str) -> str:
    observed = parse_hlc(previous)
    ms = max(int(time.time() * 1000), observed.ms)
    counter = observed.counter + 1 if ms == observed.ms else 0
    if counter > 999999:
        ms, counter = ms + 1, 0
    return f"{ms:013d}:{counter:06d}:{uuid4().hex}"


async def deletion_cohort(db: AsyncSession, root: CalendarEvent, items: list[SyncOutboxItem], root_index: int) -> dict[UUID, str]:
    """Only a complete parent-first atomic deletion proves an exception's history."""
    children = await _exceptions(db, root, lock=True)
    active_ids = {row.id for row in children if not row.is_deleted}
    included = set()
    for item in items[root_index + 1:]:
        if item.entity_type.strip().lower().replace("-", "_") not in {"calendar_event", "calendarevent"}:
            continue
        try:
            payload = json.loads(item.payload) if isinstance(item.payload, str) else item.payload
            child_id = UUID(item.entity_id)
        except (ValueError, TypeError):
            continue
        if isinstance(payload, dict) and payload.get("is_deleted") is True and "expected_hlc" in item.model_fields_set:
            included.add(child_id)
    if not active_ids.issubset(included):
        raise HTTPException(409, "Series deletion must include every active customized occurrence with its revision.")
    cohort = str(uuid4())
    return dict.fromkeys({root.id, *active_ids}, cohort)


@router.get("/calendar-events/{event_id}/restore-review", response_model=CalendarSeriesRestoreReview)
async def review_calendar_series(event_id: UUID, db: AsyncSession = Depends(get_db)) -> CalendarSeriesRestoreReview:
    root = await _authorized_event(db, event_id, lock=True)
    _require_series(root)
    rows = await _exceptions(db, root, lock=True)
    return CalendarSeriesRestoreReview(
        event=_to_calendar_event_response(root),
        occurrences=[CalendarRestoreOccurrence(event=_to_calendar_event_response(row), state=_state(root, row)) for row in rows],
    )


@router.post("/calendar-events/{event_id}/restore-series", response_model=RestoreCalendarSeriesResponse)
async def restore_calendar_series(
    event_id: UUID,
    payload: RestoreCalendarSeriesRequest,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> RestoreCalendarSeriesResponse:
    # Reauthorize even a retry. Then serialize the operation identity before taking
    # entity locks, matching browser writes; old acknowledgments never run again.
    await _authorized_event(db, event_id)
    digest = hashlib.sha256(json.dumps(
        {"workflow": "calendar-series-restore", "event_id": str(event_id), **payload.model_dump(mode="json")},
        sort_keys=True, separators=(",", ":"),
    ).encode()).hexdigest()
    receipt_id = f"calendar-restore:{payload.operation_id}"
    receipt = await existing_operation(db, user_id, receipt_id)
    if receipt is not None:
        if receipt.request_hash != digest:
            raise HTTPException(409, "This restore operation was already used with different choices.")
        return RestoreCalendarSeriesResponse.model_validate_json(receipt.response_json)
    root = await _authorized_event(db, event_id, lock=True)
    _require_series(root)
    rows = await _exceptions(db, root, lock=True)
    choices = {choice.event_id: choice for choice in payload.occurrences}
    if len(choices) != len(payload.occurrences):
        raise HTTPException(422, "Each occurrence must have exactly one review choice.")
    if root.hlc_timestamp != payload.expected_revision or set(choices) != {row.id for row in rows}:
        raise HTTPException(409, "The series changed. Reload the review and retain your choices.")
    selected = []
    for row in rows:
        choice = choices[row.id]
        if choice.expected_revision != row.hlc_timestamp:
            raise HTTPException(409, "An occurrence changed. Reload the review and retain your choices.")
        if choice.action == "restore":
            if _state(root, row) in {"previously_cancelled", "active"}:
                raise HTTPException(409, "An earlier cancellation or active occurrence cannot be restored with this series.")
            selected.append(row)
    # Validate against an active copy without changing the saved root. Unknown
    # legacy rows require an explicit choice; invalid anchors never resurrect.
    active_root = CalendarEvent.model_validate({**root.model_dump(), "is_deleted": False})
    await validate_synced_calendar_event(db, active_root, {})
    anchors = set()
    for row in rows:
        anchor = row.external_id.split(":", 2)[2]
        instant = _parse_utc_response(anchor, "occurrence_start")
        if instant in anchors:
            raise HTTPException(409, "This series has duplicate occurrence exceptions. Resolve them before restoring.")
        anchors.add(instant)
        if row in selected or not row.is_deleted:
            _validate_recurrence_edit_request(active_root, UpdateCalendarEventRequest(recurrence_edit_mode="this", occurrence_start=anchor))
            active_row = CalendarEvent.model_validate({**row.model_dump(), "is_deleted": False, "external_id": None})
            await validate_synced_calendar_event(db, active_row, {})
    restored = [root, *selected]
    now = utc_now()
    # Legacy series deletions may have left an active override or an old fired
    # attempt behind. The reviewed series returns with every old reminder off.
    for row in [root, *rows]:
        await cancel_calendar_reminders(db, row)
    for row in restored:
        row.is_deleted = False
        row.deletion_batch_id = None
        row.hlc_timestamp = _next_revision(row.hlc_timestamp)
        row.updated_at = now
    response = RestoreCalendarSeriesResponse(operation_id=payload.operation_id,
        restored_events=[_to_calendar_event_response(row) for row in restored])
    db.add(BrowserOperationReceipt(user_id=user_id, operation_id=receipt_id,
        request_hash=digest, response_json=response.model_dump_json()))
    try:
        await db.commit()
    except SQLAlchemyError as exc:
        await db.rollback()
        raise HTTPException(503, "Calendar restore storage is temporarily unavailable. Retry the same operation.") from exc
    return response
