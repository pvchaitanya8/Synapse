from uuid import UUID

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import User
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.session_disposition import SessionAdmissionDenied
from backend.security.identity_context import bind_rls_context, set_identity_context  # re-export for existing domain/test callers


async def set_rls_context(
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> None:
    await set_identity_context(db, user_id)
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise SessionAdmissionDenied("User not found.")
