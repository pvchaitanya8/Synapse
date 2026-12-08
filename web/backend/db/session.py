from collections.abc import AsyncGenerator
from datetime import datetime, timezone
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from backend.config import settings
from backend.db.models import SyncMixin, User, UserSession


def _require_database_url() -> str:
    database_url = settings.database_url.strip()
    if not database_url:
        raise RuntimeError("DATABASE_URL is required and must use a restricted app role.")
    if database_url.startswith("postgresql://"):
        database_url = database_url.replace("postgresql://", "postgresql+asyncpg://", 1)
    elif not database_url.startswith("postgresql+asyncpg://"):
        raise RuntimeError("DATABASE_URL must use the postgresql+asyncpg driver.")

    parsed = urlparse(database_url)
    if parsed.username == "postgres":
        import sys
        if not any("alembic" in arg for arg in sys.argv):
            raise RuntimeError("DATABASE_URL must not use the postgres superuser.")

    # SQLAlchemy asyncpg forwards query args to asyncpg.connect(), which expects
    # `ssl`, not libpq-style `sslmode`. Normalize for local external connections.
    query_items = parse_qsl(parsed.query, keep_blank_values=True)
    normalized = False
    for idx, (key, value) in enumerate(query_items):
        if key == "sslmode":
            query_items[idx] = ("ssl", value or "require")
            normalized = True
    if normalized:
        parsed = parsed._replace(query=urlencode(query_items))
        database_url = urlunparse(parsed)

    return database_url


DATABASE_URL = _require_database_url()

engine_kwargs = {
    "pool_pre_ping": True,
    "pool_recycle": 1800,
    "connect_args": {"timeout": settings.database_connect_timeout_seconds},
}

if settings.database_pool_mode == "null":
    engine_kwargs["poolclass"] = NullPool
else:
    engine_kwargs["pool_size"] = settings.database_pool_size
    engine_kwargs["max_overflow"] = settings.database_max_overflow

engine: AsyncEngine = create_async_engine(DATABASE_URL, **engine_kwargs)

# A protected export already uses a request connection to hold live authority.
# A separate bounded reader pool avoids waiting on the pool it is holding.
export_snapshot_engine: AsyncEngine = create_async_engine(
    engine.url, pool_pre_ping=True, pool_recycle=1800,
    connect_args={"timeout": settings.database_connect_timeout_seconds},
    **({"poolclass": NullPool} if settings.database_pool_mode == "null"
       else {"pool_size": 2, "max_overflow": 0, "pool_timeout": 3}),
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


def _to_naive_utc(value: datetime | str | None) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, str):
        # Parse ISO 8601 string from sync payloads
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except (ValueError, TypeError):
            return None
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


@event.listens_for(Session, "before_flush")
def normalize_datetimes_before_flush(session: Session, _flush_context, _instances) -> None:
    for obj in session.new.union(session.dirty):
        if isinstance(obj, SyncMixin):
            obj.created_at = _to_naive_utc(obj.created_at)
            obj.updated_at = _to_naive_utc(obj.updated_at)
        if isinstance(obj, User):
            obj.created_at = _to_naive_utc(obj.created_at)
        elif isinstance(obj, UserSession):
            obj.created_at = _to_naive_utc(obj.created_at)
            obj.expires_at = _to_naive_utc(obj.expires_at)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
