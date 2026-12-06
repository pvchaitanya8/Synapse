"""Durable, leased push delivery. Provider calls never hold scheduler transactions."""
import asyncio
import json
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import httpx
from sqlalchemy import case, or_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.config import settings
from backend.db.models import CalendarEvent, CaptureItem, Habit, NotificationEvent, PushDelivery, PushToken, Quest, Vault, utc_now
from backend.db.session import AsyncSessionLocal
from backend.security.rls import bind_rls_context

logger = logging.getLogger(__name__)
SEND_URL = 'https://exp.host/--/api/v2/push/send'
RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts'
LEASE_SECONDS = 120
SEND_BATCH = 6
RECEIPT_BATCH = 100
MAX_ATTEMPTS = 10
RECEIPT_DELAY = timedelta(minutes=15)
DELIVERY_LIFETIME = timedelta(hours=24)
CAPTURE_INACTIVE = 'CaptureInactive'
PREVIOUS_SEND_UNCONFIRMED = 'PreviousSendUnconfirmed'
UNCERTAIN_SEND = {'TemporaryProviderError', 'TransportError', 'ProviderProtocolError', PREVIOUS_SEND_UNCONFIRMED}


async def cancel_unsent_deliveries(db: AsyncSession, notification_id: UUID, now: datetime) -> None:
    # Accepted tickets still need receipts; their external submission cannot be undone.
    await db.execute(update(PushDelivery).where(
        PushDelivery.notification_id == notification_id,
        PushDelivery.state.in_(['queued', 'sending']),
    ).values(state='cancelled', lease_id=None, lease_until=None,
        updated_at=now, last_error_code='ScheduleChanged'))


async def pause_capture_deliveries(db: AsyncSession, notification_id: UUID, now: datetime) -> None:
    queued = PushDelivery.state == 'queued'
    uncertain_retry = PushDelivery.last_error_code.in_(UNCERTAIN_SEND)
    # Update every live state in one statement because a worker may finish
    # transport and requeue while Archive is waiting for that delivery row.
    await db.execute(update(PushDelivery).where(
        PushDelivery.notification_id == notification_id,
        PushDelivery.is_deleted.is_(False),
        PushDelivery.state.in_(['queued', 'sending', 'accepted', 'checking']),
    ).values(
        state=case((queued & uncertain_retry, 'unknown'), (queued, 'cancelled'), else_=PushDelivery.state),
        last_error_code=case((queued, case((uncertain_retry, PushDelivery.last_error_code), else_=CAPTURE_INACTIVE)),
                             else_=PushDelivery.last_error_code),
        # Sending leases can already be in transport. They own their outcome.
        lease_id=case((queued, None), else_=PushDelivery.lease_id),
        lease_until=case((queued, None), else_=PushDelivery.lease_until),
        source_paused=True, updated_at=now,
    ))


def _utc(value: datetime) -> datetime:
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def _payload(event: NotificationEvent) -> dict:
    try:
        payload = json.loads(event.payload)
        return payload if isinstance(payload, dict) else {}
    except (ValueError, TypeError):
        return {}


async def enqueue_push_deliveries(db: AsyncSession, event: NotificationEvent, user_id: UUID, tokens: list[PushToken], now: datetime) -> None:
    payload = _payload(event)
    # Legacy email configurations are not silently delivered as mobile pushes.
    if payload.get('reminder_type', 'notification') != 'notification':
        return
    now = _utc(now)
    title = payload.get('title')
    body = payload.get('body')
    title = title if isinstance(title, str) and title else 'Reminder'
    body = body if isinstance(body, str) and body else 'A Synapse reminder is ready.'
    for token in tokens:
        if token.user_id != user_id or not token.is_active:
            continue
        delivery_id = uuid5(NAMESPACE_URL, f'synapse:push:{event.id}:{event.fire_at.isoformat()}:{token.id}')
        message = {'sound': 'default', 'title': title[:120], 'body': body[:600],
            'collapseId': str(delivery_id), 'tag': str(delivery_id), 'ttl': 86400,
            'data': {'delivery_id': str(delivery_id), 'notification_id': str(event.id),
                'entity_id': str(event.source_entity_id), 'source_module': event.source_module,
                'entity_type': payload.get('entity_type') if isinstance(payload.get('entity_type'), str) else event.source_module,
                'action': 'open_entity'}}
        await db.execute(insert(PushDelivery).values(id=delivery_id, user_id=user_id, notification_id=event.id,
            push_token_id=token.id, occurrence_fire_at=event.fire_at, message=json.dumps(message, separators=(',', ':')),
            state='queued', attempts=0, receipt_attempts=0, next_attempt_at=now, expires_at=now + DELIVERY_LIFETIME,
            is_deleted=False, created_at=now, updated_at=now).on_conflict_do_nothing(constraint='push_delivery_occurrence_device'))


