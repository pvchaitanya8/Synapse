import json
from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import select

import backend.api.v1.synix as synix_api
from backend.db.models import Block, Page, Quest, SynixConversation, SynixMessageRow, User, Vault
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import get_current_user_id
from backend.sync_utils import generate_server_hlc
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


async def _create_cloud_vault(client: httpx.AsyncClient, name: str = "Synix Vault") -> dict:
    response = await client.post(
        "/api/v1/vaults/",
        json={"name": name, "vault_type": "cloud", "icon_emoji": None},
    )
    assert response.status_code == 201
    return response.json()


async def _create_page(client: httpx.AsyncClient, vault_id: str, title: str) -> dict:
    response = await client.post(
        f"/api/v1/vaults/{vault_id}/pages",
        json={"title": title, "folder_id": None, "icon_emoji": None},
    )
    assert response.status_code == 201
    return response.json()


async def _create_local_page(user_id: UUID, title: str) -> Page:
    async with rls_session(user_id) as session:
        vault = Vault(
            user_id=user_id,
            name="Local Vault",
            vault_type="local",
            hlc_timestamp=generate_server_hlc(),
        )
        session.add(vault)
        await session.flush()
        page = Page(
            vault_id=vault.id,
            title=title,
            hlc_timestamp=generate_server_hlc(),
        )
        session.add(page)
        await session.commit()
        await session.refresh(page)
        return page


async def _create_block(user_id: UUID, page_id: str, content: str) -> Block:
    async with rls_session(user_id) as session:
        block = Block(
            page_id=UUID(page_id),
            block_type="text",
            content=content,
            content_hash=f"hash-{uuid4()}",
            ordering_index="a0",
            hlc_timestamp=generate_server_hlc(),
        )
        session.add(block)
        await session.commit()
        await session.refresh(block)
        return block


async def _create_conversation_with_messages(
    user_id: UUID,
    sources_by_message: list[list[dict[str, object]]],
) -> SynixConversation:
    async with rls_session(user_id) as session:
        conversation = SynixConversation(
            user_id=user_id,
            title="Research Chat",
            model_id="gemma-test",
            system_prompt="Use citations.",
            hlc_timestamp=generate_server_hlc(),
        )
        session.add(conversation)
        await session.flush()

        session.add(
            SynixMessageRow(
                conversation_id=conversation.id,
                role="user",
                content="What did I write?",
                hlc_timestamp=generate_server_hlc(),
            )
        )
        for index, sources in enumerate(sources_by_message):
            session.add(
                SynixMessageRow(
                    conversation_id=conversation.id,
                    role="assistant",
                    content=f"Answer {index}",
                    sources_json=json.dumps(sources),
                    token_count=12 + index,
                    latency_ms=40 + index,
                    hlc_timestamp=generate_server_hlc(),
                )
            )

        await session.commit()
        await session.refresh(conversation)
        return conversation


def _source_for(page: dict | Page, excerpt: str) -> dict[str, object]:
    page_id = str(page["id"] if isinstance(page, dict) else page.id)
    page_title = str(page["title"] if isinstance(page, dict) else page.title)
    return {
        "entity_type": "page",
        "entity_id": page_id,
        "page_id": page_id,
        "page_title": page_title,
        "excerpt": excerpt,
        "range": {"start": 0, "end": 10},
    }


