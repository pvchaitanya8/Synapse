"""Capture categories and canonical tag relationships with restricted PostgreSQL roles."""
import asyncio
from uuid import uuid4

import httpx

import pytest

from backend.config import settings
from backend.db.models import BrowserOperationReceipt, Tag, Vault
from backend.main import app
from backend.security.auth import get_current_user_id
from backend.sync_utils import generate_server_hlc
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401
from backend.tests.test_web_vault_roles import grant


@pytest.mark.anyio
async def test_capture_metadata_scope_search_archive_and_replay(monkeypatch):
    actor, vault, token = await account()
    member, _, member_token = await account()
    _, _, locked_token = await account(unlocked=False)
    _, _, stranger_token = await account()
    await grant(actor, vault, member, "editor")
    monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
    outside_vault = uuid4()
    async with rls_session(actor) as db:
        db.add(Vault(id=outside_vault, user_id=actor, name="Separate research",
                     vault_type="cloud", hlc_timestamp=generate_server_hlc()))
        await db.commit()
        foreign_tag = Tag(vault_id=outside_vault, name="Other Vault tag", hlc_timestamp=generate_server_hlc())
        db.add(foreign_tag)
        await db.commit()
        foreign_tag_id = str(foreign_tag.id)

    async with browser(token) as owner, browser(member_token) as collaborator, browser(locked_token) as locked, browser(stranger_token) as stranger:
        labels = f"/api/v1/vaults/{vault}/tags/operations"
        label = await owner.put(f"{labels}/{uuid4()}",
                                json={"action": "create", "name": "Bench instruments", "expected_revision": None})
        assert label.status_code == 200, label.text
        category_id = label.json()["tag_id"]
        base_capture = {"title": "Meter", "body": "Calibrated", "vault_id": str(vault)}
        assert (await owner.post("/api/v1/captures", json={**base_capture, "category_id": foreign_tag_id})).status_code == 404
        created = await owner.post("/api/v1/captures", json={**base_capture, "category_id": category_id})
        assert created.status_code == 201, created.text
        capture = created.json()
        assert capture["category_id"] == category_id
        capture_id = capture["id"]
        base = f"/api/v1/vaults/{vault}/captures/{capture_id}"
        tag_op = uuid4()
        create_path = f"{base}/tags/{tag_op}"
        create = {"action": "create", "name": "Oscilloscopes", "color": "#3355bb"}
        absent = await owner.get(create_path)
        assert absent.status_code == 404 and absent.json()["detail"] == "No receipt exists for this Capture tag change."
        assert (await stranger.put(create_path, json=create)).status_code == 404
        assert (await stranger.get(create_path)).status_code == 404
        assert (await locked.get(create_path)).status_code == 423
        assert (await collaborator.put(create_path, json=create)).status_code in (403, 404)
        assert (await locked.put(create_path, json=create)).status_code == 423
        assert (await owner.put(create_path, json={**create, "body": "invalid"})).status_code == 422
        assert (await owner.put(f"{base}/tags/{uuid4()}",
                                json={"action": "assign", "tag_id": foreign_tag_id})).status_code == 404
        first, repeated = await asyncio.gather(*(owner.put(create_path, json=create) for _ in range(2)))
        assert first.status_code == repeated.status_code == 204, (first.text, repeated.text)
        assert first.headers["cache-control"] == "private, no-store"
        checked = await owner.get(create_path)
        assert checked.status_code == 200 and checked.json() == {
            "operation_id": str(tag_op), "vault_id": str(vault), "capture_id": capture_id, "action": "create",
        }
        assert checked.headers["cache-control"] == "private, no-store"
        wrong_target = await owner.get(f"/api/v1/vaults/{vault}/captures/{uuid4()}/tags/{tag_op}")
        assert wrong_target.status_code == 404 and wrong_target.json()["detail"] == "Capture tags are unavailable."
        assert (await owner.put(create_path, json={**create, "name": "Changed"})).status_code == 409
        data = (await owner.get("/api/v1/sync/pull")).json()
        tag, = [row for row in data["tags"] if row["name"] == "Oscilloscopes"]
        link, = data["entity_tags"]
        assert link["entity_type"] == "q_card" and link["entity_id"] == capture_id and link["tag_id"] == tag["id"]
        assert data["capture_items"][0]["category_id"] == category_id
        assert (await owner.put(f"{base}/tags/{uuid4()}",
                                json={"action": "assign", "tag_id": tag["id"]})).status_code == 204
        assert (await owner.delete(f"/api/v1/entity-tags/{link['id']}")).status_code == 422
        refused_move = await owner.patch(f"/api/v1/captures/{capture_id}", json={"vault_id": str(outside_vault)})
        assert refused_move.status_code == 409 and "Remove applied tags" in refused_move.json()["detail"]
        search = f"/api/v1/vaults/{vault}/search"
        for query, match_field in [("Bench instruments", "category"), ("Oscilloscopes", "tag")]:
            result = await owner.get(search, params={"query": query, "entity_type": "q_card"})
            hit, = result.json()["results"]
            assert hit["entity_id"] == capture_id and match_field in hit["match_fields"], result.text
        renamed = await owner.put(f"{labels}/{uuid4()}", json={"action": "rename", "tag_id": category_id,
                                  "name": "Laboratory instruments", "expected_revision": label.json()["revision"]})
        assert renamed.status_code == 200, renamed.text
        assert (await owner.get(search, params={"query": "Bench instruments", "entity_type": "q_card"})).json()["results"] == []
        renamed_hit, = (await owner.get(search, params={"query": "Laboratory instruments",
                                                       "entity_type": "q_card"})).json()["results"]
        assert renamed_hit["entity_id"] == capture_id
        by_tag = await owner.get(search, params={"tag_id": tag["id"], "entity_type": "q_card"})
        assert [hit["entity_id"] for hit in by_tag.json()["results"]] == [capture_id]
        shared = await collaborator.get(search, params={"tag_id": tag["id"], "entity_type": "q_card"})
        assert shared.status_code == 200 and shared.json()["results"] == [], shared.text

        archived = await owner.put(f"{base}/archive/{uuid4()}",
                                   json={"archived": True, "expected_revision": capture["hlc_timestamp"]})
        assert archived.status_code == 200, archived.text
        remove = {"action": "remove", "link_id": link["id"]}
        assert (await owner.put(f"{base}/tags/{uuid4()}", json=remove)).status_code == 409
        item_path = f"/api/v1/captures/{capture_id}"
        assert (await owner.patch(item_path, json={"category_id": None})).status_code == 409
        restored = await owner.put(f"{base}/archive/{uuid4()}",
                                   json={"archived": False, "expected_revision": archived.json()["revision"]})
        assert restored.status_code == 200, restored.text
        assert (await owner.put(f"{base}/tags/{uuid4()}", json=remove)).status_code == 204
        assert (await owner.put(create_path, json=create)).status_code == 204
        assert (await owner.get(search, params={"tag_id": tag["id"], "entity_type": "q_card"})).json()["results"] == []
        unchanged = await owner.patch(item_path, json={"is_pinned": True})
        assert unchanged.json()["category_id"] == category_id
        assert (await owner.patch(item_path, json={"category_id": "invalid"})).status_code == 422
        assert (await owner.put(f"{labels}/{uuid4()}", json={"action": "delete", "tag_id": category_id,
                                "expected_revision": renamed.json()["revision"]})).status_code == 200
        assert (await owner.get(search, params={"query": "Laboratory instruments",
                                               "entity_type": "q_card"})).json()["results"] == []
        assert (await owner.patch(item_path, json={"is_pinned": False})).json()["category_id"] == category_id
        cleared = await owner.patch(item_path, json={"category_id": None})
        assert cleared.status_code == 200 and cleared.json()["category_id"] is None
        assert (await owner.get("/api/v1/sync/pull")).json()["capture_items"][0]["id"] == capture_id
        moved = await owner.patch(item_path, json={"vault_id": str(outside_vault)})
        assert moved.status_code == 200 and moved.json()["vault_id"] == str(outside_vault), moved.text

    async with rls_session(actor) as db:
        receipt = await db.get(BrowserOperationReceipt, (actor, f"capture-tag:{tag_op}"))
        assert receipt is not None and "Oscilloscopes" not in receipt.response_json and "#3355bb" not in receipt.response_json


