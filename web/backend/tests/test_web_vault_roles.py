"""Check scoped Web grants on PostgreSQL using the restricted API role."""

import asyncio
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from backend.config import settings
from backend.db.models import Vault, VaultMembership
from backend.security.auth import create_access_token, decode_token
from backend.security import web_vault_authority
from backend.security.web_vault_authority import GRANT_REVISION_HEADER
from backend.sync_utils import generate_server_hlc
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser, collection_path, operation


async def grant(owner, vault, member, role):
    async with rls_session(owner) as db:
        db.add(VaultMembership(vault_id=vault, owner_id=owner, user_id=member, role=role))
        await db.commit()


async def change_grant(owner, vault, member, *, role="editor", revoked=False):
    async with rls_session(owner) as db:
        membership = await db.get(VaultMembership, (vault, member))
        membership.role = role
        membership.revoked = revoked
        membership.revision += 1
        await db.commit()


@pytest.mark.anyio
async def test_shared_collections_scope_and_record_permissions(monkeypatch):
    owner, vault, owner_token = await account()
    editor, editor_vault, editor_token = await account()
    viewer, _, viewer_token = await account()
    path = collection_path(vault, uuid4())
    target_collection = uuid4()
    relation, related, foreign, page = [str(uuid4()) for _ in range(4)]
    record = f"{path}/records/{page}"
    target_path = collection_path(vault, target_collection)
    foreign_path = collection_path(editor_vault, uuid4())
    await grant(owner, vault, editor, "editor")
    await grant(owner, vault, viewer, "viewer")

    async with browser(owner_token) as own, browser(editor_token) as edit, browser(viewer_token) as view:
        assert (await own.put(target_path, json=operation(name="Samples"))).status_code == 200
        assert (await own.put(f"{target_path}/records/{related}", json=operation(
            title="Eligible specimen", expected_schema_revision=1,
        ))).status_code == 200
        assert (await own.put(path, json=operation(name="Shared observations", properties=[
            {"id": relation, "name": "Sample", "kind": "relation", "target_collection_id": str(target_collection)},
        ]))).status_code == 200
        assert (await edit.put(foreign_path, json=operation(name="Other Vault"))).status_code == 200
        assert (await edit.put(f"{foreign_path}/records/{foreign}", json=operation(
            title="Other specimen", expected_schema_revision=1,
        ))).status_code == 200

        assert (await edit.get(path)).status_code == 404
        monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
        authorized = await edit.get(path)
        assert authorized.status_code == 200 and authorized.headers[GRANT_REVISION_HEADER] == "1"
        missing = await edit.put(record, json=operation(title="Missing grant revision", expected_schema_revision=1))
        assert missing.status_code == 428
        edit.headers[GRANT_REVISION_HEADER] = authorized.headers[GRANT_REVISION_HEADER]
        denied = await view.put(record, json=operation(title="Viewer attempt", expected_schema_revision=1))
        assert denied.status_code == 403, denied.text
        assert (await edit.patch(path, json=operation(name="Protected", expected_revision=1))).status_code == 403
        assert (await edit.post(f"{path}/lifecycle", json=operation(expected_revision=1, is_deleted=True))).status_code == 403
        assert (await edit.post(f"{path}/schema/preview", json={"expected_revision": 1, "properties": []})).status_code == 403

        wrong_scope = await edit.put(record, json=operation(
            title="Foreign link", expected_schema_revision=1, values={relation: foreign},
        ))
        assert wrong_scope.status_code == 422, wrong_scope.text
        intent = operation(title="Coauthored observation", expected_schema_revision=1, values={relation: related})
        created = await edit.put(record, json=intent)
        assert created.status_code == 200, created.text
        records = await view.get(f"{path}/records")
        assert records.status_code == 200, records.text
        assert records.headers["cache-control"] == "private, no-store"
        assert records.json()["records"][0]["values"] == {relation: related}
        assert (await view.get(f"{record}/history")).status_code == 200
        assert (await view.get(f"{target_path}/record-options", params={"current": foreign})).json() == []
        changes = operation(expected_revision=1, expected_schema_revision=1, values={relation: foreign})
        assert (await edit.patch(record, json=changes)).status_code == 422
        cleared = await edit.patch(record, json={**changes, "values": {relation: None}})
        assert cleared.json() == {"id": page, "revision": 2}
        assert (await view.get(f"{path}/records")).json()["records"][0]["values"] == {relation: None}

        view_path = f"{path}/views/{uuid4()}"
        saved_view = operation(name="Personal Table", expected_schema_revision=1, config={"layout": "table"})
        assert (await edit.put(view_path, json=saved_view)).status_code == 200
        assert (await own.get(view_path)).status_code == 404
        assert (await view.put(view_path, json=saved_view)).status_code == 403
        assert (await view.get(view_path)).status_code == 404

        async with browser() as native:
            token = create_access_token(editor, UUID(decode_token(editor_token)["sid"]))
            native.headers["Authorization"] = f"Bearer {token}"
            assert (await native.get(foreign_path)).status_code == 200
            assert (await native.get(path)).status_code == 404
        async with rls_session(editor) as db:
            visible = await db.execute(text("SELECT id FROM page WHERE vault_id = :vault"), {"vault": vault})
            assert visible.scalars().all() == []
            assert not (await db.execute(text("SELECT has_table_privilege('vault_membership', 'DELETE')"))).scalar()

        await change_grant(owner, vault, editor, role="viewer")
        assert (await edit.get(view_path)).status_code == 200
        retry = await edit.put(record, json=intent)
        assert retry.status_code == 403 and page not in retry.text
        await change_grant(owner, vault, editor, revoked=True)
        denied = await edit.get(f"{path}/records")
        assert denied.status_code == 404 and page not in denied.text
        assert denied.headers["cache-control"] == "private, no-store"
        await change_grant(owner, vault, editor)
        replay = await edit.put(record, json=intent)
        assert replay.status_code == 409 and page not in replay.text
        restored = await edit.get(path)
        edit.headers[GRANT_REVISION_HEADER] = restored.headers[GRANT_REVISION_HEADER]
        differently_authorized = await edit.put(record, json=intent)
        assert differently_authorized.status_code == 409 and page not in differently_authorized.text


