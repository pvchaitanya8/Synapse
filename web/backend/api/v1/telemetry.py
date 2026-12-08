"""Retired automatic raw-error upload endpoint (D019).

Older clients receive a stable terminal response. Do not parse/log their body
or forward it to a processor. Explicit sanitized sharing is separate work.
"""
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from slowapi.util import get_remote_address

from backend.rate_limiter import limiter

router = APIRouter(tags=['telemetry'])


@router.post('/telemetry/error')
@limiter.limit('5/minute', key_func=get_remote_address)
async def report_frontend_error(request: Request) -> JSONResponse:
    return JSONResponse({'detail':'Automatic error uploads are disabled.'}, status_code=410,
        headers={'Cache-Control':'no-store'})
