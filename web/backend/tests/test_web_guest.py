"""Guest admission and capture through the actual restricted PostgreSQL role."""
import asyncio
import os
import secrets
from datetime import timedelta
from uuid import uuid4

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from backend.config import settings
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.web_guest import bind_credential, credential_digest
from backend.services.web_guest_administration import (
    issue_invitation, purge_retired_capture_workspace, retire_expired_invitations, revoke_invitation,
)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def demo(monkeypatch):
    monkeypatch.setattr(settings, "web_guest_demo_enabled", True)
    monkeypatch.setattr(settings, "web_guest_key", SecretStr(secrets.token_hex(32)))
    owner_url = os.environ["TEST_MIGRATION_DATABASE_URL"]
    assert owner_url != os.environ["TEST_DATABASE_URL"]
    owner = create_async_engine(owner_url, echo=False)
    try:
        yield owner
    finally:
        await owner.dispose()


async def invitation(owner):
    async with owner.begin() as conn:
        return await issue_invitation(conn, lifetime=timedelta(minutes=10))


def client():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=settings.web_origin,
                             headers={"origin": settings.web_origin})


async def redeem(browser, token):
    r = await browser.post("/api/v1/demo/redeem", json={"invitation": token})
    if r.status_code == 200:
        browser.headers["x-csrf-token"] = r.json()["csrf_token"]
    return r


async def onboard(browser, raw, name, pin):
    admitted = await redeem(browser, raw)
    assert admitted.status_code == 200
    assert admitted.json()["phase"] == "profile"
    profile = await browser.post("/api/v1/demo/profile", json={"display_name": name})
    assert profile.status_code == 200
    assert profile.json()["phase"] == "privacy"
    state = await browser.post("/api/v1/demo/privacy", json={"pin": pin})
    assert state.status_code == 200
    assert state.json()["phase"] == "ready"
    return state.json()


@pytest.mark.anyio
async def test_guest_invitation_scope_and_runtime_privileges(demo):
    own_id, own_token = await invitation(demo)
    other_id, other_token = await invitation(demo)
    async with AsyncSessionLocal() as db:
        privileges = (await db.execute(text("""
            SELECT pg_has_role(current_user, 'synapse_api', 'USAGE'),
                   has_table_privilege('web_guest_admission', 'SELECT'),
                   has_table_privilege('web_guest_admission', 'UPDATE'),
                   has_table_privilege('web_guest_admission', 'INSERT'),
                   has_table_privilege('web_guest_admission', 'DELETE'),
                   has_table_privilege('browser_app_lock', 'DELETE')
        """))).one()
        assert tuple(privileges) == (True, True, True, False, False, False)
        assert (await db.execute(text("SELECT id FROM web_guest_admission"))).scalars().all() == []
        await bind_credential(db, "invitation", credential_digest("invitation", own_token))
        assert (await db.execute(text("SELECT id FROM web_guest_admission"))).scalars().all() == [own_id]
        other_rows = (await db.execute(text("""
            UPDATE web_guest_admission SET failed_attempts = failed_attempts + 1
            WHERE id = :other_id RETURNING id
        """), {"other_id": other_id})).scalars().all()
        assert other_rows == []
        await db.commit()
        assert (await db.execute(text("SELECT id FROM web_guest_admission"))).scalars().all() == []
    async with client() as browser:
        assert (await redeem(browser, own_token)).status_code == 200
    async with client() as browser:
        assert (await redeem(browser, other_token)).status_code == 200


@pytest.mark.anyio
async def test_concurrent_and_expired_invitation(demo):
    _, raw = await invitation(demo)
    expired_id, expired = await invitation(demo)
    async with demo.begin() as conn:
        await conn.execute(text("UPDATE web_guest_admission SET invitation_expires_at = now() - interval '1 second' WHERE id = :id"),
                           {"id": expired_id})
    async with client() as first, client() as second, client() as replay:
        results = await asyncio.gather(redeem(first, raw), redeem(second, raw))
        assert sorted(r.status_code for r in results) == [200, 403]
        assert (await redeem(replay, raw)).status_code == 403
        assert (await redeem(replay, expired)).status_code == 403