@pytest.mark.anyio
async def test_pages_search_and_capture_with_live_membership(monkeypatch):
    monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
    owner, vault, own_token = await account()
    editor, _, editor_token = await account()
    viewer, _, viewer_token = await account()
    await grant(owner, vault, editor, "editor")
    await grant(owner, vault, viewer, "viewer")
    path = collection_path(vault, uuid4())
    new_page = f"/api/v1/vaults/{vault}/pages"
    search = f"/api/v1/vaults/{vault}/search"
    capture_path = "/api/v1/captures"
    params = {"vault_id": str(vault)}
    async with browser(own_token) as own, browser(editor_token) as edit, browser(viewer_token) as view:
        assert (await own.put(path, json=operation(name="Specimens"))).status_code == 200
        assert (await view.post(new_page, json={"title": "Unauthorized page"})).status_code == 403
        edit.headers[GRANT_REVISION_HEADER] = (await edit.get(new_page)).headers[GRANT_REVISION_HEADER]
        page = await edit.post(new_page, json={"title": "Reviewable specimen"})
        assert page.status_code == 201, page.text
        page_path = f"/api/v1/pages/{page.json()['id']}"
        assert (await view.get(page_path)).status_code == 404
        readable = await view.get(page_path, params=params)
        assert readable.status_code == 200 and readable.headers["cache-control"] == "private, no-store"
        assert (await view.patch(page_path, params=params, json={"title": "Denied"})).status_code == 403
        assert (await edit.patch(page_path, params=params, json={"exclude_from_ai": True})).status_code == 403
        assert (await edit.patch(page_path, params=params, json={"title": "Reviewed specimen"})).status_code == 200
        assert (await edit.delete(page_path, params=params)).status_code == 404
        block = readable.json()["blocks"][0]["id"]
        mutation = await edit.patch(f"/api/v1/blocks/{block}", params=params, json={"content": "Private test marker"})
        assert mutation.status_code == 200, mutation.text
        assert (await view.patch(f"/api/v1/blocks/{block}", params=params, json={"content": "Denied"})).status_code == 403

        capture = await edit.post(capture_path, json={"title": "Private specimen source", "body": "Synthetic text"})
        assert capture.status_code == 201, capture.text
        source = capture.json()
        assert (await own.get(f"{path.rsplit('/', 1)[0]}/capture-preview/{source['id']}")).status_code == 404
        record = f"{path}/records/{uuid4()}"
        filing = operation(
            title="Filed specimen", expected_schema_revision=1, capture_id=source["id"],
            expected_capture_revision=source["hlc_timestamp"], disposition="keep",
        )
        attempt = await edit.put(f"{record}/from-capture", json={**filing, "disposition": "archive"})
        assert attempt.status_code == 422
        filed = await edit.put(f"{record}/from-capture", json=filing)
        assert filed.status_code == 200, filed.text
        assert (await edit.get(f"{record}/capture-source")).status_code == 200
        assert (await own.get(f"{record}/capture-source")).status_code == 404
        assert (await view.get(f"{record}/capture-source")).status_code == 404
        results = await view.get(search, params={"query": "specimen"})
        assert results.status_code == 200, results.text
        assert results.headers["cache-control"] == "private, no-store"
        assert {result["title"] for result in results.json()["results"]} == {"Reviewed specimen", "Filed specimen"}
        await change_grant(owner, vault, viewer, revoked=True)
        assert (await view.get(page_path, params=params)).status_code == 404
        assert (await view.get(search, params={"query": "specimen", "cache": "previous"})).status_code == 404

        async with rls_session(owner) as db:
            owner_vault = await db.get(Vault, vault)
            owner_vault.role_policy_version = 10
            await db.commit()
        sync = await own.post("/api/v1/sync/push", json={"items": [{
            "id": str(uuid4()), "entity_id": str(vault), "entity_type": "vault", "operation": "UPSERT",
            "hlc_timestamp": generate_server_hlc(), "expected_hlc": owner_vault.hlc_timestamp,
            "payload": {"name": "Still on v1.0", "role_policy_version": 11},
        }]})
        assert sync.status_code == 200 and sync.json()["accepted"] == 1, sync.text
        assert (await edit.post(new_page, json={"title": "Legacy denial"})).status_code == 403
        assert (await edit.patch(page_path, params=params, json={"title": "Legacy permitted edit"})).status_code == 200
        assert (await own.delete(f"/api/v1/vaults/{vault}")).status_code == 204
        assert (await edit.get(page_path, params=params)).status_code == 404


