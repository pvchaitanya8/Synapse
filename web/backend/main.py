import logging
from backend.security.access_logging import install_access_log_filter

install_access_log_filter()

from contextlib import asynccontextmanager
from collections.abc import AsyncIterator

import redis.asyncio as aioredis
from fastapi import Depends, FastAPI, Request, status
from fastapi.encoders import jsonable_encoder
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
from backend.api.v1.browser_app_lock import router as browser_app_lock_router
from backend.api.v1.web_auth import router as web_auth_router
from backend.api.v1.web_guest import router as web_guest_router
from backend.api.v1.oauth_handoff import router as oauth_handoff_router
from backend.security.oauth_cleanup import start_cleanup, stop_cleanup
from backend.recovery import router as recovery_router
from backend.api.v1.blocks import router as blocks_router
from backend.api.v1.canvases import router as canvases_router
from backend.api.v1.canvas_page_references import router as canvas_page_references_router
from backend.api.v1.connected_graph import router as connected_graph_router
from backend.api.v1.graph_history import router as graph_history_router
from backend.api.v1.graph_saved_views import router as graph_saved_views_router
from backend.api.v1.page_templates import router as page_templates_router
from backend.api.v1.databank_provenance import router as databank_provenance_router
from backend.api.v1.databank_provenance import direct_router as capture_filing_provenance_router
from backend.api.v1.calendar_events import router as calendar_events_router
from backend.api.v1.chrono_markers import router as chrono_markers_router
from backend.calendar_restore import router as calendar_restore_router
from backend.api.v1.capture import router as capture_router
from backend.api.v1.capture_archive import router as capture_archive_router
from backend.api.v1.capture_tags import router as capture_tags_router
from backend.api.v1.folders import router as folders_router
from backend.api.v1.databank import router as databank_router
from backend.api.v1.cloud_exports import router as cloud_exports_router
from backend.api.v1.knowledge_graph import router as knowledge_graph_router
from backend.api.v1.notifications import router as notifications_router
from backend.api.v1.pages import router as pages_router
from backend.api.v1.page_versions import router as page_versions_router
from backend.api.v1.quest_collections import router as quest_collections_router
from backend.quest_collection_restore import router as quest_collection_restore_router
from backend.api.v1.quests import router as quests_router
from backend.api.v1.page_quests import router as page_quests_router
from backend.quest_completion import router as quest_completion_router
from backend.focus_history import router as focus_history_router
from backend.focus_effort import router as focus_effort_router
from backend.habit_history import router as habit_history_router
from backend.api.v1.search import router as search_router
from backend.api.v1.sync import router as sync_router
from backend.api.v1.tags import router as tags_router
from backend.api.v1.vault_tag_lifecycle import router as vault_tag_lifecycle_router
from backend.api.v1.time_blocks import router as time_blocks_router
from backend.api.v1.time_block_review import router as time_block_review_router
from backend.api.v1.users import router as users_router
from backend.api.v1.habits import router as habits_router
from backend.api.v1.quest_attachments import router as quest_attachments_router
from backend.api.v1.onboarding import router as onboarding_router
from backend.api.v1.vaults import router as vaults_router
from backend.api.v1.feedback import router as feedback_router
from backend.api.v1.releases import router as releases_router
from backend.api.v1.synix import router as synix_router
from backend.api.v1.smart_memo_retention import router as smart_memo_retention_router
from backend.api.v1.smart_memo_sources import router as smart_memo_sources_router
from backend.api.v1.synix_smart_memo_review import router as synix_smart_memo_review_router
from backend.api.v1.synix_connected import router as synix_connected_router
from backend.api.v1.synix_connected_quest import router as synix_connected_quest_router
from backend.api.v1.synix_connected_schedule import router as synix_connected_schedule_router
from backend.api.v1.synix_scope import mode_router as synix_mode_router, router as synix_scope_router
from backend.api.v1.telemetry import router as telemetry_router
from backend.api.v1.attachments import router as attachments_router
from backend.api.v1.media import router as media_router
from backend.api.v1.analytics import router as analytics_router
from backend.db.session import engine, export_snapshot_engine, get_db
from backend.notifications import start_notification_scheduler, stop_notification_scheduler
from backend.rate_limiter import limiter
from backend.security.rls import set_rls_context
from backend.config import settings
from backend.security.diagnostics import disable_automatic_reporting
from backend.security.session_disposition import (
    SessionAdmissionDenied, SessionDispositionMiddleware, session_admission_denied,
)


