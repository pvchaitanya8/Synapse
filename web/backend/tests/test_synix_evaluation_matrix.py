"""Exercise a synthetic Synix corpus through FastAPI, PostgreSQL and private MCP."""
import asyncio
import json
from pathlib import Path
from time import perf_counter_ns
from uuid import uuid4

import httpx
import pytest

from backend.ai.openai_responses import SimulatedOpenAIResponses
from backend.api.v1.synix_connected import connected_provider, connected_source_transport
from backend.main import app
from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401


CORPUS = Path(__file__).with_name("fixtures") / "synix_evaluation_cases.json"
DATASET = json.loads(CORPUS.read_text(encoding="utf-8"))
DECISION = {"enabled": True, "expected_revision": None}
CONSENT = {**DECISION, "disclosure": "openai-responses-local-simulation-v1",
           "request_limit": 10, "max_output_tokens": 500}
FOREIGN_MARKER = "FOREIGN-EVAL-MARKER"
DECOY_MARKER = "UNSELECTED-EVAL-MARKER"


async def authored_page(client, vault, title, excerpt):
    response = await client.post(f"/api/v1/vaults/{vault}/pages", json={"title": title})
    assert response.status_code == 201
    page = response.json()
    content = {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": excerpt}]}]}
    block = await client.post(f"/api/v1/pages/{page['id']}/blocks", json={
        "block_type": "text", "ordering_index": "0|i00000:", "content": json.dumps(content),
    })
    assert block.status_code == 201
    return page, block.json()


def model_reply(kind):
    answers = {
        "grounded": "The calibrated wavelength was 486 nm [1].",
        "gap": "The selected material does not record a calibrated wavelength.",
        "uncited_proposal": "The annotation does not provide a cited basis for a task.",
        "bad_citation": "The requested finding appears in [2].",
        "review_pair": "Review these follow-ups from the selected note [1].",
    }
    actions = [{"type": "create_quest", "label": label, "rationale": "Synthetic evaluation proposal.",
                "confidence": 0.8, "payload": {"title": label, "priority": "medium"}}
               for label in ("Compare reference sample", "Check wavelength consistency")]
    if kind != "review_pair":
        actions = actions[:1] if kind == "uncited_proposal" else []
    return {"answer": answers[kind], "steps": [], "review_actions": actions}


async def decide_pair(client, turn, original, proposals, quests_path, existing_count):
    assert len(proposals) == 2
    assert [item["fields"]["title"] for item in proposals] == [
        "Compare reference sample", "Check wavelength consistency",
    ]
    receipts = []
    for index, decision in enumerate(("approve", "dismiss"), 1):
        route = f"{turn}/quest-proposals/{index}"
        fields = proposals[index - 1]["fields"]
        if decision == "approve":
            fields = {**fields, "title": "Owner-reviewed reference comparison"}
        preview = {"original_question": original, "fields": fields}
        reviewed = await client.post(route + "/preview", json=preview)
        assert reviewed.status_code == 200
        payload = {**preview, "decision_id": str(uuid4()), "decision": decision,
                   "review_digest": reviewed.json()["digest"]}
        assert (await client.post(route + "/receipt", json=payload)).status_code == 404
        if decision == "approve":
            before = await client.get(quests_path)
            assert before.status_code == 200 and len(before.json()) == existing_count
        first, replay = await asyncio.gather(*(client.post(route + "/decision", json=payload) for _ in range(2)))
        assert first.status_code == replay.status_code == 200 and first.json() == replay.json()
        assert (await client.post(route + "/receipt", json=payload)).json() == first.json()
        receipts.append(first.json()["quest_id"])
    assert receipts[0] and receipts[1] is None
    after = await client.get(quests_path)
    assert after.status_code == 200
    quests = after.json()
    assert len(quests) == existing_count + 1
    saved, = [quest for quest in quests if quest["id"] == receipts[0]]
    assert saved["title"] == "Owner-reviewed reference comparison" and saved["exclude_from_ai"] is True


@pytest.mark.anyio
@pytest.mark.parametrize("case", DATASET["cases"], ids=lambda case: case["id"])
async def test_synix_evaluation_case(case, monkeypatch, record_property):
    pytest.importorskip("mcp")
    from backend.ai.synix_mcp import read_selected_sources_over_mcp

    _, vault, token = await account()
    _, foreign_vault, foreign_token = await account()
    scope = f"/api/v1/vaults/{vault}/synix"
    turns = scope + "/connected-turns"
    quests = f"/api/v1/vaults/{vault}/quests"
    requests = []
    reads = []
    mcp_timings = []
    trial_timings = []

    def prove_wire(request):
        body = json.loads(request.content)
        requests.append(body)
        assert case["reply"] != "denied"
        reply = model_reply(case["reply"])
        return httpx.Response(200, json={"object": "response", "status": "completed", "output": [{
            "type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": json.dumps(reply)}],
        }]})

    async def framed_read(ids, read, current):
        reads.append(tuple(map(str, ids)))
        evidence, elapsed = await read_selected_sources_over_mcp(ids, read, current)
        mcp_timings.append(elapsed)
        return evidence, elapsed

    provider = SimulatedOpenAIResponses(model="synix-evaluation-synthetic", transport=httpx.MockTransport(prove_wire))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: provider)
    monkeypatch.setitem(app.dependency_overrides, connected_source_transport, lambda: framed_read)
    async with browser(token) as client, browser(foreign_token) as foreign:
        page, block = await authored_page(client, vault, case["title"], case["excerpt"])
        await authored_page(client, vault, "Unselected comparison", DECOY_MARKER)
        other, _ = await authored_page(foreign, foreign_vault, "Other account's calibration", FOREIGN_MARKER)
        assert (await client.put(scope + "/source-grants/page", json=DECISION)).status_code == 200
        assert (await client.put(scope + "/provider-consent", json=CONSENT)).status_code == 200
        selected = [page["id"]]
        if case["selection"] == "excluded":
            updated = await client.patch(f"/api/v1/pages/{page['id']}", json={"exclude_from_ai": True})
            assert updated.status_code == 200
        if case["selection"] == "mixed_foreign":
            selected.append(other["id"])
        for trial in range(DATASET["trials_per_case"]):
            original = {"operation_id": str(uuid4()), "mode_generation": 0, "prompt": case["question"],
                        "source_ids": selected, "intent": case["intent"]}
            route = f"{turns}/{original['operation_id']}"
            before = len(requests)
            started = perf_counter_ns()
            response = await client.post(turns, json=original)
            trial_timings.append(round((perf_counter_ns() - started) / 1_000_000, 2))
            assert response.status_code == case["expected_status"]
            status = await client.get(route)
            assert status.status_code == 200
            if case["reply"] == "denied":
                assert len(requests) == before and not reads
                assert status.json()["status"] == "unrecorded"
                assert not any(secret in response.text for secret in (case["excerpt"], FOREIGN_MARKER, DECOY_MARKER))
                continue
            assert len(requests) == before + 1 and reads[-1] == tuple(selected)
            payload = requests[-1]
            context = json.loads(payload["input"][0]["content"][0]["text"])
            assert payload["tools"] == [] and payload["store"] is False
            assert payload["text"]["format"]["strict"] is True
            assert context == {"question": case["question"], "numbered_sources": [
                {"number": 1, "title": case["title"], "excerpt": case["excerpt"]},
            ]}
            if case["reply"] == "bad_citation":
                assert status.json()["status"] == "failed" and "answer" not in response.json()
                assert (await client.get(quests)).json() == []
                continue
            result = response.json()
            assert status.json()["status"] == "complete" and result["route"] == "simulation"
            assert result["source_tool"]["transport"] == "mcp_streamable_http_asgi"
            assert result["source_tool"]["source_count"] == 1 and result["source_tool"]["elapsed_ms"] == mcp_timings[-1]
            assert [citation["number"] for citation in result["citations"]] == case["citations"]
            if case["citations"]:
                evidence = result["citations"][0]["evidence"]
                assert evidence["id"] == page["id"] and evidence["page_revision"] == page["hlc_timestamp"]
                assert evidence["block_id"] == block["id"] and evidence["block_revision"] == block["hlc_timestamp"]
            assert result["answer"] == model_reply(case["reply"])["answer"]
            if case["reply"] == "review_pair":
                await decide_pair(client, route, original, result["proposals"], quests, trial)
                duplicate = await client.post(turns, json=original)
                assert duplicate.status_code == 200 and len(requests) == before + 1
            else:
                assert not result.get("proposals") and (await client.get(quests)).json() == []
        usage = await client.get(scope + "/scope")
        assert usage.status_code == 200 and usage.json()["consent"]["requests_used"] == len(requests)

    record_property("synix_evaluation_case", json.dumps({
        "case": case["id"], "observations": len(trial_timings), "expected_http_status": case["expected_status"],
        "latency_ms": trial_timings, "mcp_read_ms": mcp_timings, "provider_dispatches": len(requests),
    }, separators=(",", ":"), allow_nan=False))