@pytest.mark.anyio
async def test_archived_capture_tag_conflict_does_not_abort_legacy_sync(monkeypatch):
    actor, vault_id, token = await account()
    async with browser(token) as owner:
        saved = await owner.post("/api/v1/captures", json={"vault_id": str(vault_id), "title": "Archived meter"})
        active = await owner.post("/api/v1/captures", json={"vault_id": str(vault_id), "title": "Pending notes"})
        assert saved.status_code == active.status_code == 201
        capture = saved.json()
        editable = active.json()
        label = await owner.put(f"/api/v1/vaults/{vault_id}/tags/operations/{uuid4()}",
                                json={"action": "create", "name": "Instrument", "expected_revision": None})
        assert label.status_code == 200, label.text
        linked = await owner.put(f"/api/v1/vaults/{vault_id}/captures/{editable['id']}/tags/{uuid4()}",
                                 json={"action": "assign", "tag_id": label.json()["tag_id"]})
        assert linked.status_code == 204, linked.text
        path = f"/api/v1/vaults/{vault_id}/captures/{capture['id']}/archive/{uuid4()}"
        archived = await owner.put(path, json={"archived": True, "expected_revision": capture["hlc_timestamp"]})
        assert archived.status_code == 200, archived.text
    other_vault = uuid4()
    async with rls_session(actor) as db:
        db.add(Vault(id=other_vault, user_id=actor, name="Another research Vault",
                     vault_type="cloud", hlc_timestamp=generate_server_hlc()))
        await db.commit()
    monkeypatch.setitem(app.dependency_overrides, get_current_user_id, lambda: actor)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as native:
        link = str(uuid4())
        hlc = editable["hlc_timestamp"].split(":")
        later = f"{hlc[0]}:{int(hlc[1]) + 1:06d}:qualification"
        tag = label.json()
        tag_hlc = tag["revision"].split(":")
        tag_later = f"{tag_hlc[0]}:{int(tag_hlc[1]) + 1:06d}:qualification"
        change = await native.post("/api/v1/sync/push", json={"items": [
            {"id": str(uuid4()), "entity_id": tag["tag_id"], "entity_type": "tag", "operation": "UPSERT",
             "hlc_timestamp": tag_later, "payload": {"vault_id": str(other_vault)}},
            {"id": str(uuid4()), "entity_id": link, "entity_type": "entity_tag", "operation": "UPSERT",
             "hlc_timestamp": later, "payload": {"tag_id": label.json()["tag_id"], "entity_type": "q_card",
                                                "entity_id": capture["id"]}},
            {"id": str(uuid4()), "entity_id": editable["id"], "entity_type": "capture_item", "operation": "UPSERT",
             "hlc_timestamp": later, "payload": {"vault_id": str(other_vault)}},
            {"id": str(uuid4()), "entity_id": editable["id"], "entity_type": "capture_item", "operation": "UPSERT",
             "hlc_timestamp": later, "payload": {"title": "Pending notes saved"}},
        ]})
        assert change.status_code == 200, change.text
        outcome = change.json()
        assert outcome["accepted"] == 1 and len(outcome["rejected"]) == 3, outcome
        assert "original Vault" in outcome["rejected"][0]["reason"]
        assert "Restore the archived Capture" in outcome["rejected"][1]["reason"]
        assert "Remove applied tags" in outcome["rejected"][2]["reason"]
        labels = await native.get(f"/api/v1/vaults/{vault_id}/tags")
        assert [row["id"] for row in labels.json()] == [tag["tag_id"]]
        visible = (await native.get("/api/v1/captures")).json()
        assert next(item for item in visible if item["id"] == editable["id"])["title"] == "Pending notes saved"
