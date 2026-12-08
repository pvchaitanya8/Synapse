"""Restricted PostgreSQL proof of Calendar-bound, individually reviewed scheduling."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlmodel import select

from backend.ai.openai_responses import SimulatedOpenAIResponses
from backend.api.v1 import synix_scope
from backend.api.v1.synix_connected import connected_calendar_transport, connected_provider
from backend.db.models import TimeBlock
from backend.main import app
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401


@pytest.mark.anyio
@pytest.mark.parametrize("calendar_mcp", [False, True], ids=["direct", "framed-mcp"])
async def test_reviewed_simulated_schedule_rechecks_context_and_recovers_one_private_write(monkeypatch, calendar_mcp):
    if calendar_mcp:
        pytest.importorskip("mcp")
        from backend.ai.synix_mcp import read_calendar_over_mcp

        monkeypatch.setitem(app.dependency_overrides, connected_calendar_transport, lambda: read_calendar_over_mcp)
    actor, vault, token = await account()
    _, _, outside_token = await account()
    root = f"/api/v1/vaults/{vault}"
    synix = f"{root}/synix"
    accepted = []

    def respond(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        envelope = json.loads(body["input"][0]["content"][0]["text"])
        accepted.append(envelope)
        assert body["store"] is False and body["tools"] == []
        fields = {"title": "Protect calibration time", "start_time": "2030-05-04T14:00:00Z", "end_time": "2030-05-04T15:00:00Z"}
        result = {"answer": "A calibration window follows the cited inspection [1].", "steps": [],
                  "review_actions": [
                      {"type": "create_time_block", "label": "Calibration window", "rationale": "Follow the inspection.",
                       "confidence": 0.9, "payload": fields},
                      {"type": "create_time_block", "label": "Alternative", "rationale": "Same candidate for separate review.",
                       "confidence": 0.7, "payload": {**fields, "title": "Alternative hold"}},
                  ]}
        return httpx.Response(200, json={"object": "response", "status": "completed", "output": [{
            "type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": json.dumps(result)}],
        }]})

    adapter = SimulatedOpenAIResponses(model="calendar-approval-transport-fixture", transport=httpx.MockTransport(respond))
    monkeypatch.setitem(app.dependency_overrides, connected_provider, lambda: adapter)
    window = {"start_time": "2030-05-04T00:00:00Z", "end_time": "2030-05-05T00:00:00Z", "timezone": "UTC"}
    async with browser(token) as owner, browser(outside_token) as outside:
        grant = {"enabled": True, "expected_revision": None}
        assert (await owner.put(f"{synix}/source-grants/calendar", json=grant)).status_code == 200
        consent = {**grant, "disclosure": "openai-responses-local-simulation-v1", "request_limit": 3, "max_output_tokens": 500}
        assert (await owner.put(f"{synix}/provider-consent", json=consent)).status_code == 200
        event = await owner.post(f"{root}/calendar-events", json={"title": "Review the detector", "timezone": "UTC",
            "start_time": "2030-05-04T12:00:00Z", "end_time": "2030-05-04T13:00:00Z"})
        assert event.status_code == 201, event.text
        snapshot = await owner.post(f"{synix}/calendar-preview", json={"window": window, "mode_generation": 0})
        assert snapshot.status_code == 200, snapshot.text
        turn = str(uuid4())
        original = {"operation_id": turn, "source_ids": [], "mode_generation": 0, "intent": "schedule_preview",
                    "prompt": "Propose a calibration hold.", "calendar_window": window,
                    "calendar_revision": snapshot.json()["snapshot_revision"]}
        invalid = {**original, "calendar_revision": "0" * 64}
        assert (await owner.post(f"{synix}/connected-turns", json=invalid)).status_code == 409
        assert accepted == []
        if calendar_mcp:
            async def deny_before_provider(revision, _read_current, is_current):
                async def no_current_evidence(_selected_revision):
                    return None
                return await read_calendar_over_mcp(revision, no_current_evidence, is_current)

            with monkeypatch.context() as deny:
                deny.setitem(app.dependency_overrides, connected_calendar_transport, lambda: deny_before_provider)
                denied = await owner.post(f"{synix}/connected-turns", json=original)
                assert denied.status_code == 409 and "through MCP" in denied.json()["detail"]
            assert accepted == []
            status = await owner.get(f"{synix}/connected-turns/{turn}")
            assert status.status_code == 200 and status.json()["status"] == "unrecorded"

        response = await owner.post(f"{synix}/connected-turns", json=original)
        assert response.status_code == 200, response.text
        answer = response.json()
        assert [proposal["number"] for proposal in answer["schedule_proposals"]] == [1, 2]
        assert answer["calendar_evidence"][0]["event"]["title"] == "Review the detector"
        assert accepted[0]["scope"] == "ai_eligible_calendar_only"
        assert accepted[0]["numbered_sources"] == [{
            "number": 1, "title": "Review the detector", "start_time": "2030-05-04T12:00:00Z",
            "end_time": "2030-05-04T13:00:00Z", "is_all_day": False,
        }]
        if calendar_mcp:
            assert answer["calendar_tool"] == {
                "tool": "read_eligible_calendar", "transport": "mcp_streamable_http_asgi", "protocol": "2026-07-28",
                "occurrence_count": 1, "elapsed_ms": answer["calendar_tool"]["elapsed_ms"],
            }
            assert answer["calendar_tool"]["elapsed_ms"] >= 0
        else:
            assert answer["calendar_tool"] is None
        assert len(accepted) == 1
        assert (await owner.get(f"{root}/time-blocks")).json() == []

        review = f"{synix}/connected-turns/{turn}/schedule-proposals"
        fields = {"title": "Reviewed calibration hold", "start_time": "2030-05-04T14:15:00Z", "end_time": "2030-05-04T15:00:00Z"}
        preview = await owner.post(f"{review}/1/preview", json={"original_question": original, "fields": fields})
        assert preview.status_code == 200, preview.text
        decision = {"original_question": original, "fields": fields, "decision_id": str(uuid4()),
                    "decision": "approve", "review_digest": preview.json()["digest"]}
        assert (await owner.post(f"{review}/1/receipt", json=decision)).status_code == 404
        assert (await outside.post(f"{review}/1/decision", json=decision)).status_code == 404
        wrong = {**decision, "fields": {**fields, "title": "Undisclosed edit"}}
        assert (await owner.post(f"{review}/1/decision", json=wrong)).status_code == 409
        assert (await owner.get(f"{root}/time-blocks")).json() == []
        result = await owner.post(f"{review}/1/decision", json=decision)
        assert result.status_code == 200, result.text
        assert (await owner.post(f"{review}/1/receipt", json=decision)).json() == result.json()
        assert (await owner.post(f"{review}/1/decision", json=decision)).json() == result.json()
        item, = (await owner.get(f"{root}/time-blocks")).json()
        assert item["id"] == result.json()["time_block_id"] and item["title"] == fields["title"]
        today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
        reading = await owner.get(f"{synix}/confirmed-actions", params={
            "start": today.isoformat(), "end": (today + timedelta(days=1)).isoformat()})
        assert reading.status_code == 200, reading.text
        assert reading.json() == {"approved_quests": 0, "approved_time_blocks": 1}

        second = await owner.post(f"{review}/2/preview", json={"original_question": original, "fields": fields})
        assert second.status_code == 200, second.text
        waiting, release = asyncio.Event(), asyncio.Event()
        hold_calendar = synix_scope.lock_calendar_writes

        async def pause_calendar(db, vault_id, *, reviewing=False):
            waiting.set()
            await asyncio.wait_for(release.wait(), 1.5)
            await hold_calendar(db, vault_id, reviewing=reviewing)

        conflicting = {**decision, "decision_id": str(uuid4()), "review_digest": second.json()["digest"]}
        mode = "/api/v1/synix/web/mode"
        with monkeypatch.context() as pause:
            pause.setattr(synix_scope, "lock_calendar_writes", pause_calendar)
            async with asyncio.TaskGroup() as tasks:
                pending = tasks.create_task(owner.post(f"{review}/2/decision", json=conflicting))
                try:
                    await asyncio.wait_for(waiting.wait(), 1.5)
                    changed = await owner.put(mode, json={"minimal": True, "generation": 0})
                    assert changed.status_code == 200, changed.text
                finally:
                    release.set()
        assert pending.result().status_code == 409, pending.result().text
        assert (await owner.post(f"{review}/2/receipt", json=conflicting)).status_code == 404
        full = await owner.put(mode, json={"minimal": False, "generation": 1})
        assert full.status_code == 200, full.text

        next_turn = str(uuid4())
        fresh = {**original, "operation_id": next_turn, "mode_generation": 2}
        proposed = await owner.post(f"{synix}/connected-turns", json=fresh)
        assert proposed.status_code == 200, proposed.text
        fresh_review = f"{synix}/connected-turns/{next_turn}/schedule-proposals"
        preview = await owner.post(f"{fresh_review}/2/preview", json={"original_question": fresh, "fields": fields})
        assert preview.status_code == 200, preview.text
        dismiss = {**decision, "original_question": fresh, "decision_id": str(uuid4()),
                   "review_digest": preview.json()["digest"], "decision": "dismiss"}
        dismissed = await owner.post(f"{fresh_review}/2/decision", json=dismiss)
        assert dismissed.status_code == 200, dismissed.text
        assert dismissed.json()["decision"] == "dismiss" and dismissed.json()["time_block_id"] is None
        assert (await owner.get(f"{root}/time-blocks")).json() == [item]

        edited = await owner.patch(f"/api/v1/calendar-events/{event.json()['id']}", json={"exclude_from_ai": True})
        assert edited.status_code == 200, edited.text
        assert (await owner.post(f"{fresh_review}/1/preview", json={"original_question": fresh, "fields": fields})).status_code == 409
        assert (await owner.post(f"{review}/1/receipt", json=decision)).json() == result.json()

        reopened = await owner.patch(f"/api/v1/calendar-events/{event.json()['id']}", json={"exclude_from_ai": False})
        assert reopened.status_code == 200, reopened.text
        context = await owner.post(f"{synix}/calendar-preview", json={"window": window, "mode_generation": 2})
        assert context.status_code == 200, context.text
        protected = {**fresh, "operation_id": str(uuid4()), "calendar_revision": context.json()["snapshot_revision"]}
        suggested = await owner.post(f"{synix}/connected-turns", json=protected)
        assert suggested.status_code == 200, suggested.text
        protected_route = f"{synix}/connected-turns/{protected['operation_id']}/schedule-proposals/1"
        exact = await owner.post(f"{protected_route}/preview", json={"original_question": protected, "fields": fields})
        assert exact.status_code == 200, exact.text
        stale = {**decision, "original_question": protected, "decision_id": str(uuid4()),
                 "review_digest": exact.json()["digest"]}
        pending_pid = asyncio.get_running_loop().create_future()

        async def observe_blocked_queue(db, vault_id, *, reviewing=False):
            if not pending_pid.done():
                pending_pid.set_result(await db.scalar(text("SELECT pg_backend_pid()")))
            await hold_calendar(db, vault_id, reviewing=reviewing)

        async with rls_session(actor) as fence:
            await hold_calendar(fence, vault, reviewing=True)
            with monkeypatch.context() as observe:
                observe.setattr(synix_scope, "lock_calendar_writes", observe_blocked_queue)
                async with asyncio.TaskGroup() as tasks:
                    queued = tasks.create_task(owner.post(f"{protected_route}/decision", json=stale))
                    try:
                        pid = await asyncio.wait_for(pending_pid, 1.5)
                        async with asyncio.timeout(1.5):
                            while not await fence.scalar(text(
                                "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid = :pid AND locktype = 'advisory' AND NOT granted)"
                            ), {"pid": pid}):
                                await asyncio.sleep(0.02)
                        locked = await owner.post("/api/v1/auth/web/protection/lock")
                        assert locked.status_code == 204, locked.text
                    finally:
                        await fence.rollback()
        assert queued.result().status_code == 423, queued.result().text
        async with rls_session(actor) as db:
            saved = (await db.execute(select(TimeBlock.id).where(TimeBlock.vault_id == vault))).scalars().all()
            assert [str(identity) for identity in saved] == [item["id"]]
        assert len(accepted) == 3
