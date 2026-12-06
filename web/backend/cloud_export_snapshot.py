"""One read-only MVCC snapshot behind separately held, current export authority."""
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from threading import BoundedSemaphore
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from backend.cloud_export_authority import authorize_selection, current_item
from backend.db.session import engine as runtime_engine, export_snapshot_engine
from backend.schemas.cloud_exports import CloudExportSelection
from backend.security.browser_session import hold_browser_authority
from backend.security.identity_context import bind_rls_context
from backend.security.web_vault_authority import WebVaultAccess


EXPORT_READER_SCOPE = "synapse.cloud_export_reader_scope"
snapshot_capacity = BoundedSemaphore(2)


@asynccontextmanager
async def cloud_export_snapshot(
    db: AsyncSession, vault_id: UUID, actor: UUID, selection: CloudExportSelection,
) -> AsyncIterator[tuple[AsyncSession, WebVaultAccess]]:
    """Keep live authorization outside the immutable content-read transaction.

    The request session holds the current account/Vault/membership/item grants
    and browser epoch. The separate reader pool uses the same configured
    runtime role and endpoint. It cannot write content, nor copy the request's
    browser-authority state into a repeatable snapshot of session authority.
    All consumers must still filter content by the authorized Vault/selection.
    """
    binding = db.bind
    request_engine = binding.engine if isinstance(binding, AsyncConnection) else binding
    if request_engine is not runtime_engine:
        raise HTTPException(503, "A restricted PostgreSQL export reader is required.")
    if not snapshot_capacity.acquire(blocking=False):
        raise HTTPException(503, "Cloud export is busy. Try reviewing the selection again shortly.")
    try:
        access = await authorize_selection(db, vault_id, actor, selection)
        async with export_reader(db, actor, vault_id, access) as reader:
            yield reader, access
            for item in selection.items:
                await current_item(db, vault_id, item, lock=False)
            # Recheck the live request authority outside the content snapshot.
            await hold_browser_authority(db)
    finally:
        snapshot_capacity.release()


@asynccontextmanager
async def export_reader(db: AsyncSession, actor: UUID, vault_id: UUID, access: WebVaultAccess) -> AsyncIterator[AsyncSession]:
    async with export_snapshot_engine.connect() as connection:
        async with connection.begin():
            # This MUST precede the ORM after_begin listener's set_config
            # SELECT. PostgreSQL cannot change isolation after the first query.
            await connection.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
            await connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            async with AsyncSession(bind=connection, autoflush=False, expire_on_commit=False,
                                    join_transaction_mode="rollback_only") as reader:
                bind_rls_context(reader, actor)
                role = (await reader.execute(text("""
                    SELECT rolsuper, rolbypassrls,
                           current_setting('transaction_isolation') AS isolation,
                           current_setting('transaction_read_only') AS read_only
                    FROM pg_roles WHERE rolname = current_user
                """))).one()
                if (role.rolsuper or role.rolbypassrls
                        or role.isolation != "repeatable read" or role.read_only != "on"):
                    raise HTTPException(503, "A restricted read-only export snapshot is required.")
                if access.role != "owner":
                    await reader.execute(text("""
                        SELECT set_config('app.web_vault_scope', :vault, true),
                               set_config('app.web_vault_action', 'read', true)
                    """), {"vault": str(vault_id)})
                reader.sync_session.info[EXPORT_READER_SCOPE] = (actor, vault_id, access.role)
                await hold_browser_authority(db)
                yield reader
