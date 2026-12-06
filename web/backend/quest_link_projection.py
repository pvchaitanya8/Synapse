"""Current-authority relationship metadata; retained rows are never rewritten by reads."""
from uuid import UUID

from sqlalchemy import tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CalendarEvent, Canvas, CaptureItem, Page, Quest, QuestAttachment, Vault
from backend.security.browser_session import BROWSER_REQUEST, has_browser_authority, hold_browser_authority


async def project_quest_links(db: AsyncSession, attachments: list[QuestAttachment]) -> dict[UUID, dict]:
    from backend.api.v1.quest_attachments import LINK_MIME_TYPE, _parse_link_storage_key

    links = {}
    for item in attachments:
        if item.mime_type != LINK_MIME_TYPE:
            continue
        parsed = _parse_link_storage_key(item.storage_key)
        try:
            target = UUID(parsed[1]) if parsed else None
        except ValueError:
            target = None
        links[item.id] = (item, parsed[0] if parsed else None, target)
    if not links:
        return {}
    await hold_browser_authority(db)
    if has_browser_authority(db):
        db.sync_session.info[BROWSER_REQUEST].state.scoped_vault_read_session = db
    parents = dict((await db.execute(select(Quest.id, Quest.vault_id).join(Vault, Vault.id == Quest.vault_id).where(
        Quest.id.in_({item.quest_id for item, _, _ in links.values()}), Quest.is_deleted.is_(False),
        Vault.is_deleted.is_(False), Vault.vault_type == "cloud",
    ))).all())
    available = {}
    for kind, model in {"page": Page, "canvas": Canvas, "q_card": CaptureItem, "calendar_event": CalendarEvent}.items():
        pairs = sorted({(parents[item.quest_id], identity) for item, target_kind, identity in links.values()
                        if kind == target_kind and identity is not None and item.quest_id in parents}, key=str)
        for start in range(0, len(pairs), 256):
            # Both endpoint scopes must match; RLS still applies to every target.
            rows = (await db.execute(select(model.vault_id, model.id, model.title).where(
                tuple_(model.vault_id, model.id).in_(pairs[start:start + 256]), model.is_deleted.is_(False),
            ))).all()
            available.update({(kind, vault_id, identity): title or "Untitled linked item"
                              for vault_id, identity, title in rows})
    result = {}
    for identity, (item, kind, target) in links.items():
        title = available.get((kind, parents.get(item.quest_id), target))
        result[identity] = {"filename": title if title is not None else "Linked item unavailable",
                            "link_available": title is not None}
    await hold_browser_authority(db)
    return result
