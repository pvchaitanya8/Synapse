"""Capture-specific authority for polymorphic tag links."""
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CaptureItem, EntityTag, Tag, Vault


async def require_capture_tag_move(db: AsyncSession, capture_id: UUID, source_vault: UUID | None) -> None:
    active_link = (await db.execute(select(EntityTag.id).join(Tag, Tag.id == EntityTag.tag_id).where(
        EntityTag.entity_id == capture_id, EntityTag.entity_type == "q_card", EntityTag.is_deleted.is_(False),
        Tag.vault_id == source_vault, Tag.is_deleted.is_(False),
    ).limit(1))).scalar_one_or_none()
    if active_link is not None:
        raise HTTPException(409, "Remove applied tags before moving the Capture to another Vault.")


async def validate_capture_category(db: AsyncSession, actor: UUID, vault_id: UUID | None, category_id: UUID) -> None:
    label = await db.execute(select(Tag.id).join(Vault, Vault.id == Tag.vault_id).where(
        Tag.id == category_id, Tag.vault_id == vault_id, Tag.is_deleted.is_(False),
        Vault.user_id == actor, Vault.vault_type == "cloud", Vault.is_deleted.is_(False),
    ))
    if label.scalar_one_or_none() is None:
        raise HTTPException(404, "This category is unavailable in the Capture's Vault.")


async def lock_tag_capture(db: AsyncSession, actor: UUID, capture_id: UUID, vault_id: UUID | None) -> CaptureItem:
    capture = (await db.execute(select(CaptureItem).join(Vault, Vault.id == CaptureItem.vault_id).where(
        CaptureItem.id == capture_id, CaptureItem.user_id == actor, CaptureItem.is_deleted.is_(False),
        Vault.id == vault_id, Vault.user_id == actor, Vault.vault_type == "cloud", Vault.is_deleted.is_(False),
    ).with_for_update(of=CaptureItem))).scalar_one_or_none()
    if capture is None:
        raise HTTPException(404, "Capture tags are unavailable.")
    if capture.archived_at is not None:
        raise HTTPException(409, "Restore the archived Capture before changing its tags.")
    return capture


async def validate_capture_tag_sync(db: AsyncSession, actor: UUID, existing: EntityTag | None,
                                    payload: dict, *, removing: bool) -> None:
    target_type = payload.get("entity_type", getattr(existing, "entity_type", None))
    if target_type != "q_card" and getattr(existing, "entity_type", None) != "q_card":
        return
    from backend.security.browser_session import has_browser_authority
    if has_browser_authority(db):
        raise HTTPException(422, "Change Capture tags through the scoped Capture workflow.")
    target_id = UUID(str(payload.get("entity_id", getattr(existing, "entity_id", None))))
    tag_id = UUID(str(payload.get("tag_id", getattr(existing, "tag_id", None))))
    if existing and (target_type, target_id, tag_id) != (existing.entity_type, existing.entity_id, existing.tag_id):
        raise HTTPException(422, "A Capture tag link cannot change its identity.")
    tag = (await db.execute(select(Tag).where(Tag.id == tag_id))).scalar_one_or_none()
    if tag is None or (tag.is_deleted and not removing):
        raise HTTPException(404, "Capture tags are unavailable.")
    await lock_tag_capture(db, actor, target_id, tag.vault_id)
    if not removing:
        duplicates = select(EntityTag.id).where(EntityTag.entity_type == "q_card", EntityTag.entity_id == target_id,
                                               EntityTag.tag_id == tag_id, EntityTag.is_deleted.is_(False))
        if existing is not None:
            duplicates = duplicates.where(EntityTag.id != existing.id)
        if (await db.execute(duplicates.limit(1))).scalar_one_or_none() is not None:
            raise HTTPException(409, "This tag is already applied.")
    for key, value in (("tag_id", tag_id), ("entity_id", target_id)):
        if key in payload:
            payload[key] = value
