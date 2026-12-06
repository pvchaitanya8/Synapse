"""Quest reminder contracts against migrated disposable PostgreSQL with forced RLS."""
import asyncio
import json
import time
from datetime import datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from backend.db.models import BrowserOperationReceipt, NotificationEvent, Page, PushDelivery, PushToken, Quest, QuestReminder, User, Vault
from backend.notifications import _transition_due_notification_events
from backend.sync_utils import generate_server_hlc
from conftest import rls_session
from test_recovery_postgres import recovery_account

pytestmark = pytest.mark.anyio


async def setup_quest(account, **fields):
    client, user_id, page_id = account
    async with rls_session(user_id) as db:
        vault_id = (await db.get(Page, page_id)).vault_id
    response = await client.post(f'/api/v1/vaults/{vault_id}/quests', json={'title': 'Reminder QA', **fields})
    assert response.status_code == 201, response.text
    return response.json()


def newer_hlc(previous=None):
    ms = max(int(time.time() * 1000), int(previous.split(':')[0]) + 1 if previous else 0)
    return f'{ms:013}:000000:qa'


def reminder_item(quest, **fields):
    reminder_id = str(uuid4())
    hlc = newer_hlc()
    return {'id': str(uuid4()), 'entity_type': 'quest_reminder', 'entity_id': reminder_id,
        'operation': 'UPSERT', 'expected_hlc': None, 'hlc_timestamp': hlc,
        'payload': {'id': reminder_id, 'quest_id': quest['id'], 'remind_at': '2030-01-01T08:30:00Z',
            'reminder_type': 'notification', 'is_triggered': False, 'is_deleted': False, 'hlc_timestamp': hlc, **fields}}


def edit_item(entity_type, entity, **fields):
    hlc = newer_hlc(entity['hlc_timestamp'])
    return {'id': str(uuid4()), 'entity_type': entity_type, 'entity_id': entity['id'], 'operation': 'UPSERT',
        'expected_hlc': entity['hlc_timestamp'], 'hlc_timestamp': hlc,
        'payload': {**entity, **fields, 'hlc_timestamp': hlc}}


async def push(client, items, *, atomic=False):
    response = await client.post('/api/v1/sync/push', json={'items': items,
        **({'atomic': True, 'operation_id': str(uuid4())} if atomic else {})})
    assert response.status_code == 200, response.text
    return response.json()


async def test_bounded_weekday_scheduler_keeps_offset_and_stops_after_count(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account, due_date='2030-01-04T09:00:00Z',
        rrule='FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;COUNT=2')
    item = reminder_item(quest, remind_at='2030-01-03T09:00:00Z')
    assert (await push(client, [item]))['accepted'] == 1
    reminder_id = UUID(item['entity_id'])
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 3, 9), user_id) == 1
    async with rls_session(user_id) as db:
        job = await db.get(NotificationEvent, reminder_id)
        assert job.fire_at == datetime(2030, 1, 6, 9)  # Sunday reminder for Monday due.
        assert job.status == 'scheduled'
    response = await client.patch(f"/api/v1/quests/{quest['id']}", json={
        'title': 'Metadata must not restart COUNT', 'due_date': '2030-01-04T09:00:00+00:00'})
    assert response.status_code == 200, response.text
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 6, 9), user_id) == 1
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 7, 9), user_id) == 0
        assert (await db.get(NotificationEvent, reminder_id)).status == 'fired'
        assert (await db.get(QuestReminder, reminder_id)).is_triggered
    # Exact original receipt must not create a fresh bounded schedule.
    assert (await push(client, [item]))['accepted'] == 1
    async with rls_session(user_id) as db:
        assert (await db.get(NotificationEvent, reminder_id)).status == 'fired'


