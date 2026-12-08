"""Proof, transaction-local isolation and AEAD for temporary OAuth material.

Possession of public state is NOT credential authority. Routes must verify
client proof before decrypting payloads, publishing or cancelling a session.
"""
import base64
import hashlib
import hmac
import json
import re
import secrets
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException
from sqlalchemy import event, text
from sqlmodel import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from backend.config import settings
from backend.db.models import OAuthHandoff, UserSession
from backend.security.identity_context import set_identity_context
from backend.security.native_handoff import (
    COMPLETE_PLAINTEXT_BYTES, NativeHandoffIncompatible, marshal_complete,
)

TTL_SECONDS = 300
ID_PATTERN = r"^[A-Za-z0-9_-]{43}$"
VERIFIER_PATTERN = r"^[A-Za-z0-9._~-]{43,128}$"
CONTEXT_KEY = "app.oauth_attempt_id"
# An 8192-character callback code may contain 8192 non-BMP characters, each
# represented by twelve ASCII JSON bytes; {"code":""} contributes eleven.
CODE_PLAINTEXT_BYTES = 11 + 12 * 8192
_PLAINTEXT_BOUNDS = {'code': CODE_PLAINTEXT_BYTES, 'tokens': COMPLETE_PLAINTEXT_BYTES}
# AESGCM.encrypt appends its 16-byte tag; protect prefixes the 12-byte nonce.
_CIPHERTEXT_BOUNDS = {kind: 4 * ((size + 12 + 16 + 2) // 3)
    for kind, size in _PLAINTEXT_BOUNDS.items()}


def opaque_id() -> str:
    return secrets.token_urlsafe(32)


def challenge_for(verifier: str) -> str:
    if not re.fullmatch(VERIFIER_PATTERN, verifier):
        raise HTTPException(status_code=400, detail="Invalid sign-in proof.")
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode('ascii')).digest()).rstrip(b'=').decode('ascii')


def require_proof(row: OAuthHandoff, verifier: str) -> None:
    if not hmac.compare_digest(row.challenge, challenge_for(verifier)):
        raise HTTPException(status_code=400, detail="Invalid sign-in attempt or proof.")


def operational_key() -> bytes:
    value = settings.oauth_handoff_key.get_secret_value()
    try:
        if not re.fullmatch(ID_PATTERN, value):
            raise ValueError('shape')
        key = base64.b64decode(value + '=', altchars=b'-_', validate=True)
        if len(key) != 32 or base64.urlsafe_b64encode(key).rstrip(b'=').decode('ascii') != value:
            raise ValueError('canonical')
        return key
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=503, detail="Sign-in protection is unavailable.") from exc


def callback_uri() -> str:
    value = settings.google_handoff_redirect_uri
    try:
        parsed = urlsplit(value)
        valid = (bool(parsed.hostname) and not parsed.username and not parsed.password
                 and not parsed.query and not parsed.fragment
                 and parsed.path == '/api/v1/auth/google/handoff/callback'
                 and (parsed.scheme == 'https' or
                      (parsed.scheme == 'http' and parsed.hostname in {'localhost', '127.0.0.1', '::1'})))
        parsed.port  # Reject malformed ports before putting a secret in a request.
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(status_code=503, detail="Sign-in callback is unavailable.")
    return value


def _aad(row: OAuthHandoff, kind: str) -> bytes:
    return json.dumps({'purpose':'synapse-oauth-handoff-v1', 'id':row.id,
        'challenge':row.challenge, 'nonce':row.nonce, 'platform':row.platform,
        'expires_at':row.expires_at.isoformat(), 'expected_user':str(row.expected_user_id),
        'expected_session':str(row.expected_session_id), 'created_user':str(row.created_user_id),
        'created_session':str(row.created_session_id), 'kind':kind},
        sort_keys=True, separators=(',', ':')).encode('utf-8')


def _payload_bytes(kind: str, payload: object) -> bytes:
    if kind == 'tokens':
        return marshal_complete(payload, ensure_ascii=True)
    if kind != 'code' or not isinstance(payload, dict) or set(payload) != {'code'}:
        raise ValueError('shape')
    code = payload['code']
    if not isinstance(code, str) or not 1 <= len(code) <= 8192:
        raise NativeHandoffIncompatible()
    raw = json.dumps(payload, ensure_ascii=True, separators=(',', ':')).encode('utf-8')
    if len(raw) > CODE_PLAINTEXT_BYTES:
        raise NativeHandoffIncompatible()
    return raw


