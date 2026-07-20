"""16B.4 — Sync stress & edge-case tests.

Covers:
  1. 200-entity batch push (no duplicates)
  2. HLC last-write-wins causality (concurrent update, lower HLC loses)
  3. Offline/online roundtrip (push 50 entities, pull with since_hlc)
  4. Clock-drift rejection (400 CLOCK_DRIFT when client HLC > server + 5 min)
  5. Tombstone propagation (soft-delete via sync push, verified on pull)

All tests use Tag entities (vault_id FK, no deep dependency chain).
Setup pattern: user inserted directly into DB; vault created via REST API.

Run with: pytest backend/tests/test_sync_stress.py -v
"""
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from jose import jwt
from sqlmodel import select
from sqlalchemy import text

workspace_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(workspace_root))

from dotenv import load_dotenv

load_dotenv(workspace_root / ".env")

from backend.config import settings
from backend.db.models import Quest, QuestAttachment, SynixConversation, User, Vault
from backend.db.session import AsyncSessionLocal
from backend.main import app
from backend.sync_utils import generate_server_hlc

pytestmark = pytest.mark.anyio

JWT_ALGORITHM = "HS256"
PUSH_URL = "/api/v1/sync/push"
PULL_URL = "/api/v1/sync/pull"
VAULTS_URL = "/api/v1/vaults/"




# ── helpers ─────────────────────────────────────────────────────────────────

def _make_token(user_id: UUID) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=15)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=JWT_ALGORITHM)


def _hlc(ms_offset: int = 0) -> str:
    """Generate an HLC string relative to the current wall-clock time."""
    ms = int(time.time() * 1000) + ms_offset
    return f"{ms:013d}:000000:{uuid4().hex}"


def _tag_item(
    tag_id: UUID,
    vault_id: UUID,
    name: str,
    hlc: str,
    is_deleted: bool = False,
) -> dict:
    return {
        "id": str(uuid4()),
        "entity_type": "tag",
        "entity_id": str(tag_id),
        "operation": "DELETE" if is_deleted else "UPSERT",
        "hlc_timestamp": hlc,
        "payload": {
            "vault_id": str(vault_id),
            "name": name,
            "color": None,
            "icon_emoji": None,
            "is_deleted": is_deleted,
            "hlc_timestamp": hlc,
        },
    }


async def test_generate_server_hlc_uses_inv4_zero_padded_format():
    """Server-created rows must use the canonical HLC shape."""
    hlc = generate_server_hlc()
    ms, counter, node_id = hlc.split(":", 2)
    assert len(ms) == 13
    assert ms.isdigit()
    assert len(counter) == 6
    assert counter.isdigit()
    assert node_id


