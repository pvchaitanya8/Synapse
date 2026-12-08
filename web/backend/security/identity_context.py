"""Transaction-local identity shared by authentication and protected routes."""
from uuid import UUID

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

RLS_USER_ID_SESSION_KEY = 'app.current_user_id'


def bind_rls_context(db: AsyncSession, user_id: UUID) -> None:
    db.sync_session.info[RLS_USER_ID_SESSION_KEY] = str(user_id)


@event.listens_for(Session, 'after_begin')
def apply_rls_context_on_transaction_begin(session: Session, _transaction, connection) -> None:
    user_id = session.info.get(RLS_USER_ID_SESSION_KEY)
    if user_id:
        connection.execute(text("SELECT set_config('app.current_user_id', :uid, true)"), {'uid': user_id})


async def set_identity_context(db: AsyncSession, user_id: UUID) -> None:
    # Also handle a transaction already begun before identity was established.
    # Session.info reapplies only to this ORM session's subsequent transactions.
    bind_rls_context(db, user_id)
    await db.execute(text("SELECT set_config('app.current_user_id', :uid, true)"), {'uid': str(user_id)})
