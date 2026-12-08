import hashlib
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import httpx
import pytest
from pydantic import ValidationError
from fastapi import FastAPI, HTTPException, Request

from backend.api.v1.web_auth import router
from backend.config import settings
from backend.security.auth import create_access_token, create_refresh_token, get_current_user_id
from backend.security.browser_session import browser_user_id, cookie_name, csrf_token, verify_csrf, web_origin
from backend.config import Settings


@pytest.fixture(autouse=True)
def browser_origin(monkeypatch):
    monkeypatch.setattr(settings, "web_origin", "https://app.synapse.test")


def request(method="GET", token="", origin=None, csrf=None):
    headers = [(b"cookie", f"{cookie_name('session')}={token}".encode())]
    if origin is not None:
        headers.append((b"origin", origin.encode()))
    if csrf is not None:
        headers.append((b"x-csrf-token", csrf.encode()))
    return Request({"type": "http", "method": method, "headers": headers, "path": "/", "query_string": b""})


def test_cookie_names_are_host_scoped():
    assert cookie_name("session") == "__Host-synapse_web_session"


@pytest.mark.parametrize("origin", ["http://example.com", "https://example.com/path", "https://example.com?x=1", "file:///tmp", "https://placeholder-1@example.test"])
def test_unsafe_origins_rejected(monkeypatch, origin):
    monkeypatch.setattr(settings, "web_origin", origin)
    with pytest.raises(HTTPException):
        web_origin()


@pytest.mark.parametrize("origin,csrf", [(None, None), ("https://evil.test", "valid"), ("https://app.synapse.test", "incorrect")])
def test_mutations_require_origin_and_bound_csrf(origin, csrf):
    with pytest.raises(HTTPException) as failure:
        verify_csrf(request("POST", origin=origin, csrf=csrf), "session")
    assert failure.value.status_code == 403


def test_correct_csrf_and_origin_pass():
    verify_csrf(request("POST", origin=web_origin(), csrf=csrf_token("session")), "session")
    assert csrf_token("another-session") != csrf_token("session")


@pytest.mark.anyio
async def test_native_bearer_still_works_without_browser_csrf():
    user_id = uuid4()
    db = AsyncMock()
    row = SimpleNamespace(activation_attempt_id=None, is_revoked=False, expires_at=datetime.now(timezone.utc) + timedelta(days=1))
    db.execute.return_value = Mock(scalar_one_or_none=Mock(return_value=row))
    assert await get_current_user_id(request("POST"), "Bearer " + create_access_token(user_id, uuid4()), db) == user_id


@pytest.mark.anyio
@pytest.mark.parametrize("revoked,expired,device", [(True, False, "Synapse Web"), (False, True, "Synapse Web"), (False, False, "Desktop")])
async def test_rejected_sessions(revoked, expired, device):
    token = create_refresh_token(uuid4(), uuid4())
    row = SimpleNamespace(activation_attempt_id=None, is_revoked=revoked, device_name=device, expires_at=datetime.now(timezone.utc) + timedelta(days=-1 if expired else 1), refresh_token_hash=hashlib.sha256(token.encode()).hexdigest())
    db = AsyncMock()
    db.execute.return_value = Mock(scalar_one_or_none=Mock(return_value=row))
    with pytest.raises(HTTPException) as failure:
        await browser_user_id(request(token=token), db)
    assert failure.value.status_code == 401


@pytest.mark.anyio
async def test_valid_browser_session_is_bound_to_user_and_rls():
    user_id = uuid4()
    token = create_refresh_token(user_id, uuid4())
    row = SimpleNamespace(id=uuid4(), user_id=user_id, browser_unlocked=True, browser_lock_epoch=1, activation_attempt_id=None, is_revoked=False, device_name="Synapse Web", expires_at=datetime.now(timezone.utc) + timedelta(days=1), refresh_token_hash=hashlib.sha256(token.encode()).hexdigest())
    db = AsyncMock()
    db.execute.return_value = Mock(scalar_one_or_none=Mock(return_value=row))
    db.sync_session.info = {}
    assert await browser_user_id(request(token=token), db) == user_id
    assert db.execute.call_args_list[0].args[1] == {"uid": str(user_id)}


@pytest.mark.anyio
async def test_login_uses_pkce_httponly_state_and_no_store():
    app = FastAPI()
    app.include_router(router, prefix="/api/v1")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=web_origin(), follow_redirects=False) as client:
        response = await client.get("/api/v1/auth/web/login")
    assert response.status_code == 303
    assert "code_challenge_method=S256" in response.headers["location"]
    assert "HttpOnly" in response.headers["set-cookie"]
    assert "Secure" in response.headers["set-cookie"]
    assert "Domain=" not in response.headers["set-cookie"]
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.anyio
async def test_callback_rejects_unbound_state_without_external_requests():
    from backend.db.session import get_db
    app = FastAPI()
    app.include_router(router, prefix="/api/v1")
    db = AsyncMock()
    app.dependency_overrides[get_db] = lambda: db
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=web_origin(), follow_redirects=False) as client:
        response = await client.get("/api/v1/auth/web/callback?code=untrusted&state=unbound")
    assert response.status_code == 303
    assert response.headers["location"] == web_origin() + "/?signin=failed"
    db.commit.assert_not_called()


@pytest.mark.anyio
@pytest.mark.parametrize('kind',['native','browser'])
async def test_pending_native_or_browser_session_never_authorizes(kind):
    user_id=uuid4();session_id=uuid4()
    token=create_access_token(user_id,session_id,native_handoff=True) if kind=='native' else create_refresh_token(user_id,session_id)
    row=SimpleNamespace(activation_attempt_id='A'*43,is_revoked=False,device_name='Synapse Web',
        expires_at=datetime.now(timezone.utc)+timedelta(days=1),refresh_token_hash=hashlib.sha256(token.encode()).hexdigest())
    db=AsyncMock();db.execute.return_value=Mock(scalar_one_or_none=Mock(return_value=row))
    with pytest.raises(HTTPException) as failure:
        if kind=='native':await get_current_user_id(request(), 'Bearer '+token,db)
        else:await browser_user_id(request(token=token),db)
    assert failure.value.status_code==401;db.commit.assert_not_called()
@pytest.mark.parametrize("unsafe", [
    {"web_evaluator_google_subjects": []},
    {"web_guest_demo_enabled": True},
    {"web_shared_vault_enabled": True},
])
def test_evaluator_preview_rejects_unsafe_configuration_without_echoing_secret_inputs(unsafe):
    candidate = {
        "database_url": "postgresql://synthetic:synthetic-password@127.0.0.1/synapse_test_fixture",
        "google_client_id": "synthetic-client",
        "google_client_secret": "synthetic-oauth-secret-marker",
        "jwt_secret_key": "synthetic-application-secret-marker",
        "web_evaluator_preview_enabled": True,
        "web_evaluator_google_subjects": ["synthetic-evaluator"],
        **unsafe,
    }
    with pytest.raises(ValidationError) as error:
        Settings(_env_file=None, **candidate)
    message = str(error.value)
    assert "Evaluator preview requires its own admission roster" in message
    assert "synthetic-password" not in message
    assert "secret-marker" not in message
