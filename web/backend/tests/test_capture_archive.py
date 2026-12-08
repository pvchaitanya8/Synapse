"""Owner Capture organization, exact acknowledgments and reminder custody."""
import asyncio
from datetime import timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlmodel import select

from backend.api.v1 import capture_archive
from backend.config import settings
from backend.db.models import BrowserOperationReceipt, CaptureItem, NotificationEvent, PushDelivery, PushToken, utc_now
from backend.notifications import _transition_due_notification_events
from backend.push_delivery import _send_claim, claim_deliveries, deliver_pending_pushes
from backend.sync_utils import hlc_compare
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser, operation  # noqa: F401
from backend.tests.test_web_vault_roles import grant


@pytest.mark.anyio
async def test_archive_replays_one_receipt_and_restores_the_same_unfiled_capture(monkeypatch):
    actor, vault, token = await account()
    viewer, _, viewer_token = await account()
    _, _, locked_token = await account(unlocked=False)
    await grant(actor, vault, viewer, "viewer")
    monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
    reminder = (utc_now() + timedelta(days=2)).isoformat()

    async def reminder_state(identity):
        async with rls_session(actor) as db:
            event = (await db.execute(select(NotificationEvent).where(
                NotificationEvent.source_entity_id == UUID(identity), NotificationEvent.source_module == "q_cards"
            ))).scalar_one()
            return event.status, event.fire_at.isoformat()

    async with browser(token) as owner, browser(viewer_token) as collaborator, browser(locked_token) as locked:
        created = await owner.post("/api/v1/captures", json={
            "vault_id": str(vault), "title": "Sky survey", "body": "Keep these field notes.",
            "color": "blue", "is_pinned": True, "reminder_at": reminder,
        })
        assert created.status_code == 201, created.text
        baseline = created.json()
        # A valid client timestamp can lead the server clock.
        async with rls_session(actor) as db:
            original = await db.get(CaptureItem, UUID(baseline["id"]))
            ms, _, _ = original.hlc_timestamp.split(":")
            original.hlc_timestamp = f"{int(ms) + 60_000:013d}:000002:qa"
            baseline["hlc_timestamp"] = original.hlc_timestamp
            await db.commit()
        assert await reminder_state(baseline["id"]) == ("scheduled", reminder)
        endpoint = f"/api/v1/vaults/{vault}/captures/{baseline['id']}/archive"
        operation_id = str(uuid4())
        path = f"{endpoint}/{operation_id}"
        request = {"archived": True, "expected_revision": baseline["hlc_timestamp"]}
        assert (await owner.get(path)).json()["detail"] == "No receipt exists for this Capture Archive change."
        assert (await collaborator.get(path)).status_code == 404
        assert (await collaborator.put(path, json=request)).status_code == 403
        assert (await locked.get(path)).status_code == 423
        assert (await locked.put(path, json=request)).status_code == 423
        assert (await owner.put(path, json={**request, "body": "Unauthorized replacement"})).status_code == 422
        committed, replayed = await asyncio.gather(*(owner.put(path, json=request) for _ in range(2)))
        assert committed.status_code == replayed.status_code == 200, (committed.text, replayed.text)
        receipt = committed.json()
        assert receipt == replayed.json() and receipt["archived"] is True
        assert hlc_compare(receipt["revision"], baseline["hlc_timestamp"]) > 0
        read = await owner.get(path)
        assert read.json() == receipt and read.headers["cache-control"] == "private, no-store"
        assert (await owner.put(path, json={**request, "archived": False})).status_code == 409
        assert (await owner.get(f"/api/v1/vaults/{vault}/captures/{uuid4()}/archive/{operation_id}")).json()[
            "detail"] == "Capture Archive is unavailable."
        assert await reminder_state(baseline["id"]) == ("cancelled", reminder)
        assert (await owner.get("/api/v1/captures/inbox")).json() == []
        archived, = (await owner.get("/api/v1/captures")).json()
        assert archived["archived_at"] is not None
        for name in ("id", "vault_id", "body", "title", "created_at", "reminder_at", "color", "is_pinned", "is_triaged", "is_deleted"):
            assert archived[name] == baseline[name]
        pulled = (await owner.get("/api/v1/sync/pull")).json()
        sync_item, = pulled["capture_items"]
        assert sync_item["id"] == archived["id"] and sync_item["archived_at"] is not None
        assert pulled["pages"] == pulled["quests"] == []
        stale = await owner.put(f"{endpoint}/{uuid4()}", json={**request, "archived": False})
        assert stale.status_code == 409
        moved_reminder = (utc_now() + timedelta(days=3)).isoformat()
        changed = await owner.patch(f"/api/v1/captures/{baseline['id']}", json={"reminder_at": moved_reminder})
        assert changed.status_code == 200, changed.text
        assert hlc_compare(changed.json()["hlc_timestamp"], receipt["revision"]) > 0
        assert await reminder_state(baseline["id"]) == ("cancelled", moved_reminder)
        restored = await owner.put(f"{endpoint}/{uuid4()}", json={
            "archived": False, "expected_revision": changed.json()["hlc_timestamp"],
        })
        assert restored.status_code == 200 and restored.json()["archived"] is False
        unarchived, = (await owner.get("/api/v1/captures/inbox")).json()
        assert unarchived["archived_at"] is None and unarchived["id"] == baseline["id"]
        assert await reminder_state(baseline["id"]) == ("scheduled", moved_reminder)
        assert (await owner.put(path, json=request)).json() == receipt
        assert (await owner.get("/api/v1/captures/inbox")).json()[0]["archived_at"] is None

        due = (utc_now() - timedelta(days=1)).isoformat()
        second = await owner.post("/api/v1/captures", json={
            "vault_id": str(vault), "title": "Past observation", "body": "Check the original schedule.", "reminder_at": due,
        })
        assert second.status_code == 201, second.text
        past = second.json()
        second_archive = f"/api/v1/vaults/{vault}/captures/{past['id']}/archive"
        tucked = await owner.put(f"{second_archive}/{uuid4()}", json={"archived": True, "expected_revision": past["hlc_timestamp"]})
        assert tucked.status_code == 200, tucked.text
        reopened = await owner.put(f"{second_archive}/{uuid4()}", json={
            "archived": False, "expected_revision": tucked.json()["revision"],
        })
        assert reopened.status_code == 200, reopened.text
        assert (await owner.patch(f"/api/v1/captures/{past['id']}", json={"is_pinned": True})).status_code == 200
        assert await reminder_state(past["id"]) == ("cancelled", due)

    async with rls_session(actor) as db:
        stored = await db.get(BrowserOperationReceipt, (actor, f"capture-archive:{operation_id}"))
        assert stored is not None and "Keep these field notes." not in stored.response_json