def _unique_object(pairs) -> dict:
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError('shape')
        value[key] = item
    return value


def protect(row: OAuthHandoff, kind: str, payload: dict) -> None:
    try:
        raw = _payload_bytes(kind, payload)
        nonce = secrets.token_bytes(12)
        ciphertext = base64.urlsafe_b64encode(nonce + AESGCM(operational_key()).encrypt(nonce, raw, _aad(row, kind))).decode('ascii')
        if len(ciphertext) > _CIPHERTEXT_BOUNDS[kind]:
            raise NativeHandoffIncompatible()
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=503, detail="Sign-in protection is unavailable.") from exc
    # Validate/encrypt completely before assigning either persistent field.
    row.ciphertext, row.payload_kind = ciphertext, kind


def reveal(row: OAuthHandoff, kind: str) -> dict:
    try:
        if row.payload_kind != kind or not row.ciphertext:
            raise ValueError('missing')
        if kind not in _PLAINTEXT_BOUNDS:
            raise ValueError('kind')
        if len(row.ciphertext) > _CIPHERTEXT_BOUNDS[kind]:
            raise NativeHandoffIncompatible()
        data = base64.b64decode(row.ciphertext, altchars=b'-_', validate=True)
        raw = AESGCM(operational_key()).decrypt(data[:12], data[12:], _aad(row, kind))
        if len(raw) > _PLAINTEXT_BOUNDS[kind]:
            raise NativeHandoffIncompatible()
        payload = json.loads(raw, object_pairs_hook=_unique_object)
        _payload_bytes(kind, payload)
        return payload
    except (InvalidTag, ValueError, TypeError) as exc:
        raise HTTPException(status_code=503, detail="Sign-in protection is unavailable.") from exc


def clear_payload(row: OAuthHandoff, status: str) -> None:
    row.ciphertext, row.payload_kind, row.status = None, None, status


@event.listens_for(Session, 'after_begin')
def apply_attempt_context(session: Session, _transaction, connection) -> None:
    attempt = session.info.get(CONTEXT_KEY)
    if attempt:
        connection.execute(text("SELECT set_config('app.oauth_attempt_id', :attempt, true)"), {'attempt':attempt})


async def set_attempt_context(db: AsyncSession, attempt: str) -> None:
    if not re.fullmatch(ID_PATTERN, attempt):
        raise HTTPException(status_code=400, detail="Invalid sign-in attempt or proof.")
    db.sync_session.info[CONTEXT_KEY] = attempt
    await db.execute(text("SELECT set_config('app.oauth_attempt_id', :attempt, true)"), {'attempt':attempt})


async def retire_pending_session(db: AsyncSession, row: OAuthHandoff) -> bool:
    """Exact issued-pending retirement, under the already locked handoff.

    NULL activation is ordinary/already activated, never implicit cancellation.
    An inconsistent issued-session binding blocks cleanup rather than erasing
    its only receipt. No user content or unrelated session is mutated.
    """
    if row.created_session_id is None:
        return False
    if row.created_user_id is None:
        raise RuntimeError('Pending sign-in retirement requires recovery')
    await set_identity_context(db, row.created_user_id)
    session = (await db.execute(select(UserSession).where(
        UserSession.id == row.created_session_id, UserSession.user_id == row.created_user_id,
    ).with_for_update())).scalar_one_or_none()
    if session is None or session.activation_attempt_id not in (None, row.id):
        raise RuntimeError('Pending sign-in retirement requires recovery')
    if session.activation_attempt_id is None:
        return False
    session.is_revoked = True
    return True


async def erase_expired(db: AsyncSession, *, batch: int = 100) -> int:
    """Retire exact pending authority before deleting expired auth receipts.

    Database time and RLS enforce expiry independently of caller filtering.
    SKIP LOCKED permits multiple workers without disrupting an active redemption.
    """
    if not 1 <= batch <= 100:
        raise ValueError('Invalid authentication cleanup bound')
    await db.execute(text("SELECT set_config('app.oauth_cleanup', 'on', true)"))
    rows = (await db.execute(select(OAuthHandoff).where(text(
        "expires_at <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')"
    )).order_by(OAuthHandoff.expires_at).limit(batch).with_for_update(skip_locked=True))).scalars().all()
    for row in rows:
        await retire_pending_session(db, row)
        await db.delete(row)
        # Flush BOTH the session retirement and receipt deletion under this
        # owner's transaction-local identity before selecting another owner.
        await db.flush()
    await db.commit()
    return len(rows)
