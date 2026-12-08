"""Browser-only demo API. The guest cookie is never admitted to regular routes."""
from datetime import datetime, timezone
import secrets
from typing import Annotated, Literal
from uuid import UUID, uuid4, uuid5

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select
from starlette.concurrency import run_in_threadpool

from backend.db.models import CaptureItem, User, Vault
from backend.db.session import get_db
from backend.db.web_guest import WebGuestAdmission
from backend.rate_limiter import limiter
from backend.security.browser_session import cookie_name, csrf_token, secure_cookies, verify_csrf, web_origin
from backend.security.identity_context import set_identity_context
from backend.security.web_guest import (
    CLEANUP_START_LIMIT, LOCK_IDLE, PIN_COOLDOWN, SESSION_LIFETIME,
    bind_credential, credential_digest, guest_key, hash_pin, matches_pin, session_deadline,
)
from backend.sync_utils import generate_server_hlc


def private_response(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


class GuestRoute(APIRoute):
    def get_route_handler(self):
        original = super().get_route_handler()

        async def handle(request: Request) -> Response:
            try:
                return await original(request)
            except RequestValidationError:
                result = JSONResponse({"detail": "Check the submitted fields."}, status_code=422)
            except HTTPException as error:
                result = JSONResponse({"detail": error.detail}, status_code=error.status_code, headers=error.headers)
                if error.status_code == 401:
                    result.delete_cookie(cookie_name("demo"), path="/", secure=secure_cookies(),
                                         httponly=True, samesite="strict")
            private_response(result)
            return result

        return handle


router = APIRouter(prefix="/demo", tags=["isolated web demo"], route_class=GuestRoute,
                   dependencies=[Depends(private_response)])
Db = Annotated[AsyncSession, Depends(get_db)]
Pin = Annotated[str, StringConstraints(pattern=r"^[0-9]{6,12}$")]
Avatar = Literal["orbit", "prism", "signal"]


class RedeemRequest(BaseModel):
    invitation: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]


class ProfileRequest(BaseModel):
    display_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    avatar: Avatar | None = None


class PinRequest(BaseModel):
    pin: Pin


class PinChoice(BaseModel):
    pin: Pin | None
    current_pin: Pin | None = None


class CaptureRequest(BaseModel):
    operation_id: UUID
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    body: Annotated[str, StringConstraints(max_length=12000)]


class GuestState(BaseModel):
    phase: Literal["profile", "privacy", "locked", "ready"]
    csrf_token: str
    workspace_scope: str
    lock_epoch: int
    expires_at: datetime
    lock_at: datetime | None = None
    cooldown_until: datetime | None = None
    display_name: str | None = None
    avatar: str | None = None
    pin_enabled: bool = False


class CaptureSummary(BaseModel):
    id: UUID
    title: str


class CaptureResult(CaptureSummary):
    body: str


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _retire(row: WebGuestAdmission, when: datetime) -> None:
    row.retired_at = when
    row.cleanup_due_at = when + CLEANUP_START_LIMIT
    row.pin_verifier = None
    row.cooldown_until = None
    row.failed_attempts = 0
    row.lock_epoch += 1


def _lock(row: WebGuestAdmission) -> None:
    if not row.locked:
        row.locked = True
        row.lock_epoch += 1


def _state(row: WebGuestAdmission, token: str) -> GuestState:
    phase = "profile"
    if row.display_name:
        phase = "privacy"
        if row.pin_choice_complete:
            phase = "locked" if row.locked else "ready"
    assert row.started_at is not None and row.last_activity_at is not None
    return GuestState(
        phase=phase, csrf_token=csrf_token(token), workspace_scope=credential_digest("review-scope", token),
        lock_epoch=row.lock_epoch,
        expires_at=session_deadline(row.started_at, row.last_activity_at),
        lock_at=row.last_activity_at + LOCK_IDLE if row.pin_verifier and not row.locked else None,
        cooldown_until=row.cooldown_until,
        display_name=row.display_name if phase == "ready" else None,
        avatar=row.avatar if phase == "ready" else None, pin_enabled=row.pin_verifier is not None,
    )


async def guest_session_scope(request: Request, db: Db) -> tuple[WebGuestAdmission, str, datetime]:
    guest_key()
    token = request.cookies.get(cookie_name("demo"), "")
    if len(token) != 43:
        raise HTTPException(401, "Invitation required.")
    verify_csrf(request, token)
    digest = credential_digest("session", token)
    await bind_credential(db, "session", digest)
    row = (await db.execute(
        select(WebGuestAdmission).where(WebGuestAdmission.session_digest == digest).with_for_update()
    )).scalar_one_or_none()
    if row is None or not row.started_at or not row.last_activity_at or row.retired_at:
        raise HTTPException(401, "Guest session ended.")
    now = _now()
    deadline = session_deadline(row.started_at, row.last_activity_at)
    if now >= deadline:
        _retire(row, deadline)
        await db.commit()
        raise HTTPException(401, "Guest session ended.")
    if row.pin_verifier and now >= row.last_activity_at + LOCK_IDLE and not row.locked:
        _lock(row)
        await db.flush()
    return row, token, now


