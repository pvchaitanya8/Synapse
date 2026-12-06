"""Owner-only Vault tag lifecycle and canonical associations on restricted PostgreSQL."""
import asyncio
from uuid import UUID, uuid4

import pytest
from sqlmodel import select

from backend.config import settings
from backend.db.models import BrowserOperationReceipt, CaptureItem, EntityTag, Tag, Vault
from backend.sync_utils import generate_server_hlc, hlc_compare
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401
from backend.tests.test_web_vault_roles import grant


@pytest.mark.anyio
async def test_vault_tag_rename_and_delete_keep_source_identity_and_authorized_receipts(monkeypatch):
    actor, vault_id, owner_token = await account()
    member, _, member_token = await account()
    _, foreign_vault, foreign_token = await account()
    _, _, locked_token = await account(unlocked=False)
    await grant(actor, vault_id, member, "editor")
    monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
    separate = uuid4()
    async with rls_session(actor) as db:
        db.add(Vault(id=separate, user_id=actor, name="Separate Vault", vault_type="cloud",
                     hlc_timestamp=generate_server_hlc()))
        await db.commit()
    op = uuid4()
    labels = f"/api/v1/vaults/{vault_id}/tags"
    path = f"{labels}/operations"
    create = {"action": "create", "name": "  Spectral   readings ", "expected_revision": None}

    async with browser(owner_token) as owner, browser(member_token) as collaborator, browser(foreign_token) as foreign, browser(locked_token) as locked:
        assert (await owner.get(f"{path}/{op}")).json()["detail"] == "No receipt exists for this Vault tag change."
        assert (await locked.put(f"{path}/{op}", json=create)).status_code == 423
        assert (await collaborator.put(f"{path}/{op}", json=create)).status_code in (403, 404)
        assert (await foreign.put(f"{path}/{op}", json=create)).status_code == 404
        invalid = await owner.put(f"{path}/{op}", json={**create, "name": "private\nname"})
        assert invalid.status_code == 422 and "private" not in invalid.text
        saved, replay = await asyncio.gather(*(owner.put(f"{path}/{op}", json=create) for _ in range(2)))
        assert saved.status_code == replay.status_code == 200 and saved.json() == replay.json()
        receipt = saved.json()
        tag_id = UUID(receipt["tag_id"])
        assert receipt["action"] == "create"
        assert (await owner.post(labels, json={"name": "Legacy browser create"})).status_code == 422
        assert (await owner.patch(f"/api/v1/tags/{tag_id}", json={"name": "Legacy browser edit"})).status_code == 422
        assert (await owner.delete(f"/api/v1/tags/{tag_id}")).status_code == 422
        assert saved.headers["cache-control"] == "private, no-store" and "Spectral" not in saved.text
        assert (await owner.get(f"{path}/{op}")).json() == receipt
        assert (await locked.get(f"{path}/{op}")).status_code == 423
        assert (await collaborator.get(f"{path}/{op}")).status_code == 404
        wrong = await owner.get(f"/api/v1/vaults/{separate}/tags/operations/{op}")
        assert wrong.status_code == 404 and "No receipt" not in wrong.text
        other = await foreign.put(f"/api/v1/vaults/{foreign_vault}/tags/operations/{uuid4()}",
                                  json={"action": "delete", "tag_id": str(tag_id), "expected_revision": receipt["revision"]})
        assert other.status_code == 404
        collision = await owner.put(f"{path}/{uuid4()}",
                                    json={**create, "name": "spectral readings"})
        assert collision.status_code == 409

        capture = await owner.post("/api/v1/captures", json={"vault_id": str(vault_id), "title": "Spectroscope",
                                  "body": "Keep this original note.", "category_id": str(tag_id)})
        assert capture.status_code == 201, capture.text
        capture_id = capture.json()["id"]
        applied = await owner.put(f"/api/v1/vaults/{vault_id}/captures/{capture_id}/tags/{uuid4()}",
                                  json={"action": "assign", "tag_id": str(tag_id)})
        assert applied.status_code == 204, applied.text
        search = f"/api/v1/vaults/{vault_id}/search"
        rename = {"action": "rename", "tag_id": str(tag_id), "name": "Calibration log", "expected_revision": receipt["revision"]}
        renamed = await owner.put(f"{path}/{uuid4()}", json=rename)
        assert renamed.status_code == 200, renamed.text
        new_revision = renamed.json()["revision"]
        assert hlc_compare(new_revision, receipt["revision"]) > 0
        assert (await owner.put(f"{path}/{uuid4()}", json={**rename, "name": "Outdated"})).status_code == 409
        assert (await owner.get(search, params={"query": "Spectral readings", "entity_type": "q_card"})).json()["results"] == []
        active, = (await owner.get(search, params={"tag_id": str(tag_id), "entity_type": "q_card"})).json()["results"]
        assert active["entity_id"] == capture_id and active["metadata"]["tags"] == ["Calibration log"]
        assert (await owner.get(labels)).json()[0]["id"] == str(tag_id)
        delete_path = f"{path}/{uuid4()}"
        deleted = await owner.put(delete_path, json={"action": "delete", "tag_id": str(tag_id), "expected_revision": new_revision})
        assert deleted.status_code == 200, deleted.text
        assert (await owner.get(delete_path)).json() == deleted.json()
        assert (await owner.get(labels)).json() == []
        assert (await owner.get(search, params={"tag_id": str(tag_id), "entity_type": "q_card"})).json()["results"] == []
        assert (await owner.get(search, params={"query": "Calibration log", "entity_type": "q_card"})).json()["results"] == []
        assert (await owner.get("/api/v1/captures")).json()[0]["id"] == capture_id

    async with rls_session(actor) as db:
        link, = (await db.execute(select(EntityTag).where(EntityTag.tag_id == tag_id))).scalars().all()
        assert not link.is_deleted and str(link.entity_id) == capture_id
        assert (await db.get(CaptureItem, UUID(capture_id))).category_id == tag_id
        assert (await db.get(Tag, tag_id)).is_deleted
        stored = await db.get(BrowserOperationReceipt, (actor, f"vault-tag:{op}"))
        assert stored is not None and "Spectral" not in stored.response_json


@pytest.mark.anyio
async def test_competing_renames_serialize_under_the_displayed_revision():
    _, vault_id, token = await account()
    path = f"/api/v1/vaults/{vault_id}/tags/operations"
    async with browser(token) as owner:
        created = await owner.put(f"{path}/{uuid4()}", json={"action": "create", "name": "Initial",
                                  "expected_revision": None})
        assert created.status_code == 200
        expected = created.json()["revision"]
        first, second = await asyncio.gather(*(owner.put(f"{path}/{uuid4()}", json={
            "action": "rename", "tag_id": created.json()["tag_id"], "name": name, "expected_revision": expected,
        }) for name in ("One", "Two")))
        assert sorted([first.status_code, second.status_code]) == [200, 409]
