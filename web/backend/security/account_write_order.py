"""Order Cloud Databank resource locks against erasure across a user's sessions."""

import hashlib
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def hold_account_write_gate(db: AsyncSession, user_id: UUID, *, erasing: bool = False) -> None:
    digest = hashlib.sha256(f"synapse:account-write-gate:{user_id}".encode()).digest()
    key = int.from_bytes(digest[:8], "big", signed=True)
    if erasing:
        statement = text("SELECT pg_advisory_xact_lock(:key)")
    else:
        statement = text("SELECT pg_advisory_xact_lock_shared(:key)")
    await db.execute(statement, {"key": key})
