"""16B.3.2 — JWT boundary security tests.

Verifies that the auth layer correctly rejects all malformed, expired,
wrong-type, and wrong-key tokens, and that valid tokens for non-existent
users are rejected after the set_rls_context user-existence check.

Protected route under test: GET /api/v1/vaults/
  - Requires a valid access JWT
  - Goes through set_rls_context (which verifies user existence)

Run with: pytest backend/tests/test_jwt_boundaries.py -v
"""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from jose import jwt

workspace_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(workspace_root))

from dotenv import load_dotenv
load_dotenv(workspace_root / ".env")

from backend.config import settings
from backend.main import app

pytestmark = pytest.mark.anyio



JWT_ALGORITHM = "HS256"
PROTECTED_URL = "/api/v1/vaults/"


def _make_access_token(
    user_id=None,
    secret=None,
    token_type="access",
    exp_delta_minutes=15,
    extra_claims=None,
):
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id or uuid4()),
        "type": token_type,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=exp_delta_minutes)).timestamp()),
        **(extra_claims or {}),
    }
    return jwt.encode(
        payload,
        secret or settings.jwt_secret_key,
        algorithm=JWT_ALGORITHM,
    )


@pytest.fixture
def raw_client():
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


async def test_expired_token_returns_401(raw_client):
    token = _make_access_token(exp_delta_minutes=-60)
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": f"Bearer {token}"}
        )
    assert response.status_code == 401
    assert "expired" in response.json()["detail"].lower()


async def test_malformed_token_returns_401(raw_client):
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": "Bearer not.a.real.jwt"}
        )
    assert response.status_code == 401


async def test_wrong_signing_key_returns_401(raw_client):
    token = _make_access_token(secret="totally-wrong-secret-key-that-is-not-the-real-one")
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": f"Bearer {token}"}
        )
    assert response.status_code == 401


async def test_refresh_token_used_as_access_returns_401(raw_client):
    """Using a refresh token where an access token is required must be rejected."""
    token = _make_access_token(token_type="refresh")
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": f"Bearer {token}"}
        )
    assert response.status_code == 401
    assert "type" in response.json()["detail"].lower()


async def test_empty_bearer_token_returns_401(raw_client):
    """Authorization header present but token is empty string."""
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": "Bearer "}
        )
    assert response.status_code == 401


async def test_non_bearer_scheme_returns_401(raw_client):
    """Authorization header with unsupported scheme (Basic, Digest, etc.)."""
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": "Basic dXNlcjpwYXNz"}
        )
    assert response.status_code == 401


async def test_missing_authorization_header_returns_4xx(raw_client):
    """No Authorization header at all — RequestValidationError handler maps to 401."""
    async with raw_client as client:
        response = await client.get(PROTECTED_URL)
    assert response.status_code in (401, 422)


async def test_missing_auth_header_returns_401(raw_client):
    """BUG-P2-02: missing Authorization header must return 401, not 422."""
    async with raw_client as client:
        response = await client.get(PROTECTED_URL)
    assert response.status_code == 401
    assert response.json()["detail"] == "Not authenticated"


async def test_valid_token_for_nonexistent_user_returns_401(raw_client):
    """A well-formed, unexpired token whose user_id has no DB row must be rejected.

    This test validates the user-existence guard added to set_rls_context.
    The UUID is freshly generated, guaranteeing it has never been inserted.
    """
    phantom_user_id = uuid4()
    token = _make_access_token(user_id=phantom_user_id)
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": f"Bearer {token}"}
        )
    assert response.status_code == 401
    assert "not found" in response.json()["detail"].lower()


async def test_token_with_unknown_sub_type_returns_401(raw_client):
    """Token with sub that cannot be parsed as a UUID is rejected."""
    now = datetime.now(timezone.utc)
    payload = {
        "sub": "not-a-uuid",
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=15)).timestamp()),
    }
    token = jwt.encode(payload, settings.jwt_secret_key, algorithm=JWT_ALGORITHM)
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": f"Bearer {token}"}
        )
    assert response.status_code == 401


async def test_valid_access_token_with_existing_user_returns_200(raw_client):
    """Baseline: a valid token for a real user must reach the vault list."""
    from sqlmodel import select
    from backend.db.models import User
    from backend.db.session import AsyncSessionLocal

    user_id = uuid4()
    async with AsyncSessionLocal() as session:
        existing = (
            await session.execute(select(User).where(User.id == user_id))
        ).scalar_one_or_none()
        if existing is None:
            session.add(
                User(
                    id=user_id,
                    email=f"{user_id}@jwt-boundary.test",
                    google_oauth_id=f"g-jwt-{user_id}",
                    name="JWT Boundary Test User",
                )
            )
            await session.commit()

    token = _make_access_token(user_id=user_id)
    async with raw_client as client:
        response = await client.get(
            PROTECTED_URL, headers={"Authorization": f"Bearer {token}"}
        )
    assert response.status_code == 200
    assert isinstance(response.json(), list)