async def test_bounded_reminder_without_due_date_persists_original_anchor(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account, rrule='FREQ=DAILY;COUNT=2')
    response = await client.post(f"/api/v1/quests/{quest['id']}/reminders", json={'remind_at': '2030-01-01T09:00:00Z'})
    assert response.status_code == 201, response.text
    reminder_id = UUID(response.json()['id'])
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 1, 9), user_id) == 1
    assert (await client.patch(f"/api/v1/quests/{quest['id']}", json={'description': 'Keep origin'})).status_code == 200
    async with rls_session(user_id) as db:
        job = await db.get(NotificationEvent, reminder_id)
        assert json.loads(job.payload)['recurrence_anchor'] == '2030-01-01T09:00:00Z'
        assert await _transition_due_notification_events(db, datetime(2030, 1, 2, 9), user_id) == 1
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 3, 9), user_id) == 0
        assert (await db.get(QuestReminder, reminder_id)).is_triggered


@pytest.mark.parametrize('count,next_fire', [(3, None), (5, datetime(2030, 1, 4, 9))])
async def test_missed_recurrence_sends_one_catch_up_then_future_without_extending_count(recovery_account, count, next_fire):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account, due_date='2030-01-01T09:00:00Z', rrule=f'FREQ=DAILY;COUNT={count}')
    response = await client.post(f"/api/v1/quests/{quest['id']}/reminders", json={'remind_at': '2030-01-01T09:00:00Z'})
    assert response.status_code == 201, response.text
    reminder_id = UUID(response.json()['id'])
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 3, 10), user_id) == 1
    async with rls_session(user_id) as db:
        job = await db.get(NotificationEvent, reminder_id)
        assert job.status == ('fired' if next_fire is None else 'scheduled')
        if next_fire is not None:
            assert job.fire_at == next_fire
        assert (await db.get(QuestReminder, reminder_id)).is_triggered == (next_fire is None)
        assert await _transition_due_notification_events(db, datetime(2030, 1, 3, 10, 1), user_id) == 0


@pytest.mark.parametrize('rule,due,remind,now,next_fire', [
    ('FREQ=DAILY', '2030-01-01T09:00:00Z', '2030-01-01T09:00:00Z',
        datetime(2030, 1, 3, 9), datetime(2030, 1, 4, 9)),
    ('FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', '2030-01-04T09:00:00Z', '2030-01-04T09:00:00Z',
        datetime(2030, 1, 6, 10), datetime(2030, 1, 7, 9)),
    ('FREQ=MONTHLY;COUNT=4', '2030-01-31T09:00:00Z', '2030-01-31T09:00:00Z',
        datetime(2030, 4, 1, 10), datetime(2030, 4, 28, 9)),
    ('FREQ=DAILY;UNTIL=20300103T090000Z', '2030-01-01T09:00:00Z', '2030-01-01T09:00:00Z',
        datetime(2030, 1, 3, 10), None),
    ('FREQ=DAILY;COUNT=5', '2030-01-01T09:00:00Z', '2030-01-01T08:30:00Z',
        datetime(2030, 1, 3, 8, 45), datetime(2030, 1, 4, 8, 30)),
    ('FREQ=DAILY;COUNT=5', None, '2030-01-01T09:00:00Z',
        datetime(2030, 1, 3, 10), datetime(2030, 1, 4, 9)),
])
async def test_catch_up_queues_one_delivery_per_device_and_skips_missed_occurrences(
    recovery_account, rule, due, remind, now, next_fire,
):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account, due_date=due, rrule=rule)
    response = await client.post(f"/api/v1/quests/{quest['id']}/reminders", json={'remind_at': remind})
    assert response.status_code == 201, response.text
    reminder_id = UUID(response.json()['id'])
    async with rls_session(user_id) as db:
        tokens = [PushToken(user_id=user_id, token=f'ExponentPushToken[{uuid4().hex}]') for _ in range(2)]
        for token in tokens:
            db.add(token)
        await db.commit()
        token_ids = {token.id for token in tokens}
        assert await _transition_due_notification_events(db, now, user_id) == 1
    async with rls_session(user_id) as db:
        deliveries = (await db.execute(select(PushDelivery).where(
            PushDelivery.notification_id == reminder_id,
        ))).scalars().all()
        assert len(deliveries) == 2
        assert {delivery.push_token_id for delivery in deliveries} == token_ids
        assert all(delivery.state == 'queued' for delivery in deliveries)
        assert all(delivery.occurrence_fire_at == datetime.fromisoformat(remind.replace('Z', '+00:00')).replace(tzinfo=None)
            for delivery in deliveries)
        job = await db.get(NotificationEvent, reminder_id)
        assert job.status == ('fired' if next_fire is None else 'scheduled')
        if next_fire is not None:
            assert job.fire_at == next_fire and job.fire_at > now
        configuration = await db.get(QuestReminder, reminder_id)
        assert configuration.is_triggered == (next_fire is None)
        assert await _transition_due_notification_events(db, now, user_id) == 0
    async with rls_session(user_id) as db:
        assert len((await db.execute(select(PushDelivery).where(
            PushDelivery.notification_id == reminder_id,
        ))).scalars().all()) == 2


