"""Atomic filing/receipt evidence against disposable RLS-enforced PostgreSQL."""
import asyncio
import copy
import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlmodel import select

from backend.config import settings
from backend.db.models import Block, BrowserOperationReceipt, CaptureFiling, CaptureItem, Page, Quest, User, Vault
from backend.main import app
from backend.security.auth import get_current_user_id
from conftest import rls_session
from test_capture_restore import account, saved_capture
from backend.tests.test_cloud_exports import review_and_get
from backend.tests.test_databank_collections import account as web_account, browser
from backend.tests.test_web_vault_roles import grant

pytestmark = pytest.mark.anyio


@pytest.mark.parametrize('target_type', ['page', 'quest'])
async def test_native_sqlite_outbox_fixture_uses_the_atomic_filing_contract(account, monkeypatch, target_type):
    """Fixtures are emitted by the Rust transaction, not hand-built browser payloads."""
    client, user_id, vault_id = account
    fixture = json.loads((Path(__file__).parent / 'fixtures' / f'native_capture_triage_{target_type}.json').read_text(encoding='utf-8'))
    baseline, request = fixture['baseline'], fixture['request']
    # Wire fixtures are immutable evidence, but their UUID namespace must be fresh
    # for each run against a persistent, RLS-enforced disposable database.
    reserved = {baseline['id'], request['operation_id']}
    for item in request['items']:
        reserved.update((item['id'], item['entity_id']))
    identities = {original: str(uuid4()) for original in reserved}
    baseline.update(id=identities[baseline['id']], user_id=str(user_id), vault_id=str(vault_id))
    original_operation = request['operation_id']
    request['operation_id'] = identities[original_operation]
    current_ms = int(time.time() * 1000)
    baseline['hlc_timestamp'] = f'{current_ms:013}:000001:native-qa'
    async with rls_session(user_id) as db:
        fields = {**baseline, 'id': UUID(baseline['id']), 'user_id': user_id, 'vault_id': vault_id}
        for field in ['created_at', 'updated_at', 'reminder_at']:
            if fields.get(field):
                fields[field] = datetime.fromisoformat(fields[field]).astimezone(timezone.utc).replace(tzinfo=None)
        db.add(CaptureItem(**fields))
        await db.commit()
    hlc = f'{current_ms:013}:000002:native-qa'
    for index, item in enumerate(request['items']):
        assert isinstance(item['payload'], str), 'Rust outbox preserves string-encoded payloads'
        assert 'expected_hlc' in item
        payload = json.loads(item['payload'])
        assert payload['id'] == item['entity_id']
        assert item['operation_id'] == original_operation
        for field in ('id', 'page_id', 'triaged_to_id'):
            if payload.get(field) is not None:
                payload[field] = identities[payload[field]]
        item.update(id=identities[item['id']], entity_id=identities[item['entity_id']], operation_id=request['operation_id'])
        payload['hlc_timestamp'] = hlc
        item['hlc_timestamp'] = hlc
        if index == 0:
            payload.update(user_id=str(user_id), vault_id=str(vault_id))
            item['expected_hlc'] = baseline['hlc_timestamp']
        elif 'vault_id' in payload:
            payload['vault_id'] = str(vault_id)
        item['payload'] = json.dumps(payload, ensure_ascii=False)
    inspection_url = f'/api/v1/captures/{baseline["id"]}/filing-review'
    inspection = await client.post(inspection_url, json=request)
    assert inspection.status_code == 200 and inspection.json()['state'] == 'review', inspection.text
    assert inspection.json()['capture']['body'] == baseline['body']
    assert inspection.json()[target_type] is None
    response = await client.post('/api/v1/sync/push', json=request)
    assert response.status_code == 200 and response.json()['accepted'] == len(request['items']), response.text
    source, target, block, receipts = await rows(user_id, request)
    assert source.is_triaged and len(receipts) == len(request['items'])
    assert target.title == baseline['title'].strip()
    assert (block.content if block else target.description) == baseline['body']
    from backend.api.v1 import sync
    monkeypatch.setattr(sync.time, 'time', lambda: current_ms / 1000 + 600)
    retry = await client.post('/api/v1/sync/push', json=request)
    assert retry.status_code == 200 and retry.json()['accepted'] == len(request['items']), retry.text
    inspection = await client.post(inspection_url, json=request)
    assert inspection.status_code == 200 and inspection.json()['state'] == 'acknowledged', inspection.text
    assert inspection.json()[target_type]['title'] == baseline['title'].strip()
    assert (inspection.json()['block']['content'] if target_type == 'page'
            else inspection.json()['quest']['description']) == baseline['body']


