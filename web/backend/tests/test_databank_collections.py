"""Real restricted-role tests for the Collections authority and Page boundary."""

import asyncio
import hashlib
from datetime import timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlmodel import select

from backend.db.databank import DatabankCollection, DatabankRecord
from backend.db.models import CaptureItem, User, UserSession, Vault, utc_now
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.security.auth import create_refresh_token
from backend.security.browser_session import cookie_name, csrf_token, web_origin
from backend.sync_utils import generate_server_hlc, hlc_compare, parse_hlc
from backend.tests.conftest import rls_session


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def account(*, unlocked=True):
    user_id, vault_id, session_id = uuid4(), uuid4(), uuid4()
    token = create_refresh_token(user_id, session_id)
    async with rls_session(user_id) as db:
        db.add(User(id=user_id, email=f"{user_id}@test.local", google_oauth_id=str(user_id), name="Researcher"))
        await db.flush()
        db.add(Vault(id=vault_id, user_id=user_id, name="Research", vault_type="cloud",
                     hlc_timestamp=generate_server_hlc()))
        db.add(UserSession(
            id=session_id, user_id=user_id, device_name="Synapse Web", browser_unlocked=unlocked,
            refresh_token_hash=hashlib.sha256(token.encode()).hexdigest(),
            expires_at=utc_now() + timedelta(minutes=10),
        ))
        await db.commit()
    return user_id, vault_id, token


def browser(token=None):
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url=web_origin(),
        cookies={cookie_name("session"): token} if token else {},
        headers={"origin": web_origin(), "x-csrf-token": csrf_token(token)} if token else {},
    )


def collection_path(vault, collection):
    return f"/api/v1/vaults/{vault}/databank/collections/{collection}"


def operation(**data):
    return {"operation_id": str(uuid4()), **data}


@pytest.mark.anyio
async def test_collection_retries_keep_one_canonical_page_and_restore_metadata():
    user_id, vault, token = await account()
    path = collection_path(vault, uuid4())
    property_id, page_id = str(uuid4()), str(uuid4())
    async with browser(token) as client:
        response = await client.put(path, json=operation(name="Field notes", properties=[
            {"id": property_id, "name": "Reviewed", "kind": "checkbox"},
        ]))
        assert response.status_code == 200, response.text
        record_path = f"{path}/records/{page_id}"
        intent = operation(title="First observation", expected_schema_revision=1, values={property_id: True})
        first, retry = await asyncio.gather(
            client.put(record_path, json=intent), client.put(record_path, json=intent),
        )
        assert first.status_code == retry.status_code == 200, (first.text, retry.text)
        assert first.json() == retry.json() == {"id": page_id, "revision": 1}
        assert (await client.put(record_path, json={**intent, "title": "Different intent"})).status_code == 409

        page = (await client.get(f"/api/v1/pages/{page_id}")).json()
        assert page["page"]["title"] == "First observation"
        assert len(page["blocks"]) == 1 and page["blocks"][0]["block_type"] == "text"

        renamed = await client.patch(path, json=operation(expected_revision=1, name="Observations"))
        assert renamed.json()["revision"] == 2
        assert (await client.patch(path, json=operation(expected_revision=1, name="Stale"))).status_code == 409

        deleted = await client.post(f"{path}/lifecycle", json=operation(expected_revision=2, is_deleted=True))
        assert deleted.json()["revision"] == 3
        assert (await client.get(f"{path}/records")).status_code == 404
        tombstones = (await client.get(path.rsplit("/", 1)[0], params={"deleted": True})).json()
        assert len(tombstones) == 1 and tombstones[0]["name"] == "Observations"
        restored = await client.post(f"{path}/lifecycle", json=operation(expected_revision=3, is_deleted=False))
        assert restored.json()["revision"] == 4
        records = (await client.get(f"{path}/records")).json()["records"]
        assert [(record["id"], record["values"]) for record in records] == [(page_id, {property_id: True})]

    async with rls_session(user_id) as db:
        saved = (await db.execute(select(DatabankRecord))).scalars().all()
        assert len(saved) == 1 and str(saved[0].page_id) == page_id


