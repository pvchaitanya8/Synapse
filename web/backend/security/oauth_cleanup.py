"""Lifecycle-owned cleanup of expired operational sign-in material only."""
import asyncio
import logging

from backend.config import settings
from backend.db.session import AsyncSessionLocal
from backend.security.oauth_handoff import erase_expired

logger = logging.getLogger(__name__)
_task: asyncio.Task | None = None


async def _loop() -> None:
    while True:
        try:
            async with AsyncSessionLocal() as db:
                await erase_expired(db, batch=100)
        except Exception:
            # Operational error only. No exception SQL/parameters or payloads.
            logger.warning('Temporary sign-in cleanup unavailable; retry scheduled')
        await asyncio.sleep(60)


def start_cleanup() -> None:
    global _task
    if settings.oauth_handoff_key.get_secret_value() and (_task is None or _task.done()):
        _task = asyncio.create_task(_loop())


async def stop_cleanup() -> None:
    global _task
    if _task is not None:
        _task.cancel()
        try:
            await _task
        except asyncio.CancelledError:
            pass
        _task = None
