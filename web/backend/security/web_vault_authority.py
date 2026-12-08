"""Resolve explicit Web Vault access without granting authority to adjacent routes."""

from dataclasses import dataclass
import hashlib
from typing import Literal
from uuid import UUID

from fastapi import HTTPException, Request
from fastapi.routing import APIRoute
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.config import settings
from backend.db.models import Vault, VaultMembership
from backend.security.account_write_order import hold_account_write_gate
from backend.security.browser_session import BROWSER_REQUEST, has_browser_authority, hold_browser_authority


VaultCapability = Literal["read", "edit", "create", "manage"]
VaultRole = Literal["owner", "editor", "viewer"]
GRANT_REVISION_HEADER = "Synapse-Vault-Grant-Revision"
WEB_GRANT_REVISION = "synapse.web_grant_revision"


class ScopedVaultRoute(APIRoute):
    def get_route_handler(self):
        route = super().get_route_handler()

        async def private_scope(request: Request):
            try:
                response = await route(request)
                if (read_session := getattr(request.state, "scoped_vault_read_session", None)) is not None:
                    # A query can wait on a content row after the first check.
                    await hold_browser_authority(read_session)
            except HTTPException as error:
                if getattr(request.state, "scoped_vault_request", False):
                    error.headers = {**(error.headers or {}), "Cache-Control": "private, no-store"}
                raise
            revision = getattr(request.state, "scoped_vault_revision", None)
            if revision is not None:
                response.headers["Cache-Control"] = "private, no-store"
                response.headers[GRANT_REVISION_HEADER] = str(revision)
            return response

        return private_scope


@dataclass(frozen=True)
class WebVaultAccess:
    vault: Vault
    role: VaultRole

    def allows(self, capability: VaultCapability) -> bool:
        if self.role == "owner" or capability == "read":
            return True
        if self.role != "editor":
            return False
        return capability == "edit" or (capability == "create" and self.vault.role_policy_version == 11)


async def hold_vault_order(db: AsyncSession, vault_id: UUID, *, write: bool) -> None:
    digest = hashlib.sha256(f"synapse:web-vault-order:{vault_id}".encode()).digest()
    key = int.from_bytes(digest[:8], "big", signed=True)
    query = "SELECT pg_advisory_xact_lock(:key)" if write else "SELECT pg_advisory_xact_lock_shared(:key)"
    await db.execute(text(query), {"key": key})


async def hold_owned_vault_lifecycles(db: AsyncSession, actor: UUID, vault_ids: set[UUID]) -> None:
    if not vault_ids or not settings.web_shared_vault_enabled:
        return
    owned = (await db.execute(select(Vault.id).where(
        Vault.id.in_(vault_ids), Vault.user_id == actor,
    ).order_by(Vault.id))).scalars().all()
    for vault_id in owned:
        await hold_vault_order(db, vault_id, write=True)


async def require_web_vault(
    db: AsyncSession, vault_id: UUID, actor: UUID, capability: VaultCapability = "read",
    *, stable_read: bool = False,
) -> WebVaultAccess:
    owner_filter = select(Vault).where(
        Vault.id == vault_id, Vault.user_id == actor, Vault.vault_type == "cloud", Vault.is_deleted.is_(False),
    )
    owns_vault = (await db.execute(owner_filter.with_only_columns(Vault.id))).scalar_one_or_none() is not None
    if owns_vault:
        if capability != "read" or stable_read:
            await hold_account_write_gate(db, actor)
        if capability != "read" or stable_read:
            await hold_vault_order(db, vault_id, write=capability != "read")
        await hold_browser_authority(db)
        if capability != "read":
            owner_filter = owner_filter.with_for_update(key_share=True)
        elif stable_read:
            owner_filter = owner_filter.with_for_update(read=True)
        vault = (await db.execute(owner_filter)).scalar_one_or_none()
        if vault is not None:
            if capability == "read" and has_browser_authority(db):
                request: Request = db.sync_session.info[BROWSER_REQUEST]
                request.state.scoped_vault_read_session = db
            return WebVaultAccess(vault, "owner")
        raise HTTPException(404, "Cloud Vault not found.")

    if not settings.web_shared_vault_enabled or not has_browser_authority(db):
        raise HTTPException(404, "Cloud Vault not found.")
    request = db.sync_session.info[BROWSER_REQUEST]
    request.state.scoped_vault_request = True
    membership = select(VaultMembership).where(
        VaultMembership.vault_id == vault_id, VaultMembership.user_id == actor, VaultMembership.revoked.is_(False),
    )
    owner_id = (await db.execute(membership.with_only_columns(VaultMembership.owner_id))).scalar_one_or_none()
    if owner_id is None:
        raise HTTPException(404, "Cloud Vault not found.")
    # Membership changes and either account's erasure must be serialized before
    # locking content. Sort actors so cross-Vault coauthoring has one order.
    for account in sorted({actor, owner_id}):
        await hold_account_write_gate(db, account)
    await hold_vault_order(db, vault_id, write=capability != "read")
    grant = (await db.execute(
        membership.where(VaultMembership.owner_id == owner_id).with_for_update(read=True)
    )).scalar_one_or_none()
    if grant is None or grant.role not in ("editor", "viewer"):
        raise HTTPException(404, "Cloud Vault not found.")
    # Check after both waits, so an unrelated Vault write cannot delay App Lock
    # or let a request that waited past hard expiry obtain shared data.
    await hold_browser_authority(db)

    await db.execute(
        text("SELECT set_config('app.web_vault_scope', :vault_id, true), set_config('app.web_vault_action', :action, true)"),
        {"vault_id": str(vault_id), "action": capability},
    )
    vault = (await db.execute(select(Vault).where(
        Vault.id == vault_id, Vault.user_id == owner_id, Vault.vault_type == "cloud", Vault.is_deleted.is_(False),
    ))).scalar_one_or_none()
    if vault is None:
        raise HTTPException(404, "Cloud Vault not found.")
    access = WebVaultAccess(vault, "editor" if grant.role == "editor" else "viewer")
    if not access.allows(capability):
        raise HTTPException(403, "Your Vault role does not allow this action.")
    if capability != "read":
        revision = request.headers.get(GRANT_REVISION_HEADER)
        if revision is None:
            raise HTTPException(428, "Read the Vault again before making changes.")
        if revision != str(grant.revision):
            raise HTTPException(409, "Your Vault grant changed. Reopen the item and review the changes.")
        db.sync_session.info[WEB_GRANT_REVISION] = grant.revision
    else:
        request.state.scoped_vault_read_session = db
    request.state.scoped_vault_revision = grant.revision
    return access


async def opt_in_web_vault(
    db: AsyncSession, vault_id: UUID | None, actor: UUID, capability: VaultCapability = "read",
) -> WebVaultAccess | None:
    """Keep the existing owner path for native and unscoped requests."""
    if vault_id is None or not settings.web_shared_vault_enabled or not has_browser_authority(db):
        return None
    owned = (await db.execute(select(Vault.id).where(Vault.id == vault_id, Vault.user_id == actor))).scalar_one_or_none()
    if owned is not None:
        return None
    return await require_web_vault(db, vault_id, actor, capability)
