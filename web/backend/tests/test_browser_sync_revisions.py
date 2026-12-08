"""Accept canonical Web revisions without rewriting saved or retained operations."""
from uuid import UUID, uuid4

import pytest

from backend.db.models import BrowserOperationReceipt, Page
from backend.sync_utils import generate_server_hlc, hlc_compare, parse_hlc
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401


async def page_update(client, vault_id):
    created = await client.post(f"/api/v1/vaults/{vault_id}/pages", json={"title": "Original note"})
    assert created.status_code == 201
    entity_id = created.json()["id"]
    response = await client.get(f"/api/v1/recovery/page/{entity_id}")
    assert response.status_code == 200
    snapshot = response.json()
    millis = parse_hlc(snapshot["revision"]).ms + 1
    revision = f"{millis:013}:000100:web-test"
    return {
        "id": str(uuid4()), "entity_type": "page", "entity_id": entity_id, "operation": "UPSERT",
        "expected_hlc": snapshot["revision"], "hlc_timestamp": revision, "recovery": True,
        "payload": {**snapshot["entity"], "title": "Reviewed note", "hlc_timestamp": revision},
    }


@pytest.mark.anyio
@pytest.mark.parametrize("counter", ["100", "-00001"])
@pytest.mark.parametrize("atomic", [False, True])
async def test_web_invalid_revision_keeps_the_reviewed_page_and_no_receipt(counter, atomic):
    actor, vault, token = await account()
    async with browser(token) as client:
        item = await page_update(client, vault)
        millis = parse_hlc(item["hlc_timestamp"]).ms
        malformed = f"{millis:013}:{counter}:web-test"
        item["hlc_timestamp"] = item["payload"]["hlc_timestamp"] = malformed
        request = {"items": [item]}
        if atomic:
            request.update(atomic=True, operation_id=str(uuid4()))
        response = await client.post("/api/v1/sync/push", json=request)
    assert response.status_code == 200
    receipt = response.json()
    assert receipt["accepted"] == 0
    assert receipt["rejected"][0]["reason"] == "The browser revision format is invalid. Review the retained change."
    async with rls_session(actor) as db:
        original = await db.get(Page, UUID(item["entity_id"]))
        assert original.title == "Original note" and original.hlc_timestamp == item["expected_hlc"]
        assert await db.get(BrowserOperationReceipt, (actor, item["id"])) is None


@pytest.mark.anyio
async def test_web_canonical_revision_persists_exactly_and_acknowledges_the_original_retry():
    actor, vault, token = await account()
    async with browser(token) as client:
        item = await page_update(client, vault)
        later = item["hlc_timestamp"]
        earlier = f"{parse_hlc(later).ms:013}:000005:web-test"
        assert earlier < later and hlc_compare(earlier, later) < 0
        original = {"items": [item]}
        for _ in range(2):
            response = await client.post("/api/v1/sync/push", json=original)
            assert response.status_code == 200 and response.json()["accepted"] == 1
        drifted = {
            **item, "id": str(uuid4()), "expected_hlc": later,
            "hlc_timestamp": f"{parse_hlc(generate_server_hlc()).ms + 600_000:013}:000000:web-test",
        }
        response = await client.post("/api/v1/sync/push", json={"items": [drifted]})
        assert response.status_code == 200 and response.json()["accepted"] == 0
        assert "CLOCK_DRIFT" in response.json()["rejected"][0]["reason"]
    async with rls_session(actor) as db:
        saved = await db.get(Page, UUID(item["entity_id"]))
        assert saved.title == "Reviewed note" and saved.hlc_timestamp == later
        assert await db.get(BrowserOperationReceipt, (actor, item["id"])) is not None
        assert await db.get(BrowserOperationReceipt, (actor, drifted["id"])) is None
