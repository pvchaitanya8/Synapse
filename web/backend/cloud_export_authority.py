"""Current read AND explicit export permission; no shared-Vault enablement."""
import hashlib
import json
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.config import settings
from backend.db.databank import DatabankCollection
from backend.db.models import BrowserOperationReceipt, Canvas, Page, Vault, VaultItemExportGrant, VaultMembership
from backend.schemas.cloud_exports import ChangeItemExportGrant, CloudExportSelection, ExportItem, ItemExportGrantReceipt
from backend.security.account_write_order import hold_account_write_gate
from backend.security.browser_session import has_browser_authority, hold_browser_authority
from backend.security.web_vault_authority import WebVaultAccess, require_web_vault


def require_browser_export(db: AsyncSession) -> None:
    if not has_browser_authority(db):
        raise HTTPException(403, "Open the unlocked ordinary browser workspace to export Cloud content.")


async def bound_export_authority_waits(db: AsyncSession) -> None:
    # Bound the live request transaction as well as the independent reader.
    # An outer SQL wait may already hold session/membership locks.
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))


async def current_item(db: AsyncSession, vault_id: UUID, item: ExportItem, *, lock: bool = True) -> None:
    model = {"page": Page, "collection": DatabankCollection, "canvas": Canvas}[item.kind]
    query = select(model.id).where(
        model.id == item.id, model.vault_id == vault_id, model.is_deleted.is_(False),
    )
    if lock:
        query = query.with_for_update(read=True)
    identity = (await db.execute(query)).scalar_one_or_none()
    await hold_browser_authority(db)
    if identity is None:
        raise HTTPException(404, "A selected item is unavailable. Review the selection again.")


async def authorize_selection(db: AsyncSession, vault_id: UUID, actor: UUID,
                              selection: CloudExportSelection) -> WebVaultAccess:
    require_browser_export(db)
    await bound_export_authority_waits(db)
    access = await require_web_vault(db, vault_id, actor, "read", stable_read=True)
    if selection.scope == "vault" and access.role != "owner":
        raise HTTPException(403, "Only the Vault Owner may export the whole Vault scope.")
    member = None
    if access.role != "owner":
        member = (await db.execute(select(VaultMembership).where(
            VaultMembership.vault_id == vault_id, VaultMembership.user_id == actor,
            VaultMembership.owner_id == access.vault.user_id, VaultMembership.revoked.is_(False),
        ).with_for_update(read=True))).scalar_one_or_none()
        await hold_browser_authority(db)
        if member is None:
            raise HTTPException(403, "Current item export permission is required.")
    for item in sorted(selection.items, key=lambda item: (item.kind, str(item.id))):
        # A grant cannot make an unreadable item visible, even to its recipient.
        # Membership delegates read access to Collections without schema write
        # authority. Hold Vault/membership/grant locks, not a Collection row
        # lock that would also require an UPDATE policy for the reader.
        await current_item(db, vault_id, item, lock=access.role == "owner")
        if access.role == "owner":
            continue
        grant = (await db.execute(select(VaultItemExportGrant).where(
            VaultItemExportGrant.vault_id == vault_id, VaultItemExportGrant.user_id == actor,
            VaultItemExportGrant.entity_type == item.kind, VaultItemExportGrant.entity_id == item.id,
            VaultItemExportGrant.owner_id == access.vault.user_id, VaultItemExportGrant.revoked.is_(False),
        ).with_for_update(read=True))).scalar_one_or_none()
        await hold_browser_authority(db)
        if grant is None or member is None or grant.membership_revision != member.revision:
            raise HTTPException(403, "Current item export permission is required.")
    await hold_browser_authority(db)
    return access


