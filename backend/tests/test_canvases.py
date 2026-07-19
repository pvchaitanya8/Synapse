from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

from backend.db.models import Canvas, User, Vault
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


async def _create_vault(client: httpx.AsyncClient, name: str = "Canvas Vault") -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": "🎨"},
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


async def test_post_canvases_creates_canvas_with_uuid(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Canvas Create Vault")

    response = await client.post(
        f"/api/v1/vaults/{vault['id']}/canvases",
        json={"title": "Architecture Board", "folder_id": None, "icon_emoji": "🧭"},
    )

    assert response.status_code == 201
    body = response.json()
    assert UUID(body["id"])
    assert body["vault_id"] == vault["id"]
    assert body["title"] == "Architecture Board"


async def test_get_canvas_returns_empty_nodes_and_edges_for_new_canvas(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Canvas Read Vault")
    created = await client.post(
        f"/api/v1/vaults/{vault['id']}/canvases",
        json={"title": "Empty Graph", "folder_id": None, "icon_emoji": None},
    )
    assert created.status_code == 201
    canvas_id = created.json()["id"]

    response = await client.get(f"/api/v1/canvases/{canvas_id}")

    assert response.status_code == 200
    body = response.json()
    assert body["canvas"]["id"] == canvas_id
    assert body["nodes"] == []
    assert body["edges"] == []


async def test_patch_canvas_updates_title_and_viewport_state(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Canvas Patch Vault")
    created = await client.post(
        f"/api/v1/vaults/{vault['id']}/canvases",
        json={"title": "Old Title", "folder_id": None, "icon_emoji": None},
    )
    assert created.status_code == 201
    canvas_id = created.json()["id"]
    viewport_state = '{"x":120.5,"y":-42.0,"zoom":1.25}'

    response = await client.patch(
        f"/api/v1/canvases/{canvas_id}",
        json={"title": "New Title", "viewport_state": viewport_state},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["title"] == "New Title"
    assert body["viewport_state"] == viewport_state


async def test_delete_canvas_soft_deletes_canvas_row(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_vault(client, name="Canvas Delete Vault")
    created = await client.post(
        f"/api/v1/vaults/{vault['id']}/canvases",
        json={"title": "Delete Canvas", "folder_id": None, "icon_emoji": None},
    )
    assert created.status_code == 201
    canvas_id = UUID(created.json()["id"])

    response = await client.delete(f"/api/v1/canvases/{canvas_id}")
    assert response.status_code == 204

    async with rls_session(context["user_id"]) as session:
        db_canvas = (await session.execute(select(Canvas).where(Canvas.id == canvas_id))).scalar_one_or_none()

    assert db_canvas is not None
    assert db_canvas.is_deleted is True


async def test_sync_pull_since_hlc_includes_newer_canvas(client_and_user_context) -> None:
    client, context = client_and_user_context
    user_id = context["user_id"]
    await _ensure_user(user_id)

    older_canvas_id = uuid4()
    newer_canvas_id = uuid4()

    async with rls_session(user_id) as session:
        vault = Vault(
            user_id=user_id,
            name="Sync Canvas Vault",
            vault_type="cloud",
            icon_emoji=None,
            hlc_timestamp="001",
        )
        session.add(vault)
        await session.flush()

        session.add(
            Canvas(
                id=older_canvas_id,
                vault_id=vault.id,
                folder_id=None,
                title="Older Canvas",
                hlc_timestamp="003",
            )
        )
        session.add(
            Canvas(
                id=newer_canvas_id,
                vault_id=vault.id,
                folder_id=None,
                title="Newer Canvas",
                hlc_timestamp="009",
            )
        )
        await session.commit()

    response = await client.get("/api/v1/sync/pull", params={"since_hlc": "005"})
    assert response.status_code == 200
    body = response.json()

    canvas_ids = {item["id"] for item in body["canvases"]}
    assert str(newer_canvas_id) in canvas_ids
    assert str(older_canvas_id) not in canvas_ids
