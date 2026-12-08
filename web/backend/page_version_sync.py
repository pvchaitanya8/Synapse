"""Page snapshot validation shared by revision-checked and native sync writes."""
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Page, PageVersion, Vault


async def validate_page_version(db: AsyncSession, existing: PageVersion | None, payload: dict, *, deleting: bool) -> None:
    page_id = UUID(str(payload.get('page_id', existing.page_id if existing else None)))
    if existing is not None and page_id != existing.page_id:
        raise HTTPException(422, 'A page version cannot move between pages.')
    parent = (await db.execute(select(Page).join(Vault, Vault.id == Page.vault_id).where(
        Page.id == page_id, Vault.vault_type == 'cloud', Vault.is_deleted.is_(False),
    ))).scalar_one_or_none()
    if parent is None or parent.is_deleted and not deleting:
        raise HTTPException(404, 'This page is unavailable. Restore it through Trash before saving a version.')
    if 'is_deleted' in payload and type(payload['is_deleted']) is not bool:
        raise HTTPException(422, 'is_deleted must be a boolean.')
    if deleting:
        payload['is_deleted'] = True
        return
    if existing is not None and existing.is_deleted:
        raise HTTPException(409, 'A deleted page version cannot be restored by an ordinary sync write.')
    merged = {**(existing.model_dump() if existing else {}), **payload}
    if type(merged.get('version_number')) is not int or merged['version_number'] < 1:
        raise HTTPException(422, 'Version number must be a positive integer.')
    if type(merged.get('word_count', 0)) is not int:
        raise HTTPException(422, 'Version word count must be an integer.')
    if not isinstance(merged.get('title'), str) or not isinstance(merged.get('content_snapshot'), str):
        raise HTTPException(422, 'Version title and snapshot must be text.')
    # Reuse the REST contract rather than maintaining separate sync limits.
    from backend.api.v1.page_versions import _validate_version_payload
    from backend.schemas.page_versions import CreatePageVersionRequest
    title, _, _ = _validate_version_payload(CreatePageVersionRequest(
        title=merged['title'], content_snapshot=merged['content_snapshot'],
        word_count=merged.get('word_count', 0), created_by=merged.get('created_by', 'user'),
    ))
    payload['title'] = title