async def change_item_export_grant(db: AsyncSession, vault_id: UUID, actor: UUID,
                                    body: ChangeItemExportGrant) -> ItemExportGrantReceipt:
    require_browser_export(db)
    await bound_export_authority_waits(db)
    if actor == body.user_id:
        raise HTTPException(403, "The Vault Owner does not need an item export grant.")
    # Establish the relationship before locking another account. All authority
    # is checked again after the sorted gates; a supplied UUID is not a lease.
    owned = (await db.execute(select(Vault.id).where(Vault.id == vault_id, Vault.user_id == actor,
        Vault.vault_type == "cloud", Vault.is_deleted.is_(False)))).scalar_one_or_none()
    await hold_browser_authority(db)
    if owned is None:
        raise HTTPException(404, "Cloud Vault not found.")
    operation_id = f"cloud-export-grant:{body.operation_id}"
    known_receipt = await db.get(BrowserOperationReceipt, (actor, operation_id))
    member_id = (await db.execute(select(VaultMembership.user_id).where(
        VaultMembership.vault_id == vault_id, VaultMembership.user_id == body.user_id,
        VaultMembership.owner_id == actor, VaultMembership.revoked.is_(False),
    ))).scalar_one_or_none()
    await hold_browser_authority(db)
    if member_id is None and known_receipt is None:
        raise HTTPException(404, "The selected Vault membership is unavailable.")
    # Use the same sorted account -> Vault -> content order as role changes.
    accounts = {actor, body.user_id} if member_id is not None else {actor}
    for account in sorted(accounts):
        await hold_account_write_gate(db, account)
    access = await require_web_vault(db, vault_id, actor, "manage")
    if access.role != "owner" or actor == body.user_id:
        raise HTTPException(403, "Only the Vault Owner manages another member's item export permission.")
    encoded = json.dumps({"vault_id": str(vault_id), "body": body.model_dump(mode="json")},
                         sort_keys=True, separators=(",", ":"), allow_nan=False)
    request_hash = hashlib.sha256(encoded.encode()).hexdigest()
    previous = await existing_operation(db, actor, operation_id)
    await hold_browser_authority(db)
    if previous is not None:
        if previous.request_hash != request_hash or not previous.response_json:
            raise HTTPException(409, "This original export-policy operation has different input.")
        return ItemExportGrantReceipt.model_validate_json(previous.response_json)
    if not settings.web_shared_vault_enabled:
        raise HTTPException(403, "Shared item export policy is not enabled in this workspace.")
    member = (await db.execute(select(VaultMembership).where(
        VaultMembership.vault_id == vault_id, VaultMembership.user_id == body.user_id,
        VaultMembership.owner_id == actor, VaultMembership.revoked.is_(False),
    ).with_for_update(read=True))).scalar_one_or_none()
    await hold_browser_authority(db)
    if member is None:
        raise HTTPException(404, "The selected Vault membership is unavailable.")
    if member.revision != body.membership_revision:
        raise HTTPException(409, "The membership changed. Review current permissions before continuing.")
    await current_item(db, vault_id, body.item)
    grant = (await db.execute(select(VaultItemExportGrant).where(
        VaultItemExportGrant.vault_id == vault_id, VaultItemExportGrant.user_id == body.user_id,
        VaultItemExportGrant.entity_type == body.item.kind, VaultItemExportGrant.entity_id == body.item.id,
    ).with_for_update())).scalar_one_or_none()
    await hold_browser_authority(db)
    if grant is None:
        if body.expected_revision is not None:
            raise HTTPException(409, "The export policy changed. Review it again.")
        grant = VaultItemExportGrant(vault_id=vault_id, owner_id=actor, user_id=body.user_id,
            entity_type=body.item.kind, entity_id=body.item.id, membership_revision=member.revision,
            revision=1, revoked=body.revoked)
        db.add(grant)
    else:
        if body.expected_revision != grant.revision:
            raise HTTPException(409, "The export policy changed. Review it again.")
        grant.membership_revision, grant.revoked = member.revision, body.revoked
        grant.revision += 1
    result = ItemExportGrantReceipt(operation_id=body.operation_id, vault_id=vault_id, user_id=body.user_id,
        item=body.item, membership_revision=grant.membership_revision, revision=grant.revision, revoked=grant.revoked)
    db.add(BrowserOperationReceipt(user_id=actor, operation_id=operation_id, request_hash=request_hash,
                                  response_json=result.model_dump_json()))
    await hold_browser_authority(db)
    try:
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The policy outcome is uncertain. Keep and retry the original request.") from None
    return result
