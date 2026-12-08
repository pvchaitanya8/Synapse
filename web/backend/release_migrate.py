"""Fail-closed Railway pre-deploy migrations with explicit revision approval."""
from __future__ import annotations

import asyncio
from contextlib import suppress
import json
import os
from pathlib import Path
import sys

from alembic.config import Config
from alembic.script import ScriptDirectory
import asyncpg
from sqlalchemy.engine import make_url

BACKEND = Path(__file__).resolve().parent
RELEASE_LOCK = 736_921_804
RELEASE_DDL_LOCK = RELEASE_LOCK + 1
MIGRATION_TIMEOUT = 180


class ReleaseMigrationError(RuntimeError):
    """Only operator-safe diagnostics may be placed in this exception."""


def connection_pair(environment: dict[str, str]) -> tuple[str, str]:
    try:
        runtime = make_url(environment.get("DATABASE_URL", ""))
        owner = make_url(environment.get("MIGRATION_DATABASE_URL", ""))
    except Exception:
        raise ReleaseMigrationError("Both runtime and migration database URLs are required.") from None
    for url in (runtime, owner):
        if url.drivername not in {"postgresql", "postgresql+asyncpg", "postgres"} or not all(
            (url.host, url.username, url.password, url.database)
        ):
            raise ReleaseMigrationError("Resolved PostgreSQL credentials are required for both roles.")
        if any("${{" in value for value in (url.host, url.username, url.password, url.database)):
            raise ReleaseMigrationError("Railway variable references must be resolved before preflight.")
    if (runtime.host, runtime.port or 5432, runtime.database) != (owner.host, owner.port or 5432, owner.database):
        raise ReleaseMigrationError("Runtime and migration roles must target the same database endpoint.")
    if runtime.username == owner.username:
        raise ReleaseMigrationError("Runtime and migration roles must be separate.")
    return (runtime.set(drivername="postgresql").render_as_string(hide_password=False),
            owner.set(drivername="postgresql").render_as_string(hide_password=False))


def source_head() -> str:
    config = Config(str(BACKEND / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND / "alembic"))
    heads = ScriptDirectory.from_config(config).get_heads()
    if len(heads) != 1:
        raise ReleaseMigrationError("Release requires exactly one Alembic head.")
    return heads[0]


async def revision(connection) -> str:
    if await connection.fetchval("SELECT to_regclass('public.alembic_version')") is None:
        raise ReleaseMigrationError("An initialized, reviewed database is required; bootstrap separately.")
    revisions = await connection.fetch("SELECT version_num FROM public.alembic_version")
    if len(revisions) != 1:
        raise ReleaseMigrationError("Database must have exactly one migration revision.")
    return revisions[0]["version_num"]


async def run_alembic(environment: dict[str, str]) -> None:
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "alembic", "upgrade", "head", cwd=BACKEND, env=environment,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    try:
        await asyncio.wait_for(process.communicate(), timeout=MIGRATION_TIMEOUT)
        if process.returncode:
            raise ReleaseMigrationError("Alembic failed; deployment stopped. Private diagnostics withheld.")
    finally:
        if process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()
            await process.wait()


async def run_release_migrations(environment: dict[str, str]) -> dict:
    runtime_url, migration_url = connection_pair(environment)
    head = source_head()
    if environment.get("MIGRATION_APPROVED_TO", "") != head:
        raise ReleaseMigrationError("The source migration head has not been explicitly approved.")
    if not environment.get("MIGRATION_APPROVED_FROM", ""):
        raise ReleaseMigrationError("An approved starting migration revision is required.")
    migration = runtime = None
    locked = False
    try:
        migration = await asyncpg.connect(migration_url, timeout=30, command_timeout=30,
                                         server_settings={"application_name": "synapse-release-migration"})
        locked = await migration.fetchval("SELECT pg_try_advisory_lock($1)", RELEASE_LOCK)
        if not locked:
            raise ReleaseMigrationError("Another controlled migration is running; retry after it finishes.")
        runtime = await asyncpg.connect(runtime_url, timeout=30, command_timeout=30,
                                       server_settings={"application_name": "synapse-release-runtime-check"})
        role = await runtime.fetchrow("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user")
        if role is None or role["rolsuper"] or role["rolbypassrls"]:
            raise ReleaseMigrationError("Runtime role must not be superuser or BYPASSRLS.")
        runtime_ddl = await runtime.fetchval("""SELECT
            has_schema_privilege(current_user, 'public', 'CREATE')
            OR has_database_privilege(current_user, current_database(), 'CREATE')
            OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='public' AND c.relkind IN ('r','p','S')
                AND pg_has_role(current_user, c.relowner, 'USAGE'))""")
        if runtime_ddl is not False:
            raise ReleaseMigrationError("Runtime role must be DML-only, without application schema ownership or CREATE privileges.")
        await runtime.close(timeout=10)
        runtime = None
        current = await revision(migration)
        if current == head:
            return {"migration": "already_current", "revision": head, "restricted_runtime_verified": True}
        if current != environment["MIGRATION_APPROVED_FROM"]:
            raise ReleaseMigrationError("Database starting revision differs from the reviewed rollout.")
        permitted = await migration.fetchval("""SELECT
            (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
            OR NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='public' AND c.relkind IN ('r','p','S')
                AND NOT pg_has_role(current_user, c.relowner, 'USAGE'))""")
        if not permitted:
            raise ReleaseMigrationError("Migration role lacks ownership of the existing schema.")
        # Readiness is an operator gate: backup/restore evidence must precede approval.
        await run_alembic({**environment, "DATABASE_URL": runtime_url,
                           "MIGRATION_DATABASE_URL": migration_url,
                           "SYNAPSE_RELEASE_MIGRATION": "1"})
        if await revision(migration) != head:
            raise ReleaseMigrationError("Migration ended without the approved database revision.")
        return {"migration": "upgraded", "from": current, "to": head,
                "restricted_runtime_verified": True}
    except ReleaseMigrationError:
        raise
    except Exception:
        # Driver/DDL diagnostics may contain credentials, IDs or private row values.
        raise ReleaseMigrationError("Migration preflight/execution failed; deployment stopped. Private diagnostics withheld.") from None
    finally:
        if runtime is not None:
            with suppress(Exception):
                await runtime.close(timeout=10)
        if migration is not None:
            try:
                if locked:
                    await migration.execute("SELECT pg_advisory_unlock($1)", RELEASE_LOCK)
            finally:
                await migration.close(timeout=10)


def main() -> int:
    try:
        result = asyncio.run(run_release_migrations(dict(os.environ)))
        print(json.dumps(result))
        return 0
    except Exception as error:
        message = str(error) if isinstance(error, ReleaseMigrationError) else "Release migration failed; private diagnostics withheld."
        print(message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