async def _setup_user_and_vault(
    client: httpx.AsyncClient,
) -> tuple[UUID, UUID, str]:
    """Insert a new user directly and create a cloud vault via the REST API.

    Accepts an already-open AsyncClient (caller owns its lifecycle).
    Returns (user_id, vault_id, token).
    """
    user_id = uuid4()
    async with AsyncSessionLocal() as session:
        session.add(
            User(
                id=user_id,
                email=f"{user_id}@sync-stress.test",
                google_oauth_id=f"g-stress-{user_id}",
                name="Sync Stress Test User",
            )
        )
        await session.commit()

    token = _make_token(user_id)
    vault_resp = await client.post(
        VAULTS_URL,
        json={"name": "stress-vault", "vault_type": "cloud"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert vault_resp.status_code == 201, vault_resp.text
    vault_id = UUID(vault_resp.json()["id"])

    return user_id, vault_id, token


# ── test 1: 200-entity batch push ───────────────────────────────────────────

async def test_push_200_entities_no_duplicates():
    """Push 200 tag entities in a single batch; pull must return exactly 200."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        _user_id, vault_id, token = await _setup_user_and_vault(client)

        tag_ids = [uuid4() for _ in range(200)]
        hlc_base = _hlc()
        items = [
            _tag_item(tid, vault_id, f"stress-tag-{i}", hlc_base)
            for i, tid in enumerate(tag_ids)
        ]

        push_resp = await client.post(
            PUSH_URL,
            json={"items": items},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert push_resp.status_code == 200
        assert push_resp.json()["status"] == "ok"

        pull_resp = await client.get(
            PULL_URL,
            headers={"Authorization": f"Bearer {token}"},
        )

    assert pull_resp.status_code == 200
    our_ids = {str(tid) for tid in tag_ids}
    pulled_tags = [
        t for t in (pull_resp.json().get("tags") or []) if t["id"] in our_ids
    ]
    assert len(pulled_tags) == 200, f"Expected 200 tags, got {len(pulled_tags)}"
    assert len({t["id"] for t in pulled_tags}) == 200, "Duplicate tag IDs in pull response"


# ── test 2: HLC last-write-wins ──────────────────────────────────────────────

async def test_push_unknown_quest_delete_tombstone_is_ignored():
    """Deleting a local-only quest must not make sync create an incomplete row."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        _user_id, _vault_id, token = await _setup_user_and_vault(client)
        quest_id = uuid4()
        hlc = _hlc()

        push_resp = await client.post(
            PUSH_URL,
            json={
                "items": [
                    {
                        "id": str(uuid4()),
                        "entity_type": "quest",
                        "entity_id": str(quest_id),
                        "operation": "DELETE",
                        "hlc_timestamp": hlc,
                        "payload": {
                            "id": str(quest_id),
                            "hlc_timestamp": hlc,
                            "is_deleted": True,
                        },
                    }
                ]
            },
            headers={"Authorization": f"Bearer {token}"},
        )

    assert push_resp.status_code == 200
    assert push_resp.json()["status"] == "ok"

    async with AsyncSessionLocal() as session:
        db_quest = (await session.execute(select(Quest).where(Quest.id == quest_id))).scalar_one_or_none()
    assert db_quest is None


async def test_push_quarantines_invalid_user_owned_item_and_applies_valid_item():
    """A stale local-only record must not poison the entire cloud sync batch."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        user_id, vault_id, token = await _setup_user_and_vault(client)
        invalid_conversation_id = uuid4()
        valid_tag_id = uuid4()
        invalid_outbox_id = uuid4()
        valid_outbox_id = uuid4()
        hlc = _hlc()

        push_resp = await client.post(
            PUSH_URL,
            json={
                "items": [
                    {
                        "id": str(invalid_outbox_id),
                        "entity_type": "synix_conversation",
                        "entity_id": str(invalid_conversation_id),
                        "operation": "UPSERT",
                        "hlc_timestamp": hlc,
                        "payload": {
                            "user_id": "local-dev-user",
                            "title": "Local-only conversation",
                            "model_id": "local-model",
                        },
                    },
                    {
                        **_tag_item(valid_tag_id, vault_id, "valid-after-rejection", hlc),
                        "id": str(valid_outbox_id),
                    },
                ]
            },
            headers={"Authorization": f"Bearer {token}"},
        )

    assert push_resp.status_code == 200, push_resp.text
    body = push_resp.json()
    assert body["status"] == "ok"
    assert body["accepted"] == 1
    assert body["rejected"] == [
        {
            "outbox_id": str(invalid_outbox_id),
            "entity_type": "synix_conversation",
            "entity_id": str(invalid_conversation_id),
            "reason": "invalid user_id",
        }
    ]

    async with AsyncSessionLocal() as session:
        await session.execute(
            text("SELECT set_config('app.current_user_id', :uid, false)"),
            {"uid": str(user_id)},
        )
        invalid_conversation = (
            await session.execute(
                select(SynixConversation).where(SynixConversation.id == invalid_conversation_id)
            )
        ).scalar_one_or_none()
        valid_tag_count = (
            await session.execute(
                text("SELECT COUNT(*) FROM tag WHERE id = :tag_id"),
                {"tag_id": str(valid_tag_id)},
            )
        ).scalar_one()

    assert invalid_conversation is None
    assert valid_tag_count == 1


async def test_push_rejects_device_only_local_vault():
    """A local vault must never cross the cloud sync boundary."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        user_id, _vault_id, token = await _setup_user_and_vault(client)
        local_vault_id = uuid4()
        outbox_id = uuid4()
        hlc = _hlc()

        push_resp = await client.post(
            PUSH_URL,
            json={
                "items": [
                    {
                        "id": str(outbox_id),
                        "entity_type": "vault",
                        "entity_id": str(local_vault_id),
                        "operation": "UPSERT",
                        "hlc_timestamp": hlc,
                        "payload": {
                            "user_id": str(user_id),
                            "name": "Never upload",
                            "vault_type": "local",
                            "hlc_timestamp": hlc,
                        },
                    }
                ]
            },
            headers={"Authorization": f"Bearer {token}"},
        )

    assert push_resp.status_code == 200, push_resp.text
    assert push_resp.json()["rejected"] == [
        {
            "outbox_id": str(outbox_id),
            "entity_type": "vault",
            "entity_id": str(local_vault_id),
            "reason": "local vaults are device-only and cannot sync",
        }
    ]
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("SELECT set_config('app.current_user_id', :uid, false)"),
            {"uid": str(user_id)},
        )
        stored = (
            await session.execute(select(Vault).where(Vault.id == local_vault_id))
        ).scalar_one_or_none()
    assert stored is None


async def test_hlc_causality_last_write_wins():
    """Push a tag with HLC T+1000, then push the same tag with HLC T-1000.
    The pull must return the T+1000 state ('winner'), not the stale write."""
    tag_id = uuid4()
    hlc_high = _hlc(ms_offset=1000)
    hlc_low = _hlc(ms_offset=-1000)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        _user_id, vault_id, token = await _setup_user_and_vault(client)

        resp1 = await client.post(
            PUSH_URL,
            json={"items": [_tag_item(tag_id, vault_id, "winner", hlc_high)]},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp1.status_code == 200

        resp2 = await client.post(
            PUSH_URL,
            json={"items": [_tag_item(tag_id, vault_id, "loser", hlc_low)]},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp2.status_code == 200

        pull_resp = await client.get(
            PULL_URL,
            headers={"Authorization": f"Bearer {token}"},
        )

    assert pull_resp.status_code == 200
    our_tag = next(
        (t for t in (pull_resp.json().get("tags") or []) if t["id"] == str(tag_id)),
        None,
    )
    assert our_tag is not None, "Tag not found in pull response"
    assert our_tag["name"] == "winner", (
        f"LWW violated: expected 'winner', got '{our_tag['name']}'"
    )


# ── test 3: offline/online roundtrip ────────────────────────────────────────

async def test_offline_online_roundtrip_50_entities():
    """Simulate offline writes: push 50 tags, then pull with since_hlc set to
    a baseline just before the push.  All 50 must appear in the delta pull."""
    baseline_hlc = _hlc(ms_offset=-2000)

    tag_ids = [uuid4() for _ in range(50)]
    hlc_ts = _hlc()

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        _user_id, vault_id, token = await _setup_user_and_vault(client)

        items = [
            _tag_item(tid, vault_id, f"offline-tag-{i}", hlc_ts)
            for i, tid in enumerate(tag_ids)
        ]

        push_resp = await client.post(
            PUSH_URL,
            json={"items": items},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert push_resp.status_code == 200

        pull_resp = await client.get(
            PULL_URL,
            params={"since_hlc": baseline_hlc},
            headers={"Authorization": f"Bearer {token}"},
        )

    assert pull_resp.status_code == 200
    our_ids = {str(tid) for tid in tag_ids}
    returned = [
        t for t in (pull_resp.json().get("tags") or []) if t["id"] in our_ids
    ]
    assert len(returned) == 50, (
        f"Expected 50 offline tags in delta pull, got {len(returned)}"
    )


# ── test 4: clock drift rejection ───────────────────────────────────────────

async def test_pull_returns_quest_attachments_and_synix_conversations():
    """S15-B fields must be emitted by backend pull so desktop can persist them."""
    baseline_hlc = f"{int(time.time() * 1000) - 2000:013d}:000000:baseline"

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        user_id, vault_id, token = await _setup_user_and_vault(client)

        async with AsyncSessionLocal() as session:
            await session.execute(
                text("SELECT set_config('app.current_user_id', :uid, false)"),
                {"uid": str(user_id)},
            )
            quest = Quest(
                vault_id=vault_id,
                title="Sync attachment parent",
                ordering_index="a0",
                hlc_timestamp=generate_server_hlc(),
            )
            conversation = SynixConversation(
                user_id=user_id,
                title="S15-C Sync Chat",
                model_id="gemma-test",
                system_prompt="Use local context.",
                hlc_timestamp=generate_server_hlc(),
            )
            session.add(quest)
            session.add(conversation)
            await session.flush()

            attachment = QuestAttachment(
                quest_id=quest.id,
                user_id=user_id,
                filename="launch-checklist.md",
                mime_type="text/markdown",
                size_bytes=128,
                storage_key=f"r2://attachments/{quest.id}/launch-checklist.md",
                upload_status="cloud_r2",
                hlc_timestamp=generate_server_hlc(),
            )
            session.add(attachment)
            await session.commit()

            quest_id = str(quest.id)
            attachment_id = str(attachment.id)
            conversation_id = str(conversation.id)

        pull_resp = await client.get(
            PULL_URL,
            params={"since_hlc": baseline_hlc},
            headers={"Authorization": f"Bearer {token}"},
        )

    assert pull_resp.status_code == 200, pull_resp.text
    body = pull_resp.json()

    pulled_quest = next(
        (item for item in (body.get("quests") or []) if item["id"] == quest_id),
        None,
    )
    assert pulled_quest is not None

    pulled_attachment = next(
        (item for item in (body.get("quest_attachments") or []) if item["id"] == attachment_id),
        None,
    )
    assert pulled_attachment is not None
    assert pulled_attachment["quest_id"] == quest_id
    assert pulled_attachment["filename"] == "launch-checklist.md"
    assert pulled_attachment["upload_status"] == "cloud_r2"

    pulled_conversation = next(
        (item for item in (body.get("synix_conversations") or []) if item["id"] == conversation_id),
        None,
    )
    assert pulled_conversation is not None
    assert pulled_conversation["title"] == "S15-C Sync Chat"
    assert pulled_conversation["system_prompt"] == "Use local context."


async def test_clock_drift_rejected():
    """HLC timestamp more than 5 minutes ahead of server must be rejected with
    HTTP 400 and error code CLOCK_DRIFT."""
    # 400,001 ms > MAX_CLOCK_DRIFT_MS (300,000 ms)
    drifted_hlc = _hlc(ms_offset=400_001)
    tag_id = uuid4()

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        _user_id, vault_id, token = await _setup_user_and_vault(client)

        push_resp = await client.post(
            PUSH_URL,
            json={"items": [_tag_item(tag_id, vault_id, "drifted", drifted_hlc)]},
            headers={"Authorization": f"Bearer {token}"},
        )

    assert push_resp.status_code == 400
    detail = push_resp.json().get("detail", {})
    assert detail.get("error") == "CLOCK_DRIFT", (
        f"Expected CLOCK_DRIFT error, got: {push_resp.json()}"
    )


# ── test 5: tombstone propagation ────────────────────────────────────────────

async def test_tombstone_propagation():
    """Push a live tag, then push a tombstone for the same entity (is_deleted=True,
    higher HLC).  Pull must return the entity with is_deleted=True."""
    tag_id = uuid4()
    hlc_create = _hlc(ms_offset=-500)
    hlc_delete = _hlc()

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        _user_id, vault_id, token = await _setup_user_and_vault(client)

        alive_item = _tag_item(tag_id, vault_id, "will-be-deleted", hlc_create)
        tombstone_item = _tag_item(tag_id, vault_id, "will-be-deleted", hlc_delete, is_deleted=True)

        resp1 = await client.post(
            PUSH_URL,
            json={"items": [alive_item]},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp1.status_code == 200

        resp2 = await client.post(
            PUSH_URL,
            json={"items": [tombstone_item]},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp2.status_code == 200

        pull_resp = await client.get(
            PULL_URL,
            headers={"Authorization": f"Bearer {token}"},
        )

    assert pull_resp.status_code == 200
    our_tag = next(
        (t for t in (pull_resp.json().get("tags") or []) if t["id"] == str(tag_id)),
        None,
    )
    assert our_tag is not None, "Tag not found in pull response"
    assert our_tag["is_deleted"] is True, (
        f"Tombstone not propagated: expected is_deleted=True, got {our_tag['is_deleted']}"
    )


# ── test 6: HLC counter string-comparison edge case ─────────────────────────

async def test_hlc_string_comparison_edge_case():
    """BUG-P2-04: push tag with counter=5, then with counter=1000.

    String comparison '5' > '1000' lexicographically (wrong), but numeric
    comparison 5 < 1000 (correct). The push endpoint must use hlc_compare
    (numeric) so the counter=1000 version wins.
    """
    tag_id = uuid4()
    ms_now = int(time.time() * 1000)
    node = uuid4().hex
    # counter=5: string comparison would make '5' > '1000', so it could (wrongly) win
    hlc_low_counter = f"{ms_now}:5:{node}"
    # counter=1000: genuinely higher logical counter — must win
    hlc_high_counter = f"{ms_now}:1000:{node}"

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        _user_id, vault_id, token = await _setup_user_and_vault(client)

        # Push counter=5 first
        resp1 = await client.post(
            PUSH_URL,
            json={"items": [_tag_item(tag_id, vault_id, "name-low", hlc_low_counter)]},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp1.status_code == 200

        # Push counter=1000 — must overwrite
        resp2 = await client.post(
            PUSH_URL,
            json={"items": [_tag_item(tag_id, vault_id, "name-high", hlc_high_counter)]},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp2.status_code == 200

        pull_resp = await client.get(
            PULL_URL,
            headers={"Authorization": f"Bearer {token}"},
        )

    assert pull_resp.status_code == 200
    our_tag = next(
        (t for t in (pull_resp.json().get("tags") or []) if t["id"] == str(tag_id)),
        None,
    )
    assert our_tag is not None, "Tag not found in pull response"
    assert our_tag["name"] == "name-high", (
        f"HLC counter comparison failed: expected 'name-high' (counter=1000 wins), "
        f"got '{our_tag['name']}'"
    )