@pytest.mark.anyio
async def test_typed_values_and_same_vault_relations_are_validated_and_revision_guarded():
    _, vault, token = await account()
    _, other_vault, other_token = await account()
    source_id, target_id, foreign_collection_id, foreign_record_id = [str(uuid4()) for _ in range(4)]
    target_record_id, source_record_id = [str(uuid4()) for _ in range(2)]
    number, date, select_id, selection, relation = [str(uuid4()) for _ in range(5)]
    source = collection_path(vault, source_id)
    target = collection_path(vault, target_id)
    foreign_target = collection_path(other_vault, foreign_collection_id)
    async with browser(other_token) as other:
        assert (await other.put(foreign_target, json=operation(name="Foreign"))).status_code == 200
        assert (await other.put(f"{foreign_target}/records/{foreign_record_id}", json=operation(
            title="Foreign record", expected_schema_revision=1,
        ))).status_code == 200

    async with browser(token) as client:
        assert (await client.put(target, json=operation(name="Samples"))).status_code == 200
        assert (await client.put(f"{target}/records/{target_record_id}", json=operation(
            title="Sample", expected_schema_revision=1,
        ))).status_code == 200
        bad_schema = await client.put(source, json=operation(name="Wrong scope", properties=[
            {"id": relation, "name": "Sample", "kind": "relation", "target_collection_id": foreign_collection_id},
        ]))
        assert bad_schema.status_code == 422
        created = await client.put(source, json=operation(name="Trials", properties=[
            {"id": number, "name": "Count", "kind": "number"},
            {"id": date, "name": "Collected", "kind": "date"},
            {"id": select_id, "name": "State", "kind": "select", "options": [{"id": selection, "label": "New"}]},
            {"id": relation, "name": "Sample", "kind": "relation", "target_collection_id": target_id},
        ]))
        assert created.status_code == 200, created.text
        record = f"{source}/records/{source_record_id}"
        for values in ({number: True}, {date: "2026-02-30"}, {select_id: "New"}, {relation: foreign_record_id}):
            refused = await client.put(record, json=operation(title="Trial", expected_schema_revision=1, values=values))
            assert refused.status_code == 422, refused.text
        assert (await client.get(f"{source}/records")).json()["records"] == []
        values = {number: 1.5, date: "2026-11-24", select_id: selection, relation: target_record_id}
        assert (await client.put(record, json=operation(title="Trial", expected_schema_revision=1,
                                                        values=values))).status_code == 200
        patch = operation(expected_revision=1, expected_schema_revision=1, values={number: 2})
        assert (await client.patch(record, json=patch)).json()["revision"] == 2
        assert (await client.patch(record, json=patch)).json()["revision"] == 2
        assert (await client.patch(record, json={**patch, "operation_id": str(uuid4())})).status_code == 409

        assert (await client.delete(f"/api/v1/pages/{target_record_id}")).status_code == 204
        result = (await client.get(f"{source}/records")).json()["records"][0]
        assert result["unavailable_relations"] == [relation]
        assert result["values"] == {**values, number: 2, relation: None}

        saved_schema = (await client.get(source)).json()
        change = {"expected_revision": saved_schema["revision"],
                  "properties": [field for field in saved_schema["properties"] if field["id"] != relation]}
        review = (await client.post(f"{source}/schema/preview", json=change)).json()
        applied = await client.put(f"{source}/schema", json=operation(
            **change, review_fingerprint=review["review_fingerprint"],
        ))
        assert applied.status_code == 200, applied.text
        history = (await client.get(f"{record}/history")).json()["values"]
        assert len(history) == 1 and history[0]["property_id"] == relation
        assert history[0]["unavailable"] and history[0]["value"] is None
        assert history[0]["target_collection_id"] is None


@pytest.mark.anyio
async def test_vault_ownership_is_enforced_by_routes_and_restricted_database_role():
    _, vault, token = await account()
    outsider_id, outsider_vault, outsider_token = await account()
    _, _, locked_token = await account(unlocked=False)
    collection = uuid4()
    path = collection_path(vault, collection)
    async with browser(token) as owner:
        assert (await owner.put(path, json=operation(name="Private"))).status_code == 200
    async with browser(outsider_token) as outsider:
        assert (await outsider.get(path)).status_code == 404
        assert (await outsider.patch(path, json=operation(expected_revision=1, name="Changed"))).status_code == 404
        assert (await outsider.get(collection_path(outsider_vault, collection))).status_code == 404
    async with browser(locked_token) as locked:
        assert (await locked.get(path)).status_code == 423
    async with browser() as anonymous:
        assert (await anonymous.get(path)).status_code == 401

    async with rls_session(outsider_id) as db:
        assert await db.get(DatabankCollection, collection) is None
    async with AsyncSessionLocal() as db:
        roles = await db.execute(text("""
            SELECT has_table_privilege('databank_collection', 'DELETE'),
                   has_table_privilege('databank_record', 'DELETE')
        """))
        assert tuple(roles.one()) == (False, False)


