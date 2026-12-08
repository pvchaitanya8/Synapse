import asyncio
import hashlib
import hmac
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode
from uuid import UUID, uuid4

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from slowapi.util import get_remote_address
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.rate_limiter import limiter

from backend.config import settings
from backend.db import User, UserSession, get_db
from backend.schemas.auth import (
    AuthUser,
    GoogleInitResponse,
    GooglePollResponse,
    TokenRefreshResponse,
)
from backend.security.auth import (
    NATIVE_HANDOFF_AUDIENCE,
    create_access_token,
    create_refresh_token,
    decode_token,
    exchange_google_code,
    get_current_user_id,
)
from backend.security.identity_context import set_identity_context
from backend.api.v1.native_session import router as native_session_router

router = APIRouter(tags=["auth"])
router.include_router(native_session_router)
logger = logging.getLogger(__name__)

OAUTH_STATE_TTL_SECONDS = 300
OAUTH_CLEANUP_INTERVAL_SECONDS = 60
GENERIC_OAUTH_FAILURE_MESSAGE = "Authentication failed. Please try again."


@dataclass
class OAuthPendingState:
    status: str
    created_at: datetime
    expected_user_id: UUID | None = None
    access_token: str | None = None
    refresh_token: str | None = None
    user: AuthUser | None = None
    error: str | None = None


pending_oauth_states: dict[str, OAuthPendingState] = {}
_oauth_cleanup_task: asyncio.Task[None] | None = None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _validate_oauth_state(state: str) -> OAuthPendingState:
    pending_state = pending_oauth_states.get(state)
    if pending_state is None:
        raise HTTPException(status_code=400, detail="Invalid OAuth state.")
    return pending_state


def _extract_google_identity(profile: dict[str, Any]) -> tuple[str, str]:
    google_sub = profile.get("sub")
    email = profile.get("email")
    if not isinstance(google_sub, str) or not google_sub:
        raise HTTPException(status_code=401, detail="Invalid Google profile subject.")
    if not isinstance(email, str) or not email:
        raise HTTPException(status_code=401, detail="Invalid Google profile email.")
    return google_sub, email


async def _upsert_user(db: AsyncSession, profile: dict[str, Any], google_sub: str, email: str) -> User:
    stmt = select(User).where(User.google_oauth_id == google_sub)
    user = (await db.execute(stmt)).scalar_one_or_none()
    if user is not None:
        return user

    name = profile.get("name")
    display_name = name if isinstance(name, str) and name else email
    picture = profile.get("picture") if isinstance(profile.get("picture"), str) else None
    user = User(
        email=email,
        google_oauth_id=google_sub,
        name=display_name,
        picture=picture,
    )
    db.add(user)
    await db.flush()
    return user


async def _create_session_and_tokens(db: AsyncSession, user: User) -> tuple[str, str]:
    # Set RLS context so INSERT into user_session passes WITH CHECK
    await set_identity_context(db, user.id)
    session_id = uuid4()
    expires_at = (_utc_now() + timedelta(days=settings.jwt_refresh_token_expire_days)).replace(
        tzinfo=None
    )
    refresh_token = create_refresh_token(user.id, session_id)
    session = UserSession(
        id=session_id,
        user_id=user.id,
        refresh_token_hash=hashlib.sha256(refresh_token.encode()).hexdigest(),
        expires_at=expires_at,
    )
    db.add(session)
    await db.commit()
    access_token = create_access_token(user.id, session_id)
    return access_token, refresh_token


def _set_oauth_state_complete(
    state: str,
    pending_state: OAuthPendingState,
    access_token: str,
    refresh_token: str,
    user: User,
) -> None:
    pending_oauth_states[state] = OAuthPendingState(
        status="complete",
        created_at=pending_state.created_at,
        access_token=access_token,
        refresh_token=refresh_token,
        user=AuthUser(id=str(user.id), email=user.email, name=user.name),
    )


def _set_oauth_state_failed(state: str, created_at: datetime | None = None) -> None:
    pending_oauth_states[state] = OAuthPendingState(
        status="failed",
        created_at=created_at or _utc_now(),
        error=GENERIC_OAUTH_FAILURE_MESSAGE,
    )


def _purge_expired_oauth_states() -> None:
    cutoff = _utc_now() - timedelta(seconds=OAUTH_STATE_TTL_SECONDS)
    stale_keys = [key for key, value in pending_oauth_states.items() if value.created_at <= cutoff]
    for key in stale_keys:
        pending_oauth_states.pop(key, None)


async def _oauth_state_cleanup_loop() -> None:
    while True:
        await asyncio.sleep(OAUTH_CLEANUP_INTERVAL_SECONDS)
        _purge_expired_oauth_states()


