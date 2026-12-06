"""D013: retired behavioral ingest; preserve historical rows without accepting more.

No body model, identity dependency, database or processor is invoked. In particular,
invalid/oversized legacy JSON must not be echoed through validation errors.
"""
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from slowapi.util import get_remote_address

from backend.rate_limiter import limiter

router = APIRouter(prefix='/analytics', tags=['analytics'])


@router.post('/events')
@limiter.limit('30/minute', key_func=get_remote_address)
async def ingest_events(request: Request) -> JSONResponse:
    return JSONResponse({'detail': 'Behavioral analytics collection is disabled.'},
                        status_code=410, headers={'Cache-Control': 'no-store'})