@pytest.mark.anyio
async def test_independent_guests_save_refresh_and_pin_cooldown(demo):
    first_id, first_token = await invitation(demo)
    _, second_token = await invitation(demo)
    async with client() as first, client() as second:
        assert (await onboard(first, first_token, "Orion", "615804"))["pin_enabled"]
        assert not (await onboard(second, second_token, "Atlas", None))["pin_enabled"]
        payload = {"operation_id": str(uuid4()), "title": "A's synthetic capture", "body": "Sample"}
        created = await first.post("/api/v1/demo/captures", json=payload)
        assert created.status_code == 200
        capture_path = "/api/v1/demo/captures/" + created.json()["id"]
        assert (await second.get(capture_path)).status_code == 404
        assert (await first.post("/api/v1/demo/captures", json=payload)).json() == created.json()
        assert (await first.get(capture_path)).json() == created.json()
        assert all(row["title"] != payload["title"] for row in (await second.get("/api/v1/demo/captures")).json())
        assert (await first.get("/api/v1/captures")).status_code == 401
        assert (await first.post("/api/v1/demo/lock")).json()["phase"] == "locked"
        assert (await first.get(capture_path)).status_code == 423
        locked = await first.get("/api/v1/demo/session")
        assert locked.json()["display_name"] is None
        invalid = await first.post("/api/v1/demo/unlock", json={"pin": "private-input"})
        assert invalid.status_code == 422
        assert "private-input" not in invalid.text
        for _ in range(5):
            assert (await first.post("/api/v1/demo/unlock", json={"pin": "111111"})).status_code == 403
        assert (await first.post("/api/v1/demo/unlock", json={"pin": "615804"})).status_code == 429
        async with demo.begin() as conn:
            await conn.execute(text("UPDATE web_guest_admission SET cooldown_until = now() - interval '1 second' WHERE id = :id"),
                               {"id": first_id})
        assert (await first.post("/api/v1/demo/unlock", json={"pin": "615804"})).json()["phase"] == "ready"
        assert (await first.get(capture_path)).json() == created.json()
        assert (await first.post("/api/v1/demo/retire")).status_code == 204
        assert (await first.get("/api/v1/demo/session")).status_code == 401
        assert (await second.get("/api/v1/demo/session")).json()["phase"] == "ready"


@pytest.mark.anyio
async def test_operator_revocation_retires_active_and_unused_invitations(demo):
    active_id, active = await invitation(demo)
    unused_id, unused = await invitation(demo)
    other_id, other = await invitation(demo)
    async with client() as first, client() as second, client() as replay:
        await onboard(first, active, "Orion", "615804")
        await onboard(second, other, "Atlas", None)
        async with demo.begin() as conn:
            assert await revoke_invitation(conn, active_id)
            assert await revoke_invitation(conn, unused_id)
            assert not await revoke_invitation(conn, active_id)
            revoked = (await conn.execute(text("""
                SELECT retired_at, cleanup_due_at, pin_verifier FROM web_guest_admission WHERE id = :id
            """), {"id": active_id})).one()
            assert revoked.cleanup_due_at - revoked.retired_at == timedelta(hours=72)
            assert revoked.pin_verifier is None
        assert (await first.get("/api/v1/demo/captures")).status_code == 401
        assert (await redeem(replay, unused)).status_code == 403
        assert (await second.get("/api/v1/demo/session")).json()["display_name"] == "Atlas"
        assert other_id != active_id

@pytest.mark.anyio
async def test_operator_retires_nonreturning_guest_and_cleans_only_its_workspace(demo):
    expired_id, expired = await invitation(demo)
    live_id, live = await invitation(demo)
    async with client() as old, client() as current:
        await onboard(old, expired, "Retired guest", "615804")
        await onboard(current, live, "Still active", None)
        async with demo.begin() as conn:
            assert not await purge_retired_capture_workspace(conn, live_id)
            await conn.execute(text("""
                UPDATE web_guest_admission SET last_activity_at = now() - interval '61 minutes' WHERE id = :id
            """), {"id": expired_id})
            assert await retire_expired_invitations(conn) >= 1
            assert await purge_retired_capture_workspace(conn, expired_id)
            assert not await purge_retired_capture_workspace(conn, expired_id)
            receipt = (await conn.execute(text("""
                SELECT cleanup_completed_at, display_name, session_digest
                FROM web_guest_admission WHERE id = :id
            """), {"id": expired_id})).one()
            assert receipt.cleanup_completed_at and receipt.display_name is None and receipt.session_digest is None
        assert (await old.get("/api/v1/demo/captures")).status_code == 401
        assert (await current.get("/api/v1/demo/captures")).status_code == 200


@pytest.mark.anyio
async def test_real_guest_session_does_not_grant_databank_access(demo):
    invite_id, raw = await invitation(demo)
    async with client() as browser:
        await onboard(browser, raw, "Databank boundary", None)
        async with demo.connect() as connection:
            vault_id = (await connection.execute(text(
                "SELECT vault_id FROM web_guest_admission WHERE id = :invite_id"
            ), {"invite_id": invite_id})).scalar_one()
        assert vault_id is not None
        response = await browser.get(f"/api/v1/vaults/{vault_id}/databank/collections")
        assert response.status_code == 401
        assert response.headers["cache-control"] == "private, no-store"
        for action, body in [("preview", {"scope": "vault"}),
                             ("download", {"scope": "vault", "snapshot_digest": "0" * 64})]:
            denied = await browser.post(f"/api/v1/vaults/{vault_id}/exports/{action}", json=body)
            assert denied.status_code == 401
            assert denied.headers["cache-control"] == "private, no-store"
