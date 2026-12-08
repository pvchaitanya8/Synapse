"""Name comparisons across the owner's existing Vault labels."""
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Tag


async def vault_tag_name_exists(db: AsyncSession, vault_id: UUID, name: str, *, except_id: UUID | None = None) -> bool:
    # Historic labels may predate whitespace normalization. Keep their identities,
    # while checking a new name against the equivalent existing label.
    comparable = func.lower(func.btrim(func.regexp_replace(Tag.name, "[[:space:]]+", " ", "g")))
    statement = select(Tag.id).where(Tag.vault_id == vault_id, Tag.is_deleted.is_(False),
                                    comparable == func.lower(name))
    if except_id is not None:
        statement = statement.where(Tag.id != except_id)
    return (await db.execute(statement.limit(1))).scalar_one_or_none() is not None
