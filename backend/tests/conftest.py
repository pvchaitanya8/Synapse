"""Test conftest — sets up imports, .env, and RLS helpers.

1. Adds workspace root to sys.path for `from backend.*` imports.
2. Loads .env from workspace root before Settings() fires.
3. Overrides infrastructure env vars so tests are environment-agnostic.
4. Provides `rls_session()` for test verification queries with RLS context.
"""
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlparse
from uuid import UUID

from sqlalchemy import text
from sqlmodel import SQLModel

# 1. Add workspace root so `from backend.*` imports resolve.
workspace_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(workspace_root))

# 2. Load .env from workspace root BEFORE any backend imports
#    trigger Settings() instantiation.
from dotenv import load_dotenv
load_dotenv(workspace_root / ".env")

# 3. Override infrastructure connections to ensure environment-agnostic tests.
#    TEST_DATABASE_URL, when present, must be applied before backend.db.session
#    imports Settings and creates the async SQLAlchemy engine.
test_database_url = os.environ.get("TEST_DATABASE_URL", "").strip()
if not test_database_url:
    raise RuntimeError(
        "TEST_DATABASE_URL is required for backend tests. Refusing to fall back to DATABASE_URL."
    )

parsed_test_database = urlparse(test_database_url.replace("postgresql+asyncpg://", "postgresql://"))
if "test" not in parsed_test_database.path.lower():
    raise RuntimeError("TEST_DATABASE_URL must name a disposable test database.")

os.environ["DATABASE_URL"] = test_database_url
test_migration_database_url = os.environ.get("TEST_MIGRATION_DATABASE_URL", "").strip()
os.environ["MIGRATION_DATABASE_URL"] = test_migration_database_url or test_database_url

#    REDIS_URL may point to a Railway-internal host in .env; forcing it to ""
#    makes slowapi fall back to in-memory rate limiting for the test run.
os.environ["REDIS_URL"] = ""
os.environ["DATABASE_POOL_MODE"] = "null"
os.environ["RATE_LIMIT_ENABLED"] = "false"

from backend.db.session import AsyncSessionLocal  # noqa: E402
from backend.security.rls import bind_rls_context  # noqa: E402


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