async def test_conversation_list_get_and_messages_filter_private_citations(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_cloud_vault(client)
    public_page = await _create_page(client, vault["id"], "Public Source")
    private_page = await _create_page(client, vault["id"], "Private Source")
    await client.patch(f"/api/v1/pages/{private_page['id']}", json={"exclude_from_ai": True})
    local_page = await _create_local_page(context["user_id"], "Local Source")

    conversation = await _create_conversation_with_messages(
        context["user_id"],
        [
            [_source_for(public_page, "visible"), _source_for(private_page, "hidden")],
            [_source_for(local_page, "local")],
        ],
    )

    calls = 0
    original_allowed_page_ids = synix_api._get_allowed_source_page_ids

    async def counted_allowed_page_ids(db, sources):
        nonlocal calls
        calls += 1
        return await original_allowed_page_ids(db, sources)

    monkeypatch.setattr(synix_api, "_get_allowed_source_page_ids", counted_allowed_page_ids)

    listed = await client.get("/api/v1/conversations")
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()] == [str(conversation.id)]

    with_messages = await client.get(f"/api/v1/conversations/{conversation.id}")
    assert with_messages.status_code == 200
    assert with_messages.json()["conversation"]["title"] == "Research Chat"

    messages_response = await client.get(f"/api/v1/conversations/{conversation.id}/messages")
    assert messages_response.status_code == 200
    messages = messages_response.json()
    assert [message["role"] for message in messages] == ["user", "assistant", "assistant"]
    assert messages[0]["sources"] == []
    assert [source["page_title"] for source in messages[1]["sources"]] == ["Public Source"]
    assert messages[2]["sources"] == []
    assert calls == 2


