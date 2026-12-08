import asyncio
import os
import sys
from logging.config import fileConfig
from pathlib import Path

# ── Path & Environment Setup ──────────────────────────────────────────────
# 1. Add workspace root to sys.path so `from backend.*` imports resolve.
# 2. Load the .env file from workspace root BEFORE any backend imports,
#    because `backend.config.Settings()` requires DATABASE_URL etc.
workspace_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(workspace_root))

from dotenv import load_dotenv
load_dotenv(workspace_root / ".env")

# ── Alembic & SQLAlchemy imports ──────────────────────────────────────────
from alembic import context
from sqlalchemy import pool
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_engine_from_config

# Import all models so their tables register on SQLModel.metadata.
# This import triggers table registration for autogenerate.
from backend.db import databank as _databank  # noqa: F401
from backend.db.models import SQLModel  # noqa: F401
from backend.db.session import DATABASE_URL

# Alembic Config object — provides access to alembic.ini values.
config = context.config

# Migrations need DDL privileges (CREATE TABLE, ALTER TABLE owned tables).
# The runtime DATABASE_URL uses a restricted role (synapse_api) that has DML
# only.  Set MIGRATION_DATABASE_URL in .env to a role with DDL rights
# (synapse_app or postgres superuser) so that schema changes run correctly.
_migration_url = os.environ.get("MIGRATION_DATABASE_URL", "").strip()
if _migration_url and not _migration_url.startswith("postgresql+asyncpg://"):
    _migration_url = _migration_url.replace("postgresql://", "postgresql+asyncpg://", 1)
_effective_url = _migration_url or DATABASE_URL

config.set_main_option("sqlalchemy.url", _effective_url.replace("%", "%%"))

# Set up Python logging from alembic.ini [loggers] section.
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# Target metadata for autogenerate support.
target_metadata = SQLModel.metadata


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    Generates SQL scripts without requiring a live database connection.
    """
    if os.environ.get("SYNAPSE_RELEASE_MIGRATION") == "1":
        raise RuntimeError("Controlled release migrations require an online database connection.")
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection):
    """Shared migration runner used by the async path."""
    context.configure(connection=connection, target_metadata=target_metadata)

    with context.begin_transaction():
        if os.environ.get("SYNAPSE_RELEASE_MIGRATION") == "1":
            from backend.release_migrate import RELEASE_DDL_LOCK
            # Also fence the DDL connection if the supervising process exits.
            connection.execute(text("SET LOCAL lock_timeout = '30s'"))
            connection.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": RELEASE_DDL_LOCK})
        context.run_migrations()


async def run_async_migrations() -> None:
    """Run migrations in 'online' mode using an async engine.

    Creates an async engine from alembic.ini config, then runs
    migrations inside a connection context.
    """
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    """Entrypoint for online mode — delegates to async runner."""
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
