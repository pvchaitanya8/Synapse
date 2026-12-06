"""Restricted PostgreSQL proof for author-only Smart Memo source provenance."""

import asyncio
import json
from datetime import datetime
from uuid import UUID, uuid4

import httpx
import pytest

from backend.ai.openai_responses import SimulatedOpenAIResponses
from backend.ai.smart_memo import current_memo_source
from backend.api.v1.synix_connected import connected_provider
from backend.main import app
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401


@pytest.mark.anyio
async def test_memo_records_only_new_attested_text_and_never_reclassifies_existing_captures():
    actor, vault, token = await account()
    stranger, other_vault, stranger_token = await account()
    _, locked_vault, locked_token = await account(unlocked=False)
    path = f"/api/v1/vaults/{vault}/smart-memo/sources"
    text = {"title": "New calibration memo", "body": "Inspect detector Friday.", "authored_here": True}
    request = {**text, "operation_id": str(uuid4())}
    async with browser(token) as owner, browser(stranger_token) as foreign, browser(locked_token) as locked:
        assert (await foreign.post(path, json=request)).status_code == 404
        assert (await locked.post(f"/api/v1/vaults/{locked_vault}/smart-memo/sources", json=request)).status_code == 423
        malformed = await owner.post(path, json={**request, "authored_here": 1})
        assert malformed.status_code == 422
        assert text["body"] not in malformed.text
        legacy = await owner.post("/api/v1/captures", json={**text, "vault_id": str(vault)})
        assert legacy.status_code == 201
        assert (await owner.post(path, json={**request, "capture_id": legacy.json()["id"]})).status_code == 422

        one, two = await asyncio.gather(*(owner.post(path, json=request) for _ in range(2)))
        assert one.status_code == two.status_code == 201
        assert one.json() == two.json() and text["body"] not in one.text
        assert one.headers["cache-control"] == "private, no-store"
        identity = UUID(one.json()["capture_id"])
        assert (await owner.post(path, json={**request, "body": "Changed input"})).status_code == 409
        cards = (await owner.get("/api/v1/captures")).json()
        assert len(cards) == 2 and sum(card["id"] == str(identity) for card in cards) == 1

        async with rls_session(actor) as db:
            source = await current_memo_source(db, vault, actor, identity)
            assert source is not None and source.body == text["body"]
            assert await current_memo_source(db, vault, actor, UUID(legacy.json()["id"])) is None
        async with rls_session(stranger) as db:
            assert await current_memo_source(db, other_vault, stranger, identity) is None

        updated = await owner.patch(f"/api/v1/captures/{identity}", json={"body": "Unreviewed replacement"})
        assert updated.status_code == 200
        async with rls_session(actor) as db:
            assert await current_memo_source(db, vault, actor, identity) is None


