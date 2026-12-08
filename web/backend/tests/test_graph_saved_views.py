"""Private saved Graph filters remain separate from graph contents and permissions."""
from uuid import uuid4

import pytest
from sqlalchemy import text

from backend.db.models import GraphSavedView
from backend.tests.conftest import rls_session
from backend.tests.test_databank_collections import account, anyio_backend, browser  # noqa: F401


@pytest.mark.anyio
async def test_saved_view_receipt_and_archival_are_owner_scoped():
    actor, vault, token = await account()
    outsider, other_vault, other_token = await account()
    _, _, locked_token = await account(unlocked=False)
    views = f"/api/v1/vaults/{vault}/connected-graph/views"
    identity = uuid4()
    path = f"{views}/{identity}"
    settings = {"mode": "list", "kinds": ["page", "canvas", "page"], "relations": ["references"]}
    request = {"name": "  Bench graph  ", "settings": settings}
    async with browser(token) as owner, browser(other_token) as other, browser(locked_token) as locked:
        assert (await owner.get(views)).json() == []
        denied = await owner.put(path, json={**request, "settings": {**settings, "target_id": str(uuid4())}})
        assert denied.status_code == 422 and "target_id" not in denied.text
        assert (await owner.put(path, json={**request, "name": "Bench\0graph"})).status_code == 422
        assert (await owner.get(path)).status_code == 404
        saved = await owner.put(path, json=request)
        assert saved.status_code == 200 and saved.headers["cache-control"] == "private, no-store", saved.text
        assert saved.json() == {"id": str(identity), "archived": False, "name": "Bench graph",
                                "settings": {**settings, "kinds": ["canvas", "page"]}}
        replay = await owner.put(path, json={"name": "Bench graph", "settings": saved.json()["settings"]})
        assert replay.json() == saved.json()
        assert (await owner.put(path, json={**request, "name": "Overwritten"})).status_code == 409
        assert (await owner.put(f"{views}/{uuid4()}", json=request)).status_code == 409
        assert (await other.get(path)).status_code == 404
        assert (await other.get(f"/api/v1/vaults/{other_vault}/connected-graph/views/{identity}")).status_code == 404
        assert (await other.put(f"{path}/archive")).status_code == 404
        assert (await locked.get(path)).status_code == 423
        assert (await owner.get(views)).json() == [saved.json()]

        removed = await owner.put(f"{path}/archive")
        assert removed.status_code == 200 and removed.json() == {**saved.json(), "archived": True}
        assert (await owner.put(f"{path}/archive")).json() == removed.json()
        assert (await owner.put(path, json=request)).json() == removed.json()
        assert (await owner.get(path)).json() == removed.json()
        assert (await owner.get(views)).json() == []

    async with rls_session(actor) as db:
        row = await db.get(GraphSavedView, (actor, vault, identity))
        assert row is not None and row.archived_at is not None
        privileges = (await db.execute(text(
            "SELECT has_column_privilege(current_user,'graph_saved_view','name','UPDATE'), "
            "has_column_privilege(current_user,'graph_saved_view','archived_at','UPDATE'), "
            "has_table_privilege(current_user,'graph_saved_view','DELETE')"
        ))).one()
        assert tuple(privileges) == (False, True, False)
    async with rls_session(outsider) as db:
        assert await db.get(GraphSavedView, (actor, vault, identity)) is None
