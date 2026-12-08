"""Local-only test configuration, applied before Settings or database imports."""
from collections.abc import MutableMapping
import re
import secrets
from urllib.parse import urlsplit


EXTERNAL_INTEGRATIONS = (
    "GEMINI_API_KEY", "REDIS_URL", "SENTRY_DSN", "LANGSMITH_API_KEY", "LANGCHAIN_API_KEY",
    "R2_ACCOUNT_ID", "R2_ENDPOINT_URL", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET_NAME", "EXPO_ACCESS_TOKEN",
)


def require_restricted_role(*, superuser: bool, bypass_rls: bool) -> None:
    if superuser or bypass_rls:
        raise RuntimeError("Backend tests require a runtime role without SUPERUSER or BYPASSRLS.")


def local_test_database(url: str) -> tuple[str, int, str]:
    try:
        parsed = urlsplit(url)
        port = 5432 if parsed.port is None else parsed.port
        name = parsed.path.removeprefix("/")
        valid = (
            parsed.scheme in {"postgresql", "postgresql+asyncpg"}
            and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
            and parsed.username is not None
            and bool(parsed.username)
            and 0 < port <= 65535
            and re.fullmatch(r"[A-Za-z0-9_]+", name) is not None
            and "test" in name.lower()
            and not parsed.query
            and not parsed.fragment
        )
    except (ValueError, TypeError):
        valid = False
    if not valid:
        # Never include a rejected URL: it can contain production credentials.
        raise RuntimeError("Use a loopback PostgreSQL URL naming a disposable test database, without query overrides.")
    return parsed.hostname, port, name


def configure_test_environment(environ: MutableMapping[str, str]) -> None:
    runtime = environ.get("TEST_DATABASE_URL", "").strip()
    if not runtime:
        raise RuntimeError("TEST_DATABASE_URL is required. Refusing to fall back to DATABASE_URL.")
    target = local_test_database(runtime)
    migration = environ.get("TEST_MIGRATION_DATABASE_URL", "").strip() or runtime
    if local_test_database(migration) != target:
        raise RuntimeError("Test migration and runtime URLs must name the same disposable local database.")

    # Validate first. Disable both load_dotenv and Pydantic's independent dotenv
    # source before importing application settings; sanitizing values afterward
    # would still read private/local configuration unnecessarily.
    environ.update({
        "PYTHON_DOTENV_DISABLED": "1", "SYNAPSE_ENV_FILE": "",
        "DATABASE_URL": runtime, "MIGRATION_DATABASE_URL": migration,
        "DATABASE_POOL_MODE": "null", "RATE_LIMIT_ENABLED": "false",
        "JWT_SECRET_KEY": "synapse-local-test-only-not-a-production-secret",
        "GOOGLE_CLIENT_ID": "local-test", "GOOGLE_CLIENT_SECRET": "local-test",
        "OAUTH_HANDOFF_KEY": secrets.token_urlsafe(32),
        "GOOGLE_HANDOFF_REDIRECT_URI": "http://localhost:8000/api/v1/auth/google/handoff/callback",
        "WEB_ORIGIN": "http://localhost:5173", "LLM_MOCK_ENABLED": "true",
        "LANGCHAIN_TRACING_V2": "false", "LANGSMITH_TRACING": "false",
        **{name: "" for name in EXTERNAL_INTEGRATIONS},
    })