@pytest.mark.anyio
async def test_members_cannot_write_memberships_or_turn_read_scope_into_edit():
    owner, vault, owner_token = await account()
    viewer, _, _ = await account()
    await grant(owner, vault, viewer, "viewer")
    async with browser(owner_token) as own:
        created = await own.post(f"/api/v1/vaults/{vault}/pages", json={"title": "Protected page"})
        assert created.status_code == 201

    async with rls_session(viewer) as db:
        grant_row = await db.get(VaultMembership, (vault, viewer))
        assert grant_row.role == "viewer"
        with pytest.raises(DBAPIError):
            async with db.begin_nested():
                grant_row.role = "editor"
                grant_row.revision += 1
                await db.flush()
        await db.execute(
            text("SELECT set_config('app.web_vault_scope', :vault, true), set_config('app.web_vault_action', 'read', true)"),
            {"vault": str(vault)},
        )
        with pytest.raises(DBAPIError):
            async with db.begin_nested():
                await db.execute(text("UPDATE page SET title = 'Denied' WHERE vault_id = :vault"), {"vault": vault})
        assert (await db.execute(text("SELECT title FROM page WHERE vault_id = :vault"), {"vault": vault})).scalar_one() == "Protected page"


@pytest.mark.anyio
@pytest.mark.parametrize("retirement", ["revoke", "app-lock", "expiry"])
async def test_read_waiting_on_vault_rechecks_authority(monkeypatch, retirement):
    monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
    owner, vault, own_token = await account()
    viewer, _, view_token = await account()
    await grant(owner, vault, viewer, "viewer")
    path = collection_path(vault, uuid4())
    async with browser(own_token) as own:
        assert (await own.put(path, json=operation(name="Before revocation"))).status_code == 200

    at_vault = asyncio.Event()
    continue_read = asyncio.Event()
    real_lock = web_vault_authority.hold_vault_order

    async def pause_before_lock(db, vault_id, *, write):
        if vault_id == vault and not write:
            at_vault.set()
            await continue_read.wait()
        await real_lock(db, vault_id, write=write)

    monkeypatch.setattr(web_vault_authority, "hold_vault_order", pause_before_lock)
    async with browser(view_token) as view, asyncio.TaskGroup() as tasks:
        reading = tasks.create_task(view.get(f"{path}/records"))
        try:
            await asyncio.wait_for(at_vault.wait(), 5)
            if retirement == "revoke":
                await asyncio.wait_for(change_grant(owner, vault, viewer, revoked=True), 5)
            elif retirement == "app-lock":
                locking = await asyncio.wait_for(view.post("/api/v1/auth/web/protection/lock"), 5)
                assert locking.status_code == 204
            else:
                async with rls_session(viewer) as db:
                    await asyncio.wait_for(db.execute(text("""
                        UPDATE user_session SET expires_at = timezone('UTC', clock_timestamp())
                        WHERE user_id = :viewer
                    """), {"viewer": viewer}), 5)
                    await db.commit()
        finally:
            continue_read.set()
        response = await asyncio.wait_for(reading, 5)
        assert response.status_code == (404 if retirement == "revoke" else 423)
        assert "Before revocation" not in response.text


