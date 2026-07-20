from uuid import UUID

from fastapi import Depends, HTTPException, status
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session
from sqlmodel import select

from backend.db.models import User
from backend.db.session import get_db
from backend.security.auth import get_current_user_id

RLS_USER_ID_SESSION_KEY = "app.current_user_id"


def bind_rls_context(db: AsyncSession, user_id: UUID) -> None:
    db.sync_session.info[RLS_USER_ID_SESSION_KEY] = str(user_id)


@event.listens_for(Session, "after_begin")
def apply_rls_context_on_transaction_begin(session: Session, _transaction, connection) -> None:
    user_id = session.info.get(RLS_USER_ID_SESSION_KEY)
    if user_id:
        connection.execute(
            text("SELECT set_config('app.current_user_id', :uid, true)"),
            {"uid": user_id},
        )


async def set_rls_context(
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> None:
    bind_rls_context(db, user_id)
    await db.execute(
        text("SELECT set_config('app.current_user_id', :uid, true)"),
        {"uid": str(user_id)},
    )
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found.",
        )
