"""Both directions of a filing link use current authorized Cloud endpoints."""
from uuid import uuid4

import pytest

from backend.tests.test_databank_collections import account, anyio_backend, browser, operation  # noqa: F401


@pytest.mark.anyio
async def test_capture_provenance_resolves_both_endpoints_and_masks_retired_sources():
    _, vault, token = await account()
    _, _, foreign_token = await account()
    _, _, locked_token = await account(unlocked=False)
    root = f"/api/v1/vaults/{vault}/databank"
    async with browser(token) as owner, browser(foreign_token) as foreign, browser(locked_token) as locked:
        capture = await owner.post("/api/v1/captures", json={
            "vault_id": str(vault), "title": "Bench source", "body": "Private observation content",
        })
        assert capture.status_code == 201, capture.text
        source = capture.json()
        destination = f"{root}/provenance/captures/{source['id']}"
        links = []
        for collection_name, disposition in (("Observations", "keep"), ("Reviewed notes", "archive")):
            collection, page = str(uuid4()), str(uuid4())
            collection_path = f"{root}/collections/{collection}"
            assert (await owner.put(collection_path, json=operation(name=collection_name))).status_code == 200
            filed = await owner.put(f"{collection_path}/records/{page}/from-capture", json=operation(
                capture_id=source["id"], expected_capture_revision=source["hlc_timestamp"], expected_schema_revision=1,
                title=f"Filed {collection_name}", disposition=disposition,
            ))
            assert filed.status_code == 200, filed.text
            link = {"page_id": page, "page_title": f"Filed {collection_name}", "collection_id": collection,
                    "collection_name": collection_name}
            links.append(link)
            context = await owner.get(f"{root}/provenance/pages/{page}")
            assert context.status_code == 200 and context.headers["cache-control"] == "private, no-store"
            assert context.json() == {**link, "source": {"id": source["id"], "title": source["title"],
                                                        "disposition": disposition, "archived": False}}
            exact = await owner.get(destination, params={"page_id": page})
            assert exact.json() == {"records": [link], "after": None}
            assert (await foreign.get(f"{root}/provenance/pages/{page}")).status_code == 404
        current = await owner.get(destination)
        assert current.status_code == 200 and current.headers["cache-control"] == "private, no-store"
        assert current.json() == {"records": sorted(links, key=lambda link: link["page_id"]), "after": None}
        assert (await foreign.get(destination)).status_code == 404
        assert (await locked.get(destination)).status_code == 423

        retired = links[0]
        archive = await owner.post(f"{root}/collections/{retired['collection_id']}/lifecycle",
                                   json=operation(expected_revision=1, is_deleted=True))
        assert archive.status_code == 200, archive.text
        retired_page = f"{root}/provenance/pages/{retired['page_id']}"
        assert (await owner.get(retired_page)).status_code == 404
        assert (await owner.get(destination, params={"page_id": retired["page_id"]})).json() == {"records": [], "after": None}
        kept = links[1]
        assert (await owner.get(destination)).json() == {"records": [kept], "after": None}

        assert (await owner.delete(f"/api/v1/captures/{source['id']}")).status_code == 204
        retained_page = await owner.get(f"{root}/provenance/pages/{kept['page_id']}")
        assert retained_page.json() == {**kept, "source": None}
        assert str(source["id"]) not in retained_page.text
        assert (await owner.get(destination)).json() == {"records": [], "after": None}
