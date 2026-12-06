"""Browser-only protection endpoints for regular accounts."""
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, StringConstraints
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from backend.db.session import get_db
from backend.security.browser_app_lock import create_enrollment, matches
from backend.security.browser_session import validate_browser_session

Db = Annotated[AsyncSession, Depends(get_db)]
Passphrase = Annotated[str, StringConstraints(min_length=12, max_length=128)]
RecoveryKey = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]


class ProtectionRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def private(request: Request) -> Response:
            try:
                response = await handle(request)
            except RequestValidationError:
                response = JSONResponse({"detail": "Check the App Lock fields."}, status_code=422)
            except HTTPException as error:
                response = JSONResponse({"detail": error.detail}, status_code=error.status_code, headers=error.headers)
            response.headers["Cache-Control"] = "private, no-store"
            return response

        return private


router = APIRouter(prefix="/auth/web/protection", tags=["browser protection"], route_class=ProtectionRoute)


class Enrollment(BaseModel):
    passphrase: Passphrase
    recovery_key: RecoveryKey


class Unlock(BaseModel):
    passphrase: Passphrase


class Recover(Enrollment):
    previous_recovery_key: RecoveryKey


@router.post("/enroll", status_code=204)
async def enroll(payload: Enrollment, request: Request, db: Db) -> None:
    session = await validate_browser_session(request, db, update=True)
    password, recovery = await run_in_threadpool(create_enrollment, payload.passphrase, payload.recovery_key)
    inserted = (await db.execute(text("""
        INSERT INTO browser_app_lock (user_id, passphrase_verifier, recovery_verifier)
        VALUES (:user_id, :passphrase, :recovery)
        ON CONFLICT (user_id) DO NOTHING
        RETURNING user_id
    """), {"user_id": session.user_id, "passphrase": password, "recovery": recovery})).scalar_one_or_none()
    if inserted is None:
        raise HTTPException(409, "App Lock is already enrolled. Unlock or recover access.")
    session.browser_unlocked = True
    session.browser_lock_epoch += 1
    await db.commit()


async def verify_credential(db: AsyncSession, user_id: UUID, kind: Literal["passphrase", "recovery"], value: str) -> None:
    row = (await db.execute(text("""
        SELECT passphrase_verifier, recovery_verifier, failed_attempts, cooldown_until
        FROM browser_app_lock WHERE user_id = :user_id FOR UPDATE
    """), {"user_id": user_id})).mappings().one_or_none()
    if row is None:
        raise HTTPException(409, "Set up App Lock first.")
    now = datetime.now(timezone.utc)
    if row["cooldown_until"] and row["cooldown_until"] > now:
        raise HTTPException(429, "App Lock is temporarily paused. Try again later.")
    if await run_in_threadpool(matches, kind, value, row[f"{kind}_verifier"]):
        await db.execute(text("""
            UPDATE browser_app_lock SET failed_attempts = 0, cooldown_until = NULL WHERE user_id = :user_id
        """), {"user_id": user_id})
        return
    failures = 1 if row["cooldown_until"] else row["failed_attempts"] + 1
    await db.execute(text("""
        UPDATE browser_app_lock SET failed_attempts = :failures, cooldown_until = :cooldown WHERE user_id = :user_id
    """), {"user_id": user_id, "failures": failures, "cooldown": now + timedelta(minutes=15) if failures >= 5 else None})
    await db.commit()
    raise HTTPException(403, "App Lock credential did not match.")


@router.post("/unlock", status_code=204)
async def unlock(payload: Unlock, request: Request, db: Db) -> None:
    session = await validate_browser_session(request, db, update=True)
    await verify_credential(db, session.user_id, "passphrase", payload.passphrase)
    session.browser_unlocked = True
    session.browser_lock_epoch += 1
    await db.commit()


@router.post("/lock", status_code=204)
async def lock(request: Request, db: Db) -> None:
    session = await validate_browser_session(request, db, update=True)
    session.browser_unlocked = False
    session.browser_lock_epoch += 1
    await db.commit()


@router.post("/recover", status_code=204)
async def recover(payload: Recover, request: Request, db: Db) -> None:
    session = await validate_browser_session(request, db, update=True)
    if session.browser_unlocked:
        raise HTTPException(409, "Lock the workspace before recovering App Lock.")
    if payload.recovery_key == payload.previous_recovery_key:
        raise HTTPException(422, "Save a new recovery key.")
    await verify_credential(db, session.user_id, "recovery", payload.previous_recovery_key)
    password, recovery = await run_in_threadpool(create_enrollment, payload.passphrase, payload.recovery_key)
    await db.execute(text("""
        UPDATE browser_app_lock SET passphrase_verifier = :passphrase, recovery_verifier = :recovery
        WHERE user_id = :user_id
    """), {"user_id": session.user_id, "passphrase": password, "recovery": recovery})
    session.browser_unlocked = True
    session.browser_lock_epoch += 1
    await db.commit()