def filing(saved, target_type='page'):
    target_id = str(uuid4())
    hlc = f'{max(int(time.time()*1000), int(saved["hlc_timestamp"].split(":")[0])+1):013}:000001:qa'
    def item(kind, payload, expected=None, operation='UPSERT'):
        return {'id': str(uuid4()), 'entity_type': kind, 'entity_id': payload['id'], 'operation': operation,
            'expected_hlc': expected, 'hlc_timestamp': hlc, 'payload': {**payload, 'hlc_timestamp': hlc}}
    common = {'id': target_id, 'vault_id': saved['vault_id'], 'title': saved['title'].strip() or 'Untitled Capture',
        'is_deleted': False, 'created_at': saved['created_at'], 'updated_at': saved['updated_at']}
    target = {**common, 'folder_id': None} if target_type == 'page' else {**common, 'collection_id': None,
        'description': saved['body'], 'status': 'backlog', 'priority': 'none', 'completed_at': None, 'ordering_index': '0|hzzzzz:'}
    items = [item('capture_item', {**saved, 'is_triaged': True, 'triaged_to_type': target_type, 'triaged_to_id': target_id},
        saved['hlc_timestamp'], 'TRIAGE_CAPTURE'), item(target_type, target)]
    if target_type == 'page':
        items.append(item('block', {'id': str(uuid4()), 'page_id': target_id, 'block_type': 'text',
            'content': saved['body'], 'content_hash': hashlib.sha256(saved['body'].encode()).hexdigest(),
            'properties': None, 'ordering_index': 'a0', 'is_deleted': False, 'created_at': saved['created_at']}))
    return {'atomic': True, 'operation_id': str(uuid4()), 'items': items}


async def rows(user_id, request):
    async with rls_session(user_id) as db:
        source = await db.get(CaptureItem, UUID(request['items'][0]['entity_id']))
        target_item = request['items'][1]
        target = await db.get(Page if target_item['entity_type'] == 'page' else Quest, UUID(target_item['entity_id']))
        block = await db.get(Block, UUID(request['items'][2]['entity_id'])) if len(request['items']) == 3 else None
        receipts = (await db.execute(select(BrowserOperationReceipt).where(
            BrowserOperationReceipt.operation_id.in_([item['id'] for item in request['items']])))).scalars().all()
        return source, target, block, receipts


@pytest.mark.parametrize('target_type', ['page', 'quest'])
async def test_filing_copies_content_once_and_acknowledges_identical_delayed_retries(account, monkeypatch, target_type):
    client, user_id, vault_id = account
    saved = await saved_capture(client, vault_id, deleted=False)
    request = filing(saved, target_type)
    result = await client.post('/api/v1/sync/push', json=request)
    assert result.status_code == 200 and result.json()['accepted'] == len(request['items']), result.text
    source, target, block, receipts = await rows(user_id, request)
    assert source.is_triaged and str(source.triaged_to_id) == request['items'][1]['entity_id']
    assert target.title == saved['title'] and not target.is_deleted and len(receipts) == len(request['items'])
    assert (block.content if block else target.description) == saved['body']
    from backend.api.v1 import sync
    now = time.time()
    monkeypatch.setattr(sync.time, 'time', lambda: now + 600)
    retry = await client.post('/api/v1/sync/push', json=request)
    assert retry.status_code == 200 and retry.json()['accepted'] == len(request['items']), retry.text
    changed = copy.deepcopy(request)
    changed['items'][1]['payload']['title'] = 'Changed retry'
    rejected = await client.post('/api/v1/sync/push', json=changed)
    assert rejected.status_code == 200 and rejected.json()['accepted'] == 0
    assert 'different content' in rejected.json()['rejected'][0]['reason']
    assert len((await rows(user_id, request))[3]) == len(request['items'])
    async with rls_session(user_id) as db:
        evidence = (await db.execute(select(CaptureFiling).where(CaptureFiling.capture_id == source.id))).scalar_one()
        assert evidence.source_revision == saved['hlc_timestamp']
        assert (evidence.page_id or evidence.quest_id) == target.id


@pytest.mark.parametrize('mode', ['not_atomic', 'missing_block', 'duplicate', 'generic', 'recovery',
    'wrong_text', 'wrong_hash', 'changed_source', 'missing_revision', 'foreign_folder', 'foreign_vault', 'deleted_source'])
