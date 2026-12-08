"""Exercise template insertions with current Vault authority and original receipts."""
import json
from uuid import uuid4

import pytest

from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401


def intent(preview, identifier="research-notes"):
    template = next(choice for choice in preview["choices"] if choice["id"] == identifier)
    tail = preview["order_ranks"][-1] if preview["order_ranks"] else ""
    ranks = [f"{tail}z{index:02d}" for index in range(len(template["blocks"]))]
    return {"template_id": identifier, "source_stamp": preview["source_stamp"],
            "catalog_revision": preview["catalog_revision"], "ranks": ranks}


@pytest.mark.anyio
async def test_template_preview_is_current_and_deliberate_copies_are_independent():
    _, vault, token = await account()
    _, _, foreign_token = await account()
    _, _, locked_token = await account(unlocked=False)
    origin = f"/api/v1/vaults/{vault}"
    async with browser(token) as owner, browser(foreign_token) as foreign, browser(locked_token) as locked:
        created = await owner.post(f"{origin}/pages", json={"title": "Optics planning"})
        assert created.status_code == 201, created.text
        page_id = created.json()["id"]
        page = f"/api/v1/pages/{page_id}"
        template_path = f"{origin}/pages/{page_id}/template-insert"
        target = f"{template_path}/{uuid4()}"
        preview = await owner.get(template_path)
        assert preview.status_code == 200 and preview.headers["cache-control"] == "private, no-store"
        assert preview.json()["title"] == "Optics planning"
        old = intent(preview.json())
        assert (await foreign.get(template_path)).status_code == 404
        assert (await locked.get(template_path)).status_code == 423
        changed = await owner.patch(page, json={"exclude_from_ai": True})
        assert changed.status_code == 200, changed.text
        assert (await owner.put(target, json=old)).status_code == 409
        assert (await owner.get(target)).status_code == 404
        before_block_change = intent((await owner.get(template_path)).json())
        added = await owner.post(f"{page}/blocks", json={"block_type": "text", "content": "Concurrent block",
                                                          "ordering_index": "Z0"})
        assert added.status_code == 201, added.text
        assert (await owner.put(target, json=before_block_change)).status_code == 409
        assert (await owner.get(target)).status_code == 404
        before = (await owner.get(page)).json()["blocks"]
        fresh = intent((await owner.get(template_path)).json())
        duplicate_rank = {**fresh, "ranks": [fresh["ranks"][0]] * len(fresh["ranks"])}
        assert (await owner.put(target, json=duplicate_rank)).status_code == 422
        assert (await owner.get(page)).json()["blocks"] == before

        accepted = await owner.put(target, json=fresh)
        assert accepted.status_code == 200, accepted.text
        assert (await owner.get(target)).json() == accepted.json()
        assert (await owner.put(target, json=fresh)).json() == accepted.json()
        assert (await owner.put(target, json={**fresh, "ranks": fresh["ranks"][::-1]})).status_code == 409
        assert (await foreign.get(target)).status_code == 404
        first = await owner.get(page)
        first_blocks = first.json()["blocks"][len(before):]
        assert len(first_blocks) == len(fresh["ranks"])
        assert json.loads(first_blocks[0]["content"])["content"][0]["content"][0]["text"] == "Research Notes"
        assert first.json()["page"]["exclude_from_ai"] is True

        second = intent((await owner.get(template_path)).json())
        assert (await owner.put(f"{template_path}/{uuid4()}", json=second)).status_code == 200
        after = (await owner.get(page)).json()["blocks"]
        groups = after[len(before):]
        assert len(groups) == 2 * len(fresh["ranks"])
        assert groups[0]["id"] != groups[len(fresh["ranks"])]["id"]
        assert groups[0]["content"] == groups[len(fresh["ranks"])]["content"]
        assert (await owner.get(f"{origin}/connected-graph")).json()["links"] == []
        assert (await owner.delete(page)).status_code == 204
        assert (await owner.get(template_path)).status_code == 404
        assert (await owner.get(target)).json() == accepted.json()