@dataclass(frozen=True)
class DeliveryClaim:
    id: UUID
    user_id: UUID
    lease_id: UUID
    token_id: UUID
    token: str
    message: dict
    ticket_id: str | None = None


async def _eligible(db: AsyncSession, delivery: PushDelivery, *, check_content: bool = True) -> PushToken | None:
    token = await db.get(PushToken, delivery.push_token_id)
    if token is None or token.user_id != delivery.user_id or check_content and not token.is_active:
        return None
    event = await db.get(NotificationEvent, delivery.notification_id)
    if event is None or event.is_deleted:
        return None
    vault = await db.get(Vault, event.vault_id)
    if vault is None or vault.user_id != delivery.user_id or vault.is_deleted or vault.vault_type != 'cloud':
        return None
    if not check_content:
        return token
    if event.status in {'cancelled', 'dismissed'} or event.is_dismissed or event.is_read:
        return None
    model = {'calendar': CalendarEvent, 'quests': Quest, 'habits': Habit, 'q_cards': CaptureItem}.get(event.source_module)
    if model is not None:
        parent = await db.get(model, event.source_entity_id)
        if parent is None or parent.is_deleted or isinstance(parent, Quest) and parent.status == 'done':
            return None
        if isinstance(parent, CaptureItem) and parent.archived_at is not None:
            return None
    return token


def _finish(delivery: PushDelivery, state: str, now: datetime, error: str | None = None) -> None:
    delivery.state = state
    delivery.lease_id = None
    delivery.lease_until = None
    delivery.updated_at = now
    delivery.last_error_code = error


def _previous_uncertainty(delivery: PushDelivery) -> str | None:
    return delivery.last_error_code if delivery.last_error_code in UNCERTAIN_SEND else None


def _reject(delivery: PushDelivery, now: datetime, error: str, *, receipt: bool = False) -> None:
    uncertain = _previous_uncertainty(delivery) if delivery.source_paused else None
    _finish(delivery, 'unknown' if receipt or uncertain else 'failed', now, uncertain or error)


def _retry(delivery: PushDelivery, now: datetime, error: str, *, receipt: bool = False) -> None:
    prior = _previous_uncertainty(delivery)
    if delivery.source_paused and not receipt:
        reason = prior or error
        _finish(delivery, 'unknown' if reason in UNCERTAIN_SEND else 'failed', now, reason)
        return
    if now >= delivery.expires_at:
        uncertain = receipt or error in UNCERTAIN_SEND or prior is not None
        _finish(delivery, 'unknown' if uncertain else 'failed', now, 'ReceiptUnavailable' if receipt else 'Expired')
        return
    if not receipt and delivery.attempts >= MAX_ATTEMPTS:
        _finish(delivery, 'unknown' if error in UNCERTAIN_SEND else 'failed', now, 'RetryLimit')
        return
    attempt = delivery.receipt_attempts if receipt else delivery.attempts
    delay = min(3600, 30 * 2 ** min(max(attempt - 1, 0), 7)) + int(delivery.id.hex[-2:], 16) % 15
    _finish(delivery, 'accepted' if receipt else 'queued', now, prior or error)
    delivery.next_attempt_at = now + timedelta(seconds=delay)


async def claim_deliveries(user_id: UUID, now: datetime, *, receipts: bool = False) -> list[DeliveryClaim]:
    now = _utc(now)
    idle, busy = ('accepted', 'checking') if receipts else ('queued', 'sending')
    async with AsyncSessionLocal() as db:
        bind_rls_context(db, user_id)
        rows = (await db.execute(select(PushDelivery).where(
            PushDelivery.user_id == user_id, PushDelivery.is_deleted.is_(False),
            PushDelivery.next_attempt_at <= now,
            or_(PushDelivery.state == idle, (PushDelivery.state == busy) & (PushDelivery.lease_until <= now)),
        ).order_by(PushDelivery.next_attempt_at, PushDelivery.created_at, PushDelivery.id)
            .limit(RECEIPT_BATCH if receipts else SEND_BATCH).with_for_update(skip_locked=True))).scalars().all()
        claims = []
        for delivery in rows:
            prior = _previous_uncertainty(delivery)
            if not receipts and delivery.source_paused:
                uncertainty = prior or (PREVIOUS_SEND_UNCONFIRMED if delivery.state == 'sending' else None)
                _finish(delivery, 'unknown' if uncertainty else 'cancelled', now, uncertainty or CAPTURE_INACTIVE)
                continue
            if now >= delivery.expires_at:
                uncertain = receipts or delivery.state == 'sending' or prior is not None
                _finish(delivery, 'unknown' if uncertain else 'failed', now, 'ReceiptUnavailable' if receipts else 'Expired')
                continue
            if not receipts and delivery.attempts >= MAX_ATTEMPTS:
                uncertain = delivery.state == 'sending' or prior is not None
                _finish(delivery, 'unknown' if uncertain else 'failed', now, 'RetryLimit')
                continue
            token = await _eligible(db, delivery, check_content=not receipts)
            if token is None:
                _finish(delivery, 'unknown' if receipts else 'cancelled', now, 'RecipientOrSourceUnavailable')
                continue
            try:
                message = json.loads(delivery.message)
                if not isinstance(message, dict) or receipts and not delivery.ticket_id:
                    raise ValueError('Invalid delivery envelope')
            except (ValueError, TypeError):
                _finish(delivery, 'failed', now, 'InvalidEnvelope')
                continue
            if not receipts and delivery.state == 'sending' and prior is None:
                delivery.last_error_code = PREVIOUS_SEND_UNCONFIRMED
            delivery.state = busy
            delivery.lease_id = uuid4()
            delivery.lease_until = now + timedelta(seconds=LEASE_SECONDS)
            delivery.updated_at = now
            if receipts:
                delivery.receipt_attempts += 1
            else:
                delivery.attempts += 1
            claims.append(DeliveryClaim(delivery.id, user_id, delivery.lease_id, token.id, token.token, message, delivery.ticket_id))
        await db.commit()
        return claims


