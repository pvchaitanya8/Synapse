from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import QuestAttachment
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.utils.storage import (
    generate_presigned_upload_url,
    generate_presigned_url,
    r2_configured,
)

router = APIRouter(
    prefix="/attachments",
    tags=["attachments"],
    dependencies=[Depends(set_rls_context)],
)

_R2_NOT_CONFIGURED = {"detail": "Object storage not configured"}


@router.post("/{attachment_id}/upload-url")
async def get_upload_url(
    attachment_id: UUID,
    content_type: str = Query(default="application/octet-stream"),
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Return a presigned PUT URL so the client can upload a file directly to R2."""
    if not r2_configured():
        raise HTTPException(status_code=501, detail="Object storage not configured")

    stmt = select(QuestAttachment).where(
        QuestAttachment.id == attachment_id,
        QuestAttachment.user_id == user_id,
        QuestAttachment.is_deleted.is_(False),
    )
    attachment = (await db.execute(stmt)).scalar_one_or_none()
    if attachment is None:
        raise HTTPException(status_code=404, detail="Attachment not found")

    upload_url = generate_presigned_upload_url(attachment.storage_key, content_type=content_type)
    return {"upload_url": upload_url, "key": attachment.storage_key}


@router.get("/{attachment_id}/download-url")
async def get_download_url(
    attachment_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Return a short-lived presigned GET URL for downloading an attachment."""
    if not r2_configured():
        raise HTTPException(status_code=501, detail="Object storage not configured")

    stmt = select(QuestAttachment).where(
        QuestAttachment.id == attachment_id,
        QuestAttachment.user_id == user_id,
        QuestAttachment.is_deleted.is_(False),
    )
    attachment = (await db.execute(stmt)).scalar_one_or_none()
    if attachment is None:
        raise HTTPException(status_code=404, detail="Attachment not found")

    download_url = generate_presigned_url(attachment.storage_key)
    return {"download_url": download_url, "expires_in": 3600}