@pytest.mark.anyio
async def test_schema_preview_rejects_stale_edits_and_preserves_unconvertible_values():
    _, vault, token = await account()
    path = collection_path(vault, uuid4())
    key, good, bad = (str(uuid4()) for _ in range(3))
    async with browser(token) as client:
        original = {"id": key, "name": "Mass", "kind": "text"}
        assert (await client.put(path, json=operation(name="Measurements", properties=[original]))).status_code == 200
        for record_id, value in ((good, "1.25"), (bad, "about two")):
            response = await client.put(f"{path}/records/{record_id}", json=operation(
                expected_schema_revision=1, title=f"Sample {record_id}", values={key: value},
            ))
            assert response.status_code == 200, response.text

        proposal = {"expected_revision": 1, "properties": [{**original, "name": "Mass (g)", "kind": "number"}]}
        state = await client.post(f"{path}/schema/preview", json=proposal)
        review = state.json()
        assert state.status_code == 200, state.text
        assert (review["converted_values"], review["preserved_values"], review["affected_records"]) == (1, 1, 2)
        updated = await client.patch(f"{path}/records/{good}", json=operation(
            expected_schema_revision=1, expected_revision=1, values={key: "2.5"},
        ))
        assert updated.status_code == 200
        old = await client.put(f"{path}/schema", json=operation(
            **proposal, review_fingerprint=review["review_fingerprint"],
        ))
        assert old.status_code == 409
        assert (await client.get(path)).json()["schema_revision"] == 1

        new = (await client.post(f"{path}/schema/preview", json=proposal)).json()
        intent = operation(**proposal, review_fingerprint=new["review_fingerprint"])
        result = await client.put(f"{path}/schema", json=intent)
        assert result.status_code == 200, result.text
        assert (await client.put(f"{path}/schema", json=intent)).json() == result.json()
        assert (await client.get(path)).json()["schema_revision"] == 2
        stale_read = await client.get(f"{path}/records", params={"schema_revision": 1})
        assert stale_read.status_code == 409
        snapshot = (await client.get(f"{path}/records")).json()
        assert snapshot["collection"]["schema_revision"] == 2
        records = {record["id"]: record for record in (await client.get(f"{path}/records")).json()["records"]}
        assert records[good]["values"] == {key: 2.5}
        assert records[bad]["values"] == {}
        assert records[bad]["historical_value_count"] == 1
        response = await client.get(f"{path}/records/{bad}/history")
        assert response.headers["cache-control"] == "private, no-store"
        history = response.json()["values"]
        assert [(v["property_id"], v["value"], v["from_schema_revision"]) for v in history] == [
            (key, "about two", 1),
        ]
        assert (await client.patch(f"{path}/records/{good}", json=operation(
            expected_schema_revision=1, expected_revision=3, values={key: "old schema"},
        ))).status_code == 409


@pytest.mark.anyio
async def test_erasure_serializes_databank_write_from_another_browser_session(monkeypatch):
    from backend.api.v1 import users

    user_id, vault, token = await account()
    session_id = uuid4()
    another_token = create_refresh_token(user_id, session_id)
    async with rls_session(user_id) as db:
        db.add(UserSession(
            id=session_id, user_id=user_id, device_name="Synapse Web", browser_unlocked=True,
            refresh_token_hash=hashlib.sha256(another_token.encode()).hexdigest(),
            expires_at=utc_now() + timedelta(minutes=10),
        ))
        await db.commit()

    erasure_held_vault = asyncio.Event()
    release_erasure = asyncio.Event()

    async def mock_external_cleanup(_request, owner, db):
        assert owner == user_id
        # The real storage cleanup holds the Vault row while deleting owned objects.
        await db.execute(select(Vault.id).where(Vault.id == vault).with_for_update())
        erasure_held_vault.set()
        await release_erasure.wait()

    monkeypatch.setattr(users, "_run_external_deletion_cascade", mock_external_cleanup)
    path = collection_path(vault, uuid4())
    async with browser(token) as owner, browser(another_token) as second:
        assert (await owner.put(path, json=operation(name="Erase with account"))).status_code == 200
        erasing = asyncio.create_task(owner.delete("/api/v1/users/me"))
        writing = None
        try:
            await asyncio.wait_for(erasure_held_vault.wait(), timeout=5)
            writing = asyncio.create_task(second.patch(path, json=operation(expected_revision=1, name="Retired")))
            await asyncio.sleep(0.05)
            assert not writing.done()
            release_erasure.set()
            erased, retired = await asyncio.wait_for(asyncio.gather(erasing, writing), timeout=6)
            assert erased.status_code == 204, erased.text
            assert retired.status_code in (401, 423), retired.text
        finally:
            release_erasure.set()
            pending = [task for task in (erasing, writing) if task is not None and not task.done()]
            if pending:
                for task in pending:
                    task.cancel()
                await asyncio.gather(*pending, return_exceptions=True)


