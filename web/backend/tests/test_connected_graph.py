"""Ordinary Cloud Graph projections resolve both current endpoints."""
import asyncio
import json
from uuid import UUID, uuid4

import pytest

from backend.api.v1 import knowledge_graph, synix
from backend.config import settings
from backend.main import app
from backend.db.models import GraphCheckpoint, Page, SynixConversation, SynixMessageRow, SynixReviewActionRow
from backend.sync_utils import generate_server_hlc
from backend.tests.conftest import rls_session
from backend.tests.test_canvas_page_references import page_record, reference
from backend.tests.test_databank_collections import account, anyio_backend, browser, collection_path, operation  # noqa: F401


@pytest.mark.anyio
async def test_graph_checkpoint_comparison_never_reopens_retired_relationships_or_old_titles():
    actor, vault, token = await account()
    _, _, outside_token = await account()
    _, _, locked_token = await account(unlocked=False)
    origin = f"/api/v1/vaults/{vault}"
    history = f"{origin}/connected-graph/history"
    async with browser(token) as owner, browser(outside_token) as outside, browser(locked_token) as locked:
        pages = []
        for title in ("Former bench name", "Retired optics notes", "Current interval target"):
            response = await owner.post(f"{origin}/pages", json={"title": title})
            assert response.status_code == 201, response.text
            pages.append(response.json()["id"])

        async def link_to(target: str):
            response = await owner.post(f"{origin}/graph-edges", json={
                "source_entity_type": "page", "source_entity_id": pages[0],
                "target_entity_type": "page", "target_entity_id": target, "edge_type": "references",
            })
            assert response.status_code == 201, response.text
            return response.json()

        canvas = (await owner.post(f"{origin}/canvases", json={"title": "Optics map"})).json()["id"]
        async with rls_session(actor) as db:
            db.add(reference(UUID(canvas), json.dumps({"pageId": pages[0]})))
            await db.commit()
        projected = (await owner.get(f"{origin}/connected-graph")).json()
        derived_id = next(link["id"] for link in projected["links"] if link["origin"] == "canvas_reference")
        retired = await link_to(pages[1])
        first = {"id": str(uuid4())}
        absent = await owner.get(f"{history}/checkpoints/{first['id']}")
        assert absent.status_code == 404
        assert (await owner.get(f"{history}/checkpoints")).json() == []
        saved = await owner.post(f"{history}/checkpoints", json=first)
        assert saved.status_code == 200 and saved.headers["cache-control"] == "private, no-store"
        assert (await owner.post(f"{history}/checkpoints", json=first)).json() == saved.json()
        active = await link_to(pages[2])
        # The existing sync API allows client-generated authored IDs. An ID
        # matching a derived reference must retain a separate history.
        collision = await owner.post("/api/v1/sync/push", json={"items": [{
            "id": str(uuid4()), "entity_type": "knowledge_graph_edge", "entity_id": derived_id,
            "operation": "UPSERT", "hlc_timestamp": generate_server_hlc(), "expected_hlc": None, "payload": {
                "vault_id": str(vault), "source_entity_type": "page", "source_entity_id": pages[1],
                "target_entity_type": "page", "target_entity_id": pages[2], "edge_type": "references",
            },
        }]})
        assert collision.status_code == 200 and collision.json()["accepted"] == 1, collision.text
        second = {"id": str(uuid4())}
        assert (await owner.post(f"{history}/checkpoints", json=second)).status_code == 200
        assert len((await owner.get(f"{history}/checkpoints")).json()) == 2
        params = {"earlier": first["id"], "later": second["id"]}
        compared = await owner.get(f"{history}/compare", params=params)
        assert compared.status_code == 200, compared.text
        assert {(value["origin"], value["id"]): value["presence"] for value in compared.json()["links"]} == {
            ("authored", retired["id"]): "both", ("authored", active["id"]): "later",
            ("canvas_reference", derived_id): "both", ("authored", derived_id): "later",
        }
        assert (await outside.get(f"{history}/compare", params=params)).status_code == 404
        assert (await locked.get(f"{history}/compare", params=params)).status_code == 423
        changed = await owner.patch(f"/api/v1/graph-edges/{active['id']}",
            params={"expected_hlc": active["hlc_timestamp"]}, json={"edge_type": "related_to"})
        assert changed.status_code == 200, changed.text
        revised = await owner.get(f"{history}/compare", params=params)
        assert revised.status_code == 200 and active["id"] not in revised.text

        renamed = await owner.patch(f"/api/v1/pages/{pages[0]}", json={"title": "Current bench name"})
        assert renamed.status_code == 200, renamed.text
        removed = await owner.delete(f"/api/v1/graph-edges/{retired['id']}",
            params={"expected_hlc": retired["hlc_timestamp"]})
        assert removed.status_code == 204, removed.text
        assert (await owner.delete(f"/api/v1/pages/{pages[1]}")).status_code == 204
        latest = await owner.get(f"{history}/compare", params=params)
        assert latest.status_code == 200, latest.text
        assert {node["title"] for node in latest.json()["nodes"]} == {
            "Current bench name", "Current interval target", "Optics map",
        }
        assert {(link["origin"], link["id"]) for link in latest.json()["links"]} == {
            ("canvas_reference", derived_id),
        }
        async with rls_session(actor) as db:
            row = await db.get(GraphCheckpoint, (actor, vault, UUID(first["id"])))
            assert row is not None and "Former bench name" not in row.identities and "Retired optics notes" not in row.identities


