from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hmac
from typing import Any
from uuid import UUID, uuid4

import httpx
from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession
from backend.db.session import get_db
import jwt
from jwt.exceptions import ExpiredSignatureError, InvalidTokenError

from backend.config import settings
from backend.db.models import UserSession
from backend.security.identity_context import set_identity_context
from backend.security.session_disposition import SessionAdmissionDenied
from sqlmodel import select

JWT_ALGORITHM = "HS256"
NATIVE_HANDOFF_AUDIENCE = "synapse-native-handoff-v1"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def create_access_token(user_id: UUID, session_id: UUID, *, native_handoff: bool = False) -> str:
    now = _now_utc()
    payload = {
        "sub": str(user_id),
        "sid": str(session_id),
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int(
            (now + timedelta(minutes=settings.jwt_access_token_expire_minutes)).timestamp()
        ),
    }
    if native_handoff:
        payload["aud"] = NATIVE_HANDOFF_AUDIENCE
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=JWT_ALGORITHM)


def create_refresh_token(user_id: UUID, session_id: UUID, *, native_handoff: bool = False) -> str:
    now = _now_utc()
    payload = {
        "sub": str(user_id),
        "sid": str(session_id),
        "type": "refresh",
        "jti": str(uuid4()),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(days=settings.jwt_refresh_token_expire_days)).timestamp()),
    }
    if native_handoff:
        payload["aud"] = NATIVE_HANDOFF_AUDIENCE
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=JWT_ALGORITHM)


def decode_token(token: str) -> dict[str, Any]:
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret_key,
            algorithms=[JWT_ALGORITHM],
            # Accept existing no-audience tokens and one exact native audience.
            # Signature/algorithm/time verification remains enabled. Older
            # codecs reject the new audience instead of admitting pending JWTs.
            options={"require": ["exp"], "verify_aud": False},
        )
        if "aud" in payload and payload["aud"] != NATIVE_HANDOFF_AUDIENCE:
            raise InvalidTokenError("Unsupported token audience")
        return payload
    except ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token expired.",
        ) from exc
    except InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token.",
        ) from exc


async def get_current_user_id(request: Request, authorization: str | None = Header(default=None), db: AsyncSession = Depends(get_db)) -> UUID:
    if authorization is None:
        from backend.security.browser_session import browser_user_id
        return await browser_user_id(request, db)
    if not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authorization header.",
        )

    token = authorization[len("Bearer ") :].strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing bearer token.",
        )

    payload = decode_token(token)
    if payload.get("type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type.",
        )

    subject, session = payload.get("sub"), payload.get("sid")
    if not isinstance(subject, str) or not isinstance(session, str):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid access session. Sign in again.",
        )

    try:
        user_id, session_id = UUID(subject), UUID(session)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token subject.",
        ) from exc

    await set_identity_context(db, user_id)
    row = (await db.execute(select(UserSession).where(
        UserSession.id == session_id, UserSession.user_id == user_id,
    ))).scalar_one_or_none()
    if row is None or row.is_revoked or row.activation_attempt_id is not None:
        raise SessionAdmissionDenied("Access session expired. Sign in again.")
    expires = row.expires_at.replace(tzinfo=timezone.utc) if row.expires_at.tzinfo is None else row.expires_at
    if expires <= _now_utc():
        raise SessionAdmissionDenied("Access session expired. Sign in again.")
    return user_id


async def exchange_google_code(code: str, redirect_uri: str | None = None, *,
                               code_verifier: str | None = None,
                               expected_nonce: str | None = None) -> dict[str, Any]:
    if (code_verifier is None) != (expected_nonce is None):
        raise HTTPException(status_code=400, detail="Incomplete Google sign-in proof.")
    try:
        # This confidential exchange is the provenance boundary below. Do not
        # inherit ambient proxies or follow redirects with the client secret.
        async with httpx.AsyncClient(timeout=20, trust_env=False, follow_redirects=False) as client:
            response = await client.post(
                GOOGLE_TOKEN_URL,
                data={
                    "client_id": settings.google_client_id,
                    "client_secret": settings.google_client_secret,
                    "code": code,
                    "grant_type": "authorization_code",
                    "redirect_uri": redirect_uri or settings.google_redirect_uri,
                    **({"code_verifier": code_verifier} if code_verifier is not None else {}),
                },
            )
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google token exchange failed.",
        ) from exc

    if response.status_code != status.HTTP_200_OK:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google token exchange failed.",
        )

    try:
        token_data = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=401, detail="Invalid Google token response.") from exc
    if not isinstance(token_data, dict):
        raise HTTPException(status_code=401, detail="Invalid Google token response.")
    id_token = token_data.get("id_token")
    if not isinstance(id_token, str):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google id_token missing.",
        )

    try:
        # Google documents direct authenticated, intermediary-free TLS code
        # exchange as token provenance. This is NOT a generic ID-token verifier:
        # caller-supplied tokens would additionally require Google's JWKS.
        # Validate identity claims even within this transport trust boundary.
        if jwt.get_unverified_header(id_token).get("alg") != "RS256":
            raise InvalidTokenError("Unexpected Google signing algorithm")
        claims = jwt.decode(id_token, audience=settings.google_client_id,
            issuer=("https://accounts.google.com", "accounts.google.com"), options={
                "verify_signature": False, "verify_exp": True, "verify_iat": True,
                "verify_nbf": True, "verify_aud": True, "verify_iss": True,
                "require": ["iss", "aud", "exp", "iat", "sub"],
            })
        subject, email = claims.get("sub"), claims.get("email")
        if (not isinstance(subject, str) or not subject.strip() or not subject.isascii()
                or len(subject) > 255 or not isinstance(email, str) or not email.strip()
                or type(claims["exp"]) is not int or type(claims["iat"]) is not int
                or claims["exp"] <= claims["iat"]):
            raise InvalidTokenError("Invalid Google identity shape")
        # Google's documented server-flow example also uses the exact string
        # 'true'. Never coerce arbitrary truthy strings or numbers to consent.
        verified = claims.get("email_verified")
        if verified is not True and verified != "true":
            raise InvalidTokenError("Unverified Google email")
        audience, presenter = claims["aud"], claims.get("azp")
        if expected_nonce is not None:
            nonce = claims.get('nonce')
            if not isinstance(nonce, str) or not hmac.compare_digest(nonce, expected_nonce):
                raise InvalidTokenError("Invalid Google nonce")
        if ((presenter is not None and presenter != settings.google_client_id)
                or (isinstance(audience, list) and len(audience) > 1
                    and presenter != settings.google_client_id)):
            raise InvalidTokenError("Ambiguous Google presenter")
    except (InvalidTokenError, TypeError, ValueError, OverflowError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Google id_token.",
        ) from exc

    return {
        "email": claims.get("email"),
        "sub": claims.get("sub"),
        "name": claims.get("name"),
        "picture": claims.get("picture"),
    }
