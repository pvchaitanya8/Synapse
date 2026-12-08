"""Reviewed, session-bound Cloud JSON artifacts; never an account database dump."""
from dataclasses import dataclass
from datetime import datetime, timezone
import asyncio
import hashlib
import hmac
import json
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select, tuple_
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.cloud_export_content import MAX_EXPORT_BYTES, load_export_content
from backend.cloud_export_snapshot import cloud_export_snapshot
from backend.config import settings
from backend.db.models import VaultItemExportGrant, VaultMembership
from backend.schemas.cloud_exports import CloudExportPreview, CloudExportSelection, ExportCounts
from backend.security.browser_session import BROWSER_AUTHORITY, hold_browser_authority


OMISSIONS = [
    "Personal modules, private Quest-to-Page relationships and Capture provenance are excluded.",
    "Trash, tombstones, retained field/version history and computed caches are excluded.",
    "Structured media nodes, attachment files and Page cover/banner assets are excluded. Authored text stays as written.",
    "Relations outside the included active content are redacted; affected saved-view configurations need review.",
    "Other people's private saved views, memberships, permissions, credentials and sessions are excluded.",
]
NOTICE = ("This is an unencrypted Cloud content JSON selection, not a complete backup or a Local Vault archive. "
          "Store it privately. Import/restore and the omitted categories are not supported by this format.")


@dataclass(frozen=True)
class CloudArtifact:
    preview: CloudExportPreview
    content: bytes


def json_bytes(value) -> bytes:
    def encode(item):
        if isinstance(item, UUID):
            return str(item)
        if isinstance(item, datetime):
            return item.replace(tzinfo=item.tzinfo or timezone.utc).astimezone(timezone.utc).isoformat()
        raise TypeError("Unsupported export value")

    return json.dumps(value, default=encode, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, allow_nan=False).encode("utf-8")


async def authority_binding(db: AsyncSession, vault_id: UUID, actor: UUID, role: str,
                            selection: CloudExportSelection) -> bytes:
    # These values only bind the review digest; none enters the download.
    context = {"actor": actor, "vault": vault_id, "role": role,
               "browser": db.sync_session.info[BROWSER_AUTHORITY]}
    if role != "owner":
        member = (await db.execute(select(VaultMembership.revision).where(
            VaultMembership.vault_id == vault_id, VaultMembership.user_id == actor,
            VaultMembership.revoked.is_(False),
        ))).scalar_one_or_none()
        if member is None:
            raise HTTPException(403, "Current item export permission is required.")
        grants = (await db.execute(select(VaultItemExportGrant.entity_type, VaultItemExportGrant.entity_id,
            VaultItemExportGrant.membership_revision, VaultItemExportGrant.revision).where(
                VaultItemExportGrant.vault_id == vault_id, VaultItemExportGrant.user_id == actor,
                VaultItemExportGrant.revoked.is_(False), VaultItemExportGrant.membership_revision == member,
                tuple_(VaultItemExportGrant.entity_type, VaultItemExportGrant.entity_id).in_(
                    [(item.kind, item.id) for item in selection.items]),
            ).order_by(VaultItemExportGrant.entity_type, VaultItemExportGrant.entity_id))).all()
        if len(grants) != len(selection.items):
            raise HTTPException(403, "Current item export permission is required.")
        context.update(membership_revision=member, item_grants=[list(row) for row in grants])
    await hold_browser_authority(db)
    return json_bytes(context)


async def build_cloud_artifact(db: AsyncSession, vault_id: UUID, actor: UUID,
                               selection: CloudExportSelection, *, expected_digest: str | None = None) -> CloudArtifact:
    try:
        async with asyncio.timeout(12):
            return await assemble_cloud_artifact(db, vault_id, actor, selection, expected_digest)
    except (SQLAlchemyError, TimeoutError):
        # Driver diagnostics can contain parameter values; never echo them.
        raise HTTPException(503, "The export could not complete. Review the selection and try again.") from None


async def assemble_cloud_artifact(db: AsyncSession, vault_id: UUID, actor: UUID, selection: CloudExportSelection,
                                  expected_digest: str | None) -> CloudArtifact:
    async with cloud_export_snapshot(db, vault_id, actor, selection) as (reader, access):
        content = await load_export_content(reader, vault_id, actor, selection, access.role)
        omissions = list(OMISSIONS)
        if content["omitted_media"]:
            omissions.append(f'{content["omitted_media"]} media elements were omitted from this selection.')
        if selection.scope == "items":
            omissions.append("Parent folder context is excluded from item selections.")
            if access.role != "owner":
                omissions.append("A Collection selection includes only Pages separately selected with current export permission.")
        metadata = {"id": vault_id}
        if selection.scope == "vault":
            metadata["name"] = access.vault.name
            metadata["revision"] = access.vault.hlc_timestamp
        data = {"format": "synapse.cloud-selection.v1", "vault": metadata,
                "selection": {"scope": selection.scope, "items": [item.model_dump(mode="json")
                    for item in sorted(selection.items, key=lambda item: (item.kind, str(item.id)))]},
                "notice": NOTICE, "omissions": omissions, "content": content}
        try:
            payload = json_bytes(data)
        except (TypeError, ValueError, UnicodeError):
            raise HTTPException(409, "Some selected content needs review before a safe JSON export.") from None
        if len(payload) > MAX_EXPORT_BYTES:
            raise HTTPException(413, "This export is too large. Select fewer items and review again.")
        binding = await authority_binding(db, vault_id, actor, access.role, selection)
        digest = hmac.new(settings.jwt_secret_key.encode(),
                          b"synapse:cloud-export-preview:v1\0" + binding + b"\0" + payload,
                          hashlib.sha256).hexdigest()
        if expected_digest is not None and not hmac.compare_digest(expected_digest, digest):
            raise HTTPException(409, "The content or protection state changed. Review a fresh export preview.")
        counts = ExportCounts(**{name: len(content[name]) for name in ExportCounts.model_fields})
        result = CloudArtifact(CloudExportPreview(snapshot_digest=digest,
            filename=f"synapse-cloud-{vault_id}-{digest[:12]}.json", size_bytes=len(payload),
            content_sha256=hashlib.sha256(payload).hexdigest(), counts=counts, omissions=omissions, notice=NOTICE), payload)
    return result
