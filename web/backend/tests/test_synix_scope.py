"""Real PostgreSQL checks for independent Synix source grants and route consent."""
import asyncio
import hashlib
import json
from datetime import timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import update

from backend.ai.synix_sources import current_sources
from backend.ai.openai_responses import SimulatedOpenAIResponses, SimulatedStreamingOpenAIResponses
from backend.api.v1 import synix
from backend.api.v1.synix_connected import connected_provider, connected_source_transport
from backend.config import settings
from backend.db.databank import DatabankRecord
from backend.db.models import SynixMessageRow, SynixReviewActionRow, UserSession, utc_now
from backend.main import app
from backend.security.auth import create_access_token, create_refresh_token, decode_token
from backend.sync_utils import generate_server_hlc
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser, collection_path, operation  # noqa: F401
from backend.tests.test_web_vault_roles import grant


@pytest.mark.anyio
async def test_protected_stream_progress_retires_on_source_revocation_and_cancel(monkeypatch):
    from backend.tests.synix_browser_provider import FixtureResponsesEvents

    _, vault, token = await account()
    _, _, foreign_token = await account()
    scope = f"/api/v1/vaults/{vault}/synix"
    turns = f"{scope}/connected-turns"
    reached, release, closed = asyncio.Event(), asyncio.Event(), asyncio.Event()
    calls = []

    class HeldStream(FixtureResponsesEvents):
        async def __aiter__(self):
            async for frame in super().__aiter__():
                if frame.startswith(b"event: response.completed"):
                    reached.set()
                    await release.wait()
                yield frame

        async def aclose(self):
            closed.set()

    def respond(request):
        body = json.loads(request.content)
        assert body["stream"] and not body["store"] and not body["tools"]
        calls.append(request.method)
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              stream=HeldStream(body["model"], {"status": "completed"}, held=False))

    provider = SimulatedStreamingOpenAIResponses(model="confirmed-synthetic-stream",
                                                 transport=httpx.MockTransport(respond))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: provider)
    async with browser(token) as owner, browser(foreign_token) as foreign:
        page = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": "Synthetic alignment source"})
        assert page.status_code == 201
        decision = {"enabled": True, "expected_revision": None}
        grant_url = f"{scope}/source-grants/page"
        assert (await owner.put(grant_url, json=decision)).status_code == 200
        assert (await owner.put(f"{scope}/provider-consent", json={
            **decision, "disclosure": "openai-responses-local-simulation-v1", "request_limit": 2, "max_output_tokens": 300,
        })).status_code == 200
        question = {"operation_id": str(uuid4()), "mode_generation": 0,
                    "prompt": "Summarize the synthetic note.", "source_ids": [page.json()["id"]]}
        operation = f"{turns}/{question['operation_id']}"
        task = asyncio.create_task(owner.post(turns, json=question))
        try:
            await asyncio.wait_for(reached.wait(), timeout=5)
            current = await owner.post(operation + "/status", json=question)
            assert current.status_code == 200 and current.headers["cache-control"] == "private, no-store"
            assert current.json() == {"operation_id": question["operation_id"], "status": "pending",
                                      "provider_progress": "generating"}
            assert (await foreign.post(operation + "/status", json=question)).status_code == 404
            assert (await owner.post(operation + "/status", json={**question, "prompt": "Other original"})).status_code == 409
            assert (await owner.get(operation)).json() == {"operation_id": question["operation_id"], "status": "pending"}
            assert (await owner.put(grant_url, json={"enabled": False, "expected_revision": 1})).status_code == 200
            retired = await owner.post(operation + "/status", json=question)
            assert retired.json() == {"operation_id": question["operation_id"], "status": "pending"}
            receipt = await owner.post(operation + "/cancel")
            assert receipt.json() == {"operation_id": question["operation_id"], "status": "cancelled"}
            result = await asyncio.wait_for(task, timeout=5)
            assert result.status_code == 409 and "PROVISIONAL-FIXTURE-TEXT" not in result.text
            await asyncio.wait_for(closed.wait(), timeout=5)
            assert (await owner.post(operation + "/recover", json=question)).status_code == 404
            assert (await owner.post(turns, json=question)).status_code == 409
            assert (await owner.post(operation + "/status", json=question)).json()["status"] == "cancelled"
            assert calls == ["POST"]
        finally:
            release.set()
            if not task.done():
                await asyncio.wait_for(task, timeout=5)