async def test_invalid_filing_never_leaves_a_target_or_receipt(account, mode):
    client, user_id, vault_id = account
    saved = await saved_capture(client, vault_id, deleted=mode == 'deleted_source')
    request = filing(saved)
    if mode == 'not_atomic': request['atomic'] = False
    elif mode == 'missing_block': request['items'].pop()
    elif mode == 'duplicate': request['items'].append(copy.deepcopy(request['items'][1]))
    elif mode == 'generic': request['items'][0]['operation'] = 'UPSERT'
    elif mode == 'recovery': request['items'][0]['recovery'] = True
    elif mode == 'wrong_text': request['items'][2]['payload']['content'] = 'Not reviewed'
    elif mode == 'wrong_hash': request['items'][2]['payload']['content_hash'] = 'Not a hash'
    elif mode == 'changed_source': request['items'][0]['payload']['title'] = 'Not reviewed'
    elif mode == 'missing_revision': request['items'][1].pop('expected_hlc')
    elif mode == 'foreign_folder': request['items'][1]['payload']['folder_id'] = str(uuid4())
    elif mode == 'foreign_vault': request['items'][1]['payload']['vault_id'] = str(uuid4())
    result = await client.post('/api/v1/sync/push', json=request)
    assert result.status_code == 200 and result.json()['accepted'] == 0, result.text
    source, target, _, receipts = await rows(user_id, request)
    assert not source.is_triaged and target is None and not receipts
    async with rls_session(user_id) as db:
        assert (await db.execute(select(CaptureFiling.id).where(CaptureFiling.capture_id == source.id))).scalar_one_or_none() is None


async def test_direct_capture_links_are_private_current_and_absent_from_vault_export(monkeypatch):
    actor, vault, token = await web_account()
    viewer, _, viewer_token = await web_account()
    _, _, locked_token = await web_account(unlocked=False)
    await grant(actor, vault, viewer, 'viewer')
    monkeypatch.setattr(settings, 'web_shared_vault_enabled', True)
    root = f'/api/v1/vaults/{vault}/filing-provenance'
    async with browser(token) as owner, browser(viewer_token) as collaborator, browser(locked_token) as locked:
        for kind in ('page', 'quest'):
            source = await saved_capture(owner, vault, deleted=False)
            request = filing(source, kind)
            done = await owner.post('/api/v1/sync/push', json=request)
            assert done.json()['accepted'] == len(request['items']), done.text
            target = request['items'][1]['entity_id']
            intake = f'{root}/captures/{source["id"]}'
            origin = f'{root}/targets/{kind}/{target}'
            linked = await owner.get(intake)
            assert linked.headers['cache-control'] == 'private, no-store'
            assert linked.json() == {'destinations': [{'id': target, 'title': source['title'], 'kind': kind}], 'after': None}
            assert (await owner.get(origin)).json() == {
                'id': source['id'], 'title': source['title'], 'disposition': 'keep', 'archived': False,
            }
            assert (await collaborator.get(intake)).status_code == 404
            assert (await collaborator.get(origin)).status_code == 404
            assert (await locked.get(origin)).status_code == 423
            async with rls_session(viewer) as db:
                assert (await db.execute(select(CaptureFiling.id).where(
                    CaptureFiling.capture_id == UUID(source['id'])))).scalar_one_or_none() is None
            if kind == 'page':
                page_target = target
                visible = await collaborator.get(f'/api/v1/vaults/{vault}/pages')
                assert visible.status_code == 200 and any(row['id'] == target for row in visible.json())
                assert (await owner.delete(f'/api/v1/captures/{source["id"]}')).status_code == 204
            else:
                _, exported = await review_and_get(owner, vault, {'scope': 'vault'})
                assert target not in exported.text and source['id'] not in exported.text
                assert 'capture_filing' not in exported.json()
                assert (await owner.delete(f'/api/v1/quests/{target}')).status_code == 204
            assert (await owner.get(intake)).json() == {'destinations': [], 'after': None}
            assert (await owner.get(origin)).json() is None

        legacy = await saved_capture(owner, vault, deleted=False)
        async with rls_session(actor) as db:
            saved = await db.get(CaptureItem, UUID(legacy['id']))
            saved.is_triaged, saved.triaged_to_type, saved.triaged_to_id = True, 'page', UUID(page_target)
            await db.commit()
        assert (await owner.get(f'{root}/captures/{legacy["id"]}')).json() == {'destinations': [], 'after': None}
        assert (await owner.get(f'{root}/targets/page/{page_target}')).json() is None

        source = await saved_capture(owner, vault, deleted=False)
        direct = await owner.post(f'/api/v1/captures/{source["id"]}/triage', json={
            'target_type': 'page', 'vault_id': str(vault),
        })
        assert direct.status_code == 200, direct.text
        first_target = direct.json()['target_id']
        assert (await owner.get(f'{root}/targets/page/{first_target}')).json()['id'] == source['id']
        reset = await owner.patch(f'/api/v1/captures/{source["id"]}', json={
            'is_triaged': False, 'triaged_to_id': None, 'triaged_to_type': None,
        })
        assert reset.status_code == 200, reset.text
        snapshot = (await owner.get(f'/api/v1/recovery/capture_item/{source["id"]}')).json()['entity']
        request = filing(snapshot, 'quest')
        second_target = request['items'][1]['entity_id']
        filed_again = await owner.post('/api/v1/sync/push', json=request)
        assert filed_again.json()['accepted'] == 2, filed_again.text
        assert (await owner.get(f'{root}/targets/quest/{second_target}')).json()['id'] == source['id']
        assert (await owner.get(f'{root}/targets/page/{first_target}')).json()['id'] == source['id']
        from backend.api.v1 import databank_provenance
        monkeypatch.setattr(databank_provenance, 'PAGE_SIZE', 1)
        history_path = f'{root}/captures/{source["id"]}'
        first_page = (await owner.get(history_path)).json()
        second_page = (await owner.get(history_path, params={'after': first_page['after']})).json()
        assert {item['id'] for item in first_page['destinations'] + second_page['destinations']} == {first_target, second_target}
        assert second_page['after'] is None


