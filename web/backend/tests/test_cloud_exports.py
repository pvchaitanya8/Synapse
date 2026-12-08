"""Exercise the export routes and parse the actual downloadable artifact."""
from datetime import timedelta
import hashlib
import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import update

from backend.config import settings
from backend.db.databank import DatabankCaptureSource, DatabankView
from backend.db.models import Block, Canvas, CanvasEdge, CanvasNode, CaptureItem, Page, UserSession, utc_now
from backend.security.auth import create_access_token, create_refresh_token, decode_token
from backend.sync_utils import generate_server_hlc
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser, collection_path, operation  # noqa: F401
from backend.tests.test_web_vault_roles import grant


def endpoint(vault):
    return f"/api/v1/vaults/{vault}/exports"


def item(kind, identity):
    return {"kind": kind, "id": str(identity)}


async def review_and_get(client, vault, selection):
    stem = endpoint(vault)
    review = await client.post(stem + "/preview", json=selection)
    assert review.status_code == 200, review.text
    assert review.headers["cache-control"] == "private, no-store"
    preview = review.json()
    assert "content" not in preview
    downloaded = await client.post(stem + "/download", json={**selection, "snapshot_digest": preview["snapshot_digest"]})
    assert downloaded.status_code == 200, downloaded.text
    assert downloaded.headers["cache-control"] == "private, no-store"
    assert downloaded.headers["x-content-type-options"] == "nosniff"
    assert downloaded.headers["content-disposition"] == f'attachment; filename="{preview["filename"]}"'
    assert len(downloaded.content) == preview["size_bytes"]
    assert hashlib.sha256(downloaded.content).hexdigest() == preview["content_sha256"]
    return preview, downloaded


@pytest.mark.anyio
async def test_owner_export_bytes_keep_canonical_records_and_omit_private_sources():
    actor, vault, token = await account()
    other, other_vault, _ = await account()
    collection, record, foreign, capture, quest, overlay = (uuid4() for _ in range(6))
    active_link, archived_link = uuid4(), uuid4()
    path = collection_path(vault, collection)
    async with rls_session(other) as db:
        db.add(Page(id=foreign, vault_id=other_vault, title="Foreign secret", hlc_timestamp=generate_server_hlc()))
        await db.commit()
    async with rls_session(actor) as db:
        db.add(Page(id=active_link, vault_id=vault, title="Included reference", hlc_timestamp=generate_server_hlc()))
        db.add(Page(id=archived_link, vault_id=vault, title="Retired secret", is_deleted=True, hlc_timestamp=generate_server_hlc()))
        await db.commit()
    prop = str(uuid4())
    async with browser(token) as client:
        assert (await client.put(path, json=operation(name="Lab notes", properties=[
            {"id": prop, "name": "References", "kind": "relation", "target_kind": "page", "multiple": True},
        ]))).status_code == 200
        record_path = f"{path}/records/{record}"
        made = await client.put(record_path, json=operation(title="Canonical specimen", expected_schema_revision=1,
                                                            values={prop: [str(active_link)]}))
        assert made.status_code == 200, made.text
        source_url = f"/api/v1/vaults/{vault}/page-quests/sources/{record}"
        source = await client.get(source_url)
        assert source.status_code == 200, source.text
        contextual = await client.put(f"/api/v1/vaults/{vault}/page-quests/{quest}", json=operation(
            source_page_id=str(record), expected_source_revision=source.json()["revision"],
            link_id=str(overlay), title="Private Quest text",
        ))
        assert contextual.status_code == 200, contextual.text
        async with rls_session(actor) as db:
            db.add(CaptureItem(id=capture, user_id=actor, vault_id=vault, title="Private Capture text",
                               hlc_timestamp=generate_server_hlc()))
            await db.flush()
            db.add(DatabankCaptureSource(record_id=record, capture_id=capture,
                                        capture_revision=generate_server_hlc(), disposition="keep"))
            doc = {"type": "doc", "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "Visible rich content"}]},
                {"type": "image", "attrs": {"src": "data:image/png;base64,UEFHRV9NRURJQQ==", "alt": "Synthetic image"}},
            ]}
            db.add(Block(page_id=record, block_type="text", content=json.dumps(doc),
                         content_hash="fixture", ordering_index="a1", hlc_timestamp=generate_server_hlc()))
            await db.commit()
        preview, downloaded = await review_and_get(client, vault, {"scope": "vault"})
        payload = downloaded.json()
        content = payload["content"]
        assert payload["format"] == "synapse.cloud-selection.v1"
        assert "unencrypted" in preview["notice"]
        assert {row["id"] for row in content["pages"]} == {str(record), str(active_link)}
        assert [row for row in content["records"] if row["page_id"] == str(record)][0]["values"] == {prop: [str(active_link)]}
        assert any("Visible rich content" in row["content"] for row in content["blocks"])
        assert content["omitted_media"] == 1
        for secret in [str(foreign), str(archived_link), str(quest), str(overlay), str(capture),
                       "Private Quest text", "Private Capture text", "Foreign secret", "Retired secret",
                       str(actor), decode_token(token)["sid"], "membership_revision", "has_capture_source",
                       "UEFHRV9NRURJQQ==", "data:image/png;base64"]:
            assert secret not in downloaded.text
        _, selection = await review_and_get(client, vault, {"scope": "items", "items": [item("collection", collection)]})
        assert {row["id"] for row in selection.json()["content"]["pages"]} == {str(record)}
        linked = selection.json()["content"]["records"][0]
        assert linked["values"] == {prop: []}
        assert linked["redacted_relation_properties"] == [prop]
        assert str(active_link) not in selection.text