@pytest.mark.anyio
async def test_framed_mcp_denial_leaves_the_exact_operation_unrecorded(monkeypatch):
    pytest.importorskip("mcp")
    from mcp.types import TextResourceContents
    from backend.ai.synix_mcp import (
        SELECTED_SOURCES_URI, SelectedSources, _open_private_client, _selected_source_server,
        read_selected_sources_over_mcp,
    )
    from backend.tests.synix_browser_provider import install_synthetic_synix

    _, vault, token = await account()
    root = f"/api/v1/vaults/{vault}/synix"
    provider_calls = []
    resource_sources = []

    def forbidden_request(request):
        provider_calls.append(request.method)
        return httpx.Response(500)

    async def denied(selected, _read, current):
        async def no_current_rows(_ids):
            return []
        return await read_selected_sources_over_mcp(selected, no_current_rows, current)

    async def observe_resource_and_run_tool(selected, read_authorized, current):
        # Qualify the resource using the same restricted transaction and real
        # scope callback. The turn still executes and records the tool itself.
        server = _selected_source_server(tuple(selected), read_authorized, current)
        async with _open_private_client(server) as client:
            resource = await client.read_resource(SELECTED_SOURCES_URI)
            assert len(resource.contents) == 1 and isinstance(resource.contents[0], TextResourceContents)
            resource_sources.extend(SelectedSources.model_validate_json(resource.contents[0].text).sources)
        return await read_selected_sources_over_mcp(selected, read_authorized, current)

    provider = SimulatedOpenAIResponses(model="synthetic-optics", transport=httpx.MockTransport(forbidden_request))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: provider)
    monkeypatch.setitem(app.dependency_overrides, connected_source_transport, lambda: denied)
    async with browser(token) as owner:
        page = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": "Authorized bench source"})
        assert page.status_code == 201
        grant_decision = {"enabled": True, "expected_revision": None}
        assert (await owner.put(f"{root}/source-grants/page", json=grant_decision)).status_code == 200
        consent = {**grant_decision, "disclosure": "openai-responses-local-simulation-v1",
                   "request_limit": 1, "max_output_tokens": 500}
        assert (await owner.put(f"{root}/provider-consent", json=consent)).status_code == 200
        turn = str(uuid4())
        payload = {"operation_id": turn, "mode_generation": 0, "prompt": "Explain the source.",
                   "source_ids": [page.json()["id"]]}
        result = await owner.post(f"{root}/connected-turns", json=payload)
        assert result.status_code == 409
        assert result.json() == {"detail": "The selected sources could not be verified through the private source tool."}
        assert provider_calls == []
        status = await owner.get(f"{root}/connected-turns/{turn}")
        assert status.json() == {"operation_id": turn, "status": "unrecorded"}
        monkeypatch.setitem(app.dependency_overrides, connected_source_transport, lambda: observe_resource_and_run_tool)
        install_synthetic_synix(app)
        accepted = await owner.post(f"{root}/connected-turns", json=payload)
        assert accepted.status_code == 200
        assert accepted.json()["source_tool"]["transport"] == "mcp_streamable_http_asgi"
        assert [(str(source.id), source.title) for source in resource_sources] == [(page.json()["id"], "Authorized bench source")]