@pytest.mark.anyio
@pytest.mark.parametrize("shared", [True, False])
async def test_record_history_waiting_on_page_row_checks_hard_expiry(monkeypatch, shared):
    monkeypatch.setattr(settings, "web_shared_vault_enabled", True)
    owner, vault, own_token = await account()
    if shared:
        viewer, _, view_token = await account()
        await grant(owner, vault, viewer, "viewer")
    else:
        viewer, view_token = owner, own_token
    page_id = uuid4()
    path = collection_path(vault, uuid4())
    record = f"{path}/records/{page_id}"
    async with browser(own_token) as own:
        assert (await own.put(path, json=operation(name="Timed collection"))).status_code == 200
        assert (await own.put(record, json=operation(title="Timed record", expected_schema_revision=1))).status_code == 200
    async with rls_session(viewer) as db:
        await db.execute(text("""
            UPDATE user_session SET expires_at = timezone('UTC', clock_timestamp()) + interval '3 seconds'
            WHERE user_id = :viewer
        """), {"viewer": viewer})
        await db.commit()

    admitted = asyncio.Event()
    verify = web_vault_authority.hold_browser_authority

    async def observe_browser_check(db):
        await verify(db)
        admitted.set()

    monkeypatch.setattr(web_vault_authority, "hold_browser_authority", observe_browser_check)
    async with browser(view_token) as view, asyncio.TaskGroup() as tasks:
        async with rls_session(owner) as db:
            await db.execute(text("SELECT id FROM page WHERE id = :page FOR UPDATE"), {"page": page_id})
            reader = tasks.create_task(view.get(f"{record}/history"))
            await asyncio.wait_for(admitted.wait(), 2)
            assert not reader.done()
            await asyncio.sleep(3.1)
            await db.rollback()
        response = await asyncio.wait_for(reader, 5)
        assert response.status_code == 423 and "values" not in response.json()