@pytest.mark.anyio
async def test_delayed_databank_read_checks_browser_epoch_after_waiting(monkeypatch):
    from backend.security import web_vault_authority

    user_id, vault, token = await account()
    path = collection_path(vault, uuid4())
    read_at_gate = asyncio.Event()
    release_read = asyncio.Event()
    acquire_gate = web_vault_authority.hold_account_write_gate

    async def pause_at_gate(db, owner):
        assert owner == user_id
        read_at_gate.set()
        await release_read.wait()
        await acquire_gate(db, owner)

    async with browser(token) as client:
        assert (await client.put(path, json=operation(name="Private observations"))).status_code == 200
        monkeypatch.setattr(web_vault_authority, "hold_account_write_gate", pause_at_gate)
        async with asyncio.TaskGroup() as tasks:
            reading = tasks.create_task(client.get(f"{path}/records"))
            try:
                await asyncio.wait_for(read_at_gate.wait(), timeout=5)
                locked = await asyncio.wait_for(client.post("/api/v1/auth/web/protection/lock"), timeout=5)
                assert locked.status_code == 204, locked.text
            finally:
                release_read.set()
            denied = await asyncio.wait_for(reading, timeout=5)
            assert denied.status_code == 423, denied.text
            assert denied.headers["cache-control"] == "private, no-store"
            assert "Private observations" not in denied.text


@pytest.mark.anyio
async def test_record_history_waits_for_account_erasure_before_locking_rows(monkeypatch):
    from backend.api.v1 import users
    from backend.security import web_vault_authority

    user_id, vault, token = await account()
    path = collection_path(vault, uuid4())
    record_path = f"{path}/records/{uuid4()}"
    erasure_started = asyncio.Event()
    release_erasure = asyncio.Event()
    read_at_gate = asyncio.Event()
    acquire_gate = web_vault_authority.hold_account_write_gate

    async def observe_read_gate(db, owner):
        if erasure_started.is_set():
            assert owner == user_id
            read_at_gate.set()
        await acquire_gate(db, owner)

    async def pause_before_erasure_resource_locks(_request, owner, _db):
        assert owner == user_id
        erasure_started.set()
        await release_erasure.wait()

    monkeypatch.setattr(users, "_run_external_deletion_cascade", pause_before_erasure_resource_locks)
    monkeypatch.setattr(web_vault_authority, "hold_account_write_gate", observe_read_gate)
    async with browser(token) as client:
        assert (await client.put(path, json=operation(name="Observations to erase"))).status_code == 200
        assert (await client.put(record_path, json=operation(title="Retired page", expected_schema_revision=1))).status_code == 200
        async with asyncio.TaskGroup() as tasks:
            erasing = tasks.create_task(client.delete("/api/v1/users/me"))
            try:
                await asyncio.wait_for(erasure_started.wait(), timeout=5)
                reading = tasks.create_task(client.get(f"{record_path}/history"))
                await asyncio.wait_for(read_at_gate.wait(), timeout=5)
                assert not reading.done()
            finally:
                release_erasure.set()
            erased, retired = await asyncio.wait_for(asyncio.gather(erasing, reading), timeout=6)
            assert erased.status_code == 204, erased.text
            assert retired.status_code in (401, 404, 423), retired.text