GuestSession = Annotated[tuple[WebGuestAdmission, str, datetime], Depends(guest_session_scope)]


def _require_current_deadline(row: WebGuestAdmission) -> datetime:
    assert row.started_at is not None and row.last_activity_at is not None
    now = _now()
    if now >= session_deadline(row.started_at, row.last_activity_at):
        raise HTTPException(401, "Guest session ended.")
    if row.pin_verifier and not row.locked and now >= row.last_activity_at + LOCK_IDLE:
        raise HTTPException(423, "Guest workspace is locked.")
    return now


async def guest_workspace_scope(guest: GuestSession, db: Db) -> WebGuestAdmission:
    row, _, _ = guest
    if not row.pin_choice_complete or row.locked:
        await db.commit()
        raise HTTPException(423, "Guest workspace is locked.")
    assert row.guest_id and row.vault_id
    await set_identity_context(db, row.guest_id)
    return row


GuestWorkspace = Annotated[WebGuestAdmission, Depends(guest_workspace_scope)]


@router.post("/redeem", response_model=GuestState)
@limiter.limit("10/minute")
async def redeem(payload: RedeemRequest, request: Request, response: Response, db: Db) -> GuestState:
    # Bind invitation scope inside the rate-limited endpoint, before its first lookup.
    guest_key()
    if request.headers.get("origin") != web_origin() or request.headers.get("sec-fetch-site", "same-origin") != "same-origin":
        raise HTTPException(403, "Untrusted browser origin.")
    if request.cookies.get(cookie_name("session")) or request.cookies.get(cookie_name("demo")):
        raise HTTPException(409, "Finish your current session before accepting an invitation.")
    digest = credential_digest("invitation", payload.invitation)
    await bind_credential(db, "invitation", digest)
    row = (await db.execute(
        select(WebGuestAdmission).where(WebGuestAdmission.invitation_digest == digest).with_for_update()
    )).scalar_one_or_none()
    now = _now()
    if row is None or row.retired_at or row.started_at or row.invitation_expires_at <= now:
        raise HTTPException(403, "Invitation unavailable.")
    token = secrets.token_urlsafe(32)
    row.session_digest = credential_digest("session", token)
    row.guest_id = uuid4()
    row.started_at = row.last_activity_at = now
    result = _state(row, token)
    await db.commit()
    response.set_cookie(cookie_name("demo"), token, max_age=int(SESSION_LIFETIME.total_seconds()),
                        path="/", secure=secure_cookies(), httponly=True, samesite="strict")
    return result


@router.get("/session", response_model=GuestState)
async def read_session(guest: GuestSession, db: Db) -> GuestState:
    row, token, _ = guest
    result = _state(row, token)
    await db.commit()
    return result


@router.post("/profile", response_model=GuestState)
async def setup_profile(payload: ProfileRequest, guest: GuestSession, db: Db) -> GuestState:
    row, token, now = guest
    # A retry after a lost response does not change an established profile.
    if row.display_name is None:
        row.display_name, row.avatar = payload.display_name, payload.avatar
        row.last_activity_at = now
    result = _state(row, token)
    await db.commit()
    return result


async def _verify_current_pin(row: WebGuestAdmission, pin: str | None, db: AsyncSession) -> None:
    if pin is None or row.pin_verifier is None:
        raise HTTPException(403, "Current PIN required.")
    now = _now()
    if row.cooldown_until and now < row.cooldown_until:
        raise HTTPException(429, "Too many incorrect PIN attempts. Try again after cooldown.")
    if row.cooldown_until:
        row.cooldown_until, row.failed_attempts = None, 0
    if not await run_in_threadpool(matches_pin, pin, row.pin_verifier):
        row.failed_attempts += 1
        if row.failed_attempts == 5:
            row.cooldown_until = _now() + PIN_COOLDOWN
            _lock(row)
        await db.commit()
        raise HTTPException(403, "PIN did not match.")
    row.failed_attempts, row.cooldown_until = 0, None


async def _seed_workspace(db: AsyncSession, row: WebGuestAdmission) -> None:
    assert row.guest_id
    await set_identity_context(db, row.guest_id)
    # The guest never acquires an ordinary browser or native sign-in credential.
    db.add(User(id=row.guest_id, email=f"{row.guest_id}@demo.invalid",
                google_oauth_id=f"demo:{row.guest_id}", name="Demo guest"))
    await db.flush()
    vault = Vault(user_id=row.guest_id, name="Demo Workspace", vault_type="cloud",
                  hlc_timestamp=generate_server_hlc())
    db.add(vault)
    await db.flush()
    row.vault_id = vault.id
    db.add(CaptureItem(
        user_id=row.guest_id, vault_id=vault.id, title="Field note: light and shadow",
        body="Synthetic fixture v1. Record one observation from today's study session.",
        source="manual", hlc_timestamp=generate_server_hlc(),
    ))


