import logging
from contextlib import asynccontextmanager
from collections.abc import AsyncIterator

import redis.asyncio as aioredis
import sentry_sdk
from sentry_sdk.integrations.fastapi import FastApiIntegration
from sentry_sdk.integrations.sqlalchemy import SqlalchemyIntegration
from fastapi import Depends, FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from slowapi.extension import _rate_limit_exceeded_handler
from slowapi.middleware import SlowAPIMiddleware
from sqlalchemy.ext.asyncio import AsyncSession

from backend.api.v1.auth import (
    router as auth_router,
    start_oauth_state_cleanup_task,
    stop_oauth_state_cleanup_task,
)
from backend.api.v1.blocks import router as blocks_router
from backend.api.v1.canvases import router as canvases_router
from backend.api.v1.calendar_events import router as calendar_events_router
from backend.api.v1.capture import router as capture_router
from backend.api.v1.folders import router as folders_router
from backend.api.v1.knowledge_graph import router as knowledge_graph_router
from backend.api.v1.notifications import router as notifications_router
from backend.api.v1.pages import router as pages_router
from backend.api.v1.page_versions import router as page_versions_router
from backend.api.v1.quest_collections import router as quest_collections_router
from backend.api.v1.quests import router as quests_router
from backend.api.v1.search import router as search_router
from backend.api.v1.sync import router as sync_router
from backend.api.v1.tags import router as tags_router
from backend.api.v1.time_blocks import router as time_blocks_router
from backend.api.v1.users import router as users_router
from backend.api.v1.habits import router as habits_router
from backend.api.v1.quest_attachments import router as quest_attachments_router
from backend.api.v1.onboarding import router as onboarding_router
from backend.api.v1.vaults import router as vaults_router
from backend.api.v1.feedback import router as feedback_router
from backend.api.v1.releases import router as releases_router
from backend.api.v1.synix import router as synix_router
from backend.api.v1.telemetry import router as telemetry_router
from backend.api.v1.attachments import router as attachments_router
from backend.api.v1.analytics import router as analytics_router
from backend.db.session import engine, get_db
from backend.notifications import start_notification_scheduler, stop_notification_scheduler
from backend.rate_limiter import limiter
from backend.security.rls import set_rls_context
from backend.config import settings


if settings.sentry_dsn:
    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        environment=settings.sentry_environment,
        integrations=[FastApiIntegration(), SqlalchemyIntegration()],
        traces_sample_rate=settings.sentry_traces_sample_rate,
        send_default_pii=False,
    )

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Manage startup / shutdown lifecycle."""
    start_oauth_state_cleanup_task()
    start_notification_scheduler()
    if settings.redis_url:
        _app.state.redis = await aioredis.from_url(settings.redis_url, decode_responses=True)
    yield
    await stop_oauth_state_cleanup_task()
    await stop_notification_scheduler()
    if hasattr(_app.state, "redis"):
        await _app.state.redis.aclose()


app = FastAPI(title="Synapse Backend", lifespan=lifespan)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(SlowAPIMiddleware)
app.include_router(auth_router, prefix="/api/v1/auth", tags=["auth"])
app.include_router(sync_router, prefix="/api/v1/sync")
app.include_router(vaults_router, prefix="/api/v1")
app.include_router(folders_router, prefix="/api/v1")
app.include_router(pages_router, prefix="/api/v1")
app.include_router(blocks_router, prefix="/api/v1")
app.include_router(canvases_router, prefix="/api/v1")
app.include_router(capture_router, prefix="/api/v1")
app.include_router(quest_collections_router, prefix="/api/v1")
app.include_router(quests_router, prefix="/api/v1")
app.include_router(search_router, prefix="/api/v1")
app.include_router(calendar_events_router, prefix="/api/v1")
app.include_router(time_blocks_router, prefix="/api/v1")
app.include_router(tags_router, prefix="/api/v1")
app.include_router(knowledge_graph_router, prefix="/api/v1")
app.include_router(page_versions_router, prefix="/api/v1")
app.include_router(users_router, prefix="/api/v1")
app.include_router(habits_router, prefix="/api/v1")
app.include_router(quest_attachments_router, prefix="/api/v1")
app.include_router(onboarding_router, prefix="/api/v1")
app.include_router(synix_router, prefix="/api/v1")
app.include_router(feedback_router, prefix="/api/v1")
app.include_router(releases_router, prefix="/api/v1")
app.include_router(telemetry_router, prefix="/api/v1")
app.include_router(attachments_router, prefix="/api/v1")
app.include_router(analytics_router, prefix="/api/v1")
app.include_router(notifications_router, prefix="/api/v1")


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    del request
    missing_auth = any(
        err.get("loc") == ("header", "authorization")
        for err in exc.errors()
    )
    if missing_auth:
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": "Not authenticated"},
        )
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={"detail": exc.errors()},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(_: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled server exception", exc_info=exc)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Internal Server Error"},
    )


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/v1/ping", dependencies=[Depends(set_rls_context)])
async def ping(_: AsyncSession = Depends(get_db)) -> dict[str, str]:
    return {"status": "rls-context-set"}

