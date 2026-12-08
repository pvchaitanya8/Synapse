"""Scoped credentials and PIN verification for the isolated Web demo."""
import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta
from urllib.parse import urlsplit

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings

INVITATION_LIFETIME = timedelta(hours=72)
SESSION_LIFETIME = timedelta(hours=6)
IDLE_LIFETIME = timedelta(hours=1)
LOCK_IDLE = timedelta(minutes=5)
PIN_COOLDOWN = timedelta(minutes=15)
CLEANUP_START_LIMIT = timedelta(hours=72)


def guest_key() -> bytes:
    key = settings.web_guest_key.get_secret_value().encode()
    database = urlsplit(settings.database_url)
    isolated = database.hostname == "127.0.0.1" and bool(re.fullmatch(r"/synapse_test_[a-f0-9]{32}", database.path))
    origin = urlsplit(settings.web_origin)
    if (not settings.web_guest_demo_enabled or len(key) < 32 or not isolated
            or origin.hostname not in {"127.0.0.1", "localhost"}):
        raise HTTPException(404, "Demo workspace unavailable.")
    return key


def credential_digest(kind: str, value: str) -> str:
    return hmac.digest(guest_key(), f"synapse-demo/{kind}/{value}".encode(), "sha256").hex()


async def bind_credential(db: AsyncSession, kind: str, digest: str) -> None:
    setting = {"invitation": "app.web_guest_invitation", "session": "app.web_guest_session"}[kind]
    await db.execute(text("SELECT set_config(:setting, :digest, true)"), {"setting": setting, "digest": digest})


def _pin_hash(pin: str, salt: bytes) -> str:
    candidate = hmac.digest(guest_key(), b"synapse-demo/pin/" + pin.encode("ascii"), "sha256")
    return hashlib.scrypt(candidate, salt=salt, n=2**15, r=8, p=1, maxmem=64 * 1024**2, dklen=32).hex()


def hash_pin(pin: str) -> str:
    salt = secrets.token_bytes(16)
    return salt.hex() + ":" + _pin_hash(pin, salt)


def matches_pin(pin: str, verifier: str) -> bool:
    salt, expected = verifier.split(":", 1)
    return hmac.compare_digest(_pin_hash(pin, bytes.fromhex(salt)), expected)


def session_deadline(started_at: datetime, last_activity_at: datetime) -> datetime:
    return min(started_at + SESSION_LIFETIME, last_activity_at + IDLE_LIFETIME)
