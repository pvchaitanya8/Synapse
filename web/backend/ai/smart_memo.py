"""Resolve a bounded, immutable origin without admitting other Capture records."""

import hashlib
import json
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import CaptureItem, SmartMemoOrigin


def content_digest(title: str, body: str) -> str:
    wire = json.dumps({"body": body, "title": title}, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(wire.encode("utf-8")).hexdigest()


async def current_memo_source(db: AsyncSession, vault_id: UUID, actor: UUID, identity: UUID,
                              *, write: bool = False) -> CaptureItem | None:
    # The caller holds the Vault authorization order. Share-lock the actual row
    # so native or browser edits cannot invalidate a selected revision mid-decision.
    result = await db.execute(select(CaptureItem, SmartMemoOrigin).join(
        SmartMemoOrigin, SmartMemoOrigin.capture_id == CaptureItem.id,
    ).where(CaptureItem.id == identity, CaptureItem.user_id == actor, CaptureItem.vault_id == vault_id,
            CaptureItem.is_deleted.is_(False), CaptureItem.is_triaged.is_(False), CaptureItem.archived_at.is_(None),
            CaptureItem.audio_url.is_(None), CaptureItem.audio_transcription.is_(None),
            SmartMemoOrigin.vault_id == vault_id, SmartMemoOrigin.user_id == actor,
    ).with_for_update(read=not write, of=CaptureItem).execution_options(populate_existing=True))
    saved = result.one_or_none()
    if saved is None:
        return None
    capture, origin = saved
    if capture.hlc_timestamp != origin.capture_revision or content_digest(capture.title, capture.body) != origin.content_digest:
        return None
    return capture