def start_oauth_state_cleanup_task() -> None:
    global _oauth_cleanup_task
    if _oauth_cleanup_task is None or _oauth_cleanup_task.done():
        _oauth_cleanup_task = asyncio.create_task(_oauth_state_cleanup_loop())
        logger.info("started oauth state cleanup task")


async def stop_oauth_state_cleanup_task() -> None:
    global _oauth_cleanup_task
    if _oauth_cleanup_task is None:
        return
    _oauth_cleanup_task.cancel()
    try:
        await _oauth_cleanup_task
    except asyncio.CancelledError:
        pass
    _oauth_cleanup_task = None
    logger.info("stopped oauth state cleanup task")


@router.post("/google/init", response_model=GoogleInitResponse)
async def google_init(request: Request, db: AsyncSession = Depends(get_db)) -> GoogleInitResponse:
    expected_user_id = None
    auth_header = request.headers.get("Authorization")
    if auth_header:
        expected_user_id = await get_current_user_id(request, auth_header, db)

    state_token = str(uuid4())
    pending_oauth_states[state_token] = OAuthPendingState(
        status="pending", 
        created_at=_utc_now(),
        expected_user_id=expected_user_id
    )

    query = urlencode(
        {
            "client_id": settings.google_client_id,
            "redirect_uri": settings.google_redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state_token,
            "access_type": "offline",
            "prompt": "consent",
        }
    )
    auth_url = f"https://accounts.google.com/o/oauth2/v2/auth?{query}"
    logger.info("google_init issued pending authentication")
    return GoogleInitResponse(auth_url=auth_url, state_token=state_token)


@router.get("/google/callback", response_class=HTMLResponse)
@limiter.limit("10/minute", key_func=get_remote_address)
async def google_callback(request: Request, code: str, state: str, db: AsyncSession = Depends(get_db)) -> HTMLResponse:
    pending_state = pending_oauth_states.get(state)
    try:
        logger.info("google_callback received")
        pending_state = _validate_oauth_state(state)
        profile = await exchange_google_code(code)
        google_sub, email = _extract_google_identity(profile)
        user = await _upsert_user(db, profile, google_sub, email)
        
        # STRICT VERIFICATION: Ensure the OAuth user matches the locked-out session user
        if pending_state.expected_user_id and user.id != pending_state.expected_user_id:
            raise HTTPException(
                status_code=403, 
                detail="Account mismatch. You must authenticate with the original account."
            )
            
        access_token, refresh_token = await _create_session_and_tokens(db, user)
        _set_oauth_state_complete(state, pending_state, access_token, refresh_token, user)

        return HTMLResponse(
            content="✅ Authentication successful! You can safely close this tab and return to the Synapse app."
        )
    except HTTPException:
        if pending_state is not None:
            _set_oauth_state_failed(state, pending_state.created_at)
        raise
    except Exception:
        if pending_state is not None:
            _set_oauth_state_failed(state, pending_state.created_at)
        logger.exception("google_callback failed")
        raise


@router.get("/google/poll", response_model=GooglePollResponse)
async def google_poll(state_token: str) -> GooglePollResponse:
    state_data = pending_oauth_states.get(state_token)
    if state_data is None:
        return GooglePollResponse(status="expired")

    status_value = state_data.status
    if status_value == "pending":
        return GooglePollResponse(status="pending")

    if status_value == "complete":
        response = GooglePollResponse(
            status="complete",
            access_token=state_data.access_token,
            refresh_token=state_data.refresh_token,
            user=state_data.user,
        )
        del pending_oauth_states[state_token]
        return response

    if status_value == "failed":
        response = GooglePollResponse(
            status="failed",
            error=state_data.error or GENERIC_OAUTH_FAILURE_MESSAGE,
        )
        del pending_oauth_states[state_token]
        return response

    return GooglePollResponse(status="expired")