@pytest.mark.anyio
async def test_legacy_browser_routes_cannot_use_a_discovered_live_provider_or_implicit_retrieval(monkeypatch):
    actor, vault, token = await account()
    configured = synix.SynixProviderStatusResponse(status="ready", provider="gemini", model="synthetic", mode="live")
    monkeypatch.setattr(synix, "_provider_status", lambda: configured)

    async def declined(*_args):
        pytest.fail("A Web question reached the legacy provider dispatch.")

    monkeypatch.setattr(synix, "_call_gemini_agent", declined)
    async with browser(token) as owner:
        discovered = await owner.get("/api/v1/synix/provider-status")
        assert discovered.status_code == 200 and discovered.json()["status"] == "unavailable"
        conversation = await owner.post("/api/v1/conversations", json={})
        assert conversation.status_code == 201
        route = f"/api/v1/conversations/{conversation.json()['id']}"
        request = {"vault_id": str(vault), "content": "Retrieve synthetic material."}
        assert (await owner.post(f"{route}/agent", json=dict(request, operation_id=str(uuid4())))).status_code == 409
        assert (await owner.post(f"{route}/messages", json=request)).status_code == 409
        configured = configured.model_copy(update={"provider": "mock", "mode": "mock"})
        assert (await owner.post(f"{route}/agent", json=dict(request, operation_id=str(uuid4())))).status_code == 409
        calendar = await owner.post("/api/v1/synix/calendar-context", json={"vault_id": str(vault), "timezone": "UTC",
            "start_time": "2030-05-04T00:00:00Z", "end_time": "2030-05-05T00:00:00Z"})
        assert calendar.status_code == 409, calendar.text
        assert (await owner.get(f"{route}/messages")).status_code == 409

        revision = generate_server_hlc()
        conversation_id = UUID(conversation.json()["id"])
        message = SynixMessageRow(conversation_id=conversation_id, role="assistant",
            content="Unverified archived assistant text", hlc_timestamp=revision)
        proposal = SynixReviewActionRow(user_id=actor, vault_id=vault, conversation_id=conversation_id,
            message_id=message.id, action_type="create_quest", label="Retained proposal", rationale="Synthetic provenance",
            confidence=1, payload_json=json.dumps({"title": "Pending legacy action"}), context_json="[]", hlc_timestamp=revision)
        async with rls_session(actor) as db:
            db.add(message)
            await db.flush()
            db.add(proposal)
            await db.commit()
        historical = f"/api/v1/synix/review-actions/{proposal.id}"
        for path in ("/api/v1/conversations", route, f"{route}/messages", historical):
            withheld = await owner.get(path)
            assert withheld.status_code == 409 and "no-store" in withheld.headers["cache-control"]
            assert "Unverified archived assistant text" not in withheld.text and "Pending legacy action" not in withheld.text
        for decision in ("accepted", "dismissed"):
            refused = await owner.post(historical + "/decision", json={"decision": decision, "expected_revision": revision})
            assert refused.status_code == 409, refused.text
        assert (await owner.get(f"/api/v1/vaults/{vault}/quests")).json() == []
        synced = await owner.get("/api/v1/sync/pull")
        assert synced.status_code == 200 and synced.json()["synix_conversations"] == []
        async with rls_session(actor) as db:
            assert (await db.get(SynixMessageRow, message.id)).content == "Unverified archived assistant text"
            assert (await db.get(SynixReviewActionRow, proposal.id)).status == "pending"


@pytest.mark.anyio
async def test_scope_requires_explicit_current_independent_decisions(monkeypatch):
    owner_id, vault, token = await account()
    viewer_id, other_vault, viewer_token = await account()
    _, _, locked_token = await account(unlocked=False)
    root = f"/api/v1/vaults/{vault}/synix"
    page = f"{root}/source-grants/page"
    provider = f"{root}/provider-consent"
    yes = {"enabled": True, "expected_revision": None}
    consent = {**yes, "disclosure": "openai-responses-local-simulation-v1",
               "request_limit": 4, "max_output_tokens": 600}
    async with browser(token) as owner, browser(viewer_token) as foreign, browser(locked_token) as locked:
        initial = await owner.get(f"{root}/scope")
        assert initial.status_code == 200 and initial.json() == {"grants": [], "consent": None}
        assert initial.headers["cache-control"] == "private, no-store"
        assert (await owner.put(provider, json={**consent, "disclosure": "live"})).status_code == 422
        accepted = await owner.put(provider, json=consent)
        assert accepted.status_code == 200 and accepted.json()["requests_used"] == 0
        assert (await owner.get(f"{root}/scope")).json()["grants"] == []
        enabled = await owner.put(page, json=yes)
        assert enabled.status_code == 200 and enabled.json() == {"category": "page", "enabled": True, "revision": 1}
        assert (await owner.put(page, json=yes)).status_code == 409
        assert (await owner.get(f"/api/v1/vaults/{other_vault}/synix/scope")).status_code == 404
        assert (await foreign.get(f"{root}/scope")).status_code == 404
        assert (await locked.get(f"{root}/scope")).status_code == 423

        monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
        await grant(owner_id, vault, viewer_id, "editor")
        assert (await foreign.put(page, json={**yes, "expected_revision": 1})).status_code == 404
        session = UUID(decode_token(token)["sid"])
        async with browser() as native:
            headers = {"Authorization": f"Bearer {create_access_token(owner_id, session)}"}
            assert (await native.get(f"{root}/scope", headers=headers)).status_code in (401, 404)

        revoked = await owner.put(page, json={"enabled": False, "expected_revision": 1})
        assert revoked.status_code == 200 and revoked.json()["revision"] == 2
        retained = (await owner.get(f"{root}/scope")).json()
        assert retained["grants"] == [{"category": "page", "enabled": False, "revision": 2}]
        assert retained["consent"]["enabled"] is True
        assert (await owner.put(provider, json={**consent, "enabled": False, "expected_revision": 1})).status_code == 200
        assert (await owner.get(f"{root}/scope")).json()["consent"]["enabled"] is False


