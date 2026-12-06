"""Shared Quest ordering boundaries; legacy repairs run in a forward migration."""
import hashlib
import re

from fastapi import HTTPException
from py_lexorank import LexoRank, LexoRankKey
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


MAX_RANK_LENGTH = 256
_RANK = re.compile(r"0\|[0-9a-z]{6}:[0-9a-z]*\Z", re.ASCII)


async def lock_order_scope(db: AsyncSession, scope: str) -> None:
    # A missing last row cannot be row-locked. Serialize server append allocation until commit.
    key = int.from_bytes(hashlib.sha256(f"quest-order:{scope}".encode()).digest()[:8], "big", signed=True)
    await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})


def valid_quest_rank(value: object) -> bool:
    if not isinstance(value, str) or len(value) > MAX_RANK_LENGTH or not _RANK.fullmatch(value):
        return False
    try:
        if str(LexoRank.parse(value)) != value:
            return False
        # Both sentinels and noncanonical decimals break neighbor-based reordering.
        if value in {"0|000000:", "0|zzzzzz:"}:
            return False
        return "0|000000:" < value < "0|zzzzzz:"
    except (ValueError, TypeError, IndexError):
        return False


def validate_rank_write(existing, payload: dict) -> None:
    """Reject new invalid values, but allow unchanged legacy values in full-row echoes."""
    if "ordering_index" not in payload:
        if existing is None:
            raise HTTPException(422, "ordering_index is required.")
        return
    value = payload["ordering_index"]
    if existing is not None and value == existing.ordering_index:
        return
    if not valid_quest_rank(value):
        raise HTTPException(422, "ordering_index must be a canonical Quest LexoRank, not an empty, legacy or boundary value.")


def next_quest_rank(last: str | None) -> str:
    if last is None:
        return LexoRankKey.init_for_empty_list()
    if not valid_quest_rank(last):
        raise HTTPException(409, "This list has legacy ordering. Apply the Quest ordering repair migration, then reload before adding or completing tasks.")
    try:
        following = LexoRankKey.insert_after(last)
    except (ValueError, TypeError, IndexError) as exc:
        raise HTTPException(409, "This list needs ordering repair before another item can be added.") from exc
    if not valid_quest_rank(following) or following <= last:
        raise HTTPException(409, "This list needs ordering repair before another item can be added.")
    return following