@pytest.mark.anyio
async def test_memo_preview_uses_an_independent_simulated_grant_and_creates_no_user_outputs(monkeypatch):
    _, vault, token = await account()
    _, _, stranger_token = await account()
    root = f"/api/v1/vaults/{vault}"
    sent = []
    action_specs = (
        ("create_page", {"title": "Memo note", "body": "Inspect detector."}),
        ("create_quest", {"title": "Inspect detector", "priority": "medium"}),
        ("create_calendar_event", {"title": "Detector inspection", "start_time": "2030-05-04T13:00:00Z",
                                   "end_time": "2030-05-04T13:30:00Z"}),
    )

    def simulated(request):
        wire = json.loads(request.content)
        assert wire["store"] is False and wire["tools"] == []
        assert "original Smart Memo" in wire["instructions"]
        sent.append(json.loads(wire["input"][0]["content"][0]["text"]))
        answer = {"answer": "The memo describes a detector inspection [1].", "steps": [],
                  "review_actions": [{"type": kind, "label": data["title"], "rationale": "From the original.",
                                      "confidence": 0.9, "payload": data} for kind, data in action_specs]}
        return httpx.Response(200, json={"object": "response", "status": "completed", "output": [{
            "type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": json.dumps(answer)}],
        }]})

    adapter = SimulatedOpenAIResponses(model="local-memo-protocol", transport=httpx.MockTransport(simulated))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: adapter)
    async with browser(token) as owner, browser(stranger_token) as stranger:
        memo = {"title": "Calibration memo", "body": "Inspect detector Saturday at 13:00 UTC.",
                "authored_here": True, "operation_id": str(uuid4())}
        authored = await owner.post(root + "/smart-memo/sources", json=memo)
        assert authored.status_code == 201, authored.text
        question = {"intent": "smart_memo", "prompt": "Prepare reviewed proposals.", "mode_generation": 0,
                    "operation_id": str(uuid4()), "source_ids": [authored.json()["capture_id"]]}
        turn_url = root + "/synix/connected-turns"
        assert (await owner.post(turn_url, json=question)).status_code == 403
        sign = {"enabled": True, "expected_revision": None}
        assert (await owner.put(root + "/synix/source-grants/page", json=sign)).status_code == 200
        assert (await owner.post(turn_url, json=question)).status_code == 403
        assert (await owner.put(root + "/synix/source-grants/smart_memo", json=sign)).status_code == 200
        assert (await owner.post(turn_url, json=question)).status_code == 403
        assert (await owner.put(root + "/synix/provider-consent", json={**sign,
            "disclosure": "openai-responses-local-simulation-v1", "request_limit": 2, "max_output_tokens": 500})).status_code == 200
        proposal = await owner.post(turn_url, json=question)
        assert proposal.status_code == 200, proposal.text
        data = proposal.json()
        assert data["memo_source"]["id"] == authored.json()["capture_id"]
        assert data["provider"] == "openai" and data["route"] == "simulation"
        assert [entry["action"]["type"] for entry in data["memo_proposals"]] == [kind for kind, _ in action_specs]
        assert sent == [{"question": question["prompt"], "numbered_sources": [
            {"number": 1, "title": memo["title"], "excerpt": memo["body"]}]}]
        for resource in ("pages", "quests", "calendar-events"):
            assert (await owner.get(f"{root}/{resource}")).json() == []
        assert (await owner.post(turn_url, json=question)).json() == data
        assert len(sent) == 1

        source_path = f"{root}/smart-memo/turns/{question['operation_id']}/source-choice"
        disposition = {"operation_id": str(uuid4()), "original_question": question, "choice": "archive"}
        assert (await owner.post(source_path, json=disposition)).status_code == 409
        assert [item["id"] for item in (await owner.get("/api/v1/captures/inbox")).json()] == [authored.json()["capture_id"]]
        review_root = f"{root}/smart-memo/turns/{question['operation_id']}/items"
        decisions = []
        for number, (kind, fields) in enumerate(action_specs, 1):
            fields = {"type": kind, **fields}
            if number == 1:
                fields["title"] = "Human-edited note"
            path = f"{review_root}/{number}"
            proposed = {"original_question": question, "fields": fields,
                        "decision": "dismiss" if number == 3 else "approve"}
            reviewed = await owner.post(path + "/preview", json=proposed)
            assert reviewed.status_code == 200, reviewed.text
            exact = {**proposed, "decision_id": str(uuid4()), "review_digest": reviewed.json()["review_digest"]}
            assert (await owner.post(path + "/receipt", json=exact)).status_code == 404
            if number == 1:
                wrong = await owner.post(path + "/decision", json={**exact, "decision": "dismiss"})
                assert wrong.status_code == 409
                assert (await owner.get(root + "/pages")).json() == []
            first, retry = await asyncio.gather(*(owner.post(path + "/decision", json=exact) for _ in range(2)))
            assert first.status_code == retry.status_code == 200, first.text
            assert first.json() == retry.json()
            assert bool(first.json()["entity_id"]) is (number != 3)
            decisions.append((path, exact, first.json()))
        pages = (await owner.get(root + "/pages")).json()
        quests = (await owner.get(root + "/quests")).json()
        assert [(page["title"], page["id"]) for page in pages] == [("Human-edited note", decisions[0][2]["entity_id"])]
        assert [(quest["title"], quest["id"]) for quest in quests] == [("Inspect detector", decisions[1][2]["entity_id"])]
        assert (await owner.get(root + "/calendar-events")).json() == []

        original = authored.json()
        collection, filed_page = str(uuid4()), str(uuid4())
        collection_path = f"{root}/databank/collections/{collection}"
        assert (await owner.put(collection_path, json={"operation_id": str(uuid4()), "name": "Bench references"})).status_code == 200
        filed = await owner.put(f"{collection_path}/records/{filed_page}/from-capture", json={
            "operation_id": str(uuid4()), "capture_id": original["capture_id"],
            "expected_capture_revision": original["revision"], "expected_schema_revision": 1,
            "title": "Filed calibration memo", "disposition": "keep",
        })
        assert filed.status_code == 200, filed.text

        archived = await owner.post(source_path, json=disposition)
        assert archived.status_code == 200, archived.text
        assert archived.json()["archived"] is True
        assert (await owner.post(source_path, json=disposition)).json() == archived.json()
        assert (await owner.get("/api/v1/captures/inbox")).json() == []
        preserved, = (await owner.get("/api/v1/captures")).json()
        assert preserved["body"] == memo["body"] and not preserved["is_deleted"]
        pulled = await owner.get("/api/v1/sync/pull")
        assert pulled.status_code == 200
        synced, = [row for row in pulled.json()["capture_items"] if row["id"] == preserved["id"]]
        assert datetime.fromisoformat(synced["archived_at"]) == datetime.fromisoformat(preserved["archived_at"])
        other_pull = await stranger.get("/api/v1/sync/pull")
        assert other_pull.status_code == 200
        assert all(row["id"] != preserved["id"] for row in other_pull.json()["capture_items"])
        context_path = f"{root}/databank/provenance/pages/{filed_page}"
        destinations_path = f"{root}/databank/provenance/captures/{preserved['id']}"
        context = await owner.get(context_path)
        assert context.json()["source"] == {"id": preserved["id"], "title": memo["title"], "disposition": "keep",
                                             "archived": True}
        linked = await owner.get(destinations_path, params={"page_id": filed_page})
        assert [record["page_id"] for record in linked.json()["records"]] == [filed_page]
        assert (await stranger.get(context_path)).status_code == 404
        assert (await stranger.get(destinations_path)).status_code == 404
        archives = (await owner.get(root + "/smart-memo/sources/archived")).json()
        assert len(archives) == 1 and archives[0]["capture_id"] == preserved["id"]
        restore_path = f"{root}/smart-memo/sources/{preserved['id']}/restore"
        restore = {"operation_id": str(uuid4()), "expected_revision": archives[0]["revision"]}
        restored = await owner.post(restore_path, json=restore)
        assert restored.status_code == 200 and restored.json()["archived"] is False
        assert (await owner.post(restore_path, json=restore)).json() == restored.json()
        assert [item["id"] for item in (await owner.get("/api/v1/captures/inbox")).json()] == [preserved["id"]]
        assert (await owner.get(context_path)).json()["source"]["archived"] is False
        pulled = await owner.get("/api/v1/sync/pull")
        assert pulled.status_code == 200
        synced, = [row for row in pulled.json()["capture_items"] if row["id"] == preserved["id"]]
        assert synced["archived_at"] is None

        # A restored original is readable without becoming a new provenance assertion.
        new_turn = {**question, "operation_id": str(uuid4())}
        assert (await owner.post(turn_url, json=new_turn)).status_code == 404
        assert len(sent) == 1
        # A fresh original supports an independent revocation test.
        fresh = await owner.post(root + "/smart-memo/sources", json={**memo, "operation_id": str(uuid4())})
        assert fresh.status_code == 201
        second = {**new_turn, "source_ids": [fresh.json()["capture_id"]]}
        assert (await owner.post(turn_url, json=second)).status_code == 200
        assert len(sent) == 2
        second_item = f"{root}/smart-memo/turns/{second['operation_id']}/items/3"
        proposed = {"original_question": second, "decision": "approve",
                    "fields": {"type": action_specs[2][0], **action_specs[2][1]}}
        reviewed = await owner.post(second_item + "/preview", json=proposed)
        assert reviewed.status_code == 200, reviewed.text
        assert (await owner.put(root + "/synix/source-grants/smart_memo", json={
            "enabled": False, "expected_revision": 1})).status_code == 200
        pending = {**proposed, "decision_id": str(uuid4()), "review_digest": reviewed.json()["review_digest"]}
        assert (await owner.post(second_item + "/decision", json=pending)).status_code == 403
        assert (await owner.post(f"{turn_url}/{question['operation_id']}/recover", json=question)).status_code == 403
        for path, exact, saved in decisions:
            assert (await owner.post(path + "/receipt", json=exact)).json() == saved
        assert (await owner.get(root + "/calendar-events")).json() == []
        capture = (await owner.get("/api/v1/captures")).json()
        assert len(capture) == 2
        assert all(item["body"] == memo["body"] and not item["is_deleted"] for item in capture)
        assert len(sent) == 2
