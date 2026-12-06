"""Content-free validation errors and private caching for scoped browser workflows."""
from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from backend.security.session_disposition import SessionAdmissionDenied, session_admission_denied
from backend.security.web_vault_authority import ScopedVaultRoute


class PrivateScopedVaultRoute(ScopedVaultRoute):
    def get_route_handler(self):
        route = super().get_route_handler()

        async def private(request: Request):
            try:
                response = await route(request)
            except RequestValidationError:
                response = JSONResponse({"detail": "Check the fields and try again."}, status_code=422)
            except SessionAdmissionDenied as error:
                response = await session_admission_denied(request, error)
            except HTTPException as error:
                response = JSONResponse({"detail": error.detail}, status_code=error.status_code, headers=error.headers)
            response.headers["Cache-Control"] = "private, no-store"
            return response

        return private