@pytest.mark.anyio
async def test_canonical_source_excerpts_require_category_and_known_origin():
    actor, vault, token = await account()
    other, foreign_vault, foreign_token = await account()
    collection, record, legacy_record = uuid4(), uuid4(), uuid4()
    async with browser(token) as owner, browser(foreign_token) as foreign:
        created = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": "Canonical sample"})
        assert created.status_code == 201, created.text
        page = UUID(created.json()["id"])
        captured = await owner.post("/api/v1/captures", json={
            "title": "Unverified Capture derivative", "body": "Retained synthetic note", "vault_id": str(vault),
        })
        assert captured.status_code == 201, captured.text
        derivative = await owner.post(f"/api/v1/captures/{captured.json()['id']}/triage", json={
            "target_type": "page", "vault_id": str(vault),
        })
        assert derivative.status_code == 200, derivative.text
        captured_page = UUID(derivative.json()["target_id"])
        not_owned = await foreign.post(f"/api/v1/vaults/{foreign_vault}/pages", json={"title": "Foreign title"})
        assert not_owned.status_code == 201, not_owned.text
        private_page = UUID(not_owned.json()["id"])
        collection_url = collection_path(vault, collection)
        assert (await owner.put(collection_url, json=operation(name="Optics samples"))).status_code == 200
        for record_id, title in ((record, "Blank-authored record"), (legacy_record, "Unverified origin")):
            result = await owner.put(f"{collection_url}/records/{record_id}",
                json=operation(title=title, expected_schema_revision=1))
            assert result.status_code == 200, result.text
        async with rls_session(actor) as db:
            await db.execute(update(DatabankRecord).where(DatabankRecord.page_id == legacy_record)
                             .values(ai_lineage_known=False))
            await db.commit()
        endpoint = f"/api/v1/pages/{page}/blocks"
        saved = await owner.post(endpoint, json={"block_type": "text", "ordering_index": "0|i00000:", "content":
            '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Optical notes",'
            '"marks":[{"type":"link","attrs":{"href":"private-metadata"}}]}]},'
            '{"type":"image","attrs":{"src":"image-metadata","alt":"private attachment"}}]}'})
        assert saved.status_code == 201, saved.text
        block_id = UUID(saved.json()["id"])

        choices = [page, record, legacy_record, private_page, captured_page]
        root = f"/api/v1/vaults/{vault}/synix/source-grants"
        catalogue_url = f"/api/v1/vaults/{vault}/synix/connected-sources"
        yes = {"enabled": True, "expected_revision": None}
        consent = {**yes, "disclosure": "openai-responses-local-simulation-v1",
                   "request_limit": 1, "max_output_tokens": 500}
        params = {"mode_generation": 0}
        assert (await owner.get(catalogue_url, params=params)).status_code == 403
        assert (await foreign.get(catalogue_url, params=params)).status_code == 404
        assert (await owner.put(f"/api/v1/vaults/{vault}/synix/provider-consent", json=consent)).status_code == 200
        assert (await owner.get(catalogue_url, params=params)).json() == {"matches": [], "selected": [], "partial": False}
        async with rls_session(actor) as db:
            assert await current_sources(db, vault, actor, choices) == []
        assert (await owner.put(root + "/page", json=yes)).status_code == 200
        page_only = await owner.get(catalogue_url, params={**params, "selected": [str(page), str(record)]})
        assert page_only.headers["cache-control"] == "private, no-store"
        listed = [{"id": str(page), "kind": "page", "title": "Canonical sample"}]
        assert page_only.json() == {"matches": listed, "selected": listed, "partial": False}
        async with rls_session(actor) as db:
            entries = await current_sources(db, vault, actor, choices)
            assert [entry.id for entry in entries] == [page]
            assert entries[0].block_id == block_id and entries[0].excerpt == "Optical notes"
            assert entries[0].block_revision == saved.json()["hlc_timestamp"]
        assert (await owner.put(root + "/collection_record", json=yes)).status_code == 200
        selected = await owner.get(catalogue_url, params={**params, "query": "not a title", "selected": [str(record), str(legacy_record), str(private_page)]})
        assert selected.json() == {"matches": [], "selected": [
            {"id": str(record), "kind": "collection_record", "title": "Blank-authored record"},
        ], "partial": False}
        async with rls_session(actor) as db:
            entries = await current_sources(db, vault, actor, choices)
            assert [entry.id for entry in entries] == [page, record]
            assert entries[1].collection_id == collection and entries[1].record_revision == 1
        updated = await owner.patch(f"/api/v1/pages/{page}", json={"exclude_from_ai": True})
        assert updated.status_code == 200, updated.text
        async with rls_session(actor) as db:
            entries = await current_sources(db, vault, actor, choices)
            assert [entry.id for entry in entries] == [record]
        async with rls_session(other) as db:
            assert await current_sources(db, vault, other, choices) == []
        stale = await owner.get(catalogue_url, params={**params, "selected": str(page)})
        assert stale.json() == {"matches": [
            {"id": str(record), "kind": "collection_record", "title": "Blank-authored record"},
        ], "selected": [], "partial": False}