async def test_mobile_chat_creates_conversation_and_filters_ai_excluded_sources(
    client_and_user_context,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_cloud_vault(client)
    public_page = await _create_page(client, vault["id"], "Apollo Notes")
    private_page = await _create_page(client, vault["id"], "Private Apollo Notes")
    await client.patch(f"/api/v1/pages/{private_page['id']}", json={"exclude_from_ai": True})
    await _create_block(context["user_id"], public_page["id"], "Apollo visible research context.")
    await _create_block(context["user_id"], private_page["id"], "Apollo hidden private context.")

    created = await client.post("/api/v1/conversations", json={})
    assert created.status_code == 201
    conversation_id = created.json()["id"]

    sent = await client.post(
        f"/api/v1/conversations/{conversation_id}/messages",
        json={"vault_id": vault["id"], "content": "Apollo"},
    )
    assert sent.status_code == 201
    body = sent.json()
    assert body["conversation"]["title"] == "Apollo"
    assert [message["role"] for message in body["messages"]] == ["user", "assistant"]
    assistant = body["messages"][1]
    assert assistant["sources"]
    assert "Private Apollo Notes" not in {source["page_title"] for source in assistant["sources"]}
    assert "durable writes and voice stay on desktop" in assistant["content"]

    messages_response = await client.get(f"/api/v1/conversations/{conversation_id}/messages")
    assert messages_response.status_code == 200
    assert [message["role"] for message in messages_response.json()] == ["user", "assistant"]


async def test_mobile_chat_searches_cleaned_user_intent(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    vault = await _create_cloud_vault(client)
    page = await _create_page(client, vault["id"], "Release Notes")
    await _create_block(context["user_id"], page["id"], "Apollo release qa beacon context.")

    created = await client.post("/api/v1/conversations", json={"title": "Search"})
    assert created.status_code == 201

    sent = await client.post(
        f"/api/v1/conversations/{created.json()['id']}/messages",
        json={"vault_id": vault["id"], "content": "Find Apollo release qa beacon"},
    )

    assert sent.status_code == 201
    assistant = sent.json()["messages"][1]
    assert assistant["sources"]
    assert assistant["sources"][0]["page_title"] == "Release Notes"
    assert "Apollo release qa beacon context" in assistant["content"]


async def test_mobile_chat_rejects_local_vault(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    local_page = await _create_local_page(context["user_id"], "Local Apollo")

    created = await client.post("/api/v1/conversations", json={"title": "Mobile"})
    assert created.status_code == 201

    sent = await client.post(
        f"/api/v1/conversations/{created.json()['id']}/messages",
        json={"vault_id": str(local_page.vault_id), "content": "Apollo"},
    )
    assert sent.status_code == 400
    assert sent.json()["detail"] == "Synix mobile chat only works with synced cloud vaults."


async def test_provider_status_returns_mock_without_secret(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    monkeypatch.setattr(synix_api.settings, "gemini_api_key", "")
    monkeypatch.setattr(synix_api.settings, "llm_mock_enabled", True)

    response = await client.get("/api/v1/synix/provider-status")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ready"
    assert body["provider"] == "mock"
    assert "api" not in body
    assert "key" not in json.dumps(body).lower()


async def test_agent_generates_review_action_without_mutating_quest(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    monkeypatch.setattr(synix_api.settings, "gemini_api_key", "")
    monkeypatch.setattr(synix_api.settings, "llm_mock_enabled", True)
    vault = await _create_cloud_vault(client)
    page = await _create_page(client, vault["id"], "Apollo Notes")
    await _create_block(context["user_id"], page["id"], "Apollo launch notes need QA follow up.")

    created = await client.post("/api/v1/conversations", json={})
    assert created.status_code == 201
    response = await client.post(
        f"/api/v1/conversations/{created.json()['id']}/agent",
        json={"vault_id": vault["id"], "content": "Create a quest to follow up Apollo QA"},
    )

    assert response.status_code == 201
    body = response.json()
    assert body["answer"]
    assert body["sources"]
    assert body["steps"]
    assert body["review_actions"][0]["type"] == "create_quest"
    assert body["messages"][0]["role"] == "user"
    assert body["messages"][1]["role"] == "assistant"

    async with rls_session(context["user_id"]) as session:
        quests = (await session.execute(select(Quest).where(Quest.vault_id == UUID(vault["id"])))).scalars().all()
    assert quests == []


async def test_agent_rejects_local_vault(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    monkeypatch.setattr(synix_api.settings, "gemini_api_key", "")
    monkeypatch.setattr(synix_api.settings, "llm_mock_enabled", True)
    local_page = await _create_local_page(context["user_id"], "Local Apollo")

    created = await client.post("/api/v1/conversations", json={})
    assert created.status_code == 201
    response = await client.post(
        f"/api/v1/conversations/{created.json()['id']}/agent",
        json={"vault_id": str(local_page.vault_id), "content": "Summarize Apollo"},
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Synix agent only works with synced cloud vaults."


async def test_agent_filters_ai_excluded_sources(
    client_and_user_context,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    monkeypatch.setattr(synix_api.settings, "gemini_api_key", "")
    monkeypatch.setattr(synix_api.settings, "llm_mock_enabled", True)
    vault = await _create_cloud_vault(client)
    public_page = await _create_page(client, vault["id"], "Public Apollo")
    private_page = await _create_page(client, vault["id"], "Private Apollo")
    await client.patch(f"/api/v1/pages/{private_page['id']}", json={"exclude_from_ai": True})
    await _create_block(context["user_id"], public_page["id"], "Apollo public context.")
    await _create_block(context["user_id"], private_page["id"], "Apollo hidden context.")

    created = await client.post("/api/v1/conversations", json={})
    assert created.status_code == 201
    response = await client.post(
        f"/api/v1/conversations/{created.json()['id']}/agent",
        json={"vault_id": vault["id"], "content": "What do I know about Apollo?"},
    )

    assert response.status_code == 201
    titles = {source["page_title"] for source in response.json()["sources"]}
    assert "Public Apollo" in titles
    assert "Private Apollo" not in titles


async def test_deleted_or_other_user_conversations_are_not_readable(client_and_user_context) -> None:
    client, context = client_and_user_context
    await _ensure_user(context["user_id"])
    other_user_id = uuid4()
    await _ensure_user(other_user_id)

    deleted_conversation = await _create_conversation_with_messages(context["user_id"], [[]])
    other_conversation = await _create_conversation_with_messages(other_user_id, [[]])
    async with rls_session(context["user_id"]) as session:
        conversation = await session.get(SynixConversation, deleted_conversation.id)
        assert conversation is not None
        conversation.is_deleted = True
        conversation.hlc_timestamp = generate_server_hlc()
        await session.commit()

    listed = await client.get("/api/v1/conversations")
    assert listed.status_code == 200
    assert listed.json() == []

    deleted_response = await client.get(f"/api/v1/conversations/{deleted_conversation.id}")
    assert deleted_response.status_code == 404
    other_response = await client.get(f"/api/v1/conversations/{other_conversation.id}")
    assert other_response.status_code == 404