async def test_rest_weekday_completion_copies_reminder_and_exhausts_count(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account, due_date='2030-01-04T09:00:00Z',
        rrule='FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;COUNT=2')
    response = await client.post(f"/api/v1/quests/{quest['id']}/reminders", json={'remind_at': '2030-01-03T09:00:00Z'})
    assert response.status_code == 201, response.text
    assert (await client.patch(f"/api/v1/quests/{quest['id']}", json={'status': 'done'})).status_code == 200
    async with rls_session(user_id) as db:
        tasks = (await db.execute(select(Quest).where(Quest.status != 'done'))).scalars().all()
        assert len(tasks) == 1
        next_quest = tasks[0]
        assert next_quest.due_date == '2030-01-07T09:00:00+00:00'
        assert next_quest.rrule.endswith('COUNT=1')
        reminders = (await db.execute(select(QuestReminder).where(QuestReminder.quest_id == next_quest.id))).scalars().all()
        assert len(reminders) == 1
        assert reminders[0].remind_at == '2030-01-06T09:00:00+00:00'
        next_id = str(next_quest.id)
    assert (await client.patch(f'/api/v1/quests/{next_id}', json={'status': 'done'})).status_code == 200
    async with rls_session(user_id) as db:
        assert len((await db.execute(select(Quest))).scalars().all()) == 2


@pytest.mark.parametrize('revision_write', [False, True])
async def test_sync_rejects_changed_invalid_rule_without_overwriting_quest(recovery_account, revision_write):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = edit_item('quest', quest, rrule='FREQ=DAILY;UNKNOWN=1')
    if not revision_write:
        item.pop('expected_hlc')
    response = await client.post('/api/v1/sync/push', json={'items': [item]})
    if revision_write:
        assert response.status_code == 200 and response.json()['accepted'] == 0, response.text
    else:
        # Legacy token clients retain their existing request-level validation status.
        assert response.status_code == 400, response.text
    async with rls_session(user_id) as db:
        assert (await db.get(Quest, UUID(quest['id']))).rrule is None