@pytest.mark.anyio
async def test_minimal_mode_has_a_server_fence_per_protected_browser_session():
    _, vault, token = await account()
    _, _, other = await account()
    _, _, locked_token = await account(unlocked=False)
    mode = "/api/v1/synix/web/mode"
    initial = {"minimal": False, "generation": 0}
    async with browser(token) as owner, browser(other) as independent, browser(locked_token) as locked:
        assert (await owner.get(mode)).json() == initial
        starting = {"minimal": True, "generation": 0}
        attempts = await asyncio.gather(owner.put(mode, json=starting), owner.put(mode, json=starting))
        assert sorted(item.status_code for item in attempts) == [200, 409]
        response = next(item for item in attempts if item.status_code == 200)
        assert response.json() == {"minimal": True, "generation": 1}
        for legacy in ("messages", "agent"):
            paused = await owner.post(f"/api/v1/conversations/{uuid4()}/{legacy}", json={
                "content": "Synthetic request while paused", "vault_id": str(vault),
            })
            assert paused.status_code == 409 and "AI is paused" in paused.text
        assert (await owner.put(mode, json=initial)).status_code == 409
        assert (await owner.get(mode)).json() == {"minimal": True, "generation": 1}
        assert (await independent.get(mode)).json() == initial
        assert (await locked.get(mode)).status_code == 423
        reopen = {"minimal": False, "generation": 1}
        attempts = await asyncio.gather(owner.put(mode, json=reopen), owner.put(mode, json=reopen))
        assert sorted(item.status_code for item in attempts) == [200, 409]
        restored = next(item for item in attempts if item.status_code == 200)
        assert restored.json() == {"minimal": False, "generation": 2}
        assert (await owner.put(mode, json={"minimal": True, "generation": 1})).status_code == 409