@pytest.mark.anyio
async def test_review_rejects_changed_content_and_cross_session_reuse():
    actor, vault, token = await account()
    collection, record = uuid4(), uuid4()
    path = collection_path(vault, collection)
    selection = {"scope": "items", "items": [item("collection", collection)]}
    async with browser(token) as client:
        assert (await client.put(path, json=operation(name="Versioned"))).status_code == 200
        assert (await client.put(f"{path}/records/{record}", json=operation(
            title="Before", expected_schema_revision=1,
        ))).status_code == 200
        first = (await client.post(endpoint(vault) + "/preview", json=selection)).json()
        async with rls_session(actor) as db:
            await db.execute(update(Page).where(Page.id == record).values(title="After"))
            await db.commit()
        stale = await client.post(endpoint(vault) + "/download", json={**selection, "snapshot_digest": first["snapshot_digest"]})
        assert stale.status_code == 409 and "Before" not in stale.text and "After" not in stale.text
        preview, download = await review_and_get(client, vault, selection)
        assert "After" in download.text
        assert first["snapshot_digest"] != preview["snapshot_digest"]
        bearer = create_access_token(actor, UUID(decode_token(token)["sid"]))
        denied = await client.post(endpoint(vault) + "/preview", json=selection, headers={"Authorization": f"Bearer {bearer}"})
        assert denied.status_code == 403
        denied = await client.post(endpoint(vault) + "/preview", json=selection, headers={"X-CSRF-Token": "invalid"})
        assert denied.status_code == 403
    session_id = uuid4()
    new_token = create_refresh_token(actor, session_id)
    async with rls_session(actor) as db:
        db.add(UserSession(id=session_id, user_id=actor, device_name="Synapse Web", browser_unlocked=True,
                           refresh_token_hash=hashlib.sha256(new_token.encode()).hexdigest(),
                           expires_at=utc_now() + timedelta(minutes=10)))
        await db.commit()
    async with browser(new_token) as new_session:
        denied = await new_session.post(endpoint(vault) + "/download", json={**selection, "snapshot_digest": preview["snapshot_digest"]})
        assert denied.status_code == 409 and "After" not in denied.text
        await review_and_get(new_session, vault, selection)
    _, _, outsider_token = await account()
    async with browser(outsider_token) as client:
        assert (await client.post(endpoint(vault) + "/preview", json=selection)).status_code == 404


