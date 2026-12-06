from uuid import UUID

from fastapi import HTTPException, Request
from slowapi import Limiter

from backend.config import settings
from backend.security.auth import decode_token


def rate_limit_key_func(request: Request) -> str:
    authorization = request.headers.get("Authorization")
    if authorization and authorization.startswith("Bearer "):
        token = authorization[len("Bearer ") :].strip()
        if token:
            try:
                payload = decode_token(token)
                subject = payload.get("sub")
                if payload.get("type") == "access" and isinstance(subject, str):
                    return str(UUID(subject))
            except (HTTPException, ValueError):
                pass

    if request.client and request.client.host:
        return request.client.host
    return "127.0.0.1"


def _create_limiter() -> Limiter:
    storage_uri = settings.redis_url if settings.redis_url else "memory://"
    return Limiter(
        key_func=rate_limit_key_func,
        storage_uri=storage_uri,
        enabled=settings.rate_limit_enabled,
    )


limiter = _create_limiter()