@pytest.mark.anyio
async def test_live_routes_dispatch_the_simulation_once_and_recheck_grants_and_mode(monkeypatch):
    actor, vault, token = await account()
    _, _, foreign_token = await account()
    root = f"/api/v1/vaults/{vault}/synix"
    turns = f"{root}/connected-turns"
    scope = f"{root}/source-grants/page"
    mode = "/api/v1/synix/web/mode"
    request_count = []
    started, release = asyncio.Event(), asyncio.Event()
    blocking = False

    async def transport(request: httpx.Request) -> httpx.Response:
        request_count.append(json.loads(request.content))
        if blocking:
            started.set()
            await release.wait()
        reply = {"answer": "The synthetic observation is identified by [1].", "steps": [], "review_actions": []}
        return httpx.Response(200, json={"object": "response", "status": "completed", "output": [{
            "type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": json.dumps(reply)}],
        }]})

    provider = SimulatedOpenAIResponses(model="synthetic-optics", transport=httpx.MockTransport(transport))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: provider)
    async with browser(token) as owner, browser(foreign_token) as foreign:
        create = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": "Optical alignment"})
        assert create.status_code == 201
        page = create.json()
        payload = {"operation_id": str(uuid4()), "mode_generation": 0,
                   "prompt": "What was the measured source?", "source_ids": [page["id"]]}
        assert (await owner.post(turns, json=payload)).status_code == 403
        yes = {"enabled": True, "expected_revision": None}
        assert (await owner.put(scope, json=yes)).status_code == 200
        assert (await owner.post(turns, json=payload)).status_code == 403
        assert request_count == []
        consent = {**yes, "disclosure": "openai-responses-local-simulation-v1", "request_limit": 3,
                   "max_output_tokens": 500}
        assert (await owner.put(f"{root}/provider-consent", json=consent)).status_code == 200
        assert (await foreign.post(turns, json=payload)).status_code == 404
        answer = await owner.post(turns, json=payload)
        assert answer.status_code == 200, answer.text
        citation, = answer.json()["citations"]
        assert citation["number"] == 1
        assert citation["evidence"]["id"] == page["id"] and citation["evidence"]["page_revision"] == page["hlc_timestamp"]
        assert answer.json()["route"] == "simulation"
        history = f"{root}/connected-history"
        item_url = f"{history}/{payload['operation_id']}"
        listed = await owner.get(history)
        assert listed.status_code == 200 and listed.headers["cache-control"] == "private, no-store"
        assert [item["operation_id"] for item in listed.json()["items"]] == [payload["operation_id"]]
        assert (await owner.get(item_url)).json() == answer.json()
        assert (await foreign.get(item_url)).status_code == 404
        assert (await owner.post(turns, json=payload)).json() == answer.json()
        receipt = f"{turns}/{payload['operation_id']}/recover"
        assert (await owner.post(receipt, json=payload)).json() == answer.json()
        assert (await foreign.post(receipt, json=payload)).status_code == 404
        missing = str(uuid4())
        blank = await owner.get(f"{turns}/{missing}")
        assert blank.status_code == 200 and blank.json() == {"operation_id": missing, "status": "unrecorded"}
        assert (await foreign.get(f"{turns}/{missing}")).status_code == 404
        assert (await owner.post(f"{turns}/{missing}/recover", json={**payload, "operation_id": missing})).status_code == 404
        assert (await owner.post(turns, json={**payload, "prompt": "Different question"})).status_code == 409
        assert len(request_count) == 1 and request_count[0]["max_output_tokens"] == 500

        blocking = True
        second = {**payload, "operation_id": str(uuid4())}
        task = asyncio.create_task(owner.post(turns, json=second))
        try:
            await asyncio.wait_for(started.wait(), timeout=5)
            assert (await owner.post(turns, json=second)).status_code == 409
            assert (await owner.put(mode, json={"minimal": True, "generation": 0})).status_code == 200
            assert (await owner.put(mode, json={"minimal": False, "generation": 1})).status_code == 200
        finally:
            release.set()
        result = await task
        assert result.status_code == 409 and "Optical alignment" not in result.text
        assert (await owner.get(f"{turns}/{second['operation_id']}")).json()["status"] == "cancelled"
        assert (await owner.post(turns, json=payload)).status_code == 409
        assert (await owner.post(receipt, json=payload)).status_code == 409
        assert (await owner.get(item_url)).json() == answer.json()

        started.clear()
        release.clear()
        third = {**payload, "operation_id": str(uuid4()), "mode_generation": 2}
        pending = asyncio.create_task(owner.post(turns, json=third))
        try:
            await asyncio.wait_for(started.wait(), timeout=5)
            assert (await owner.put(scope, json={"enabled": False, "expected_revision": 1})).status_code == 200
        finally:
            release.set()
        assert (await pending).status_code == 403
        assert (await owner.get(f"{turns}/{third['operation_id']}")).json()["status"] == "cancelled"
        assert (await owner.get(item_url)).status_code == 404
        assert (await owner.get(history)).json()["items"] == []
        assert len(request_count) == 3
        assert (await owner.put(scope, json={"enabled": True, "expected_revision": 2})).status_code == 200
        fourth = {**third, "operation_id": str(uuid4())}
        assert (await owner.post(turns, json=fourth)).status_code == 429
        assert len(request_count) == 3
        consent_url = f"{root}/provider-consent"
        assert (await owner.put(consent_url, json={**consent, "enabled": False, "expected_revision": 1})).status_code == 200
        assert (await owner.get(history)).status_code == 403
        assert (await owner.get(item_url)).status_code == 403
        path = f"{turns}/{payload['operation_id']}"
        assert (await owner.get(path)).json()["status"] == "complete"
        fresh_session = uuid4()
        fresh_token = create_refresh_token(actor, fresh_session)
        async with rls_session(actor) as db:
            previous = await db.get(UserSession, UUID(decode_token(token)["sid"]))
            previous.expires_at = utc_now() - timedelta(seconds=1)
            db.add(UserSession(id=fresh_session, user_id=actor, device_name="Synapse Web",
                browser_unlocked=True, refresh_token_hash=hashlib.sha256(fresh_token.encode()).hexdigest(),
                expires_at=utc_now() + timedelta(minutes=10)))
            await db.commit()
        async with browser(fresh_token) as reauthenticated:
            assert (await owner.get(path)).status_code == 401
            assert (await reauthenticated.get(path)).status_code == 404
            prior = await reauthenticated.post(path + "/status", json=payload)
            assert prior.status_code == 200 and prior.json() == {
                "operation_id": payload["operation_id"], "status": "complete", "previous_session": True,
            }
            assert prior.headers["cache-control"] == "private, no-store"
            assert (await reauthenticated.post(path + "/status", json={**payload, "prompt": "Wrong draft"})).status_code == 409
            assert (await foreign.post(path + "/status", json=payload)).status_code == 404
            assert (await reauthenticated.post(path + "/recover", json=payload)).status_code == 404
            assert (await reauthenticated.post(path + "/cancel")).status_code == 404
            assert (await reauthenticated.post(turns, json=payload)).status_code == 404
            assert len(request_count) == 3


