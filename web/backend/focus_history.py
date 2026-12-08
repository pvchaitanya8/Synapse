"""Account-private completed timer records; no live timer or automatic Quest effect."""
import base64
import hashlib
import json
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, tuple_
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation, existing_operations
from backend.db.models import BrowserOperationReceipt, ConfirmedFocusEffort, FocusSession, Quest, utc_now
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority, hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import generate_server_hlc

router = APIRouter(tags=["focus"], route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
LINK_UNAVAILABLE = "The linked Quest is unavailable. Your timer has not changed it."
LINK_REJECTED = '{"status":"linked_quest_unavailable"}'
REPAIR_NAMESPACE = UUID("57bf355c-39ff-49cd-b064-516ecb3a235f")


def utc(value: datetime) -> datetime:
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def timestamp(value: datetime) -> str:
    return value.isoformat(timespec="milliseconds") + "Z"


class CompleteFocus(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    mode: Literal["work", "break"]
    planned_seconds: int = Field(ge=60, le=10800, multiple_of=60, strict=True)
    elapsed_seconds: int = Field(ge=60, le=10800, strict=True)
    started_at: AwareDatetime
    completed_at: AwareDatetime
    quest_id: UUID | None = None

    @model_validator(mode="after")
    def completed_interval(self):
        span = (self.completed_at - self.started_at).total_seconds()
        if self.elapsed_seconds != self.planned_seconds or span < self.elapsed_seconds - 1:
            raise ValueError("Only a completed timer interval can be recorded.")
        return self


class ConfirmFocusRepair(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original: CompleteFocus
    replacement_id: UUID


def focus_digest(vault_id: UUID, body: CompleteFocus) -> str:
    return hashlib.sha256(json.dumps({"vault_id": str(vault_id), **body.model_dump(mode="json")},
        sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def completion_key(operation: UUID) -> str:
    return f"focus-complete:{operation}"


def repair_id(actor: UUID, vault_id: UUID, original: UUID) -> UUID:
    return uuid5(REPAIR_NAMESPACE, f"{actor}:{vault_id}:{original}")


async def commit_focus(db: AsyncSession) -> None:
    try:
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The original Focus outcome could not be confirmed. Keep it and retry the same operation.") from None


def add_focus_record(db: AsyncSession, vault_id: UUID, actor: UUID, body: CompleteFocus) -> dict:
    now = utc_now()
    record = FocusSession(id=body.operation_id, user_id=actor, vault_id=vault_id, quest_id=body.quest_id,
        mode=body.mode, planned_seconds=body.planned_seconds, elapsed_seconds=body.elapsed_seconds,
        started_at=utc(body.started_at), completed_at=utc(body.completed_at), hlc_timestamp=generate_server_hlc(),
        created_at=now, updated_at=now)
    acknowledgment = {"operation_id": str(body.operation_id), "session_id": str(record.id),
        "mode": record.mode, "elapsed_seconds": record.elapsed_seconds, "revision": record.hlc_timestamp}
    db.add(record)
    db.add(BrowserOperationReceipt(user_id=actor, operation_id=completion_key(body.operation_id),
        request_hash=focus_digest(vault_id, body), response_json=json.dumps(acknowledgment, sort_keys=True)))
    return acknowledgment


async def owner_scope(db: AsyncSession, vault: UUID, actor: UUID, *, write: bool):
    access = await require_web_vault(db, vault, actor, "manage" if write else "read", stable_read=not write)
    if access.role != "owner":
        raise HTTPException(404, "Private Focus history is unavailable.")


def period(start: datetime, end: datetime) -> tuple[datetime, datetime]:
    if start.tzinfo is None or end.tzinfo is None:
        raise HTTPException(422, "Choose a time interval with explicit UTC offsets.")
    start, end = utc(start), utc(end)
    if not timedelta(0) < end - start <= timedelta(days=367):
        raise HTTPException(422, "Choose a time interval of at most one year.")
    return start, end


@router.post("/vaults/{vault_id}/focus-sessions")
async def complete_focus(vault_id: UUID, body: CompleteFocus, db: AsyncSession = Depends(get_db),
                         actor: UUID = Depends(get_current_user_id)) -> dict:
    await owner_scope(db, vault_id, actor, write=True)
    digest = focus_digest(vault_id, body)
    operation = completion_key(body.operation_id)
    previous = await existing_operation(db, actor, operation)
    # A historical acknowledgment is still a publication after the receipt wait.
    await hold_browser_authority(db)
    if previous:
        if previous.request_hash != digest or not previous.response_json:
            raise HTTPException(409, "This original Focus operation has different recorded input.")
        if previous.response_json == LINK_REJECTED:
            raise HTTPException(404, LINK_UNAVAILABLE)
        return json.loads(previous.response_json)
    if body.quest_id:
        quest = (await db.execute(select(Quest).where(Quest.id == body.quest_id,
            Quest.vault_id == vault_id, Quest.is_deleted.is_(False)).with_for_update(read=True))).scalar_one_or_none()
        if quest is None:
            await hold_browser_authority(db)
            if has_browser_authority(db):
                # Preserve the actual terminal disposition under the same
                # operation lock. Restoring the Quest cannot make an earlier
                # rejected request commit after a replacement is reviewed.
                db.add(BrowserOperationReceipt(user_id=actor, operation_id=operation,
                    request_hash=digest, response_json=LINK_REJECTED))
                await commit_focus(db)
            raise HTTPException(404, LINK_UNAVAILABLE)
    await hold_browser_authority(db)
    acknowledgment = add_focus_record(db, vault_id, actor, body)
    await commit_focus(db)
    return acknowledgment


def require_rejected_focus(vault_id: UUID, original: CompleteFocus, receipt: BrowserOperationReceipt | None) -> None:
    if (original.quest_id is None or receipt is None or receipt.response_json != LINK_REJECTED
            or receipt.request_hash != focus_digest(vault_id, original)):
        raise HTTPException(409, "Resolve the unchanged original Focus request before reviewing a replacement.")


async def require_browser_repair(db: AsyncSession, vault_id: UUID, actor: UUID) -> None:
    if not has_browser_authority(db):
        raise HTTPException(403, "Open the unlocked ordinary workspace to recover Focus history.")
    await owner_scope(db, vault_id, actor, write=True)


@router.post("/vaults/{vault_id}/focus-sessions/repair-preview")
async def preview_focus_repair(vault_id: UUID, original: CompleteFocus, db: AsyncSession = Depends(get_db),
                               actor: UUID = Depends(get_current_user_id)) -> dict:
    await require_browser_repair(db, vault_id, actor)
    receipt = await existing_operation(db, actor, completion_key(original.operation_id))
    await hold_browser_authority(db)
    require_rejected_focus(vault_id, original, receipt)
    return {"original_operation_id": str(original.operation_id),
            "replacement_id": str(repair_id(actor, vault_id, original.operation_id)),
            "mode": original.mode, "elapsed_seconds": original.elapsed_seconds}


@router.post("/vaults/{vault_id}/focus-sessions/repair")
async def repair_focus(vault_id: UUID, body: ConfirmFocusRepair, db: AsyncSession = Depends(get_db),
                       actor: UUID = Depends(get_current_user_id)) -> dict:
    await require_browser_repair(db, vault_id, actor)
    original = body.original
    if body.replacement_id != repair_id(actor, vault_id, original.operation_id):
        raise HTTPException(409, "Review the replacement for this original Focus record.")
    original_key = completion_key(original.operation_id)
    replacement_key = completion_key(body.replacement_id)
    binding_key = f"focus-unlinked-replacement:{original.operation_id}"
    previous = await existing_operations(db, actor, [original_key, replacement_key, binding_key])
    await hold_browser_authority(db)
    require_rejected_focus(vault_id, original, previous.get(original_key))
    digest = focus_digest(vault_id, original)
    binding = previous.get(binding_key)
    if binding is not None:
        if binding.request_hash != digest or not binding.response_json:
            raise HTTPException(409, "This original Focus repair has different recorded input.")
        return json.loads(binding.response_json)
    if replacement_key in previous:
        raise HTTPException(409, "The replacement identity is already in use.")
    replacement = original.model_copy(update={"operation_id": body.replacement_id, "quest_id": None})
    acknowledgment = {"original_operation_id": str(original.operation_id),
                      **add_focus_record(db, vault_id, actor, replacement)}
    db.add(BrowserOperationReceipt(user_id=actor, operation_id=binding_key, request_hash=digest,
                                   response_json=json.dumps(acknowledgment, sort_keys=True)))
    await commit_focus(db)
    return acknowledgment


def history_filter(vault_id: UUID, actor: UUID, start: datetime, end: datetime):
    return (FocusSession.user_id == actor, FocusSession.vault_id == vault_id,
        FocusSession.is_deleted.is_(False), FocusSession.completed_at >= start, FocusSession.completed_at < end)


@router.get("/vaults/{vault_id}/focus-summary")
async def focus_summary(vault_id: UUID, start: datetime, end: datetime,
                        db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)) -> dict:
    start, end = period(start, end)
    await owner_scope(db, vault_id, actor, write=False)
    seconds, count = (await db.execute(select(func.coalesce(func.sum(FocusSession.elapsed_seconds), 0),
        func.count()).where(*history_filter(vault_id, actor, start, end), FocusSession.mode == "work"))).one()
    await hold_browser_authority(db)
    return {"start": timestamp(start), "end": timestamp(end), "completed_seconds": int(seconds), "completed_sessions": count}


@router.get("/vaults/{vault_id}/focus-sessions")
async def focus_history(vault_id: UUID, start: datetime, end: datetime, limit: int = Query(default=30, ge=1, le=100),
                        cursor: str | None = Query(default=None, max_length=600),
                        db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)) -> dict:
    start, end = period(start, end)
    await owner_scope(db, vault_id, actor, write=False)
    scope = hashlib.sha256(f"{actor}:{vault_id}:{start.isoformat()}:{end.isoformat()}".encode()).hexdigest()
    query = select(FocusSession).where(*history_filter(vault_id, actor, start, end))
    if cursor:
        try:
            value = json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
            if not isinstance(value, dict) or set(value) != {"scope", "at", "id"} or value["scope"] != scope:
                raise ValueError()
            at = datetime.fromisoformat(value["at"])
            if at.tzinfo is not None or not start <= at < end:
                raise ValueError()
            query = query.where(tuple_(FocusSession.completed_at, FocusSession.id) < (at, UUID(value["id"])))
        except (ValueError, TypeError, KeyError, UnicodeError):
            raise HTTPException(422, "This history cursor does not match the selected interval.") from None
    rows = (await db.execute(query.order_by(FocusSession.completed_at.desc(), FocusSession.id.desc()).limit(limit + 1))).scalars().all()
    page, next_cursor = rows[:limit], None
    if len(rows) > limit:
        last = page[-1]
        next_cursor = base64.urlsafe_b64encode(json.dumps({"scope": scope,
            "at": last.completed_at.isoformat(), "id": str(last.id)}).encode()).decode()
    ids = {row.quest_id for row in page if row.quest_id}
    quests = (await db.execute(select(Quest).where(Quest.id.in_(ids), Quest.vault_id == vault_id,
        Quest.is_deleted.is_(False)))).scalars().all() if ids else []
    available = {row.id: {"id": str(row.id), "title": row.title, "revision": row.hlc_timestamp,
        "accepts_effort": row.status != "done"} for row in quests}
    effort_rows = (await db.execute(select(ConfirmedFocusEffort.focus_session_id, ConfirmedFocusEffort.minutes)
        .where(ConfirmedFocusEffort.focus_session_id.in_([row.id for row in page]),
               ConfirmedFocusEffort.user_id == actor, ConfirmedFocusEffort.vault_id == vault_id))).tuples().all() if page else []
    confirmed_effort = dict(effort_rows)
    await hold_browser_authority(db)
    return {"items": [{"id": str(row.id), "mode": row.mode, "elapsed_seconds": row.elapsed_seconds,
        "started_at": timestamp(row.started_at), "completed_at": timestamp(row.completed_at),
        "revision": row.hlc_timestamp, "quest": available.get(row.quest_id),
        "confirmed_effort_minutes": confirmed_effort.get(row.id),
        "linked_quest_unavailable": row.quest_id is not None and row.quest_id not in available} for row in page],
        "next_cursor": next_cursor}
