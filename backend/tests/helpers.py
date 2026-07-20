"""Shared test helpers for Synapse backend tests."""
from contextlib import asynccontextmanager
from uuid import UUID

from sqlalchemy import text

from backend.db.session import AsyncSessionLocal
from backend.security.rls import bind_rls_context


@asynccontextmanager
async def rls_session(user_id: UUID):
    """Create an AsyncSession with RLS context pre-set.

    Use this for direct DB verification queries in tests.
    Since FORCE ROW LEVEL SECURITY is enabled on all tables,
    every query needs the app.current_user_id setting.

    Usage:
        async with rls_session(context["user_id"]) as session:
            row = (await session.execute(select(...))).scalar_one_or_none()
    """
    async with AsyncSessionLocal() as session:
        bind_rls_context(session, user_id)
        await session.execute(
            text("SELECT set_config('app.current_user_id', :uid, true)"),
            {"uid": str(user_id)},
        )
        yield session