async def _prepare(claim: DeliveryClaim, now: datetime) -> bool:
    async with AsyncSessionLocal() as db:
        bind_rls_context(db, claim.user_id)
        # Token/account deletion takes this lock before cascading delivery rows.
        token = (await db.execute(select(PushToken).where(
            PushToken.id == claim.token_id, PushToken.user_id == claim.user_id,
        ).with_for_update())).scalar_one_or_none()
        delivery = (await db.execute(select(PushDelivery).where(PushDelivery.id == claim.id).with_for_update())).scalar_one_or_none()
        if (delivery is None or delivery.lease_id != claim.lease_id or delivery.is_deleted
                or delivery.lease_until is None or delivery.lease_until <= now):
            return False
        if claim.ticket_id is None and delivery.source_paused:
            prior = _previous_uncertainty(delivery)
            _finish(delivery, 'unknown' if prior else 'cancelled', now, prior or CAPTURE_INACTIVE)
            await db.commit()
            return False
        token = await _eligible(db, delivery, check_content=claim.ticket_id is None)
        if token is None or token.token != claim.token:
            _finish(delivery, 'unknown' if claim.ticket_id else 'cancelled', now, 'RecipientOrSourceUnavailable')
            await db.commit()
            return False
        return True


def _headers() -> dict[str, str]:
    headers = {'Content-Type': 'application/json', 'Accept': 'application/json'}
    if settings.expo_access_token:
        headers['Authorization'] = f'Bearer {settings.expo_access_token}'
    return headers


def _request_error(response: httpx.Response) -> str | None:
    if response.status_code == 429 or response.status_code >= 500 or response.status_code == 408:
        return 'TemporaryProviderError'
    if response.status_code != 200:
        return 'ProviderConfigurationError' if response.status_code in {401, 403} else 'InvalidProviderRequest'
    return None


def _response_error(payload: object) -> str | None:
    if not isinstance(payload, dict):
        return 'ProviderProtocolError'
    errors = payload.get('errors')
    if not errors:
        return None
    codes = {entry.get('code') for entry in errors if isinstance(entry, dict) and isinstance(entry.get('code'), str)} if isinstance(errors, list) else set()
    if 'UNAUTHORIZED' in codes:
        return 'ProviderConfigurationError'
    if codes & {'PUSH_TOO_MANY_EXPERIENCE_IDS', 'PUSH_TOO_MANY_NOTIFICATIONS', 'PUSH_TOO_MANY_RECEIPTS', 'VALIDATION_ERROR'}:
        return 'InvalidProviderRequest'
    return 'ProviderProtocolError'


