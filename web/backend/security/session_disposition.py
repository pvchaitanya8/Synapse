"""Own-session admission evidence, never a generic/provider 401 classification.

This convention is trusted only within the qualified Synapse backend/TLS
boundary. It is not proof of account deletion or account-wide revocation.
"""
from fastapi import HTTPException, Request
from fastapi.exception_handlers import http_exception_handler

HEADER = b"synapse-session-disposition"
DENIED = b"native-session-denied-v1"
_SCOPE_KEY = "synapse.own_session_denial"
_PROVENANCE = object()


class SessionAdmissionDenied(HTTPException):
    """A verified Synapse session/account row is no longer admissible.

    Use only after validating the access identity and querying the original
    Synapse authority. Invalid/expired JWTs and upstream failures are not this
    signal. The existing route's detail remains unchanged.
    """
    def __init__(self, detail: str):
        super().__init__(status_code=401, detail=detail)


async def session_admission_denied(request: Request, exc: SessionAdmissionDenied):
    request.scope[_SCOPE_KEY] = _PROVENANCE
    return await http_exception_handler(request, exc)


class SessionDispositionMiddleware:
    """Strip reflected/upstream markers; emit only request-local typed evidence.

    No incoming header/body or English detail can establish provenance. Scope
    identity is per request, including concurrent requests. Run outside other
    user middleware so ordinary response/header forwarding cannot mint a denial.
    """
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        # ASGI scopes originate at the server. Never inherit an old invocation's
        # provenance if a caller incorrectly reuses a scope object.
        scope.pop(_SCOPE_KEY, None)

        async def filtered(message):
            if message["type"] == "http.response.start":
                headers = [(name, value) for name, value in message.get("headers", [])
                           if name.lower() != HEADER]
                if message["status"] == 401 and scope.get(_SCOPE_KEY) is _PROVENANCE:
                    headers = [(name, value) for name, value in headers
                               if name.lower() != b"cache-control"]
                    headers += [(HEADER, DENIED), (b"cache-control", b"no-store")]
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, filtered)
