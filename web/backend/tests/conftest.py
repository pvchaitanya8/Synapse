"""Configure isolated local infrastructure before application imports and tests."""
import asyncio
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import text

# 1. Add workspace root so `from backend.*` imports resolve.
workspace_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(workspace_root))

# 2. Require an explicit owned profile before importing application settings.
# Never read the repository's private .env, even temporarily.
from backend.tests.environment import configure_test_environment, require_restricted_role  # noqa: E402

configure_test_environment(os.environ)

from backend.db.session import AsyncSessionLocal  # noqa: E402
from backend.security.rls import bind_rls_context  # noqa: E402


def pytest_sessionstart(session):
    """Check actual role privileges before collection can execute database writes."""
    async def verify_role():
        async with AsyncSessionLocal() as database:
            role = (await database.execute(text(
                "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user"
            ))).one()
            return role.rolsuper, role.rolbypassrls

    try:
        superuser, bypass_rls = asyncio.run(verify_role())
    except Exception:
        # Driver errors can echo credentials or URLs. Keep startup diagnostics safe.
        raise pytest.UsageError(
            "Cannot verify the local test database role. Start disposable PostgreSQL and check TEST_DATABASE_URL."
        ) from None
    try:
        require_restricted_role(superuser=superuser, bypass_rls=bypass_rls)
    except RuntimeError as error:
        raise pytest.UsageError(str(error)) from None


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