@pytest.mark.anyio
async def test_saved_views_edit_projection_without_widening_scope_or_duplicating_pages():
    _, vault, token = await account()
    other_id, other_vault, other_token = await account()
    collection_id, view_id, number, date, select_property, status = [str(uuid4()) for _ in range(6)]
    path = collection_path(vault, collection_id)
    async with browser(token) as client:
        properties = [
            {"id": number, "name": "Reading", "kind": "number"},
            {"id": date, "name": "Observation date", "kind": "date"},
            {"id": select_property, "name": "Status", "kind": "select",
             "options": [{"id": status, "label": "Reviewed"}]},
        ]
        assert (await client.put(path, json=operation(name="Observations", properties=properties))).status_code == 200
        low, peak, blank = (str(uuid4()) for _ in range(3))
        for record_id, title, values in (
            (low, "First", {number: 20, date: "2026-11-19", select_property: status}),
            (peak, "Peak", {number: 520, date: "2026-12-02", select_property: status}),
            (blank, "Incomplete", {}),
        ):
            assert (await client.put(f"{path}/records/{record_id}", json=operation(
                title=title, expected_schema_revision=1, values=values,
            ))).status_code == 200

        config = {"layout": "board", "group_property_id": select_property,
                  "filters": [{"property_id": number, "operator": "greater", "value": 10}],
                  "sort": {"property_id": number, "direction": "desc"}}
        view_path = f"{path}/views/{view_id}"
        intent = operation(name="Review lane", expected_schema_revision=1, config=config)
        first = await client.put(view_path, json=intent)
        assert first.status_code == 200, first.text
        assert (await client.put(view_path, json=intent)).json() == first.json()
        stored = (await client.get(f"{path}/views")).json()
        assert len(stored) == 1 and stored[0]["config"]["layout"] == "board"

        parameters = {"view_id": view_id, "view_revision": 1, "limit": 1}
        first_page = await client.get(f"{path}/records", params=parameters)
        assert first_page.status_code == 200, first_page.text
        assert [row["id"] for row in first_page.json()["records"]] == [peak]
        cursor = first_page.json()["after_cursor"]
        assert len(cursor) == 64
        page_options = {**parameters, "after": peak, "after_cursor": cursor}
        next_page = await client.get(f"{path}/records", params=page_options)
        assert next_page.status_code == 200, next_page.text
        assert [row["id"] for row in next_page.json()["records"]] == [low]
        revised = await client.patch(f"{path}/records/{peak}", json=operation(
            expected_schema_revision=1, expected_revision=1, values={number: 521},
        ))
        assert revised.status_code == 200, revised.text
        assert (await client.get(f"{path}/records", params=page_options)).status_code == 409
        assert len((await client.get(f"{path}/records")).json()["records"]) == 3

        calendar = {"layout": "calendar", "date_property_id": date}
        update = await client.patch(view_path, json=operation(
            name="Sample calendar", expected_schema_revision=1, expected_revision=1, config=calendar,
        ))
        assert update.status_code == 200, update.text
        assert (await client.get(f"{path}/records", params=parameters)).status_code == 409
        november = await client.get(f"{path}/records", params={
            "view_id": view_id, "view_revision": 2, "date_from": "2026-11-01", "date_to": "2026-11-30",
        })
        assert [row["id"] for row in november.json()["records"]] == [low]

        proposal = {"expected_revision": 1, "properties": [properties[0], properties[2]]}
        preview = (await client.post(f"{path}/schema/preview", json=proposal)).json()
        assert (await client.put(f"{path}/schema", json=operation(
            **proposal, review_fingerprint=preview["review_fingerprint"],
        ))).status_code == 200
        assert (await client.get(f"{path}/views")).json()[0]["needs_review"]
        assert (await client.get(f"{path}/records", params={"view_id": view_id})).status_code == 409

    async with browser(other_token) as outsider:
        assert (await outsider.get(f"{path}/views")).status_code == 404
        other_path = collection_path(other_vault, uuid4())
        assert (await outsider.put(other_path, json=operation(name="Second Vault"))).status_code == 200
        assert (await outsider.get(f"{other_path}/records", params={"view_id": view_id})).status_code == 404
    async with rls_session(other_id) as db:
        assert (await db.execute(text("SELECT id FROM databank_view"))).scalars().all() == []


