"""Staged proof-bound broker, unavailable without its own key/callback.

Matching clients, legacy-route retirement and real-provider qualification are
required before delivery. This is not a fallback for state-only polling.
"""
import hashlib
import hmac
import logging
import re
from datetime import timedelta
from typing import Annotated, Literal
from urllib.parse import urlencode
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from slowapi.util import get_remote_address
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException as StarletteHTTPException
from sqlmodel import select

from backend.config import settings
from backend.db.models import OAuthHandoff, User, UserSession, utc_now
from backend.db.session import get_db
from backend.rate_limiter import limiter
from backend.security.auth import (
    create_access_token, create_refresh_token, decode_token,
    exchange_google_code, get_current_user_id,
)
from backend.security.identity_context import set_identity_context
from backend.security.native_handoff import marshal_complete, native_profile
from backend.security.oauth_handoff import (
    ID_PATTERN, VERIFIER_PATTERN, TTL_SECONDS, callback_uri, clear_payload,
    opaque_id, operational_key, protect, require_proof, reveal, set_attempt_context,
    retire_pending_session,
)


class PrivateRoute(APIRoute):
    validation_detail = 'Invalid sign-in request.'
    failure_detail = 'Sign-in is temporarily unavailable. Start again if the attempt expires.'
    failure_code = 'OAUTH_HANDOFF_INTERNAL_ERROR'

    def get_route_handler(self):
        original = super().get_route_handler()
        async def private(request: Request):
            try:
                response = await original(request)
            except RequestValidationError:
                # Default validation errors can echo a verifier or code.
                response = JSONResponse({'detail':self.validation_detail}, status_code=400)
            except StarletteHTTPException as exc:
                # SlowAPI uses Starlette's base class, not FastAPI's subclass.
                detail = 'Too many sign-in requests. Try again shortly.' if exc.status_code == 429 else exc.detail
                response = JSONResponse({'detail':detail}, status_code=exc.status_code, headers=exc.headers)
            except Exception:
                # No body, token, SQL parameters or traceback enters exception
                # handlers/automatic telemetry or local logs.
                logging.getLogger(__name__).error(self.failure_code)
                response = JSONResponse({'detail':self.failure_detail}, status_code=500)
            response.headers.update({'Cache-Control':'no-store', 'Pragma':'no-cache',
                'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff'})
            return response
        return private


router = APIRouter(prefix='/google/handoff', tags=['auth'], route_class=PrivateRoute)
AttemptID = Annotated[str, Field(pattern=ID_PATTERN)]


class InitRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    protocol_version: Annotated[int, Field(strict=True, ge=2, le=2)]
    challenge: AttemptID
    platform: Literal['desktop', 'mobile']


class ProofRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    protocol_version: Annotated[int, Field(strict=True, ge=2, le=2)]
    attempt_id: AttemptID
    verifier: SecretStr = Field(min_length=43, max_length=128)


def _proof(body: ProofRequest) -> str:
    verifier = body.verifier.get_secret_value()
    if not re.fullmatch(VERIFIER_PATTERN, verifier):
        raise HTTPException(status_code=400, detail='Invalid sign-in attempt or proof.')
    return verifier


