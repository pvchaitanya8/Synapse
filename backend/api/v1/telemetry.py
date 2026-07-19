"""16B.4 — Frontend error telemetry endpoint.

Intentionally public (no set_rls_context) so that error reports are accepted
even when the user's access token has expired or an error occurred before
authentication completed.  Rate-limited at 5 reports per minute per IP.
"""
import logging

import sentry_sdk
from fastapi import APIRouter, Request
from pydantic import BaseModel, Field
from slowapi.util import get_remote_address

from backend.rate_limiter import limiter

router = APIRouter(tags=["telemetry"])
logger = logging.getLogger(__name__)


class FrontendErrorReport(BaseModel):
    message: str = Field(max_length=500)
    stack: str | None = Field(default=None, max_length=5000)
    component_stack: str | None = Field(default=None, max_length=5000)
    error_id: str | None = Field(default=None, max_length=64)
    platform: str = Field(default="desktop", max_length=32)
    user_id: str | None = Field(default=None, max_length=64)
    app_version: str | None = Field(default=None, max_length=32)
    timestamp: str = Field(max_length=64)


@router.post("/telemetry/error", status_code=204)
@limiter.limit("5/minute", key_func=get_remote_address)
async def report_frontend_error(
    request: Request,
    payload: FrontendErrorReport,
) -> None:
    """Accept a frontend error report, log it, and forward to Sentry if configured."""
    logger.error(
        "[frontend-error] id=%s platform=%s user=%s msg=%s",
        payload.error_id or "?",
        payload.platform,
        payload.user_id or "anonymous",
        payload.message[:200],
    )
    if sentry_sdk.is_initialized():
        with sentry_sdk.new_scope() as scope:
            scope.set_tag("platform", payload.platform)
            scope.set_tag("app_version", payload.app_version or "unknown")
            scope.set_extra("component_stack", payload.component_stack)
            scope.set_extra("error_id", payload.error_id)
            scope.set_extra("stack", payload.stack)
            sentry_sdk.capture_message(payload.message, level="error")