@pytest.mark.anyio
async def test_exact_question_from_signed_out_session_can_retire_held_dispatch(monkeypatch):
    actor, vault, token = await account()
    _, _, foreign_token = await account()
    root = f"/api/v1/vaults/{vault}/synix"
    turns = f"{root}/connected-turns"
    sent, release = asyncio.Event(), asyncio.Event()
    calls = []

    async def held(request: httpx.Request) -> httpx.Response:
        calls.append(request.method)
        sent.set()
        await release.wait()
        return httpx.Response(200, json={"object": "response", "status": "completed", "output": [{
            "type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": json.dumps({
                "answer": "Never publish this [1].", "steps": [], "review_actions": [],
            })}],
        }]})

    provider = SimulatedOpenAIResponses(model="synthetic-retired-session", transport=httpx.MockTransport(held))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: provider)
    session_id = uuid4()
    new_token = create_refresh_token(actor, session_id)
    async with rls_session(actor) as db:
        db.add(UserSession(id=session_id, user_id=actor, device_name="Synapse Web",
            browser_unlocked=True, refresh_token_hash=hashlib.sha256(new_token.encode()).hexdigest(),
            expires_at=utc_now() + timedelta(minutes=10)))
        await db.commit()
    async with browser(token) as owner, browser(new_token) as later, browser(foreign_token) as foreign:
        source = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": "Retired session source"})
        assert source.status_code == 201
        yes = {"enabled": True, "expected_revision": None}
        assert (await owner.put(f"{root}/source-grants/page", json=yes)).status_code == 200
        assert (await owner.put(f"{root}/provider-consent", json={**yes, "disclosure": "openai-responses-local-simulation-v1",
            "request_limit": 2, "max_output_tokens": 500})).status_code == 200
        question = {"operation_id": str(uuid4()), "mode_generation": 0,
                    "prompt": "Which source is available?", "source_ids": [source.json()["id"]]}
        path = f"{turns}/{question['operation_id']}"
        pending = asyncio.create_task(owner.post(turns, json=question))
        try:
            await asyncio.wait_for(sent.wait(), timeout=5)
            assert (await later.post(path + "/status", json=question)).json()["status"] == "pending"
            assert (await owner.post("/api/v1/auth/web/logout")).status_code == 200
            assert (await later.post(path + "/status", json={**question, "prompt": "Different request"})).status_code == 409
            assert (await foreign.post(path + "/status", json=question)).status_code == 404
            retired = await later.post(path + "/status", json=question)
            assert retired.status_code == 200 and retired.json() == {
                "operation_id": question["operation_id"], "status": "cancelled", "previous_session": True,
            }
            assert (await later.post(path + "/status", json=question)).json() == retired.json()
            assert (await later.post(path + "/recover", json=question)).status_code == 404
        finally:
            release.set()
        result = await pending
        assert result.status_code in (409, 423) and "Never publish this" not in result.text
        assert (await later.get(f"{root}/connected-history")).json()["items"] == []
        assert calls == ["POST"]