@pytest.mark.anyio
async def test_capture_filing_checks_revision_and_preserves_one_atomic_source_reference():
    owner_id, vault, token = await account()
    outsider_id, outsider_vault, outsider_token = await account()
    collection, first_record, second_record = (str(uuid4()) for _ in range(3))
    path = collection_path(vault, collection)
    async with browser(token) as client:
        assert (await client.put(path, json=operation(name="Observations"))).status_code == 200
        captured = await client.post("/api/v1/captures", json={
            "vault_id": str(vault), "title": "Bench note", "body": "Original observation",
        })
        assert captured.status_code == 201, captured.text
        capture = captured.json()
        source_id = capture["id"]
        preview_path = f"{path.rsplit('/', 1)[0]}/capture-preview/{source_id}"
        preview = await client.get(preview_path)
        assert preview.status_code == 200 and preview.headers["cache-control"] == "private, no-store"
        assert preview.json()["capture_revision"] == capture["hlc_timestamp"]

        response = await client.patch(f"/api/v1/captures/{source_id}", json={"title": "Final bench note"})
        assert response.status_code == 200
        keep_path = f"{path}/records/{first_record}/from-capture"
        request = {
            "capture_id": source_id, "expected_capture_revision": capture["hlc_timestamp"],
            "expected_schema_revision": 1, "title": "Filed observation", "disposition": "keep",
        }
        stale = await client.put(keep_path, json=operation(**request))
        assert stale.status_code == 409
        assert (await client.get(f"{path}/records")).json()["records"] == []
        ahead = parse_hlc(generate_server_hlc()).ms + 60_000
        async with rls_session(owner_id) as db:
            source = await db.get(CaptureItem, UUID(source_id))
            source.hlc_timestamp = f"{ahead:013d}:000009:client-ahead"
            await db.commit()
        request["expected_capture_revision"] = (await client.get(preview_path)).json()["capture_revision"]
        keep_intent = operation(**request)
        first, retry = await asyncio.gather(
            client.put(keep_path, json=keep_intent), client.put(keep_path, json=keep_intent),
        )
        assert first.status_code == retry.status_code == 200, (first.text, retry.text)
        assert first.json() == retry.json() == {"id": first_record, "revision": 1}
        page_body = (await client.get(f"/api/v1/pages/{first_record}")).json()
        assert page_body["page"]["title"] == "Filed observation"
        assert [block["content"] for block in page_body["blocks"]] == ["Original observation"]
        assert (await client.get(preview_path)).status_code == 200

        archive_path = f"{path}/records/{second_record}/from-capture"
        archive_intent = operation(**{**request, "title": "Reviewed result", "body": "Edited proposal", "disposition": "archive"})
        result = await client.put(archive_path, json=archive_intent)
        assert result.status_code == 200, result.text
        assert (await client.get(preview_path)).status_code == 409
        assert (await client.put(archive_path, json=archive_intent)).json() == result.json()
        conflict = await client.put(archive_path, json={**archive_intent, "body": "Different request"})
        assert conflict.status_code == 409
        saved = (await client.get(f"{path}/records")).json()["records"]
        assert sorted(row["id"] for row in saved) == sorted([first_record, second_record])
        assert all(row["has_capture_source"] for row in saved)
        archived = (await client.get("/api/v1/captures", params={"vault_id": str(vault)})).json()
        original = next(item for item in archived if item["id"] == source_id)
        assert original["is_triaged"] and not original["is_deleted"] and original["triaged_to_id"] == second_record
        assert original["body"] == "Original observation"
        assert hlc_compare(original["hlc_timestamp"], request["expected_capture_revision"]) > 0
        edited = (await client.get(f"/api/v1/pages/{second_record}")).json()
        assert [block["content"] for block in edited["blocks"]] == ["Edited proposal"]
        reference = (await client.get(f"{path}/records/{second_record}/capture-source")).json()
        assert reference == {"capture_id": source_id, "capture_revision": request["expected_capture_revision"],
                             "disposition": "archive", "available": True, "title": "Final bench note"}

    async with browser(outsider_token) as outsider:
        refused = await outsider.get(f"{path}/records/{second_record}/capture-source")
        assert refused.status_code == 404
        other = collection_path(outsider_vault, uuid4())
        assert (await outsider.put(other, json=operation(name="Other observations"))).status_code == 200
        assert (await outsider.put(f"{other}/records/{uuid4()}/from-capture", json=operation(**request))).status_code == 404
    async with rls_session(outsider_id) as db:
        assert (await db.execute(text("SELECT record_id FROM databank_capture_source"))).scalars().all() == []
        acl = await db.execute(text("""SELECT has_table_privilege('databank_capture_source', 'UPDATE'),
                                             has_table_privilege('databank_capture_source', 'DELETE')"""))
        assert tuple(acl.one()) == (False, False)