@pytest.mark.anyio
async def test_manual_graph_write_and_synix_review_share_vault_lock_order(monkeypatch):
    # Exercise the archived deterministic ordering only in this synthetic
    # fixture. Ordinary Web denial is covered by test_synix_scope.
    monkeypatch.setattr(settings, "llm_mock_enabled", True)
    monkeypatch.setitem(app.dependency_overrides, synix.legacy_browser_fixture_available, lambda: True)
    actor, vault, token = await account()
    edge_path = f"/api/v1/vaults/{vault}/graph-edges"
    async with browser(token) as owner:
        pages = []
        for title in ("Manual source", "Manual target", "Reviewed source", "Reviewed target"):
            response = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": title})
            assert response.status_code == 201, response.text
            pages.append(response.json()["id"])

        def relation(source, target):
            return {"source_entity_type": "page", "source_entity_id": source,
                    "target_entity_type": "page", "target_entity_id": target, "edge_type": "references"}

        revision = generate_server_hlc()
        conversation = SynixConversation(user_id=actor, hlc_timestamp=revision)
        message = SynixMessageRow(conversation_id=conversation.id, role="assistant", hlc_timestamp=revision)
        proposal = SynixReviewActionRow(user_id=actor, vault_id=vault, conversation_id=conversation.id,
            message_id=message.id, action_type="create_knowledge_graph_link", label="Review relationship",
            rationale="Synthetic review", confidence=0.9, payload_json=json.dumps(relation(*pages[2:])),
            context_json="[]", hlc_timestamp=revision)
        async with rls_session(actor) as db:
            db.add(conversation)
            await db.flush()
            db.add(message)
            await db.flush()
            db.add(proposal)
            await db.commit()

        manual_has_order = asyncio.Event()
        review_waiting = asyncio.Event()
        authorize = knowledge_graph.authorize_graph_write

        async def overlap(db, vault_id, user_id):
            if manual_has_order.is_set():
                review_waiting.set()
                await authorize(db, vault_id, user_id)
            else:
                await authorize(db, vault_id, user_id)
                manual_has_order.set()
                await asyncio.wait_for(review_waiting.wait(), 1.5)

        monkeypatch.setattr(knowledge_graph, "authorize_graph_write", overlap)
        async with asyncio.TaskGroup() as tasks:
            manual = tasks.create_task(owner.post(edge_path, json=relation(*pages[:2])))
            await asyncio.wait_for(manual_has_order.wait(), 1.5)
            review = tasks.create_task(owner.post(f"/api/v1/synix/review-actions/{proposal.id}/decision",
                json={"decision": "accepted", "expected_revision": revision}))

        assert manual.result().status_code == 201, manual.result().text
        assert review.result().status_code == 200, review.result().text
        approved_id = review.result().json()["created_entity_id"]
        graph = await owner.get(f"/api/v1/vaults/{vault}/connected-graph")
        assert graph.status_code == 200, graph.text
        assert {(item["source"]["id"], item["target"]["id"]) for item in graph.json()["links"]} == {
            tuple(pages[:2]), tuple(pages[2:]),
        }
        assert approved_id != manual.result().json()["id"]