async def test_concurrent_filing_checks_the_original_source_revision(account):
    client, user_id, vault_id = account
    saved = await saved_capture(client, vault_id, deleted=False)
    requests = [filing(saved, 'quest') for _ in range(2)]
    results = await asyncio.gather(*(client.post('/api/v1/sync/push', json=request) for request in requests))
    assert all(result.status_code == 200 for result in results)
    assert sorted(result.json()['accepted'] for result in results) == [0, 2]
    evidence = [await rows(user_id, request) for request in requests]
    assert sum(target is not None for _, target, _, _ in evidence) == 1


async def test_failure_after_source_write_rolls_back_the_complete_filing_and_receipts(account, monkeypatch):
    client, user_id, vault_id = account
    saved = await saved_capture(client, vault_id, deleted=False)
    request = filing(saved)
    from backend.api.v1 import sync
    original = sync._create_model_instance
    def unavailable(model, *args):
        if model is Block:
            raise HTTPException(503, 'Synthetic Block storage unavailable')
        return original(model, *args)
    monkeypatch.setattr(sync, '_create_model_instance', unavailable)
    result = await client.post('/api/v1/sync/push', json=request)
    assert result.status_code == 200 and result.json()['accepted'] == 0, result.text
    source, target, block, receipts = await rows(user_id, request)
    assert not source.is_triaged and target is None and block is None and not receipts
    monkeypatch.setattr(sync, '_create_model_instance', original)
    retry = await client.post('/api/v1/sync/push', json=request)
    assert retry.status_code == 200 and retry.json()['accepted'] == 3, retry.text


@pytest.mark.parametrize('mode', ['other_account', 'local_vault', 'deleted_vault', 'changed_revision', 'member_receipt'])
async def test_filing_rechecks_scope_revision_and_member_receipts(account, mode):
    client, user_id, vault_id = account
    saved = await saved_capture(client, vault_id, deleted=False)
    request = filing(saved)
    if mode == 'other_account':
        other = uuid4()
        async with rls_session(other) as db:
            db.add(User(id=other, name='Other QA', email=f'{other}@test.local', google_oauth_id=str(other)))
            await db.commit()
        app.dependency_overrides[get_current_user_id] = lambda: other
    else:
        async with rls_session(user_id) as db:
            if mode in {'local_vault', 'deleted_vault'}:
                vault = await db.get(Vault, vault_id)
                if mode == 'local_vault': vault.vault_type = 'local'
                else: vault.is_deleted = True
            elif mode == 'changed_revision':
                source = await db.get(CaptureItem, UUID(saved['id']))
                source.hlc_timestamp = request['items'][0]['hlc_timestamp']
            else:
                db.add(BrowserOperationReceipt(user_id=user_id, operation_id=request['items'][1]['id'], request_hash='a'*64))
            await db.commit()
    result = await client.post('/api/v1/sync/push', json=request)
    assert result.status_code == 200 and result.json()['accepted'] == 0, result.text
    if mode not in {'local_vault', 'deleted_vault'}:
        source, target, block, receipts = await rows(user_id, request)
        assert not source.is_triaged and target is None and block is None
        assert len(receipts) == (1 if mode == 'member_receipt' else 0)