@pytest.mark.anyio
async def test_archive_keeps_provenance_and_archived_capture_cannot_be_filed_again():
    actor, vault, token = await account()
    root = f"/api/v1/vaults/{vault}"
    async with browser(token) as owner:
        capture = await owner.post("/api/v1/captures", json={"vault_id": str(vault), "title": "Observation", "body": "Synthetic detail."})
        assert capture.status_code == 201
        source = capture.json()
        collection, page = str(uuid4()), str(uuid4())
        collection_path = f"{root}/databank/collections/{collection}"
        assert (await owner.put(collection_path, json=operation(name="Research notes"))).status_code == 200
        filed = await owner.put(f"{collection_path}/records/{page}/from-capture", json=operation(
            capture_id=source["id"], expected_capture_revision=source["hlc_timestamp"], expected_schema_revision=1,
            title="Verified observation", disposition="keep",
        ))
        assert filed.status_code == 200, filed.text
        archive_root = f"{root}/captures/{source['id']}/archive"
        archived = await owner.put(f"{archive_root}/{uuid4()}", json={"archived": True, "expected_revision": source["hlc_timestamp"]})
        assert archived.status_code == 200, archived.text
        context = await owner.get(f"{root}/databank/provenance/pages/{page}")
        assert context.json()["source"]["archived"] is True
        records = await owner.get(f"{root}/databank/provenance/captures/{source['id']}")
        assert [record["page_id"] for record in records.json()["records"]] == [page]
        assert (await owner.get(f"{root}/databank/collections/capture-preview/{source['id']}")).status_code == 409
        assert (await owner.post(f"/api/v1/captures/{source['id']}/triage",
                                 json={"target_type": "quest", "vault_id": str(vault)})).status_code == 409
        assert (await owner.delete(f"/api/v1/captures/{source['id']}")).status_code == 204
        assert (await owner.put(f"{archive_root}/{uuid4()}", json={
            "archived": False, "expected_revision": archived.json()["revision"],
        })).status_code == 404
        assert (await owner.get(f"{root}/databank/provenance/pages/{page}")).json()["source"] is None
    async with rls_session(actor) as db:
        row = await db.get(CaptureItem, UUID(source["id"]))
        assert row.is_deleted and row.archived_at is not None