@pytest.mark.anyio
async def test_graph_distinguishes_manual_and_canvas_links_and_masks_retired_endpoints():
    actor, vault, token = await account()
    _, _, other_token = await account()
    _, _, locked_token = await account(unlocked=False)
    route = f"/api/v1/vaults/{vault}/connected-graph"
    async with browser(token) as owner, browser(other_token) as foreign, browser(locked_token) as locked:
        record = await page_record(owner, vault, "Canonical apparatus record")
        result = await owner.post(f"/api/v1/vaults/{vault}/pages", json={"title": "Calibration methods"})
        assert result.status_code == 201, result.text
        page = UUID(result.json()["id"])
        result = await owner.post(f"/api/v1/vaults/{vault}/canvases", json={"title": "Optics relationships"})
        assert result.status_code == 201, result.text
        canvas = UUID(result.json()["id"])
        payload = json.dumps({"pageId": str(record)})
        async with rls_session(actor) as db:
            db.add_all([reference(canvas, payload), reference(canvas, payload)])
            await db.commit()
        edge = await owner.post(f"/api/v1/vaults/{vault}/graph-edges", json={
            "source_entity_type": "page", "source_entity_id": str(page),
            "target_entity_type": "page", "target_entity_id": str(record), "edge_type": "references",
        })
        assert edge.status_code == 201, edge.text
        params = {"anchor_kind": "page", "anchor_id": str(record)}
        graph = await owner.get(route, params=params)
        assert graph.status_code == 200, graph.text
        assert graph.headers["cache-control"] == "private, no-store"
        value = graph.json()
        assert value["partial"] is False
        assert {(node["kind"], node["id"], node["title"]) for node in value["nodes"]} == {
            ("page", str(record), "Canonical apparatus record"), ("page", str(page), "Calibration methods"),
            ("canvas", str(canvas), "Optics relationships"),
        }
        assert len(value["links"]) == 2
        assert {item["origin"] for item in value["links"]} == {"authored", "canvas_reference"}
        derived = next(item for item in value["links"] if item["origin"] == "canvas_reference")
        assert derived["source"] == {"kind": "canvas", "id": str(canvas)}
        assert derived["revision"] is None
        assert next(item for item in value["links"] if item["origin"] == "authored")["revision"] == edge.json()["hlc_timestamp"]
        path_query = [("source_kind", "canvas"), ("source_id", str(canvas)), ("target_kind", "page"),
                      ("target_id", str(page)), ("kinds", "canvas"), ("kinds", "page"), ("relations", "references")]
        path = await owner.get(f"{route}/path", params=path_query)
        assert path.status_code == 200 and path.headers["cache-control"] == "private, no-store", path.text
        assert [node["id"] for node in path.json()["nodes"]] == [str(canvas), str(record), str(page)]
        assert [item["origin"] for item in path.json()["links"]] == ["canvas_reference", "authored"]
        assert path.json()["links"][1]["source"]["id"] == str(page)
        no_path = {"nodes": [], "links": []}
        filtered = [(key, "blocks" if key == "relations" else val) for key, val in path_query]
        assert (await owner.get(f"{route}/path", params=filtered)).json() == no_path
        missing = [(key, str(uuid4()) if key == "target_id" else val) for key, val in path_query]
        assert (await owner.get(f"{route}/path", params=missing)).json() == no_path
        assert (await foreign.get(f"{route}/path", params=path_query)).status_code == 404
        assert (await locked.get(f"{route}/path", params=path_query)).status_code == 423
        invalid = [(key, "hidden-kind" if key == "target_kind" else val) for key, val in path_query]
        rejected = await owner.get(f"{route}/path", params=invalid)
        assert rejected.status_code == 422 and "hidden-kind" not in rejected.text
        assert (await owner.get(f"{route}/nodes/canvas/{canvas}")).json()["title"] == "Optics relationships"
        refused = await foreign.get(route, params=params)
        assert refused.status_code == 404 and "Canonical apparatus" not in refused.text
        assert (await locked.get(route, params=params)).status_code == 423
        assert (await owner.delete(f"/api/v1/pages/{record}")).status_code == 204
        after = await owner.get(f"{route}/path", params=path_query)
        assert after.status_code == 200 and after.json() == no_path, after.text
        assert (await owner.get(route, params=params)).status_code == 404
        value = (await owner.get(route)).json()
        assert value["links"] == []
        assert str(record) not in {node["id"] for node in value["nodes"]}