@pytest.mark.anyio
async def test_connected_unicode_uses_utf8_wire_without_changing_original_operation(monkeypatch):
    _, vault, token = await account()
    root = f"/api/v1/vaults/{vault}"
    requests = []

    def send(request: httpx.Request) -> httpx.Response:
        wire = json.loads(request.content)["input"][0]["content"][0]["text"]
        requests.append(wire)
        return httpx.Response(200, json={"object": "response", "status": "completed", "output": [{
            "type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": json.dumps({
                "answer": "See the note [1].", "steps": [], "review_actions": [],
            })}],
        }]})

    provider = SimulatedOpenAIResponses(model="synthetic-unicode", transport=httpx.MockTransport(send))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: provider)
    async with browser(token) as owner:
        sample = chr(0x1F4DA)
        ids = []
        for _ in range(8):
            page = await owner.post(f"{root}/pages", json={"title": sample * 200})
            assert page.status_code == 201, page.text
            identity = page.json()["id"]
            block = await owner.post(f"/api/v1/pages/{identity}/blocks", json={
                "block_type": "text", "content": sample * 640, "ordering_index": "0|lzzzz:",
            })
            assert block.status_code == 201, block.text
            ids.append(identity)
        scope = f"{root}/synix"
        choose = {"enabled": True, "expected_revision": None}
        assert (await owner.put(f"{scope}/source-grants/page", json=choose)).status_code == 200
        assert (await owner.put(f"{scope}/provider-consent", json={**choose,
            "disclosure": "openai-responses-local-simulation-v1", "request_limit": 1, "max_output_tokens": 500,
        })).status_code == 200
        payload = {"operation_id": str(uuid4()), "mode_generation": 0, "prompt": sample * 4000, "source_ids": ids}
        created = await owner.post(f"{scope}/connected-turns", json=payload)
        assert created.status_code == 200, created.text
        assert len(requests) == 1 and sample in requests[0]
        sent = json.loads(requests[0])
        assert len(sent["question"]) == 4000 and len(sent["numbered_sources"]) == 8
        assert all(len(row["title"]) == 200 and len(row["excerpt"]) == 640 for row in sent["numbered_sources"])
        replay = await owner.post(f"{scope}/connected-turns", json=payload)
        assert replay.content == created.content and len(requests) == 1