@pytest.mark.anyio
async def test_archive_serializes_with_a_legacy_reminder_edit(monkeypatch):
    actor, vault, token = await account()
    held, release = asyncio.Event(), asyncio.Event()
    original = capture_archive.sync_capture_archive_reminder

    async def suspend_archive(db, capture, now):
        held.set()
        await release.wait()
        await original(db, capture, now)

    monkeypatch.setattr(capture_archive, "sync_capture_archive_reminder", suspend_archive)
    async with browser(token) as owner:
        saved = await owner.post("/api/v1/captures", json={"vault_id": str(vault), "title": "Concurrent survey"})
        assert saved.status_code == 201, saved.text
        source = saved.json()
        endpoint = f"/api/v1/vaults/{vault}/captures/{source['id']}/archive/{uuid4()}"
        scheduled = (utc_now() + timedelta(days=1)).isoformat()
        archive_job = asyncio.create_task(owner.put(endpoint, json={"archived": True,
                                                                    "expected_revision": source["hlc_timestamp"]}))
        await asyncio.wait_for(held.wait(), timeout=5)
        edit_job = asyncio.create_task(owner.patch(f"/api/v1/captures/{source['id']}", json={"reminder_at": scheduled}))
        waiting = False
        try:
            async with rls_session(actor) as observer:
                for _ in range(120):
                    await observer.execute(text("SELECT pg_stat_clear_snapshot()"))
                    waiting = await observer.scalar(text("""SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                        WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'
                        AND query LIKE '%FROM capture_item%' AND query LIKE '%FOR UPDATE%')"""))
                    if waiting:
                        break
                    await asyncio.sleep(.02)
        finally:
            release.set()
            archive_result, edit_result = await asyncio.gather(archive_job, edit_job)
        assert waiting, "The legacy edit must wait for the current Capture row."
        assert archive_result.status_code == edit_result.status_code == 200
        assert edit_result.json()["archived_at"] is not None
        assert hlc_compare(edit_result.json()["hlc_timestamp"], archive_result.json()["revision"]) > 0
    async with rls_session(actor) as db:
        event = (await db.execute(select(NotificationEvent).where(NotificationEvent.source_entity_id == UUID(source["id"])))).scalar_one()
        assert event.status == "cancelled" and event.fire_at.isoformat() == scheduled


@pytest.mark.anyio
@pytest.mark.parametrize("phase", ["claimed", "in_flight", "uncertain", "prior_uncertain",
                                  "reclaimed_uncertain", "expired_lease"])
async def test_archive_fences_capture_delivery_and_retains_inflight_outcomes(phase):
    actor, vault, token = await account()
    now = utc_now()
    async with browser(token) as owner:
        saved = await owner.post("/api/v1/captures", json={
            "vault_id": str(vault), "title": "Detector deadline", "reminder_at": (now - timedelta(minutes=1)).isoformat(),
        })
        assert saved.status_code == 201, saved.text
        source = saved.json()
        async with rls_session(actor) as db:
            db.add(PushToken(user_id=actor, token=f"ExponentPushToken[{uuid4().hex}]"))
            await db.commit()
            assert await _transition_due_notification_events(db, now, actor) == 1
        claim, = await claim_deliveries(actor, now)
        started, released = asyncio.Event(), asyncio.Event()
        requests = []

        async def provider(request):
            requests.append(request.url.path)
            if request.url.path.endswith("/getReceipts"):
                return httpx.Response(200, json={"data": {"synthetic-ticket": {"status": "ok"}}})
            started.set()
            await released.wait()
            if phase in {"uncertain", "prior_uncertain", "reclaimed_uncertain"}:
                raise httpx.ReadTimeout("Synthetic interrupted response")
            return httpx.Response(200, json={"data": [{"status": "ok", "id": "synthetic-ticket"}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
            dispatched = None if phase in {"claimed", "expired_lease"} else asyncio.create_task(_send_claim(client, claim, now))
            if dispatched:
                await asyncio.wait_for(started.wait(), timeout=5)
            retry_at = None
            if phase in {"prior_uncertain", "reclaimed_uncertain"}:
                released.set()
                assert await dispatched
                async with rls_session(actor) as db:
                    queued = await db.get(PushDelivery, claim.id)
                    assert queued.state == "queued" and queued.last_error_code == "TransportError"
                    retry_at = queued.next_attempt_at
            if phase in {"reclaimed_uncertain", "expired_lease"}:
                retry_at = retry_at or now + timedelta(minutes=3)
                claim, = await claim_deliveries(actor, retry_at)
            try:
                archived = await owner.put(f"/api/v1/vaults/{vault}/captures/{source['id']}/archive/{uuid4()}", json={
                    "archived": True, "expected_revision": source["hlc_timestamp"],
                })
                assert archived.status_code == 200, archived.text
            finally:
                released.set()
                if dispatched:
                    assert await dispatched
            if phase == "claimed":
                assert not await _send_claim(client, claim, now)
                assert requests == []
            elif phase in {"reclaimed_uncertain", "expired_lease"}:
                assert not await _send_claim(client, claim, retry_at)
                assert len(requests) == (1 if phase == "reclaimed_uncertain" else 0)
            elif phase == "in_flight":
                async with rls_session(actor) as db:
                    sending = await db.get(PushDelivery, claim.id)
                    assert sending.state == "accepted" and sending.ticket_id == "synthetic-ticket"
                await deliver_pending_pushes(actor, now + timedelta(minutes=16), client=client)
                assert sum(path.endswith("/getReceipts") for path in requests) == 1
            else:
                assert await claim_deliveries(actor, now + timedelta(minutes=16)) == []
    async with rls_session(actor) as db:
        delivery = await db.get(PushDelivery, claim.id)
        expected = {"claimed": "cancelled", "in_flight": "provider_received"}
        assert delivery.state == expected.get(phase, "unknown")
        if phase in {"uncertain", "prior_uncertain", "reclaimed_uncertain"}:
            assert delivery.last_error_code == "TransportError"
        if phase == "expired_lease":
            assert delivery.last_error_code == "PreviousSendUnconfirmed"