async def _attempt(db: AsyncSession, attempt_id: str) -> OAuthHandoff:
    await set_attempt_context(db, attempt_id)
    row = (await db.execute(select(OAuthHandoff).where(OAuthHandoff.id == attempt_id)
        .with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=400, detail='Invalid sign-in attempt or proof.')
    return row


async def _expired(db: AsyncSession, row: OAuthHandoff) -> bool:
    if row.expires_at <= utc_now():
        # Receipt expiry must never retire an activated session. Only exact
        # still-pending authority is retired before its receipt is erased.
        await retire_pending_session(db, row)
        clear_payload(row, 'expired')
        await db.commit()
        return True
    return False


async def _bound_session(db: AsyncSession, user_id, session_id, *, pending_attempt: str | None = None) -> UserSession | None:
    if user_id is None or session_id is None:
        return None
    await set_identity_context(db, user_id)
    row = (await db.execute(select(UserSession).where(UserSession.id == session_id,
        UserSession.user_id == user_id).with_for_update())).scalar_one_or_none()
    if row is None or row.is_revoked or row.expires_at <= utc_now():
        return None
    if pending_attempt is None and row.activation_attempt_id is not None:
        return None
    if pending_attempt is not None and row.activation_attempt_id not in (None, pending_attempt):
        return None
    return row


async def _fail(db: AsyncSession, row: OAuthHandoff) -> dict:
    await retire_pending_session(db, row)
    clear_payload(row, 'failed')
    await db.commit()
    return {'status':'failed'}


@router.post('/init')
@limiter.limit('30/minute', key_func=get_remote_address)
async def initialize(request: Request, body: InitRequest, db: AsyncSession = Depends(get_db)) -> dict:
    operational_key()
    redirect = callback_uri()
    if not settings.google_client_id.strip() or not settings.google_client_secret.strip():
        raise HTTPException(status_code=503, detail='Google sign-in is unavailable.')
    expected_user = expected_session = None
    authorization = request.headers.get('Authorization')
    if authorization is not None:
        expected_user = await get_current_user_id(request, authorization, db)
        expected_session = UUID(decode_token(authorization[len('Bearer '):].strip())['sid'])
    row = OAuthHandoff(id=opaque_id(), challenge=body.challenge, nonce=opaque_id(),
        platform=body.platform, expires_at=utc_now() + timedelta(seconds=TTL_SECONDS),
        expected_user_id=expected_user, expected_session_id=expected_session)
    await set_attempt_context(db, row.id)
    db.add(row)
    await db.commit()
    query = urlencode({'client_id':settings.google_client_id, 'redirect_uri':redirect,
        'response_type':'code', 'scope':'openid email profile', 'state':row.id,
        'nonce':row.nonce, 'code_challenge':row.challenge, 'code_challenge_method':'S256',
        'prompt':'select_account'})
    return {'auth_url':'https://accounts.google.com/o/oauth2/v2/auth?' + query,
        'attempt_id':row.id, 'expires_in':TTL_SECONDS, 'protocol_version':2}


@router.get('/callback', response_class=HTMLResponse)
@limiter.limit('60/minute', key_func=get_remote_address)
async def callback(request: Request, state: AttemptID,
                   code: Annotated[str | None, Field(max_length=8192)] = None,
                   error: Annotated[str | None, Field(max_length=256)] = None,
                   db: AsyncSession = Depends(get_db)) -> HTMLResponse:
    row = await _attempt(db, state)
    if not await _expired(db, row) and row.status == 'pending':
        if error is not None or not code:
            clear_payload(row, 'failed')
        else:
            protect(row, 'code', {'code':code})
            row.status = 'authorized'
        await db.commit()
    return HTMLResponse('Return to Synapse to finish sign-in. If it has expired, start sign-in again.',
        headers={'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"})


@router.post('/redeem')
@limiter.limit('240/minute', key_func=get_remote_address)
async def redeem(request: Request, body: ProofRequest, db: AsyncSession = Depends(get_db)) -> dict:
    verifier = _proof(body)
    row = await _attempt(db, body.attempt_id)
    require_proof(row, verifier)
    if await _expired(db, row):
        return {'status':'expired'}
    if row.status == 'complete':
        initiating = None
        if row.expected_user_id is not None:
            initiating = await _bound_session(db, row.expected_user_id, row.expected_session_id)
            if initiating is None:
                created = await _bound_session(db, row.created_user_id, row.created_session_id, pending_attempt=row.id)
                if created is not None:
                    created.is_revoked = True
                return await _fail(db, row)
        session = await _bound_session(db, row.created_user_id, row.created_session_id, pending_attempt=row.id)
        if session is None:
            return await _fail(db, row)
        if await _expired(db, row):
            return {'status':'expired'}
        if initiating is not None and (initiating.is_revoked or initiating.expires_at <= utc_now()):
            return await _fail(db, row)
        result = reveal(row, 'tokens')
        if not hmac.compare_digest(session.refresh_token_hash,
                hashlib.sha256(result['refresh_token'].encode()).hexdigest()):
            clear_payload(row, 'acknowledged')
            await db.commit()
            return {'status':'acknowledged'}
        return Response(marshal_complete(result), media_type='application/json')
    if row.status == 'redeeming':
        # Durable marker survived a worker failure or a narrowly raced second
        # request between transactions. Never try the one-use provider code again.
        if row.redemption_started_at is None or row.redemption_started_at + timedelta(seconds=30) <= utc_now():
            return await _fail(db, row)
        return {'status':'pending'}
    if row.status != 'authorized':
        return {'status':row.status}
    code = reveal(row, 'code')['code']
    # Commit uncertainty BEFORE external I/O. If process/commit/publication fails
    # after Google consumes the code, a retry cannot roll back into AUTHORIZED.
    clear_payload(row, 'redeeming')
    row.redemption_started_at = utc_now()
    await db.commit()
    row = await _attempt(db, body.attempt_id)
    require_proof(row, verifier)
    if await _expired(db, row):
        return {'status':'expired'}
    if row.status != 'redeeming':
        return {'status':row.status}
    try:
        profile = await exchange_google_code(code, callback_uri(),
            code_verifier=verifier, expected_nonce=row.nonce)
    except HTTPException:
        # A lost provider response may have consumed its one-use code.
        # Clear it; a fresh interactive attempt is safer than silent reuse.
        return await _fail(db, row)
    if await _expired(db, row):
        return {'status':'expired'}
    initiating = None
    if row.expected_user_id is not None:
        initiating = await _bound_session(db, row.expected_user_id, row.expected_session_id)
        if initiating is None:
            return await _fail(db, row)
    if await _expired(db, row):
        return {'status':'expired'}
    user = (await db.execute(select(User).where(User.google_oauth_id == profile['sub']))).scalar_one_or_none()
    if user is None:
        if row.expected_user_id is not None:
            return await _fail(db, row)
        # Never link by email. Recover only an exact subject from a creation race.
        try:
            async with db.begin_nested():
                name, picture = profile.get('name'), profile.get('picture')
                user = User(email=profile['email'], google_oauth_id=profile['sub'],
                    name=name if isinstance(name,str) and name else profile['email'],
                    picture=picture if isinstance(picture,str) else None)
                db.add(user)
                await db.flush()
        except IntegrityError:
            user = (await db.execute(select(User).where(User.google_oauth_id == profile['sub']))).scalar_one_or_none()
            if user is None:
                return await _fail(db, row)
    if row.expected_user_id is not None and row.expected_user_id != user.id:
        return await _fail(db, row)
    # Preserve ordinary stored profiles. An unsupported native profile leaves
    # the committed Redeeming fence intact and stages no pending session.
    native_user = native_profile({'id':str(user.id), 'email':user.email, 'name':user.name})
    await set_identity_context(db, user.id)
    session_id = uuid4()
    access, refresh = create_access_token(user.id, session_id, native_handoff=True), create_refresh_token(user.id, session_id, native_handoff=True)
    result = {'status':'complete', 'access_token':access, 'refresh_token':refresh, 'user':native_user}
    wire = marshal_complete(result)
    db.add(UserSession(id=session_id, user_id=user.id,
        refresh_token_hash=hashlib.sha256(refresh.encode()).hexdigest(), activation_attempt_id=row.id,
        expires_at=utc_now() + timedelta(days=settings.jwt_refresh_token_expire_days)))
    await db.flush()
    if row.expires_at <= utc_now():
        # Pending user/session writes must not become orphaned credentials.
        await db.rollback()
        row = await _attempt(db, body.attempt_id)
        await _expired(db, row)
        return {'status':'expired'}
    if initiating is not None and (initiating.is_revoked or initiating.expires_at <= utc_now()):
        # Roll back the staged session before recording failure. No unowned
        # session or apparently reusable provider code survives this boundary.
        await db.rollback()
        row = await _attempt(db, body.attempt_id)
        return await _fail(db, row)
    row.created_user_id, row.created_session_id, row.status = user.id, session_id, 'complete'
    protect(row, 'tokens', result)
    await db.commit()  # One atomic session/receipt/publication boundary.
    return Response(wire, media_type='application/json')


@router.post('/acknowledge')
@limiter.limit('60/minute', key_func=get_remote_address)
async def acknowledge(request: Request, body: ProofRequest, db: AsyncSession = Depends(get_db)) -> dict:
    row = await _attempt(db, body.attempt_id)
    require_proof(row, _proof(body))
    if await _expired(db, row):
        return {'status':'expired'}
    if row.status in ('complete', 'acknowledged'):
        initiating = None
        if row.expected_user_id is not None:
            initiating = await _bound_session(db, row.expected_user_id, row.expected_session_id)
            if initiating is None:
                return await _fail(db, row)
        session = await _bound_session(db, row.created_user_id, row.created_session_id, pending_attempt=row.id)
        if session is None:
            return await _fail(db, row)
        # A lock wait can outlast the receipt or session. Recheck both before
        # changing activation; no revoked session is ever resurrected.
        if await _expired(db, row):
            return {'status':'expired'}
        if initiating is not None and (initiating.is_revoked or initiating.expires_at <= utc_now()):
            return await _fail(db, row)
        if session.is_revoked or session.expires_at <= utc_now():
            return await _fail(db, row)
        if row.status == 'acknowledged':
            if session.activation_attempt_id is not None:
                return await _fail(db, row)
            return {'status':'acknowledged'}
        session.activation_attempt_id = None
        clear_payload(row, 'acknowledged')
        await db.commit()
    return {'status':row.status}


@router.post('/cancel')
@limiter.limit('60/minute', key_func=get_remote_address)
async def cancel(request: Request, body: ProofRequest, db: AsyncSession = Depends(get_db)) -> dict:
    row = await _attempt(db, body.attempt_id)
    require_proof(row, _proof(body))
    if await _expired(db, row):
        return {'status':'expired'}
    if row.created_session_id is not None:
        session = await _bound_session(db, row.created_user_id, row.created_session_id, pending_attempt=row.id)
        if session is not None:
            session.is_revoked = True
    clear_payload(row, 'cancelled')
    await db.commit()
    return {'status':'cancelled'}
