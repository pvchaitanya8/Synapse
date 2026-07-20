from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.db.models import User, Vault
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import get_current_user_id
from helpers import rls_session

pytestmark = pytest.mark.anyio




async def _ensure_user(user_id: UUID) -> None:
    async with AsyncSessionLocal() as session:
        existing = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
        if existing is not None:
            return
        session.add(
            User(
                id=user_id,
                email=f"{user_id}@test.local",
                google_oauth_id=f"google-{user_id}",
                name="Test User",
            )
        )
        await session.commit()


async def _create_vault(
    client: httpx.AsyncClient, name: str = "Vault A", vault_type: str = "cloud"
) -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": vault_type, "icon_emoji": "📦"},
    )
    assert response.status_code == 201
    return response.json()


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


async def test_post_vault_creates_vault_with_uuid_and_type(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])

    payload = {"name": "Research Vault", "vault_type": "cloud", "icon_emoji": "🧠"}
    response = await client.post("/api/v1/vaults/", json=payload)

    assert response.status_code == 201
    body = response.json()
    assert UUID(body["id"])
    assert body["vault_type"] == "cloud"
    assert body["name"] == payload["name"]


async def test_get_vaults_isolated_by_authenticated_user(client_and_user_context) -> None:
    client, context = client_and_user_context
    user_a = uuid4()
    user_b = uuid4()
    await _ensure_user(user_a)
    await _ensure_user(user_b)

    context["user_id"] = user_a
    created = await _create_vault(client, name="User A Vault")
    assert created["name"] == "User A Vault"

    context["user_id"] = user_b
    response = await client.get("/api/v1/vaults/")

    assert response.status_code == 200
    assert response.json() == []


async def test_patch_vault_renames_successfully(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    created = await _create_vault(client, name="Old Name")

    response = await client.patch(f"/api/v1/vaults/{created['id']}", json={"name": "New Name"})

    assert response.status_code == 200
    assert response.json()["name"] == "New Name"


async def test_delete_vault_soft_deletes_row(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    created = await _create_vault(client, name="Delete Me")
    vault_id = UUID(created["id"])

    response = await client.delete(f"/api/v1/vaults/{vault_id}")
    assert response.status_code == 204

    async with rls_session(context["user_id"]) as session:
        db_vault = (await session.execute(select(Vault).where(Vault.id == vault_id))).scalar_one_or_none()

    assert db_vault is not None
    assert db_vault.is_deleted is True