@pytest.mark.parametrize("role", ["editor", "viewer"])
@pytest.mark.anyio
async def test_member_collection_selection_never_implicitly_exports_pages_or_private_views(monkeypatch, role):
    owner, vault, owner_token = await account()
    member, _, member_token = await account()
    collection, record, view = uuid4(), uuid4(), uuid4()
    path = collection_path(vault, collection)
    scope = {"scope": "items", "items": [item("collection", collection)]}
    await grant(owner, vault, member, role)
    monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
    async with browser(owner_token) as own, browser(member_token) as reader:
        assert (await own.put(path, json=operation(name="Shared metadata"))).status_code == 200
        assert (await own.put(f"{path}/records/{record}", json=operation(
            title="Separately selected record", expected_schema_revision=1,
        ))).status_code == 200
        async with rls_session(owner) as db:
            db.add(DatabankView(id=view, vault_id=vault, collection_id=collection, creator_id=owner,
                               name="Owner private filter", config={"layout": "table"}, schema_revision=1))
            await db.commit()
        assert (await reader.get(path)).status_code == 200
        assert (await reader.post(endpoint(vault) + "/preview", json=scope)).status_code == 403
        policy = operation(user_id=str(member), item=item("collection", collection), membership_revision=1)
        assert (await reader.post(endpoint(vault) + "/policy", json=policy)).status_code == 403
        created = await own.post(endpoint(vault) + "/policy", json=policy)
        assert created.status_code == 200, created.text
        assert (await own.post(endpoint(vault) + "/policy", json=policy)).json() == created.json()
        changed = await own.post(endpoint(vault) + "/policy", json={**policy, "revoked": True})
        assert changed.status_code == 409
        preview, download = await review_and_get(reader, vault, scope)
        assert preview["counts"]["collections"] == 1 and preview["counts"]["pages"] == 0
        assert str(record) not in download.text and str(view) not in download.text
        assert "Owner private filter" not in download.text
        assert (await reader.post(endpoint(vault) + "/preview", json={"scope": "vault"})).status_code == 403
        assert (await own.post(endpoint(vault) + "/policy", json=operation(
            user_id=str(member), item=item("page", record), membership_revision=1,
        ))).status_code == 200
        _, combined = await review_and_get(reader, vault, {"scope": "items", "items": [
            item("collection", collection), item("page", record),
        ]})
        assert combined.json()["content"]["records"][0]["page_id"] == str(record)
        revoked = await own.post(endpoint(vault) + "/policy", json=operation(
            user_id=str(member), item=item("collection", collection), membership_revision=1, expected_revision=1, revoked=True,
        ))
        assert revoked.status_code == 200, revoked.text
        denied = await reader.post(endpoint(vault) + "/download", json={**scope, "snapshot_digest": preview["snapshot_digest"]})
        assert denied.status_code == 403 and "Shared metadata" not in denied.text


@pytest.mark.anyio
async def test_export_rejects_oversized_content_before_publication():
    actor, vault, token = await account()
    identity = uuid4()
    async with rls_session(actor) as db:
        db.add(Page(id=identity, vault_id=vault, title="x" * (5 * 1024 * 1024 + 1), hlc_timestamp=generate_server_hlc()))
        await db.commit()
    async with browser(token) as client:
        denied = await client.post(endpoint(vault) + "/preview", json={"scope": "items", "items": [item("page", identity)]})
        assert denied.status_code == 413
        assert len(denied.content) < 200 and "xxx" not in denied.text


@pytest.mark.anyio
async def test_canvas_reference_and_incident_edges_omitted_when_target_not_in_export():
    actor, vault, token = await account()
    canvas, page, reference, node, edge, media, media_edge = (uuid4() for _ in range(7))
    async with rls_session(actor) as db:
        db.add(Page(id=page, vault_id=vault, title="Linked Page", hlc_timestamp=generate_server_hlc()))
        db.add(Canvas(id=canvas, vault_id=vault, title="Map", hlc_timestamp=generate_server_hlc()))
        await db.flush()
        def create_node(identity, kind, content, properties=None):
            return CanvasNode(id=identity, canvas_id=canvas, node_type=kind, content=content, content_hash="fixture",
                              position_x=0, position_y=0, width=100, height=100, properties=properties,
                              hlc_timestamp=generate_server_hlc())
        db.add(create_node(node, "text", "Observation"))
        db.add(create_node(reference, "page_reference", "Forbidden cached label", json.dumps({"pageId": str(page)})))
        db.add(create_node(media, "image", "Synthetic image", json.dumps({
            "src": "data:image/png;base64,Q0FOVkFTX01FRElB", "fileName": "Synthetic image", "alt": "Fixture",
        })))
        db.add(CanvasEdge(id=edge, canvas_id=canvas, source_node_id=node, target_node_id=reference,
                          edge_style="default", hlc_timestamp=generate_server_hlc()))
        db.add(CanvasEdge(id=media_edge, canvas_id=canvas, source_node_id=node, target_node_id=media,
                          edge_style="default", hlc_timestamp=generate_server_hlc()))
        await db.commit()
    async with browser(token) as client:
        _, scoped = await review_and_get(client, vault, {"scope": "items", "items": [item("canvas", canvas)]})
        assert str(page) not in scoped.text and str(reference) not in scoped.text and str(edge) not in scoped.text
        assert scoped.json()["content"]["omitted_reference_nodes"] == 1
        _, whole = await review_and_get(client, vault, {"scope": "vault"})
        assert str(page) in whole.text and str(reference) in whole.text and str(edge) in whole.text
        assert "Forbidden cached label" not in whole.text
        nodes = {row["id"]: row for row in whole.json()["content"]["nodes"]}
        assert nodes[str(reference)]["content"] == "Linked Page"
        assert json.loads(nodes[str(reference)]["properties"]) == {"pageId": str(page)}
        assert "Q0FOVkFTX01FRElB" not in whole.text and str(media) not in whole.text and str(media_edge) not in whole.text
        assert whole.json()["content"]["omitted_media"] == 1