async def _record(claim: DeliveryClaim, now: datetime, result: dict | None = None, error: str | None = None, *, receipt: bool = False) -> bool:
    async with AsyncSessionLocal() as db:
        bind_rls_context(db, claim.user_id)
        token = (await db.execute(select(PushToken).where(
            PushToken.id == claim.token_id, PushToken.user_id == claim.user_id,
        ).with_for_update())).scalar_one_or_none()
        delivery = (await db.execute(select(PushDelivery).where(PushDelivery.id == claim.id).with_for_update())).scalar_one_or_none()
        expected_state = 'checking' if receipt else 'sending'
        if delivery is None or delivery.lease_id != claim.lease_id or delivery.state != expected_state or delivery.is_deleted:
            return False
        if error is not None:
            if error in {'TemporaryProviderError', 'TransportError', 'ProviderProtocolError', 'ReceiptPending'}:
                _retry(delivery, now, error, receipt=receipt)
            else:
                _reject(delivery, now, error, receipt=receipt)
        elif result and result.get('status') == 'ok':
            ticket = result.get('id')
            if receipt:
                _finish(delivery, 'provider_received', now)
            elif isinstance(ticket, str) and 0 < len(ticket) <= 128 and ticket.strip() == ticket:
                delivery.ticket_id = ticket
                delivery.accepted_at = now
                delivery.expires_at = now + DELIVERY_LIFETIME
                delivery.next_attempt_at = now + RECEIPT_DELAY
                _finish(delivery, 'accepted', now, _previous_uncertainty(delivery))
            else:
                _retry(delivery, now, 'ProviderProtocolError')
        elif result and result.get('status') == 'error':
            details = result.get('details')
            code = details.get('error') if isinstance(details, dict) else None
            if not isinstance(code, str):
                _retry(delivery, now, 'ProviderProtocolError', receipt=receipt)
            elif code == 'MessageRateExceeded':
                # A negative receipt confirms the provider rejected this attempt; sending can retry.
                delivery.ticket_id = None
                delivery.accepted_at = None
                _retry(delivery, now, 'MessageRateExceeded')
            else:
                safe_code = code if code in {'DeviceNotRegistered', 'MessageTooBig', 'MismatchSenderId', 'InvalidCredentials'} else 'ProviderError'
                _reject(delivery, now, safe_code)
                if code == 'DeviceNotRegistered':
                    if token is not None and token.user_id == claim.user_id and token.token == claim.token:
                        token.is_active = False
                        token.updated_at = now
        else:
            _retry(delivery, now, 'ProviderProtocolError', receipt=receipt)
        await db.commit()
        return True


async def _send_claim(client: httpx.AsyncClient, claim: DeliveryClaim, now: datetime) -> bool:
    if not await _prepare(claim, now):
        return False
    message = {**claim.message, 'to': claim.token}
    if len(json.dumps(message, ensure_ascii=False).encode('utf-8')) > 4096:
        return await _record(claim, now, error='MessageTooBig')
    try:
        response = await client.post(SEND_URL, json=[message], headers=_headers(), timeout=10)
        error = _request_error(response)
        if error:
            return await _record(claim, now, error=error)
        payload = response.json()
        error = _response_error(payload)
        if error:
            return await _record(claim, now, error=error)
        data = payload.get('data')
        if isinstance(data, dict):
            data = [data]
        if not isinstance(data, list) or len(data) != 1 or not isinstance(data[0], dict):
            return await _record(claim, now, error='ProviderProtocolError')
        return await _record(claim, now, result=data[0])
    except httpx.HTTPError:
        return await _record(claim, now, error='TransportError')
    except (ValueError, TypeError):
        return await _record(claim, now, error='ProviderProtocolError')


async def _check_receipts(client: httpx.AsyncClient, claims: list[DeliveryClaim], now: datetime) -> int:
    ready = [claim for claim in claims if await _prepare(claim, now)]
    if not ready:
        return 0
    try:
        response = await client.post(RECEIPTS_URL, json={'ids': [claim.ticket_id for claim in ready]}, headers=_headers(), timeout=10)
        error = _request_error(response)
        payload = response.json() if error is None else {}
        error = error or _response_error(payload)
        data = payload.get('data') if isinstance(payload, dict) and error is None else None
        if error is None and not isinstance(data, dict):
            error = 'ProviderProtocolError'
    except httpx.HTTPError:
        error, data = 'TransportError', None
    except (ValueError, TypeError):
        error, data = 'ProviderProtocolError', None
    changed = 0
    for claim in ready:
        result = data.get(claim.ticket_id) if isinstance(data, dict) else None
        claim_error = error or ('ReceiptPending' if result is None else 'ProviderProtocolError' if not isinstance(result, dict) else None)
        changed += await _record(claim, now, result=result if isinstance(result, dict) else None, error=claim_error, receipt=True)
    return changed


async def deliver_pending_pushes(user_id: UUID, now: datetime | None = None, *, client: httpx.AsyncClient | None = None) -> int:
    now = _utc(now or utc_now())
    send_claims = await claim_deliveries(user_id, now)
    receipt_claims = await claim_deliveries(user_id, now, receipts=True)
    if not send_claims and not receipt_claims:
        return 0

    async def run(provider: httpx.AsyncClient) -> int:
        results = await asyncio.gather(*(_send_claim(provider, claim, now) for claim in send_claims), return_exceptions=True)
        changed = sum(result is True for result in results)
        for result in results:
            if isinstance(result, BaseException):
                logger.warning('Push attempt remains leased after %s; it will be reclaimed', type(result).__name__)
        changed += await _check_receipts(provider, receipt_claims, now)
        return changed

    if client is not None:
        return await run(client)
    async with httpx.AsyncClient() as provider:
        return await run(provider)