@router.post("/refresh", response_model=TokenRefreshResponse)
@limiter.limit("10/minute", key_func=get_remote_address)
async def refresh_token(
    request: Request,
    refresh_token: str = Body(embed=True),
    db: AsyncSession = Depends(get_db),
) -> TokenRefreshResponse:
    payload = decode_token(refresh_token)
    if payload.get("type") != "refresh":
        raise HTTPException(status_code=401, detail="Invalid token type.")

    sub = payload.get("sub")
    sid = payload.get("sid")
    if not isinstance(sub, str) or not isinstance(sid, str):
        raise HTTPException(status_code=401, detail="Invalid token payload.")

    try:
        user_id = UUID(sub)
        session_id = UUID(sid)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail="Invalid token payload.") from exc

    # Set RLS context so SELECT/UPDATE on user_session passes policy check
    await set_identity_context(db, user_id)
    stmt = select(UserSession).where(
        UserSession.id == session_id, UserSession.user_id == user_id,
    ).with_for_update()
    session = (await db.execute(stmt)).scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=401, detail="Invalid refresh session.")
    if session.is_revoked:
        raise HTTPException(status_code=401, detail="Refresh session revoked.")
    if session.activation_attempt_id is not None:
        raise HTTPException(status_code=401, detail="Sign-in activation is incomplete.")

    now = datetime.now(timezone.utc)
    expires_at = session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at <= now:
        raise HTTPException(status_code=401, detail="Refresh session expired.")

    incoming_hash = hashlib.sha256(refresh_token.encode()).hexdigest()
    if not hmac.compare_digest(incoming_hash, session.refresh_token_hash):
        raise HTTPException(status_code=401, detail="Refresh token mismatch.")

    native_handoff = payload.get("aud") == NATIVE_HANDOFF_AUDIENCE
    new_refresh_token = create_refresh_token(user_id, session_id, native_handoff=native_handoff)
    session.refresh_token_hash = hashlib.sha256(new_refresh_token.encode()).hexdigest()
    new_access_token = create_access_token(user_id, session_id, native_handoff=native_handoff)
    await db.commit()

    return TokenRefreshResponse(access_token=new_access_token, refresh_token=new_refresh_token)


@router.post("/native/session")
async def native_session(request: Request, user_id: UUID = Depends(get_current_user_id)) -> JSONResponse:
    """Point-in-time live authority for the exact new native session only.

    Allows a client retaining an installed candidate/ACK intent to distinguish
    committed activation from an unavailable or lost acknowledgment. This never
    activates, rotates, resumes a receipt or returns credential material.
    """
    authorization = request.headers.get("authorization", "")
    if not authorization.startswith("Bearer "):
        raise HTTPException(401, "Native session verification requires sign-in.")
    payload = decode_token(authorization[len("Bearer "):].strip())
    if payload.get("aud") != NATIVE_HANDOFF_AUDIENCE:
        raise HTTPException(401, "Native session verification requires qualified credentials.")
    # The dependency checked signature, access type, exact user/session row,
    # revocation, activation and expiry. The immutable same header supplies the
    # session identity; no renderer-provided identity is trusted.
    return JSONResponse({"status": "active", "user_id": str(user_id), "session_id": payload["sid"]},
                        headers={"Cache-Control": "no-store", "Pragma": "no-cache"})


@router.post("/google/mobile", response_model=GooglePollResponse)
@limiter.limit("10/minute", key_func=get_remote_address)
async def google_mobile_auth(
    request: Request,
    code: str = Body(embed=True),
    redirect_uri: str = Body(embed=True),
    db: AsyncSession = Depends(get_db),
) -> GooglePollResponse:
    """Exchange auth code from mobile expo-auth-session for tokens directly."""
    try:
        profile = await exchange_google_code(code, redirect_uri)
        google_sub, email = _extract_google_identity(profile)
        user = await _upsert_user(db, profile, google_sub, email)
        access_token, refresh_token = await _create_session_and_tokens(db, user)
        return GooglePollResponse(
            status="complete",
            access_token=access_token,
            refresh_token=refresh_token,
            user=AuthUser(id=str(user.id), email=user.email, name=user.name),
        )
    except HTTPException:
        raise
    except Exception:
        logger.exception("google_mobile_auth failed")
        raise HTTPException(
            status_code=401,
            detail=GENERIC_OAUTH_FAILURE_MESSAGE,
        )


@router.post("/logout")
async def logout(
    refresh_token: str = Body(embed=True),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """Revoke the caller's refresh session server-side.

    Extracts the session_id from the refresh token and sets is_revoked=True
    on the UserSession row.  Always returns 200 to avoid leaking session
    existence information to callers who supply invalid tokens.
    """
    try:
        payload = decode_token(refresh_token)
        if payload.get("type") != "refresh":
            return {"status": "ok"}
        sid = payload.get("sid")
        sub = payload.get("sub")
        if not isinstance(sid, str) or not isinstance(sub, str):
            return {"status": "ok"}
        session_id = UUID(sid)
        user_id = UUID(sub)
    except Exception:
        # Malformed, expired, or wrong-key token — nothing to revoke
        return {"status": "ok"}

    # INV-5: set RLS context before querying user_session
    await set_identity_context(db, user_id)
    session_obj = (
        await db.execute(select(UserSession).where(
            UserSession.id == session_id, UserSession.user_id == user_id,
        ).with_for_update())
    ).scalar_one_or_none()
    if session_obj is not None and not session_obj.is_revoked:
        session_obj.is_revoked = True
        await db.commit()

    return {"status": "ok"}
