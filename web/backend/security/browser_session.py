"""Cookie authentication for the browser; native bearer authentication is unchanged."""
import hashlib
import hmac
from datetime import datetime, timezone
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import HTTPException, Request
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session
from sqlmodel import select

from backend.config import settings
from backend.db.models import UserSession
from backend.security.identity_context import set_identity_context


BROWSER_AUTHORITY = "synapse.browser_lock_authority"
BROWSER_REQUEST = "synapse.browser_request"


def _check_browser_authority(db: Session, *, terminal: bool = False) -> None:
    authority = db.info.get(BROWSER_AUTHORITY)
    if authority is None:
        return
    # A lock/retirement and a protected commit cannot cross in either direction.
    lock = 'FOR UPDATE' if terminal else 'FOR SHARE'
    current = db.execute(text("""
        SELECT id FROM user_session
        WHERE id = :session_id AND user_id = :user_id AND browser_lock_epoch = :epoch
          AND browser_unlocked AND NOT is_revoked AND expires_at > timezone('UTC', clock_timestamp())
    """ + lock), authority).scalar_one_or_none()
    if current is None:
        raise HTTPException(423, "The browser protection state changed. Reopen Synapse and review pending work.")


@event.listens_for(Session, "before_commit")
def check_browser_commit_authority(db: Session) -> None:
    _check_browser_authority(db)


async def hold_browser_authority(db: AsyncSession) -> None:
    """Check and hold browser authority before acquiring application resource locks."""
    await db.run_sync(_check_browser_authority)


def has_browser_authority(db: AsyncSession) -> bool:
    return BROWSER_AUTHORITY in db.sync_session.info


async def authorize_browser_account_erasure(db: AsyncSession) -> None:
    # The exact confirmation-bearing erasure transaction removes the authority
    # row itself. Keep an exclusive lock acquired while the epoch is valid.
    await db.run_sync(lambda session: _check_browser_authority(session, terminal=True))
    db.sync_session.info.pop(BROWSER_AUTHORITY, None)


def web_origin() -> str:
    origin = settings.web_origin.rstrip("/")
    parsed = urlsplit(origin)
    if parsed.scheme not in {"https", "http"} or not parsed.hostname or parsed.path or parsed.query or parsed.fragment or parsed.username:
        raise HTTPException(503, "Browser origin is not configured correctly.")
    if parsed.scheme != "https" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise HTTPException(503, "Browser sessions require HTTPS.")
    return origin


def secure_cookies() -> bool:
    return web_origin().startswith("https://")


def cookie_name(kind: str) -> str:
    return ("__Host-" if secure_cookies() else "") + "synapse_web_" + kind


def csrf_token(session_token: str) -> str:
    return hmac.new(settings.jwt_secret_key.encode(), ("web-csrf:" + session_token).encode(), hashlib.sha256).hexdigest()


def verify_csrf(request: Request, session_token: str) -> None:
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    if request.headers.get("origin") != web_origin():
        raise HTTPException(403, "Untrusted browser origin.")
    provided = request.headers.get("x-csrf-token", "")
    if not hmac.compare_digest(provided, csrf_token(session_token)):
        raise HTTPException(403, "Browser session verification failed. Reload and try again.")


async def validate_browser_session(request: Request, db: AsyncSession, *, update: bool = False) -> UserSession:
    from backend.security.auth import decode_token

    token = request.cookies.get(cookie_name("session"), "")
    if not token:
        raise HTTPException(401, "Sign in to continue.")
    payload = decode_token(token)
    if payload.get("type") != "refresh":
        raise HTTPException(401, "Invalid browser session.")
    try:
        user_id, session_id = UUID(payload["sub"]), UUID(payload["sid"])
    except (KeyError, ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(401, "Invalid browser session.") from exc
    verify_csrf(request, token)
    await set_identity_context(db, user_id)
    statement = select(UserSession).where(UserSession.id == session_id, UserSession.user_id == user_id)
    session = (await db.execute(statement.with_for_update() if update else statement)).scalar_one_or_none()
    if session is None or session.is_revoked or session.activation_attempt_id is not None or session.device_name != "Synapse Web":
        raise HTTPException(401, "Browser session expired. Sign in again.")
    expires = session.expires_at.replace(tzinfo=timezone.utc) if session.expires_at.tzinfo is None else session.expires_at
    if expires <= datetime.now(timezone.utc) or not hmac.compare_digest(session.refresh_token_hash, hashlib.sha256(token.encode()).hexdigest()):
        raise HTTPException(401, "Browser session expired. Sign in again.")
    return session


async def browser_user_id(request: Request, db: AsyncSession) -> UUID:
    session = await validate_browser_session(request, db)
    if not session.browser_unlocked:
        raise HTTPException(423, "Unlock App Lock before opening your workspace.")
    db.sync_session.info[BROWSER_AUTHORITY] = {
        "session_id": session.id, "user_id": session.user_id, "epoch": session.browser_lock_epoch,
    }
    db.sync_session.info[BROWSER_REQUEST] = request
    request.state.browser_session = True
    return session.user_id