@pytest.mark.anyio
async def test_page_and_canvas_relations_preserve_scope_repair_and_legacy_receipts():
    from backend.db.models import Canvas, Page
    from backend.schemas.databank import PropertyDefinition
    from backend.databank_schema import convert_record

    owner, vault, token = await account()
    foreign_owner, foreign_vault, foreign_token = await account()
    page_id, canvas_id, hidden_id = uuid4(), uuid4(), uuid4()
    async with rls_session(owner) as db:
        db.add(Page(id=page_id, vault_id=vault, title="Canonical protocol", hlc_timestamp=generate_server_hlc()))
        db.add(Canvas(id=canvas_id, vault_id=vault, title="Spatial evidence", hlc_timestamp=generate_server_hlc()))
        await db.commit()
    async with rls_session(foreign_owner) as db:
        db.add(Canvas(id=hidden_id, vault_id=foreign_vault, title="Private foreign title", hlc_timestamp=generate_server_hlc()))
        await db.commit()

    record_id, page_property, canvas_property = map(str, (uuid4(), uuid4(), uuid4()))
    path = collection_path(vault, uuid4())
    properties = [
        {"id": page_property, "name": "Protocol", "kind": "relation", "target_kind": "page"},
        {"id": canvas_property, "name": "Evidence", "kind": "relation", "target_kind": "canvas"},
    ]
    async with browser(token) as client:
        assert (await client.put(path, json=operation(name="Connected research", properties=properties))).status_code == 200
        record_path = f"{path}/records/{record_id}"
        intent = operation(title="Experiment", expected_schema_revision=1,
                           values={page_property: str(page_id), canvas_property: str(canvas_id)})
        assert (await client.put(record_path, json=intent)).status_code == 200
        assert (await client.put(record_path, json=intent)).json() == {"id": record_id, "revision": 1}
        for property_id, target in [(page_property, page_id), (canvas_property, canvas_id)]:
            options = await client.get(f"{path}/relation-options/{property_id}", params={"current": str(target)})
            assert [item["id"] for item in options.json()] == [str(target)]
        assert (await client.get(f"{path}/relation-options/{canvas_property}", params={"current": str(hidden_id)})).json() == []
        denied = await client.patch(record_path, json=operation(expected_revision=1, expected_schema_revision=1,
                                                                values={canvas_property: str(hidden_id)}))
        assert denied.status_code == 422 and "Private foreign title" not in denied.text
        wrong_kind = await client.patch(record_path, json=operation(expected_revision=1, expected_schema_revision=1,
                                                                    values={page_property: str(canvas_id)}))
        assert wrong_kind.status_code == 422
        assert (await client.post(f"{path}/lifecycle", json=operation(expected_revision=1, is_deleted=True))).status_code == 200
        assert (await client.get(f"{path}/records")).status_code == 404
        assert (await client.post(f"{path}/lifecycle", json=operation(expected_revision=2, is_deleted=False))).status_code == 200
        row = (await client.get(f"{path}/records")).json()["records"][0]
        assert row["id"] == record_id and row["values"] == intent["values"]

        # Repeated UUIDs across schema versions must retain their own authority.
        async with rls_session(owner) as db:
            row = (await db.execute(select(DatabankRecord).where(DatabankRecord.page_id == UUID(record_id)))).scalar_one()
            common = {"property_id": page_property, "property_name": "Protocol", "kind": "relation",
                      "value": str(page_id), "from_schema_revision": 1}
            row.historical_values = [
                {**common, "target_kind": "canvas"},
                {**common, "target_collection_id": str(uuid4())},
                {**common, "target_kind": "page"},
            ]
            await db.commit()
        history = (await client.get(f"{record_path}/history")).json()["values"]
        assert history[0]["value"] == str(page_id) and history[0]["unavailable"] is False
        assert all(item["value"] is None and item["unavailable"] for item in history[1:])
        assert all(item.get("target_kind") is None and item["target_collection_id"] is None for item in history[1:])

        assert (await client.delete(f"/api/v1/canvases/{canvas_id}")).status_code == 204
        row = (await client.get(f"{path}/records")).json()["records"][0]
        assert row["values"][canvas_property] is None and row["unavailable_relations"] == [canvas_property]
        assert (await client.get(f"{path}/relation-options/{canvas_property}", params={"current": str(canvas_id)})).json() == []
        repaired = await client.patch(record_path, json=operation(expected_revision=1, expected_schema_revision=1,
                                                                  values={canvas_property: None}))
        assert repaired.json() == {"id": record_id, "revision": 2}
    async with browser(foreign_token) as client:
        assert (await client.get(f"{path}/records")).status_code == 404
        assert (await client.get(f"{path}/relation-options/{page_property}")).status_code == 404

    legacy = PropertyDefinition(id=uuid4(), name="Legacy", kind="relation", target_collection_id=uuid4())
    assert "target_kind" not in legacy.model_dump(mode="json")
    page_field = PropertyDefinition(id=legacy.id, name="Page", kind="relation", target_kind="page")
    converted, history = convert_record({str(legacy.id): legacy}, {str(legacy.id): page_field},
                                         {str(legacy.id): str(page_id)}, 1)
    assert converted == {} and history[0].value == str(page_id) and history[0].target_kind is None