disable_automatic_reporting()

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Manage startup / shutdown lifecycle."""
    start_oauth_state_cleanup_task()
    start_cleanup()
    start_notification_scheduler()
    if settings.redis_url:
        _app.state.redis = await aioredis.from_url(settings.redis_url, decode_responses=True)
    yield
    await stop_oauth_state_cleanup_task()
    await stop_cleanup()
    await stop_notification_scheduler()
    if hasattr(_app.state, "redis"):
        await _app.state.redis.aclose()
    await export_snapshot_engine.dispose()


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
# Added last: the reserved disposition filter encloses other user middleware.
# Only the typed handler can establish the request-local provenance it accepts.
app.add_exception_handler(SessionAdmissionDenied, session_admission_denied)
app.add_middleware(SessionDispositionMiddleware)
app.include_router(auth_router, prefix="/api/v1/auth", tags=["auth"])
app.include_router(oauth_handoff_router, prefix="/api/v1/auth", tags=["auth"])
app.include_router(web_auth_router, prefix="/api/v1")
app.include_router(browser_app_lock_router, prefix="/api/v1")
app.include_router(web_guest_router, prefix="/api/v1")
app.include_router(recovery_router, prefix="/api/v1")
app.include_router(sync_router, prefix="/api/v1/sync")
app.include_router(vaults_router, prefix="/api/v1")
app.include_router(folders_router, prefix="/api/v1")
app.include_router(databank_router, prefix="/api/v1")
app.include_router(cloud_exports_router, prefix="/api/v1")
app.include_router(pages_router, prefix="/api/v1")
app.include_router(blocks_router, prefix="/api/v1")
app.include_router(canvases_router, prefix="/api/v1")
app.include_router(canvas_page_references_router, prefix="/api/v1")
app.include_router(connected_graph_router, prefix="/api/v1")
app.include_router(graph_history_router, prefix="/api/v1")
app.include_router(graph_saved_views_router, prefix="/api/v1")
app.include_router(page_templates_router, prefix="/api/v1")
app.include_router(databank_provenance_router, prefix="/api/v1")
app.include_router(capture_filing_provenance_router, prefix="/api/v1")
app.include_router(capture_router, prefix="/api/v1")
app.include_router(capture_archive_router, prefix="/api/v1")
app.include_router(capture_tags_router, prefix="/api/v1")
app.include_router(quest_collections_router, prefix="/api/v1")
app.include_router(quest_collection_restore_router, prefix="/api/v1")
app.include_router(quests_router, prefix="/api/v1")
app.include_router(page_quests_router, prefix="/api/v1")
app.include_router(quest_completion_router, prefix="/api/v1")
app.include_router(focus_history_router, prefix="/api/v1")
app.include_router(focus_effort_router, prefix="/api/v1")
app.include_router(habit_history_router, prefix="/api/v1")
app.include_router(search_router, prefix="/api/v1")
app.include_router(calendar_events_router, prefix="/api/v1")
app.include_router(chrono_markers_router, prefix="/api/v1")
app.include_router(calendar_restore_router, prefix="/api/v1")
app.include_router(time_blocks_router, prefix="/api/v1")
app.include_router(time_block_review_router, prefix="/api/v1")
app.include_router(tags_router, prefix="/api/v1")
app.include_router(vault_tag_lifecycle_router, prefix="/api/v1")
app.include_router(knowledge_graph_router, prefix="/api/v1")
app.include_router(page_versions_router, prefix="/api/v1")
app.include_router(users_router, prefix="/api/v1")
app.include_router(habits_router, prefix="/api/v1")
app.include_router(quest_attachments_router, prefix="/api/v1")
app.include_router(onboarding_router, prefix="/api/v1")
app.include_router(synix_router, prefix="/api/v1")
app.include_router(smart_memo_sources_router, prefix="/api/v1")
app.include_router(smart_memo_retention_router, prefix="/api/v1")
app.include_router(synix_smart_memo_review_router, prefix="/api/v1")
app.include_router(synix_connected_router, prefix="/api/v1")
app.include_router(synix_connected_quest_router, prefix="/api/v1")
app.include_router(synix_connected_schedule_router, prefix="/api/v1")
app.include_router(synix_scope_router, prefix="/api/v1")
app.include_router(synix_mode_router, prefix="/api/v1")
app.include_router(feedback_router, prefix="/api/v1")
app.include_router(releases_router, prefix="/api/v1")
app.include_router(telemetry_router, prefix="/api/v1")
app.include_router(attachments_router, prefix="/api/v1")
app.include_router(media_router, prefix="/api/v1")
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
        status_code=422,
        content={"detail": jsonable_encoder(exc.errors(), custom_encoder={ValueError: str, bytes: lambda _value: "[binary input]"})},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(_: Request, _exc: Exception) -> JSONResponse:
    # Exceptions can embed SQL values, credentials, content and local paths.
    # D019 permits a fixed structural code, not automatic raw error/stack logs.
    logger.error("UNHANDLED_SERVER_ERROR")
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

