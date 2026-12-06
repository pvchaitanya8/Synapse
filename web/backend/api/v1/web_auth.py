"""Same-origin browser sign-in. Credentials are never returned to JavaScript."""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode
from uuid import uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
import jwt
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.api.v1.auth import _extract_google_identity, _upsert_user
from backend.config import settings
from backend.db.models import User, UserSession
from backend.db.session import get_db
from backend.security.auth import JWT_ALGORITHM, create_refresh_token, decode_token
from backend.security.browser_session import cookie_name, csrf_token, secure_cookies, validate_browser_session, web_origin

router = APIRouter(prefix="/auth/web", tags=["browser authentication"])


def set_cookie(response, kind: str, value: str, max_age: int) -> None:
    response.set_cookie(cookie_name(kind), value, max_age=max_age, path="/", secure=secure_cookies(), httponly=True, samesite="lax")
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


@router.get("/login")
async def login() -> RedirectResponse:
    import base64
    nonce = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = jwt.encode({"type": "web_oauth", "nonce": nonce, "verifier": verifier, "exp": datetime.now(timezone.utc) + timedelta(minutes=5)}, settings.jwt_secret_key, algorithm=JWT_ALGORITHM)
    query = urlencode({"client_id": settings.google_client_id, "redirect_uri": web_origin() + "/api/v1/auth/web/callback", "response_type": "code", "scope": "openid email profile", "state": nonce, "code_challenge": challenge, "code_challenge_method": "S256"})
    response = RedirectResponse("https://accounts.google.com/o/oauth2/v2/auth?" + query, status_code=303)
    set_cookie(response, "oauth", state, 300)
    return response


@router.get("/callback")
async def callback(request: Request, code: str | None = None, state: str | None = None, db: AsyncSession = Depends(get_db)) -> RedirectResponse:
    try:
        pending = decode_token(request.cookies.get(cookie_name("oauth"), ""))
        nonce = pending.get("nonce")
        verifier = pending.get("verifier")
        if pending.get("type") != "web_oauth" or not isinstance(nonce, str) or not isinstance(verifier, str) or not state or not secrets.compare_digest(state, nonce) or not code:
            raise HTTPException(400, "Invalid browser sign-in state.")
        async with httpx.AsyncClient(timeout=20) as client:
            token_response = await client.post("https://oauth2.googleapis.com/token", data={"client_id": settings.google_client_id, "client_secret": settings.google_client_secret, "code": code, "code_verifier": verifier, "grant_type": "authorization_code", "redirect_uri": web_origin() + "/api/v1/auth/web/callback"})
            token_response.raise_for_status()
            google_access = token_response.json().get("access_token")
            if not isinstance(google_access, str) or not google_access:
                raise HTTPException(401, "Google sign-in did not complete.")
            profile_response = await client.get("https://www.googleapis.com/oauth2/v3/userinfo", headers={"Authorization": "Bearer " + google_access})
            profile_response.raise_for_status()
            profile = profile_response.json()
        if profile.get("email_verified") is not True:
            raise HTTPException(401, "A verified Google account is required.")
        subject, email = _extract_google_identity(profile)
        if settings.web_evaluator_preview_enabled and subject not in settings.web_evaluator_google_subjects:
            raise HTTPException(403, "This identity is not admitted to the evaluator preview.")
        user = await _upsert_user(db, profile, subject, email)
        await db.execute(text("SELECT set_config('app.current_user_id', :uid, true)"), {"uid": str(user.id)})
        session_id = uuid4()
        token = create_refresh_token(user.id, session_id)
        db.add(UserSession(id=session_id, user_id=user.id, device_name="Synapse Web", refresh_token_hash=hashlib.sha256(token.encode()).hexdigest(), expires_at=(datetime.now(timezone.utc) + timedelta(days=settings.jwt_refresh_token_expire_days)).replace(tzinfo=None)))
        await db.commit()
        response = RedirectResponse(web_origin() + "/", status_code=303)
        set_cookie(response, "session", token, settings.jwt_refresh_token_expire_days * 86400)
    except (HTTPException, httpx.HTTPError, ValueError, KeyError):
        await db.rollback()
        response = RedirectResponse(web_origin() + "/?signin=failed", status_code=303)
        response.headers["Cache-Control"] = "no-store"
    response.delete_cookie(cookie_name("oauth"), path="/", secure=secure_cookies(), httponly=True, samesite="lax")
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


@router.get("/session")
async def session(request: Request, db: AsyncSession = Depends(get_db)) -> JSONResponse:
    browser = await validate_browser_session(request, db)
    user_id = browser.user_id
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    token = request.cookies.get(cookie_name("session"), "")
    if not user or not token:
        raise HTTPException(401, "Sign in to continue.")
    onboarding_completed = bool(
        (
            await db.execute(
                text(
                    "SELECT EXISTS (SELECT 1 FROM user_onboarding WHERE user_id = :user_id)"
                ),
                {"user_id": user_id},
            )
        ).scalar_one()
    )
    enrolled = (await db.execute(text(
        "SELECT EXISTS (SELECT 1 FROM browser_app_lock WHERE user_id = :user_id)"
    ), {"user_id": user_id})).scalar_one()
    protection = "ready" if browser.browser_unlocked and enrolled else "locked" if enrolled else "setup"
    return JSONResponse(
        {
            "protection": protection,
            "protection_epoch": browser.browser_lock_epoch,
            "expires_at": browser.expires_at.replace(tzinfo=timezone.utc).isoformat(),
            "user": {"id": str(user.id), "name": user.name, "email": user.email},
            "csrf_token": csrf_token(token),
            "onboarding_completed": onboarding_completed,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/logout")
async def logout(request: Request, db: AsyncSession = Depends(get_db)) -> JSONResponse:
    browser = await validate_browser_session(request, db, update=True)
    browser.is_revoked = True
    browser.browser_unlocked = False
    browser.browser_lock_epoch += 1
    await db.commit()
    response = JSONResponse({"status": "ok"}, headers={"Cache-Control": "no-store"})
    response.delete_cookie(cookie_name("session"), path="/", secure=secure_cookies(), httponly=True, samesite="lax")
    return response
