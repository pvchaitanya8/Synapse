from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlmodel import select

from backend.api.v1 import users
from backend.db.models import Page, Quest, TimeBlock, User, Vault
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import get_current_user_id
from backend.security.rls import bind_rls_context
from backend.sync_utils import generate_server_hlc

pytestmark = pytest.mark.anyio




class FakeRedis:
    def __init__(self, keys: list[str]) -> None:
        self.keys = keys
        self.scan_match: str | None = None
        self.deleted: tuple[str, ...] = ()

    async def scan_iter(self, match: str):
        self.scan_match = match
        for key in self.keys:
            yield key

    async def delete(self, *keys: str) -> int:
        self.deleted = keys
        return len(keys)


async def test_account_delete_purges_user_scoped_redis_keys() -> None:
    user_id = uuid4()
    redis = FakeRedis([f"user:{user_id}:session", f"user:{user_id}:rate"])
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(redis=redis)))

    deleted_count = await users._purge_user_redis_keys(request, user_id)

    assert deleted_count == 2
    assert redis.scan_match == f"user:{user_id}:*"
    assert redis.deleted == (f"user:{user_id}:session", f"user:{user_id}:rate")


async def test_langsmith_deletion_request_uses_metadata_user_id(monkeypatch) -> None:
    user_id = uuid4()
    captured: dict[str, object] = {}

    class FakeResponse:
        def raise_for_status(self) -> None:
            captured["status_checked"] = True

    class FakeClient:
        def __init__(self, timeout: float) -> None:
            captured["timeout"] = timeout

        async def __aenter__(self) -> "FakeClient":
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def post(self, url: str, headers: dict[str, str], json: dict[str, object]) -> FakeResponse:
            captured["url"] = url
            captured["headers"] = headers
            captured["json"] = json
            return FakeResponse()

    monkeypatch.setattr(users.settings, "langsmith_api_key", "test-key")
    monkeypatch.setattr(users.settings, "langsmith_trace_delete_url", "https://langsmith.test/delete")
    monkeypatch.setattr(users.httpx, "AsyncClient", FakeClient)

    requested = await users._request_langsmith_trace_deletion(user_id)

    assert requested is True
    assert captured["url"] == "https://langsmith.test/delete"
    assert captured["headers"] == {"x-api-key": "test-key", "Content-Type": "application/json"}
    assert captured["json"] == {
        "session_id": None,
        "trace_ids": None,
        "metadata": {"user_id": str(user_id)},
        "delete_examples": False,
        "start_time": "1970-01-01T00:00:00Z",
    }
    assert captured["status_checked"] is True


async def test_langsmith_deletion_uses_langchain_api_key_fallback(monkeypatch) -> None:
    user_id = uuid4()
    captured: dict[str, object] = {}

    class FakeResponse:
        def raise_for_status(self) -> None:
            captured["status_checked"] = True

    class FakeClient:
        def __init__(self, timeout: float) -> None:
            captured["timeout"] = timeout

        async def __aenter__(self) -> "FakeClient":
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def post(self, url: str, headers: dict[str, str], json: dict[str, object]) -> FakeResponse:
            del url, json
            captured["headers"] = headers
            return FakeResponse()

    monkeypatch.setattr(users.settings, "langsmith_api_key", "")
    monkeypatch.setattr(users.settings, "langchain_api_key", "langchain-key")
    monkeypatch.setattr(users.httpx, "AsyncClient", FakeClient)

    requested = await users._request_langsmith_trace_deletion(user_id)

    assert requested is True
    assert captured["headers"] == {"x-api-key": "langchain-key", "Content-Type": "application/json"}
    assert captured["status_checked"] is True


async def test_delete_current_user_endpoint_removes_user_row(monkeypatch) -> None:
    user_id = uuid4()

    async with AsyncSessionLocal() as session:
        session.add(
            User(
                id=user_id,
                email=f"{user_id}@test.local",
                google_oauth_id=f"google-{user_id}",
                name="Delete Me",
            )
        )
        await session.commit()

    async def _override_current_user_id() -> UUID:
        return user_id

    async def _noop_external_cascade(*_args: object) -> None:
        return None

    app.dependency_overrides[get_current_user_id] = _override_current_user_id
    monkeypatch.setattr(users, "_run_external_deletion_cascade", _noop_external_cascade)

    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.delete("/api/v1/users/me")
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)

    assert response.status_code == 204

    async with AsyncSessionLocal() as session:
        remaining = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()

    assert remaining is None


async def test_delete_current_user_removes_time_blocks_before_linked_parents(monkeypatch) -> None:
    user_id = uuid4()
    vault_id = uuid4()
    page_id = uuid4()
    quest_id = uuid4()
    time_block_id = uuid4()

    async with AsyncSessionLocal() as session:
        session.add(
            User(
                id=user_id,
                email=f"{user_id}@test.local",
                google_oauth_id=f"google-{user_id}",
                name="Delete Linked Data",
            )
        )
        await session.commit()
        bind_rls_context(session, user_id)
        await session.execute(
            text("SELECT set_config('app.current_user_id', :uid, false)"),
            {"uid": str(user_id)},
        )
        session.add(
            Vault(
                id=vault_id,
                user_id=user_id,
                name="Deletion order",
                vault_type="cloud",
                hlc_timestamp=generate_server_hlc(),
            )
        )
        await session.commit()
        session.add(
            Page(
                id=page_id,
                vault_id=vault_id,
                title="Linked page",
                hlc_timestamp=generate_server_hlc(),
            )
        )
        session.add(
            Quest(
                id=quest_id,
                vault_id=vault_id,
                title="Linked quest",
                ordering_index="a0",
                hlc_timestamp=generate_server_hlc(),
            )
        )
        await session.commit()
        session.add(
            TimeBlock(
                id=time_block_id,
                vault_id=vault_id,
                title="Linked schedule",
                start_time="2026-07-19T09:00:00Z",
                end_time="2026-07-19T10:00:00Z",
                page_id=page_id,
                quest_id=quest_id,
                hlc_timestamp=generate_server_hlc(),
            )
        )
        await session.commit()

    async def _override_current_user_id() -> UUID:
        return user_id

    async def _noop_external_cascade(*_args: object) -> None:
        return None

    app.dependency_overrides[get_current_user_id] = _override_current_user_id
    monkeypatch.setattr(users, "_run_external_deletion_cascade", _noop_external_cascade)

    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.delete("/api/v1/users/me")
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)

    assert response.status_code == 204, response.text

    async with AsyncSessionLocal() as session:
        remaining = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()

    assert remaining is None