async def test_multiple_sync_reminders_have_same_rest_and_scheduler_identities(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    items = [reminder_item(quest, remind_at=at) for at in ('2030-01-01T08:30:00Z', '2030-01-01T08:45:00Z')]
    assert (await push(client, items, atomic=True))['accepted'] == 2
    assert (await push(client, items))['accepted'] == 2
    detail = (await client.get(f"/api/v1/quests/{quest['id']}")).json()
    ids = {item['entity_id'] for item in items}
    assert {row['id'] for row in detail['reminders']} == ids
    async with rls_session(user_id) as db:
        jobs = (await db.execute(select(NotificationEvent))).scalars().all()
        assert {str(job.id) for job in jobs} == ids
        assert all(job.status == 'scheduled' for job in jobs)
        assert {job.fire_at.minute for job in jobs} == {30, 45}


async def test_rest_add_edit_delete_are_independent_and_pulled_by_sync(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    saved = []
    for at in ('2030-01-01T08:30:00Z', '2030-01-01T08:45:00Z'):
        response = await client.post(f"/api/v1/quests/{quest['id']}/reminders", json={'remind_at': at})
        assert response.status_code == 201, response.text
        saved.append(response.json())
    assert saved[0]['id'] != saved[1]['id']
    response = await client.patch(f"/api/v1/quest-reminders/{saved[0]['id']}", json={'remind_at': '2030-01-01T10:00:00+01:00'})
    assert response.status_code == 200 and response.json()['id'] == saved[0]['id'], response.text
    pulled = (await client.get('/api/v1/sync/pull')).json()['quest_reminders']
    assert {row['id'] for row in pulled} == {row['id'] for row in saved}
    response = await client.delete(f"/api/v1/quest-reminders/{saved[0]['id']}")
    assert response.status_code == 204, response.text
    async with rls_session(user_id) as db:
        assert (await db.get(QuestReminder, UUID(saved[0]['id']))).is_deleted
        assert (await db.get(NotificationEvent, UUID(saved[0]['id']))).status == 'cancelled'
        assert (await db.get(NotificationEvent, UUID(saved[1]['id']))).status == 'scheduled'
    detail = (await client.get(f"/api/v1/quests/{quest['id']}")).json()
    assert [row['id'] for row in detail['reminders']] == [saved[1]['id']]


@pytest.mark.parametrize('field,value', [('remind_at', 'invalid'), ('remind_at', '2030-01-01T09:00:00'),
    ('remind_at', '0001-01-01T00:00:00+14:00'),
    ('remind_at', True), ('reminder_type', 'sms'), ('reminder_type', 'email'), ('reminder_type', []),
    ('is_triggered', True), ('is_triggered', 'false'), ('is_deleted', 'false')])
async def test_invalid_sync_configuration_cannot_create_scheduler_job(recovery_account, field, value):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = reminder_item(quest, **{field: value})
    assert (await push(client, [item]))['accepted'] == 0
    async with rls_session(user_id) as db:
        assert await db.get(QuestReminder, UUID(item['entity_id'])) is None
        assert (await db.execute(select(NotificationEvent))).scalars().all() == []


async def test_failed_atomic_batch_rolls_back_configuration_jobs_and_receipts(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    items = [reminder_item(quest), reminder_item(quest, quest_id=str(uuid4()))]
    assert (await push(client, items, atomic=True))['accepted'] == 0
    async with rls_session(user_id) as db:
        assert (await db.execute(select(QuestReminder))).scalars().all() == []
        assert (await db.execute(select(NotificationEvent))).scalars().all() == []
        assert (await db.execute(select(BrowserOperationReceipt))).scalars().all() == []


@pytest.mark.parametrize('atomic', [False, True])
async def test_projection_failure_is_in_same_transaction_as_configuration_and_receipt(recovery_account, monkeypatch, atomic):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    from backend import quest_reminders
    async def fail(*args, **kwargs):
        raise SQLAlchemyError('Injected projection failure')
    monkeypatch.setattr(quest_reminders, 'project_reminder', fail)
    item = reminder_item(quest)
    assert (await push(client, [item], atomic=atomic))['accepted'] == 0
    async with rls_session(user_id) as db:
        assert await db.get(QuestReminder, UUID(item['entity_id'])) is None
        assert (await db.execute(select(NotificationEvent))).scalars().all() == []
        assert (await db.execute(select(BrowserOperationReceipt))).scalars().all() == []


async def test_sync_deletion_is_tombstone_and_cannot_implicitly_restore(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    configuration = next(row for row in (await client.get('/api/v1/sync/pull')).json()['quest_reminders'] if row['id'] == item['entity_id'])
    result = await push(client, [edit_item('quest_reminder', configuration, is_deleted=True)])
    assert result['accepted'] == 1, result
    tombstone = next(row for row in (await client.get('/api/v1/sync/pull')).json()['quest_reminders'] if row['id'] == item['entity_id'])
    assert tombstone['is_deleted']
    assert (await push(client, [edit_item('quest_reminder', tombstone, is_deleted=False)]))['accepted'] == 0
    async with rls_session(user_id) as db:
        assert (await db.get(NotificationEvent, UUID(item['entity_id']))).status == 'cancelled'


@pytest.mark.parametrize('use_sync', [False, True])
async def test_quest_delete_restore_keeps_all_reminders_off(recovery_account, use_sync):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    items = [reminder_item(quest), reminder_item(quest, remind_at='2030-01-01T08:45:00Z')]
    assert (await push(client, items))['accepted'] == 2
    if use_sync:
        assert (await push(client, [edit_item('quest', quest, is_deleted=True)]))['accepted'] == 1
    else:
        assert (await client.delete(f"/api/v1/quests/{quest['id']}" )).status_code == 204
    response = await client.post(f"/api/v1/quests/{quest['id']}/restore")
    assert response.status_code == 200, response.text
    assert (await client.get(f"/api/v1/quests/{quest['id']}" )).json()['reminders'] == []
    async with rls_session(user_id) as db:
        assert all(row.is_deleted for row in (await db.execute(select(QuestReminder))).scalars())
        assert all(row.status == 'cancelled' for row in (await db.execute(select(NotificationEvent))).scalars())


@pytest.mark.parametrize('use_sync', [False, True])
async def test_completion_then_reopen_does_not_rearm_reminders(recovery_account, use_sync):
    from test_quest_completion_effects import undo_intent

    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    assert (await push(client, [reminder_item(quest)]))['accepted'] == 1
    if use_sync:
        assert (await push(client, [edit_item('quest', quest, status='done')]))['accepted'] == 1
    else:
        assert (await client.patch(f"/api/v1/quests/{quest['id']}", json={'status': 'done'})).status_code == 200
    quest_route = f"/api/v1/quests/{quest['id']}"
    rejected = await client.patch(quest_route, json={'status': 'todo'})
    assert rejected.status_code == 409 and 'Review Undo completion' in rejected.json()['detail']
    undo, _ = await undo_intent(client, quest)
    reopened = await client.post(quest_route + '/completion-undo', json=undo)
    assert reopened.status_code == 200, reopened.text
    current = (await client.get(quest_route)).json()
    assert current['quest']['status'] == 'todo' and current['reminders'] == []
    async with rls_session(user_id) as db:
        assert (await db.execute(select(NotificationEvent))).scalar_one().status == 'cancelled'


async def test_concurrent_schedulers_and_delayed_receipt_retry_cannot_fire_twice(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    async def tick():
        async with rls_session(user_id) as db:
            return await _transition_due_notification_events(db, datetime(2030, 1, 1, 8, 31), user_id)
    assert sum(await asyncio.gather(tick(), tick())) == 1
    # Receipt lookup must precede clock-drift rejection and scheduler projection.
    from backend.api.v1 import sync
    original = sync.validate_hlc_drift
    def fail_clock(*args):
        raise AssertionError('Acknowledged retry must not revalidate its clock')
    sync.validate_hlc_drift = fail_clock
    try:
        assert (await push(client, [item]))['accepted'] == 1
    finally:
        sync.validate_hlc_drift = original
    assert await tick() == 0
    assert (await client.patch(f"/api/v1/quests/{quest['id']}", json={'title': 'New title'})).status_code == 200
    assert await tick() == 0
    async with rls_session(user_id) as db:
        reminder = await db.get(QuestReminder, UUID(item['entity_id']))
        assert reminder.is_triggered
        job = await db.get(NotificationEvent, reminder.id)
        assert job.status == 'fired' and json.loads(job.payload)['title'] == 'New title'


async def test_new_schedule_rearms_once_but_same_schedule_does_not(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 1, 8, 31), user_id) == 1
    at = '2030-01-01T08:30:00Z'
    assert (await client.patch(f"/api/v1/quest-reminders/{item['entity_id']}", json={'remind_at': at})).status_code == 200
    async with rls_session(user_id) as db:
        assert (await db.get(NotificationEvent, UUID(item['entity_id']))).status == 'fired'
    response = await client.patch(f"/api/v1/quest-reminders/{item['entity_id']}", json={'remind_at': '2030-01-01T10:00:00Z'})
    assert response.status_code == 200 and not response.json()['is_triggered'], response.text
    async with rls_session(user_id) as db:
        job = await db.get(NotificationEvent, UUID(item['entity_id']))
        assert job.status == 'scheduled' and job.fire_at == datetime(2030, 1, 1, 10)


@pytest.mark.parametrize('status', ['scheduled', 'fired', 'cancelled'])
async def test_legacy_rest_jobs_are_adopted_with_same_id_without_resurrection(recovery_account, status):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    reminder_id = uuid4()
    async with rls_session(user_id) as db:
        db.add(NotificationEvent(id=reminder_id, vault_id=UUID(quest['vault_id']), source_module='quests',
            source_entity_id=UUID(quest['id']), fire_at=datetime(2030, 1, 1, 8, 30), status=status,
            payload='{}', hlc_timestamp=generate_server_hlc()))
        await db.commit()
    pulled = (await client.get('/api/v1/sync/pull')).json()['quest_reminders']
    assert len(pulled) == 1 and pulled[0]['id'] == str(reminder_id)
    assert pulled[0]['is_deleted'] == (status == 'cancelled')
    assert pulled[0]['is_triggered'] == (status == 'fired')
    async with rls_session(user_id) as db:
        assert (await db.get(NotificationEvent, reminder_id)).status == status
    if status == 'cancelled':
        response = await client.patch(f'/api/v1/quest-reminders/{reminder_id}', json={'remind_at': '2030-01-01T10:00:00Z'})
        assert response.status_code == 404


async def test_previously_synced_configuration_is_projected_before_scheduler_tick(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    reminder_id = uuid4()
    async with rls_session(user_id) as db:
        db.add(QuestReminder(id=reminder_id, quest_id=UUID(quest['id']), remind_at='2030-01-01T08:30:00Z',
            hlc_timestamp=generate_server_hlc()))
        await db.commit()
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 1, 8, 31), user_id) == 1
    assert (await client.get(f"/api/v1/quests/{quest['id']}" )).json()['reminders'][0]['id'] == str(reminder_id)
    async with rls_session(user_id) as db:
        assert (await db.get(NotificationEvent, reminder_id)).status == 'fired'
        assert (await db.get(QuestReminder, reminder_id)).is_triggered


async def test_email_is_unavailable_but_legacy_email_can_be_read_deleted_or_converted(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    response = await client.post(f"/api/v1/quests/{quest['id']}/reminders", json={'remind_at': '2030-01-01T08:30:00Z', 'reminder_type': 'email'})
    assert response.status_code == 422 and 'unavailable' in response.text
    ids = [uuid4(), uuid4()]
    async with rls_session(user_id) as db:
        for reminder_id in ids:
            db.add(NotificationEvent(id=reminder_id, vault_id=UUID(quest['vault_id']), source_module='quests',
                source_entity_id=UUID(quest['id']), fire_at=datetime(2030, 1, 1, 8, 30), priority='low',
                payload='{}', hlc_timestamp=generate_server_hlc()))
        await db.commit()
    details = (await client.get(f"/api/v1/quests/{quest['id']}" )).json()['reminders']
    assert all(row['reminder_type'] == 'email' for row in details)
    response = await client.patch(f'/api/v1/quest-reminders/{ids[0]}', json={'reminder_type': 'notification'})
    assert response.status_code == 200 and response.json()['reminder_type'] == 'notification', response.text
    assert (await client.delete(f'/api/v1/quest-reminders/{ids[1]}')).status_code == 204
    async with rls_session(user_id) as db:
        assert (await db.get(NotificationEvent, ids[0])).status == 'scheduled'
        assert (await db.get(NotificationEvent, ids[1])).status == 'cancelled'


async def test_rls_and_immutable_parent_reject_cross_account_assignment(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    other_user, other_vault, other_quest = uuid4(), uuid4(), uuid4()
    async with rls_session(other_user) as db:
        db.add(User(id=other_user, email=f'{other_user}@test.local', google_oauth_id=str(other_user), name='Other QA'))
        await db.flush()
        db.add(Vault(id=other_vault, user_id=other_user, name='Other QA', vault_type='cloud', hlc_timestamp=generate_server_hlc()))
        await db.flush()
        db.add(Quest(id=other_quest, vault_id=other_vault, title='Private', ordering_index='a', hlc_timestamp=generate_server_hlc()))
        await db.commit()
    assert (await push(client, [reminder_item(quest, quest_id=str(other_quest))]))['accepted'] == 0
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    own_other = await setup_quest(recovery_account)
    configuration = (await client.get(f"/api/v1/quests/{quest['id']}" )).json()['reminders'][0]
    assert (await push(client, [edit_item('quest_reminder', configuration, quest_id=own_other['id'])]))['accepted'] == 0
    async with rls_session(other_user) as db:
        assert await db.get(QuestReminder, UUID(item['entity_id'])) is None


async def test_rest_recurring_completion_copies_all_offsets_once_and_cancels_old(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account, due_date='2030-01-01T09:00:00Z', rrule='FREQ=DAILY;COUNT=3')
    items = [reminder_item(quest), reminder_item(quest, remind_at='2030-01-01T08:45:00Z')]
    assert (await push(client, items))['accepted'] == 2
    for _ in range(2):
        response = await client.patch(f"/api/v1/quests/{quest['id']}", json={'status': 'done'})
        assert response.status_code == 200, response.text
    async with rls_session(user_id) as db:
        following = (await db.execute(select(Quest).where(Quest.id != UUID(quest['id'])))).scalar_one()
        configurations = (await db.execute(select(QuestReminder).where(QuestReminder.quest_id == following.id))).scalars().all()
        assert len(configurations) == 2
        jobs = (await db.execute(select(NotificationEvent).where(NotificationEvent.source_entity_id == following.id))).scalars().all()
        assert {row.fire_at for row in jobs} == {datetime(2030, 1, 2, 8, 30), datetime(2030, 1, 2, 8, 45)}
        assert all(row.status == 'scheduled' for row in jobs)
        old_jobs = (await db.execute(select(NotificationEvent).where(NotificationEvent.source_entity_id == UUID(quest['id'])))).scalars().all()
        assert all(row.status == 'cancelled' for row in old_jobs)


@pytest.mark.parametrize('action', ['delete_reminder', 'delete_quest', 'complete_quest', 'reschedule'])
async def test_quest_changes_cancel_unsent_push_without_erasing_fired_history(recovery_account, action):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    async with rls_session(user_id) as db:
        db.add(PushToken(user_id=user_id, token=f'ExponentPushToken[{uuid4().hex}]'))
        await db.commit()
        assert await _transition_due_notification_events(db, datetime(2030, 1, 1, 8, 31), user_id) == 1
    if action == 'delete_reminder':
        response = await client.delete(f"/api/v1/quest-reminders/{item['entity_id']}")
    elif action == 'delete_quest':
        response = await client.delete(f"/api/v1/quests/{quest['id']}")
    elif action == 'complete_quest':
        response = await client.patch(f"/api/v1/quests/{quest['id']}", json={'status': 'done'})
    else:
        response = await client.patch(f"/api/v1/quest-reminders/{item['entity_id']}", json={'remind_at': '2030-01-02T09:00:00Z'})
    assert response.status_code in {200, 204}, response.text
    async with rls_session(user_id) as db:
        delivery = (await db.execute(select(PushDelivery))).scalar_one()
        assert delivery.state == 'cancelled'
        job = await db.get(NotificationEvent, UUID(item['entity_id']))
        assert job.status == ('scheduled' if action == 'reschedule' else 'fired')
        configuration = await db.get(QuestReminder, job.id)
        assert configuration.is_deleted == (action != 'reschedule')
        assert configuration.is_triggered == (action != 'reschedule')


async def test_legacy_invalid_schedule_does_not_block_valid_reminder_or_erase_input(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    bad_id = uuid4()
    async with rls_session(user_id) as db:
        db.add(QuestReminder(id=bad_id, quest_id=UUID(quest['id']), remind_at='legacy invalid text', hlc_timestamp=generate_server_hlc()))
        await db.commit()
    valid = reminder_item(quest)
    assert (await push(client, [valid]))['accepted'] == 1
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 1, 8, 31), user_id) == 1
        assert (await db.get(QuestReminder, bad_id)).remind_at == 'legacy invalid text'
        assert await db.get(NotificationEvent, bad_id) is None
    assert (await client.delete(f'/api/v1/quest-reminders/{bad_id}')).status_code == 204


async def test_stale_native_trigger_flag_can_delete_but_cannot_reset_fired_state(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 1, 8, 31), user_id) == 1
    current = (await client.get(f"/api/v1/quests/{quest['id']}" )).json()['reminders'][0]
    resetting = edit_item('quest_reminder', current, is_triggered=False)
    resetting.pop('expected_hlc')
    response = await client.post('/api/v1/sync/push', json={'items': [resetting]})
    assert response.status_code == 400, response.text
    deleting = edit_item('quest_reminder', current, is_triggered=False, is_deleted=True)
    deleting.pop('expected_hlc')
    assert (await push(client, [deleting]))['accepted'] == 1
    async with rls_session(user_id) as db:
        configuration = await db.get(QuestReminder, UUID(item['entity_id']))
        assert configuration.is_deleted and configuration.is_triggered
        assert (await db.get(NotificationEvent, configuration.id)).status == 'fired'


async def test_rest_reminder_creation_rejects_server_side_local_vault(recovery_account):
    client, user_id, _ = recovery_account
    vault_id, quest_id = uuid4(), uuid4()
    async with rls_session(user_id) as db:
        db.add(Vault(id=vault_id, user_id=user_id, name='Legacy local', vault_type='local', hlc_timestamp=generate_server_hlc()))
        await db.flush()
        db.add(Quest(id=quest_id, vault_id=vault_id, title='Local only', ordering_index='a', hlc_timestamp=generate_server_hlc()))
        await db.commit()
    response = await client.post(f'/api/v1/quests/{quest_id}/reminders', json={'remind_at': '2030-01-01T09:00:00Z'})
    assert response.status_code == 404, response.text
    async with rls_session(user_id) as db:
        assert (await db.execute(select(QuestReminder))).scalars().all() == []
        assert (await db.execute(select(NotificationEvent))).scalars().all() == []


async def test_completion_after_recurring_tick_preserves_original_reminder_offset(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account, due_date='2030-01-01T09:00:00Z', rrule='FREQ=DAILY;COUNT=3')
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 1, 8, 31), user_id) == 1
        assert (await db.get(NotificationEvent, UUID(item['entity_id']))).fire_at == datetime(2030, 1, 2, 8, 30)
    assert (await client.patch(f"/api/v1/quests/{quest['id']}", json={'title': 'Refreshed metadata'})).status_code == 200
    assert (await client.patch(f"/api/v1/quests/{quest['id']}", json={'status': 'done'})).status_code == 200
    async with rls_session(user_id) as db:
        following = (await db.execute(select(Quest).where(Quest.id != UUID(quest['id'])))).scalar_one()
        job = (await db.execute(select(NotificationEvent).where(NotificationEvent.source_entity_id == following.id))).scalar_one()
        assert job.fire_at == datetime(2030, 1, 2, 8, 30), 'Advancing the old scheduler must not add an extra day of offset'


@pytest.mark.parametrize('state', ['fired', 'cancelled'])
async def test_rolling_legacy_job_state_is_reconciled_without_rearming(recovery_account, state):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    async with rls_session(user_id) as db:
        job = await db.get(NotificationEvent, UUID(item['entity_id']))
        job.status = state
        await db.commit()
    configuration = (await client.get('/api/v1/sync/pull')).json()['quest_reminders'][0]
    assert configuration['is_triggered'] == (state == 'fired')
    assert configuration['is_deleted'] == (state == 'cancelled')
    async with rls_session(user_id) as db:
        assert (await db.get(NotificationEvent, UUID(item['entity_id']))).status == state


async def test_legacy_triggered_configuration_cannot_fire_an_outdated_scheduled_job(recovery_account):
    client, user_id, _ = recovery_account
    quest = await setup_quest(recovery_account)
    item = reminder_item(quest)
    assert (await push(client, [item]))['accepted'] == 1
    async with rls_session(user_id) as db:
        reminder = await db.get(QuestReminder, UUID(item['entity_id']))
        reminder.is_triggered = True
        await db.commit()
    async with rls_session(user_id) as db:
        assert await _transition_due_notification_events(db, datetime(2030, 1, 1, 8, 31), user_id) == 0
        assert (await db.get(NotificationEvent, UUID(item['entity_id']))).status == 'fired'
