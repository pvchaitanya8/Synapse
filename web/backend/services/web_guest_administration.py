"""Invitation operations for an explicitly authorized demo database operator.

These operations use a separate schema-owner connection in the synthetic
qualification lane. They are never exposed to the browser API or its role.
"""
from datetime import datetime, timedelta, timezone
import secrets
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from backend.security.web_guest import CLEANUP_START_LIMIT, INVITATION_LIFETIME, credential_digest


async def issue_invitation(db: AsyncConnection, *, lifetime: timedelta = INVITATION_LIFETIME) -> tuple[UUID, str]:
    if not timedelta(0) < lifetime <= INVITATION_LIFETIME:
        raise ValueError("Invitation duration must be greater than zero and at most 72 hours.")
    invitation_id, raw = uuid4(), secrets.token_urlsafe(32)
    await db.execute(text("""
        INSERT INTO web_guest_admission (id, invitation_digest, invitation_expires_at)
        VALUES (:id, :digest, :expiry)
    """), {"id": invitation_id, "digest": credential_digest("invitation", raw),
           "expiry": datetime.now(timezone.utc) + lifetime})
    return invitation_id, raw


async def revoke_invitation(db: AsyncConnection, invitation_id: UUID) -> bool:
    now = datetime.now(timezone.utc)
    revoked = (await db.execute(text("""
        UPDATE web_guest_admission
        SET retired_at = :now, cleanup_due_at = :due, pin_verifier = NULL,
            cooldown_until = NULL, failed_attempts = 0, lock_epoch = lock_epoch + 1
        WHERE id = :id AND retired_at IS NULL
        RETURNING id
    """), {"id": invitation_id, "now": now, "due": now + CLEANUP_START_LIMIT})).scalar_one_or_none()
    return revoked is not None

async def retire_expired_invitations(db: AsyncConnection) -> int:
    """Record retirement even if no browser returns after its deadline."""
    rows = (await db.execute(text("""
        UPDATE web_guest_admission
        SET retired_at = CASE
              WHEN started_at IS NULL THEN invitation_expires_at
              ELSE least(started_at + interval '6 hours', last_activity_at + interval '60 minutes') END,
            cleanup_due_at = (CASE
              WHEN started_at IS NULL THEN invitation_expires_at
              ELSE least(started_at + interval '6 hours', last_activity_at + interval '60 minutes') END)
              + interval '72 hours',
            pin_verifier = NULL, cooldown_until = NULL, failed_attempts = 0, lock_epoch = lock_epoch + 1
        WHERE retired_at IS NULL AND (CASE
              WHEN started_at IS NULL THEN invitation_expires_at
              ELSE least(started_at + interval '6 hours', last_activity_at + interval '60 minutes')
            END) <= clock_timestamp()
        RETURNING id
    """))).scalars().all()
    return len(rows)


async def purge_retired_capture_workspace(db: AsyncConnection, invitation_id: UUID) -> bool:
    """Erase the first milestone's allowlisted data in the synthetic demo.

    Keep the content-free retirement record. A residual foreign key or an
    unexpected/missing owner causes the transaction to fail for operator review.
    """
    row = (await db.execute(text("""
        SELECT guest_id, vault_id FROM web_guest_admission
        WHERE id = :id AND retired_at IS NOT NULL AND cleanup_completed_at IS NULL
        FOR UPDATE
    """), {"id": invitation_id})).mappings().one_or_none()
    if row is None:
        return False

    now = datetime.now(timezone.utc)
    await db.execute(text("""
        UPDATE web_guest_admission SET cleanup_started_at = coalesce(cleanup_started_at, :now)
        WHERE id = :id
    """), {"id": invitation_id, "now": now})
    if row["vault_id"] is not None:
        guest_id, vault_id = row["guest_id"], row["vault_id"]
        await db.execute(text("SELECT set_config('app.current_user_id', :actor, true)"), {"actor": str(guest_id)})
        binding = {"guest": guest_id, "vault": vault_id}
        await db.execute(text("DELETE FROM capture_item WHERE user_id = :guest AND vault_id = :vault"), binding)
        result = await db.execute(text(
            "DELETE FROM vault WHERE id = :vault AND user_id = :guest AND vault_type = 'cloud'"
        ), binding)
        if result.rowcount != 1:
            raise RuntimeError("Demo Vault cleanup could not establish the expected owner.")
        result = await db.execute(text("""
            DELETE FROM "user" WHERE id = :guest AND google_oauth_id = :subject AND email = :address
        """), {"guest": guest_id, "subject": f"demo:{guest_id}", "address": f"{guest_id}@demo.invalid"})
        if result.rowcount != 1:
            raise RuntimeError("Demo guest cleanup could not establish the expected identity.")
    await db.execute(text("""
        UPDATE web_guest_admission SET cleanup_completed_at = clock_timestamp(),
            session_digest = NULL, guest_id = NULL, vault_id = NULL, display_name = NULL, avatar = NULL
        WHERE id = :id
    """), {"id": invitation_id})
    return True
