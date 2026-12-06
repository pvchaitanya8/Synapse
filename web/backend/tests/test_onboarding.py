"""Browser onboarding persists only the explicit completion marker."""
import asyncio
import hashlib
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import HTTPException, Request
from sqlmodel import select

from backend.config import settings
from backend.db.models import Page, User, UserSession, Vault
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import create_refresh_token, get_current_user_id
from backend.security.browser_session import browser_user_id, cookie_name, csrf_token
from helpers import rls_session

pytestmark = pytest.mark.anyio


async def _ensure_user(user_id: UUID, name: str = "Test User") -> None:
    async with AsyncSessionLocal() as session:
        existing = (
            await session.execute(select(User).where(User.id == user_id))
        ).scalar_one_or_none()
        if existing is not None:
            return
        session.add(
            User(
                id=user_id,
                email=f"{user_id}@test.local",
                google_oauth_id=f"google-{user_id}",
                name=name,
            )
        )
        await session.commit()


async def _create_cloud_vault(user_id: UUID) -> Vault:
    """Create a cloud vault for the user via direct DB insert."""
    from backend.sync_utils import generate_server_hlc

    async with rls_session(user_id) as session:
        vault = Vault(
            user_id=user_id,
            name="Test Cloud Vault",
            vault_type="cloud",
            icon_emoji="🧪",
            hlc_timestamp=generate_server_hlc(),
        )
        session.add(vault)
        await session.commit()
        await session.refresh(vault)
        return vault


@pytest.fixture
async def client_and_user_context():
    context = {"user_id": uuid4()}

    async def _override_current_user_id() -> UUID:
        return context["user_id"]

    app.dependency_overrides[get_current_user_id] = _override_current_user_id
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client, context
    app.dependency_overrides.clear()


async def test_onboarding_is_idempotent_and_leaves_new_workspace_empty(client_and_user_context):
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id)

    responses = await asyncio.gather(*(client.post("/api/v1/onboarding/complete") for _ in range(3)))
    for response in responses:
        assert response.status_code == 200
        assert response.json() == {"completed": True, "welcome_page_id": None}

    async with rls_session(user_id) as session:
        assert (await session.execute(select(Vault).where(Vault.user_id == user_id))).scalars().all() == []
        assert (await session.execute(select(Page))).scalars().all() == []


async def test_onboarding_preserves_existing_vault_without_provisioning_content(client_and_user_context):
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id)
    vault = await _create_cloud_vault(user_id)

    response = await client.post("/api/v1/onboarding/complete")
    assert response.status_code == 200
    assert response.json()["welcome_page_id"] is None
    async with rls_session(user_id) as session:
        assert (await session.get(Vault, vault.id)) is not None
        assert (await session.execute(select(Page).where(Page.vault_id == vault.id))).scalars().all() == []


async def _issue_session(user_id: UUID) -> str:
    session_id = uuid4()
    token = create_refresh_token(user_id, session_id)
    async with rls_session(user_id) as db:
        db.add(UserSession(
            id=session_id, user_id=user_id, device_name="Synapse Web",
            refresh_token_hash=hashlib.sha256(token.encode()).hexdigest(),
            expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
        ))
        await db.commit()
    return token


async def test_regular_browser_requires_enrollment_then_lock_and_recovers_only_with_user_key():
    first_user, second_user = uuid4(), uuid4()
    await _ensure_user(first_user)
    await _ensure_user(second_user)
    session_token = await _issue_session(first_user)
    other_token = await _issue_session(second_user)
    reopen_token = await _issue_session(first_user)
    lock_route = "/api/v1/auth/web/protection/"
    origin = settings.web_origin
    key = "dd" * 32
    new_key = "bb" * 32
    password = "synthetic passphrase for QA"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=origin,
                                 headers={"origin": origin}) as client:
        def use_token(token):
            client.cookies.set(cookie_name("session"), token)
            client.headers["x-csrf-token"] = csrf_token(token)

        use_token(session_token)
        before = await client.get("/api/v1/auth/web/session")
        assert before.status_code == 200
        assert before.json()["protection"] == "setup"
        assert before.json()["onboarding_completed"] is False
        assert before.headers["cache-control"] == "no-store"
        assert (await client.get("/api/v1/vaults/")).status_code == 423
        assert (await client.post("/api/v1/onboarding/complete")).status_code == 423
        assert (await client.post(lock_route + "enroll", json={"passphrase": password, "recovery_key": key})).status_code == 204
        assert (await client.post("/api/v1/onboarding/complete")).status_code == 200
        assert (await client.get("/api/v1/vaults/")).json() == []
        stale_request = Request({"type": "http", "method": "GET", "path": "/api/v1/vaults/",
                                 "headers": [(b"cookie", f"{cookie_name('session')}={session_token}".encode())]})
        async with AsyncSessionLocal() as stale:
            assert await browser_user_id(stale_request, stale) == first_user
            assert (await client.post(lock_route + "lock")).status_code == 204
            with pytest.raises(HTTPException) as denied:
                await stale.commit()
            assert denied.value.status_code == 423
            await stale.rollback()
        assert (await client.get("/api/v1/vaults/")).status_code == 423
        assert (await client.post(lock_route + "unlock", json={"passphrase": "wrong synthetic passphrase"})).status_code == 403
        assert (await client.post(lock_route + "unlock", json={"passphrase": password})).status_code == 204

        use_token(reopen_token)
        assert (await client.get("/api/v1/auth/web/session")).json()["protection"] == "locked"
        assert (await client.post(lock_route + "enroll", json={"passphrase": password, "recovery_key": new_key})).status_code == 409
        recovery = {"passphrase": "replacement synthetic passphrase", "recovery_key": new_key, "previous_recovery_key": key}
        assert (await client.post(lock_route + "recover", json={**recovery, "previous_recovery_key": "ff" * 32})).status_code == 403
        assert (await client.post(lock_route + "recover", json=recovery)).status_code == 204
        assert (await client.get("/api/v1/auth/web/session")).json()["onboarding_completed"] is True
        assert (await client.get("/api/v1/vaults/")).status_code == 200

        use_token(other_token)
        second = (await client.get("/api/v1/auth/web/session")).json()
        assert second["user"]["id"] == str(second_user)
        assert second["protection"] == "setup"
        assert second["onboarding_completed"] is False

async def test_browser_erasure_can_remove_its_own_authority_after_unlock():
    user_id = uuid4()
    await _ensure_user(user_id)
    token = await _issue_session(user_id)
    origin = settings.web_origin
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=origin,
                                 headers={"origin": origin, "x-csrf-token": csrf_token(token)}) as client:
        client.cookies.set(cookie_name("session"), token)
        assert (await client.delete("/api/v1/users/me")).status_code == 423
        enrolled = await client.post("/api/v1/auth/web/protection/enroll", json={
            "passphrase": "synthetic deletion fixture", "recovery_key": "ee" * 32,
        })
        assert enrolled.status_code == 204
        assert (await client.delete("/api/v1/users/me")).status_code == 204
        assert (await client.get("/api/v1/auth/web/session")).status_code == 401
