"""Exact self-session retirement, not account authorization or content access.

The legacy logout's nonenumerating OK remains unchanged. A valid signed native
refresh credential can instead obtain a narrow, identity-bound postcondition for
specialized native recovery, including a lost committed ACK after receipt expiry.
"""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.api.v1.oauth_handoff import PrivateRoute
from backend.db.models import UserSession
from backend.db.session import get_db
from backend.security.auth import NATIVE_HANDOFF_AUDIENCE, decode_token
from backend.security.identity_context import set_identity_context

MAX_REQUEST_BYTES = 20_480


class NativeSessionRoute(PrivateRoute):
    validation_detail = 'Invalid session retirement request.'
    failure_detail = 'Session retirement is unconfirmed. Keep the saved recovery evidence.'
    failure_code = 'NATIVE_SESSION_RETIREMENT_INTERNAL_ERROR'

    def get_route_handler(self):
        private = super().get_route_handler()

        async def bounded(request: Request):
            received = 0

            async def receive():
                nonlocal received
                message = await request.receive()
                if message['type'] == 'http.request':
                    received += len(message.get('body', b''))
                    if received > MAX_REQUEST_BYTES:
                        raise HTTPException(413, 'Session retirement request is too large.')
                return message

            # The private handler owns all parsing failures and no-store headers.
            # Bound the actual ASGI body, not just an untrusted length header.
            return await private(Request(request.scope, receive=receive))

        return bounded


class RetireRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    refresh_token: SecretStr = Field(min_length=1, max_length=16_384)


router = APIRouter(tags=['auth'], route_class=NativeSessionRoute)


@router.post('/native/session/retire')
async def retire_native_session(body: RetireRequest, db: AsyncSession = Depends(get_db)) -> JSONResponse:
    """Retire only the session identified by a valid native refresh signature.

    A consumed refresh token may still revoke its own unchanged session. It
    cannot rotate, activate a pending handoff, authorize another account or
    mutate content. Expired/legacy/access credentials grant no such receipt.
    """
    token = body.refresh_token.get_secret_value()
    payload = decode_token(token)
    try:
        if payload.get('type') != 'refresh' or payload.get('aud') != NATIVE_HANDOFF_AUDIENCE:
            raise ValueError()
        sub, sid = payload.get('sub'), payload.get('sid')
        if not isinstance(sub, str) or not isinstance(sid, str):
            raise ValueError()
        user_id, session_id = UUID(sub), UUID(sid)
        if user_id.int == 0 or session_id.int == 0:
            raise ValueError()
    except (ValueError, TypeError):
        raise HTTPException(401, 'Session retirement requires qualified credentials.') from None

    await set_identity_context(db, user_id)
    session = (await db.execute(select(UserSession).where(
        UserSession.id == session_id, UserSession.user_id == user_id,
    ).with_for_update())).scalar_one_or_none()
    # A valid credential at dispatch may expire while waiting on another
    # transaction. Recheck the same immutable token before mutation/receipt.
    decode_token(token)
    if session is not None:
        session.is_revoked = True
    # Never return a committed-retirement claim before this transaction settles.
    # Missing is a separate point-in-time inactive postcondition, not a fabricated
    # revocation event. No ID is accepted from a request field or cookie.
    await db.commit()
    return JSONResponse({'status': 'retired' if session is not None else 'absent',
        'user_id': str(user_id), 'session_id': str(session_id)})