@pytest.mark.anyio
async def test_grouped_filters_and_multisort_pagination_keep_scope_and_view_revision():
    _, vault, token = await account()
    _, _, foreign = await account()
    path = collection_path(vault, uuid4())
    number, category, checked = [str(uuid4()) for _ in range(3)]
    ids = [str(uuid4()) for _ in range(6)]
    properties = [
        {"id": number, "name": "Reading", "kind": "number"},
        {"id": category, "name": "Category", "kind": "text"},
        {"id": checked, "name": "Reviewed", "kind": "checkbox"},
    ]
    async with browser(token) as client:
        assert (await client.put(path, json=operation(name="Ordered evidence", properties=properties))).status_code == 200
        samples = [(10, "alpha", True), (10, "zeta", False), (20, "beta", True),
                   (None, "alpha", True), (40, "excluded", False), (10, "alpha", False)]
        for identity, (value, text_value, boolean) in zip(ids, samples):
            assert (await client.put(f"{path}/records/{identity}", json=operation(
                expected_schema_revision=1, title=text_value,
                values={number: value, category: text_value, checked: boolean},
            ))).status_code == 200
        view_id = str(uuid4())
        config = {
            "layout": "table", "group_property_id": number, "filter_operator": "or",
            "filters": [{"property_id": number, "operator": "less", "value": 15}],
            "filter_groups": [{"operator": "and", "filters": [
                {"property_id": checked, "operator": "equals", "value": True},
                {"property_id": category, "operator": "contains", "value": "a"},
            ]}],
            "sort": {"property_id": number, "direction": "asc"},
            "additional_sorts": [{"property_id": category, "direction": "desc"},
                                 {"property_id": checked, "direction": "asc"}],
        }
        view_path = f"{path}/views/{view_id}"
        intent = operation(name="Evidence priority", expected_schema_revision=1, config=config)
        assert (await client.put(view_path, json=intent)).status_code == 200
        assert (await client.put(view_path, json=intent)).json()["revision"] == 1
        received = []
        params = {"view_id": view_id, "limit": 1}
        first_cursor = None
        for _ in range(7):
            response = await client.get(f"{path}/records", params=params)
            assert response.status_code == 200, response.text
            data = response.json()
            assert data["active_view"]["config"]["additional_sorts"] == config["additional_sorts"]
            if not data["records"]:
                break
            record = data["records"][0]
            received.append(record["id"])
            if first_cursor is None:
                first_cursor = data["after_cursor"]
            params.update(after=record["id"], after_cursor=data["after_cursor"])
        assert received == [ids[1], ids[5], ids[0], ids[2], ids[3]]
        assert len(received) == len(set(received))
        changed = {**config, "sort": {"property_id": number, "direction": "desc"}}
        assert (await client.patch(view_path, json=operation(
            name="Changed priority", expected_revision=1, expected_schema_revision=1, config=changed,
        ))).status_code == 200
        stale = await client.get(f"{path}/records", params={
            "view_id": view_id, "after": received[0], "after_cursor": first_cursor,
        })
        assert stale.status_code == 409
        duplicate = {**config, "additional_sorts": [config["sort"]]}
        assert (await client.put(f"{path}/views/{uuid4()}", json=operation(
            name="Invalid", expected_schema_revision=1, config=duplicate,
        ))).status_code == 422
        empty_group = {**config, "filter_groups": [{"operator": "or", "filters": []}]}
        assert (await client.put(f"{path}/views/{uuid4()}", json=operation(
            name="Empty group", expected_schema_revision=1, config=empty_group,
        ))).status_code == 422
    async with browser(foreign) as client:
        denied = await client.get(f"{path}/records", params={"view_id": view_id})
        assert denied.status_code == 404 and "Ordered evidence" not in denied.text
