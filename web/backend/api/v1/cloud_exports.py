"""Ordinary unlocked browser Cloud export; existing guest/native paths stay closed."""
import asyncio
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.cloud_export_authority import change_item_export_grant
from backend.cloud_exports import build_cloud_artifact
from backend.db.session import get_db
from backend.schemas.cloud_exports import (ChangeItemExportGrant, CloudExportPreview, CloudExportSelection,
                                          DownloadCloudSelection, ItemExportGrantReceipt)
from backend.security.auth import get_current_user_id
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context


router = APIRouter(prefix="/vaults/{vault_id}/exports", route_class=PrivateScopedVaultRoute,
                   dependencies=[Depends(set_rls_context)])


@router.post("/preview", response_model=CloudExportPreview)
async def preview_export(vault_id: UUID, body: CloudExportSelection,
                         db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    return (await build_cloud_artifact(db, vault_id, actor, body)).preview


@router.post("/download")
async def download_export(vault_id: UUID, body: DownloadCloudSelection,
                          db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    selection = CloudExportSelection(scope=body.scope, items=body.items)
    artifact = await build_cloud_artifact(db, vault_id, actor, selection, expected_digest=body.snapshot_digest)
    return Response(artifact.content, media_type="application/json",
                    headers={"Content-Disposition": f'attachment; filename="{artifact.preview.filename}"',
                             "X-Content-Type-Options": "nosniff"})


@router.post("/policy", response_model=ItemExportGrantReceipt)
async def set_item_export_policy(vault_id: UUID, body: ChangeItemExportGrant,
                                db: AsyncSession = Depends(get_db), actor: UUID = Depends(get_current_user_id)):
    try:
        async with asyncio.timeout(12):
            return await change_item_export_grant(db, vault_id, actor, body)
    except (SQLAlchemyError, TimeoutError):
        raise HTTPException(503, "The policy outcome is uncertain. Keep and retry the original request.") from None
