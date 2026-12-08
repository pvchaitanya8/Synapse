"""Source-bound edits, explicit decisions and receipt replay in synthetic Synix."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import pytest

from backend.ai.openai_responses import SimulatedOpenAIResponses
from backend.api.v1.synix_connected import connected_provider
from backend.main import app
from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401


@pytest.mark.anyio
async def test_simulated_quest_proposals_require_each_exact_current_decision(monkeypatch):
    _, vault, token = await account()
    _, _, foreign = await account()
    _, _, locked = await account(unlocked=False)
    root = f"/api/v1/vaults/{vault}/synix"

    calls = []
    async def transport(request: httpx.Request) -> httpx.Response:
        calls.append(request.url)
        reply = {"answer": "Two tasks follow from [1].", "steps": [], "review_actions": [
            {"type": "create_quest", "label": "Inspect reference", "rationale": "It supports the calibration.",
             "confidence": 0.9, "payload": {"title": "Inspect the lens", "priority": "medium"}},
            {"type": "create_quest", "label": "Check alignment", "rationale": "It supports replication.",
             "confidence": 0.9, "payload": {"title": "Check alignment"}},
        ]}
        return httpx.Response(200, json={"object": "response", "status": "completed", "output": [{
            "type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": json.dumps(reply)}],
        }]})

    provider = SimulatedOpenAIResponses(model="synthetic-optics", transport=httpx.MockTransport(transport))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: provider)
    async with browser(token) as owner, browser(foreign) as other, browser(locked) as locked_session:
        page = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": "Calibration reference"})
        assert page.status_code == 201, page.text
        source_id = page.json()["id"]
        mode = "/api/v1/synix/web/mode"
        yes = {"enabled": True, "expected_revision": None}
        assert (await owner.put(f"{root}/source-grants/page", json=yes)).status_code == 200
        consent = {**yes, "disclosure": "openai-responses-local-simulation-v1", "request_limit": 6, "max_output_tokens": 700}
        assert (await owner.put(f"{root}/provider-consent", json=consent)).status_code == 200

        async def proposals():
            original = {"operation_id": str(uuid4()), "mode_generation": 0, "prompt": "Suggest two tasks",
                        "source_ids": [source_id], "intent": "quest_preview"}
            answer = await owner.post(f"{root}/connected-turns", json=original)
            assert answer.status_code == 200, answer.text
            assert len(answer.json()["proposals"]) == 2
            return original, answer.json()["proposals"], f"{root}/connected-turns/{original['operation_id']}/quest-proposals"

        original, actions, route = await proposals()
        recover_question = route.removesuffix("/quest-proposals") + "/recover"
        initial = await owner.post(recover_question, json=original)
        assert initial.status_code == 200
        assert [item["decision"] for item in initial.json()["proposals"]] == [None, None]
        quests = f"/api/v1/vaults/{vault}/quests"
        metric = f"{root}/confirmed-actions"
        day = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
        window = {"start": day.isoformat(), "end": (day + timedelta(days=1)).isoformat()}
        empty_reading = await owner.get(metric, params=window)
        assert empty_reading.status_code == 200, empty_reading.text
        assert empty_reading.json() == {"approved_quests": 0, "approved_time_blocks": 0}
        assert empty_reading.headers["cache-control"] == "private, no-store"
        assert (await other.get(metric, params=window)).status_code == 404
        assert (await locked_session.get(metric, params=window)).status_code == 423
        assert (await owner.get(quests)).json() == []
        user_fields = {**actions[0]["fields"], "title": "Confirm the revised calibration",
                       "due_date": "2030-01-23T09:00:00Z"}
        preview = {"original_question": original, "fields": user_fields}
        reviewed = await owner.post(f"{route}/1/preview", json=preview)
        assert reviewed.status_code == 200, reviewed.text
        expected = reviewed.json()
        assert expected["source_id"] == source_id and expected["fields"]["title"] == user_fields["title"]
        decision = {**preview, "decision_id": str(uuid4()), "decision": "approve", "review_digest": expected["digest"]}
        assert (await owner.post(f"{route}/1/receipt", json=decision)).status_code == 404
        assert (await other.post(f"{route}/1/decision", json=decision)).status_code == 404
        assert (await locked_session.post(f"{route}/1/decision", json=decision)).status_code == 423
        changed = {**decision, "fields": {**user_fields, "title": "Unreviewed edit"}}
        assert (await owner.post(f"{route}/1/decision", json=changed)).status_code == 409
        assert (await owner.get(quests)).json() == []

        confirmed, retried = await asyncio.gather(*[
            owner.post(f"{route}/1/decision", json=decision) for _ in range(2)
        ])
        assert confirmed.status_code == 200, confirmed.text
        assert retried.content == confirmed.content
        recovered = await owner.post(f"{route}/1/receipt", json=decision)
        assert recovered.content == confirmed.content
        assert (await owner.post(f"{route}/1/decision", json={**decision, "decision_id": str(uuid4())})).status_code == 409
        created = (await owner.get(quests)).json()
        assert len(created) == 1 and created[0]["id"] == confirmed.json()["quest_id"]
        assert created[0]["title"] == user_fields["title"] and created[0]["exclude_from_ai"] is True
        partial = await owner.post(recover_question, json=original)
        assert partial.status_code == 200 and partial.headers["cache-control"] == "private, no-store"
        assert [item["decision"] for item in partial.json()["proposals"]] == ["approve", None]
        assert str(decision["decision_id"]) not in partial.text and created[0]["id"] not in partial.text
        assert (await owner.post(f"{route}/1/preview", json=preview)).status_code == 409

        decline = {"original_question": original, "fields": actions[1]["fields"]}
        reviewed = await owner.post(f"{route}/2/preview", json=decline)
        assert reviewed.status_code == 200, reviewed.text
        declined = {**decline, "decision_id": str(uuid4()), "decision": "dismiss", "review_digest": reviewed.json()["digest"]}
        assert (await owner.post(f"{route}/2/decision", json=declined)).json()["quest_id"] is None
        replay = await owner.post(f"{root}/connected-turns", json=original)
        assert replay.status_code == 200
        assert [item["decision"] for item in replay.json()["proposals"]] == ["approve", "dismiss"]
        assert (await other.post(recover_question, json=original)).status_code == 404
        assert (await locked_session.post(recover_question, json=original)).status_code == 423
        assert (await owner.post(recover_question, json={**original, "prompt": "Different question"})).status_code == 409
        assert (await owner.get(quests)).json() == created
        assert len(calls) == 1

        newer, actions, other_route = await proposals()
        pending = {"original_question": newer, "fields": actions[0]["fields"]}
        previewed = await owner.post(f"{other_route}/1/preview", json=pending)
        assert previewed.status_code == 200, previewed.text
        assert (await owner.put(mode, json={"minimal": True, "generation": 0})).status_code == 200
        blocked = await owner.post(f"{other_route}/1/decision", json={**pending, "decision_id": str(uuid4()),
            "decision": "approve", "review_digest": previewed.json()["digest"]})
        assert blocked.status_code == 409
        revoked = await owner.put(f"{root}/source-grants/page", json={"enabled": False, "expected_revision": 1})
        assert revoked.status_code == 200, revoked.text
        assert (await owner.delete(f"/api/v1/pages/{source_id}")).status_code == 204
        retired = await owner.post(recover_question, json=original)
        assert retired.status_code == 409 and "proposals" not in retired.json()
        reopened = await owner.post(f"{route}/1/receipt", json=decision)
        assert reopened.status_code == 200 and reopened.content == confirmed.content
        assert set(reopened.json()) == {"turn_id", "number", "decision_id", "decision", "quest_id"}
        assert "Calibration reference" not in reopened.text
        assert (await owner.post(f"{route}/1/decision", json=decision)).content == confirmed.content
        assert (await owner.post(f"{route}/1/receipt", json=changed)).status_code == 409
        assert (await other.post(f"{route}/1/receipt", json=decision)).status_code == 404
        assert (await locked_session.post(f"{route}/1/receipt", json=decision)).status_code == 423
        assert (await owner.post(f"{other_route}/1/receipt", json={**pending, "decision_id": str(uuid4()),
            "decision": "approve", "review_digest": previewed.json()["digest"]})).status_code == 404
        assert (await owner.get(quests)).json() == created
        assert len(calls) == 2
        recorded = await owner.get(metric, params=window)
        assert recorded.json() == {"approved_quests": 1, "approved_time_blocks": 0}
        assert (await owner.delete(f"/api/v1/quests/{created[0]['id']}")).status_code == 204
        assert (await owner.get(metric, params=window)).json() == {"approved_quests": 0, "approved_time_blocks": 0}