@pytest.mark.anyio
async def test_graph_bounds_an_owned_high_fanout_and_keeps_the_selected_anchor():
    actor, vault, token = await account()
    route = f"/api/v1/vaults/{vault}/connected-graph"
    async with browser(token) as owner:
        result = await owner.post(f"/api/v1/vaults/{vault}/canvases", json={"title": "Large optics map"})
        assert result.status_code == 201, result.text
        canvas = UUID(result.json()["id"])
        async with rls_session(actor) as db:
            pages = [Page(vault_id=vault, title=f"Synthetic source {index}", hlc_timestamp=generate_server_hlc())
                     for index in range(304)]
            db.add_all(pages)
            await db.flush()
            db.add_all([reference(canvas, json.dumps({"pageId": str(page.id)})) for page in pages])
            await db.commit()
        response = await owner.get(route, params={"anchor_kind": "canvas", "anchor_id": str(canvas)})
        assert response.status_code == 200, response.text
        graph = response.json()
        assert graph["partial"] is True
        assert len(graph["nodes"]) == 256 and len(graph["links"]) == 255
        assert graph["nodes"][0]["id"] == str(canvas)
        ids = {node["id"] for node in graph["nodes"]}
        assert all(edge["target"]["id"] in ids and edge["source"]["id"] in ids for edge in graph["links"])

        chosen = str(pages[0].id)
        targets = await owner.get(f"{route}/targets", params={
            "source_kind": "page", "source_id": chosen, "target_kind": "page",
        })
        assert targets.status_code == 200, targets.text
        assert targets.headers["cache-control"] == "private, no-store"
        assert targets.json()["partial"] is True
        assert len(targets.json()["items"]) == 50
        assert all(item["id"] != chosen for item in targets.json()["items"])
        result = await owner.get(f"{route}/targets", params={
            "source_kind": "page", "source_id": chosen, "target_kind": "page", "query": "Synthetic source 303",
        })
        assert result.json() == {"items": [
            {"kind": "page", "id": str(pages[303].id), "title": "Synthetic source 303"}
        ], "partial": False}


@pytest.mark.anyio
async def test_ordinary_graph_mutations_hold_current_endpoints_and_exact_removal_revision():
    _, vault, token = await account()
    _, foreign_vault, foreign_token = await account()
    edge_path = f"/api/v1/vaults/{vault}/graph-edges"
    pages = f"/api/v1/vaults/{vault}/pages"

    async with browser(token) as owner, browser(foreign_token) as foreign:
        source = (await owner.post(pages, json={"title": "Calibration title"})).json()["id"]
        target = (await owner.post(pages, json={"title": "Mirror orientation"})).json()["id"]
        outside = (await foreign.post(f"/api/v1/vaults/{foreign_vault}/pages", json={"title": "Private source"})).json()["id"]
        collection, record = uuid4(), uuid4()
        records = collection_path(vault, collection)
        assert (await owner.put(records, json=operation(name="Measurements"))).status_code == 200
        assert (await owner.put(f"{records}/records/{record}", json=operation(title="Archived reference", expected_schema_revision=1))).status_code == 200
        archived = await owner.post(f"{records}/lifecycle", json=operation(expected_revision=1, is_deleted=True))
        assert archived.status_code == 200, archived.text
        relation = {"source_entity_type": "page", "source_entity_id": source,
                    "target_entity_type": "page", "target_entity_id": target, "edge_type": "references"}

        async def sync_edge(payload, *, expected=None, deleting=False, identity=None):
            return await owner.post("/api/v1/sync/push", json={"items": [{
                "id": str(uuid4()), "entity_type": "knowledge_graph_edge", "entity_id": identity or str(uuid4()),
                "operation": "DELETE" if deleting else "UPSERT", "hlc_timestamp": generate_server_hlc(),
                "expected_hlc": expected, "payload": {"vault_id": str(vault), "is_deleted": deleting, **payload},
            }]})

        for retired in (outside, str(record)):
            invalid = {**relation, "target_entity_id": retired}
            assert (await owner.post(edge_path, json=invalid)).status_code == 404
            refused = await sync_edge(invalid)
            assert refused.status_code == 200 and refused.json()["accepted"] == 0
            assert len(refused.json()["rejected"]) == 1

        created = await owner.post(edge_path, json=relation)
        assert created.status_code == 201, created.text
        edge = created.json()
        path = f"/api/v1/graph-edges/{edge['id']}"
        assert (await owner.delete(path)).status_code == 428
        changed = await owner.patch(path, params={"expected_hlc": edge["hlc_timestamp"]}, json={"notes": "Current orientation"})
        assert changed.status_code == 200, changed.text
        stale = await sync_edge(relation, expected=edge["hlc_timestamp"], deleting=True, identity=edge["id"])
        assert stale.status_code == 200 and stale.json()["accepted"] == 0
        assert "revision conflict" in stale.json()["rejected"][0]["reason"]
        assert (await owner.delete(path, params={"expected_hlc": edge["hlc_timestamp"]})).status_code == 409
        listed = await owner.get(edge_path)
        assert listed.json()[0]["hlc_timestamp"] == changed.json()["hlc_timestamp"]
        assert (await owner.delete(f"/api/v1/pages/{target}")).status_code == 204
        refused = await sync_edge(relation)
        assert refused.status_code == 200 and refused.json()["accepted"] == 0
