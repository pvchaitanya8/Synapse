"""Private immutable images for cloud Pages and Canvas; no public object URLs."""
import hashlib
import io
import json
import logging
import warnings
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select
from starlette.concurrency import run_in_threadpool

from backend.browser_operations import existing_operation
from backend.db.models import BrowserOperationReceipt, Canvas, MediaAsset, Page, Vault
from backend.db.session import get_db
from backend.rate_limiter import limiter
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.utils.storage import r2_configured, read_object, upload_file
from backend.utils.uploads import MAX_UPLOAD_BYTES, receive_file

router = APIRouter(prefix="/media", tags=["media"], dependencies=[Depends(set_rls_context)])
logger = logging.getLogger(__name__)
IMAGE_TYPES = {"PNG": "image/png", "JPEG": "image/jpeg", "GIF": "image/gif", "WEBP": "image/webp", "AVIF": "image/avif"}
MAX_IMAGE_PIXELS = 20_000_000
MAX_ANIMATION_PIXELS = 50_000_000
MAX_FRAMES = 200


class ImageAcknowledgment(BaseModel):
    id: UUID
    src: str
    filename: str
    mime_type: str
    width: int
    height: int
    size_bytes: int


def validate_image(data: bytes, mime: str) -> tuple[int, int]:
    """Decode bounded raster frames, rejecting active formats and MIME spoofing."""
    if mime not in IMAGE_TYPES.values():
        raise HTTPException(422, "Use a PNG, JPG, GIF, WebP, or AVIF image.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=list(IMAGE_TYPES)) as image:
                if IMAGE_TYPES.get(image.format) != mime:
                    raise HTTPException(422, "The image format does not match its file type.")
                width, height = image.size
                if width * height > MAX_IMAGE_PIXELS:
                    raise HTTPException(422, "Images must contain no more than 20 million pixels.")
                image.verify()
            with Image.open(io.BytesIO(data), formats=list(IMAGE_TYPES)) as image:
                pixels, frames = 0, 0
                while True:
                    frames += 1
                    pixels += image.width * image.height
                    if frames > MAX_FRAMES or pixels > MAX_ANIMATION_PIXELS:
                        raise HTTPException(422, "This animation is too large. Use a smaller image.")
                    image.load()
                    try:
                        image.seek(frames)
                    except EOFError:
                        break
                return width, height
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise HTTPException(422, "The image is damaged or too large. Select a different file.") from exc


def parent_query(kind: str, parent_id: UUID, user_id: UUID):
    model = Page if kind == "pages" else Canvas
    return select(model).join(Vault, Vault.id == model.vault_id).where(
        model.id == parent_id, model.is_deleted.is_(False), Vault.user_id == user_id,
        Vault.is_deleted.is_(False), Vault.vault_type == "cloud",
    ), model


async def authorized_asset(asset_id: UUID, user_id: UUID, db: AsyncSession) -> MediaAsset:
    asset = (await db.execute(select(MediaAsset).where(MediaAsset.id == asset_id, MediaAsset.user_id == user_id))).scalar_one_or_none()
    if asset is None:
        raise HTTPException(404, "Image not found.")
    query, _ = parent_query("pages" if asset.page_id else "canvases", asset.page_id or asset.canvas_id, user_id)
    parent = (await db.execute(query)).scalar_one_or_none()
    if parent is None or parent.vault_id != asset.vault_id:
        raise HTTPException(404, "Image not found in an active cloud document.")
    if asset.storage_key != f"media/{asset.vault_id}/{asset.id.hex}/image" or asset.mime_type not in IMAGE_TYPES.values():
        raise HTTPException(409, "The image storage reference is invalid.")
    return asset


@router.put("/{kind}/{parent_id}/{asset_id}/content", response_model=ImageAcknowledgment)
@limiter.limit("30/minute")
async def upload_image(
    request: Request, kind: Literal["pages", "canvases"], parent_id: UUID, asset_id: UUID,
    file_name: str = Header(alias="X-File-Name"), file_sha256: str = Header(alias="X-File-SHA256"),
    user_id: UUID = Depends(get_current_user_id), db: AsyncSession = Depends(get_db),
) -> ImageAcknowledgment:
    query, model = parent_query(kind, parent_id, user_id)
    if (await db.execute(query)).scalar_one_or_none() is None:
        raise HTTPException(404, "Document not found in an active cloud vault.")
    uploaded = await receive_file(request, file_name, file_sha256)
    operation_id = f"image-upload:{asset_id}"
    fingerprint = hashlib.sha256(json.dumps({"kind": kind, "parent": str(parent_id), "filename": uploaded.filename,
        "mime": uploaded.mime, "sha256": uploaded.sha256}, sort_keys=True).encode()).hexdigest()
    receipt = await existing_operation(db, user_id, operation_id)
    if receipt is not None:
        if receipt.request_hash != fingerprint or not receipt.response_json:
            raise HTTPException(409, "This image identifier was already used for a different file.")
        await authorized_asset(asset_id, user_id, db)
        return ImageAcknowledgment.model_validate_json(receipt.response_json)
    width, height = await run_in_threadpool(validate_image, uploaded.data, uploaded.mime)
    parent = (await db.execute(query.with_for_update(of=(model, Vault)))).scalar_one_or_none()
    if parent is None:
        raise HTTPException(404, "The document was removed while uploading.")
    if not r2_configured():
        raise HTTPException(503, "Image storage is unavailable. Retry this file later.")
    asset = MediaAsset(id=asset_id, user_id=user_id, vault_id=parent.vault_id,
        page_id=parent_id if kind == "pages" else None, canvas_id=parent_id if kind == "canvases" else None,
        filename=uploaded.filename, mime_type=uploaded.mime, size_bytes=len(uploaded.data), sha256=uploaded.sha256,
        width=width, height=height, storage_key=f"media/{parent.vault_id}/{asset_id.hex}/image")
    db.add(asset)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "This image identifier is already in use.") from exc
    try:
        await run_in_threadpool(upload_file, asset.storage_key, uploaded.data, uploaded.mime)
    except Exception as exc:
        logger.warning("Private image storage upload failed (%s)", type(exc).__name__)
        raise HTTPException(503, "The image could not be stored. Retry the same file.") from exc
    acknowledgment = ImageAcknowledgment(id=asset_id, src=f"/api/v1/media/{asset_id}/content", filename=asset.filename,
        mime_type=asset.mime_type, width=width, height=height, size_bytes=asset.size_bytes)
    db.add(BrowserOperationReceipt(user_id=user_id, operation_id=operation_id, request_hash=fingerprint,
        response_json=acknowledgment.model_dump_json()))
    await db.commit()
    return acknowledgment


@router.get("/{asset_id}/content")
async def get_image(asset_id: UUID, user_id: UUID = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)) -> Response:
    asset = await authorized_asset(asset_id, user_id, db)
    if not r2_configured():
        raise HTTPException(503, "Image storage is unavailable. Retry later.")
    try:
        data = await run_in_threadpool(read_object, asset.storage_key, MAX_UPLOAD_BYTES)
        if len(data) != asset.size_bytes or hashlib.sha256(data).hexdigest() != asset.sha256:
            raise ValueError("Image integrity check failed.")
    except Exception as exc:
        logger.warning("Private image storage read failed (%s)", type(exc).__name__)
        raise HTTPException(503, "The image could not be loaded. Retry later.") from exc
    return Response(data, media_type=asset.mime_type, headers={"Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; sandbox", "Referrer-Policy": "no-referrer"})