@router.post("/privacy", response_model=GuestState)
async def configure_pin(payload: PinChoice, guest: GuestSession, db: Db) -> GuestState:
    row, token, _ = guest
    if not row.display_name or row.locked:
        await db.commit()
        raise HTTPException(423, "Finish profile setup or unlock to continue.")
    if row.pin_choice_complete and row.pin_verifier is not None:
        # Recover a lost initial PIN-setup response without reseeding the Vault.
        retry = payload.current_pin is None and payload.pin is not None
        await _verify_current_pin(row, payload.pin if retry else payload.current_pin, db)
        if retry:
            result = _state(row, token)
            await db.commit()
            return result
    elif row.pin_choice_complete and payload.current_pin is not None:
        raise HTTPException(409, "Review the current privacy settings.")
    if not row.pin_choice_complete:
        await _seed_workspace(db, row)
    new_verifier = await run_in_threadpool(hash_pin, payload.pin) if payload.pin else None
    row.last_activity_at = _require_current_deadline(row)
    row.pin_verifier = new_verifier
    row.pin_choice_complete = True
    row.lock_epoch += 1
    result = _state(row, token)
    await db.commit()
    return result


@router.post("/lock", response_model=GuestState)
async def lock(guest: GuestSession, db: Db) -> GuestState:
    row, token, _ = guest
    if not row.pin_verifier:
        raise HTTPException(409, "Set a session PIN before locking.")
    _lock(row)
    result = _state(row, token)
    await db.commit()
    return result


@router.post("/unlock", response_model=GuestState)
async def unlock(payload: PinRequest, guest: GuestSession, db: Db) -> GuestState:
    row, token, _ = guest
    if not row.locked:
        raise HTTPException(409, "Guest workspace is already unlocked.")
    await _verify_current_pin(row, payload.pin, db)
    assert row.last_activity_at and row.started_at
    now = _now()
    deadline = session_deadline(row.started_at, row.last_activity_at)
    if now >= deadline:
        _retire(row, deadline)
        await db.commit()
        raise HTTPException(401, "Guest session ended.")
    row.locked = False
    row.lock_epoch += 1
    row.last_activity_at = now
    result = _state(row, token)
    await db.commit()
    return result


@router.post("/activity", response_model=GuestState)
async def activity(guest: GuestSession, db: Db) -> GuestState:
    row, token, now = guest
    if row.pin_choice_complete and not row.locked:
        row.last_activity_at = now
    result = _state(row, token)
    await db.commit()
    return result


@router.post("/retire", status_code=204)
async def retire(guest: GuestSession, response: Response, db: Db) -> None:
    row, _, now = guest
    _retire(row, now)
    await db.commit()
    response.delete_cookie(cookie_name("demo"), path="/", secure=secure_cookies(), httponly=True, samesite="strict")


@router.get("/captures", response_model=list[CaptureSummary])
async def list_captures(row: GuestWorkspace, db: Db) -> list[CaptureSummary]:
    items = (await db.execute(
        select(CaptureItem).where(CaptureItem.user_id == row.guest_id, CaptureItem.vault_id == row.vault_id,
                                  CaptureItem.is_deleted.is_(False)).order_by(CaptureItem.created_at.desc())
    )).scalars()
    _require_current_deadline(row)
    return [CaptureSummary(id=item.id, title=item.title) for item in items]


@router.get("/captures/{capture_id}", response_model=CaptureResult)
async def read_capture(capture_id: UUID, row: GuestWorkspace, db: Db) -> CaptureResult:
    item = (await db.execute(
        select(CaptureItem).where(CaptureItem.id == capture_id, CaptureItem.user_id == row.guest_id,
                                  CaptureItem.vault_id == row.vault_id, CaptureItem.is_deleted.is_(False))
    )).scalar_one_or_none()
    if item is None:
        raise HTTPException(404, "Capture unavailable.")
    _require_current_deadline(row)
    return CaptureResult(id=item.id, title=item.title, body=item.body)


@router.post("/captures", response_model=CaptureResult)
async def create_capture(payload: CaptureRequest, row: GuestWorkspace, db: Db) -> CaptureResult:
    assert row.guest_id
    capture_id = uuid5(row.guest_id, str(payload.operation_id))
    item = (await db.execute(
        select(CaptureItem).where(CaptureItem.id == capture_id, CaptureItem.user_id == row.guest_id,
                                  CaptureItem.vault_id == row.vault_id)
    )).scalar_one_or_none()
    if item is None:
        item = CaptureItem(id=capture_id, user_id=row.guest_id, vault_id=row.vault_id, title=payload.title,
                           body=payload.body, source="manual", hlc_timestamp=generate_server_hlc())
        db.add(item)
    elif (item.title, item.body) != (payload.title, payload.body):
        raise HTTPException(409, "This save operation already belongs to another capture.")
    row.last_activity_at = _require_current_deadline(row)
    result = CaptureResult(id=item.id, title=item.title, body=item.body)
    await db.commit()
    return result
