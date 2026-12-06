import hashlib
import json
import logging
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import IntegrityError
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, Quest, QuestAttachment, Vault
from backend.api.v1.quest_attachments import AttachmentResponse, LINK_MIME_TYPE, _to_attachment_response
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.utils.storage import (
    generate_presigned_upload_url,
    generate_presigned_url,
    r2_configured,
    upload_file,
)
from backend.sync_utils import generate_server_hlc
from backend.rate_limiter import limiter
from backend.utils.uploads import MAX_UPLOAD_BYTES, receive_file

router = APIRouter(
    prefix="/attachments",
    tags=["attachments"],
    dependencies=[Depends(set_rls_context)],
)

_R2_NOT_CONFIGURED = {"detail": "Object storage not configured"}
MAX_ATTACHMENT_BYTES = MAX_UPLOAD_BYTES
logger = logging.getLogger(__name__)


async def _attachment(attachment_id: UUID, user_id: UUID, db: AsyncSession) -> QuestAttachment:
    stmt = select(QuestAttachment).join(Quest, Quest.id == QuestAttachment.quest_id).join(
        Vault, Vault.id == Quest.vault_id,
    ).where(
        QuestAttachment.id == attachment_id, QuestAttachment.user_id == user_id,
        QuestAttachment.is_deleted.is_(False), Quest.is_deleted.is_(False),
        Vault.user_id == user_id, Vault.is_deleted.is_(False), Vault.vault_type == "cloud",
    )
    item = (await db.execute(stmt)).scalar_one_or_none()
    if item is None:
        raise HTTPException(404, "Attachment not found.")
    # Synced metadata must not turn the signing API into a proxy for other object keys.
    prefix = f"attachments/{item.quest_id}/"
    if item.mime_type == LINK_MIME_TYPE or not item.storage_key.startswith(prefix):
        raise HTTPException(409, "This item is not a cloud file attachment.")
    suffix = item.storage_key.removeprefix(prefix)
    if len(suffix.split("/")) != 2 or any(part in {"", ".", ".."} for part in suffix.split("/")):
        raise HTTPException(409, "The attachment storage reference is invalid.")
    return item


@router.put("/quests/{quest_id}/{attachment_id}/content", response_model=AttachmentResponse)
@limiter.limit("30/minute")
async def upload_quest_file(
    request: Request,
    quest_id: UUID,
    attachment_id: UUID,
    file_name: str = Header(alias="X-File-Name"),
    file_sha256: str = Header(alias="X-File-SHA256"),
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> AttachmentResponse:
    """A bounded same-origin upload, with metadata and acknowledgment in one transaction."""
    quest_query = select(Quest).join(Vault, Vault.id == Quest.vault_id).where(
        Quest.id == quest_id, Quest.is_deleted.is_(False), Vault.user_id == user_id,
        Vault.is_deleted.is_(False), Vault.vault_type == "cloud",
    )
    if (await db.execute(quest_query)).scalar_one_or_none() is None:
        raise HTTPException(404, "Quest not found in an active cloud vault.")
    uploaded = await receive_file(request, file_name, file_sha256)
    filename, mime, data = uploaded.filename, uploaded.mime, uploaded.data

    operation_id = f"attachment-upload:{attachment_id}"
    fingerprint = hashlib.sha256(json.dumps({"quest": str(quest_id), "filename": filename,
        "mime": mime, "size": len(data), "sha256": file_sha256}, sort_keys=True).encode()).hexdigest()
    receipt = await existing_operation(db, user_id, operation_id)
    if receipt is not None:
        if receipt.request_hash != fingerprint or not receipt.response_json:
            raise HTTPException(409, "This upload identifier was already used for a different file.")
        await _attachment(attachment_id, user_id, db)
        return AttachmentResponse.model_validate_json(receipt.response_json)

    # Lock the parent after receiving bytes; deletion cannot race the durable write.
    if (await db.execute(quest_query.with_for_update(of=(Quest, Vault)))).scalar_one_or_none() is None:
        raise HTTPException(404, "The quest or vault was removed while uploading.")
    if await db.get(QuestAttachment, attachment_id) is not None:
        raise HTTPException(409, "This attachment identifier is already in use.")
    if not r2_configured():
        raise HTTPException(503, "File storage is unavailable. Your file has not been attached; retry later.")
    key = f"attachments/{quest_id}/{attachment_id.hex}/{filename}"
    item = QuestAttachment(id=attachment_id, quest_id=quest_id, user_id=user_id, filename=filename,
        mime_type=mime, size_bytes=len(data), storage_key=key, upload_status="cloud_r2",
        hlc_timestamp=generate_server_hlc())
    db.add(item)
    try:
        # Reserve the ID before external I/O, including collisions hidden by another owner's RLS.
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "This attachment identifier is already in use.") from exc
    try:
        await run_in_threadpool(upload_file, key, bytes(data), mime)
    except Exception as exc:
        logger.warning("Quest file storage upload failed (%s)", type(exc).__name__)
        raise HTTPException(503, "The file could not be stored. Retry the same upload.") from exc
    acknowledgment = _to_attachment_response(item)
    db.add(BrowserOperationReceipt(user_id=user_id, operation_id=operation_id,
        request_hash=fingerprint, response_json=acknowledgment.model_dump_json()))
    await db.commit()
    return acknowledgment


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

    attachment = await _attachment(attachment_id, user_id, db)
    if attachment.upload_status != "pending_upload":
        raise HTTPException(409, "An uploaded attachment cannot be overwritten. Attach a new file instead.")
    if content_type != attachment.mime_type:
        raise HTTPException(422, "Content type must match the selected attachment.")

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

    attachment = await _attachment(attachment_id, user_id, db)
    if attachment.upload_status != "cloud_r2":
        raise HTTPException(409, "This file has not finished uploading.")

    download_url = generate_presigned_url(attachment.storage_key, expires_in=300, filename=attachment.filename)
    return {"download_url": download_url, "expires_in": 300}
