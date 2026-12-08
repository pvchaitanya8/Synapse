"""phase15 onboarding sound

Revision ID: 0004_phase15_onboarding_sound
Revises: 0003_phase14_schema_landings
Create Date: 2026-04-25 10:00:00.000000

ALTER TABLE "user" operations are wrapped in PL/pgSQL DO blocks so that
InsufficientPrivilegeError (app role is not owner of "user") is caught
gracefully.  The user_onboarding table is created in 0004b.
"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "0004_phase15_onboarding_sound"
down_revision = "0003_phase14_schema_landings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    # Each ALTER is in its own sub-block so one failure does not abort the rest.
    conn.execute(sa.text("""
        DO $$
        BEGIN
            BEGIN
                ALTER TABLE "user" ADD COLUMN sound_profile VARCHAR(20) NOT NULL DEFAULT 'digital';
            EXCEPTION
                WHEN insufficient_privilege THEN NULL;
                WHEN duplicate_column    THEN NULL;
            END;
            BEGIN
                ALTER TABLE "user" ADD COLUMN sound_enabled BOOLEAN NOT NULL DEFAULT true;
            EXCEPTION
                WHEN insufficient_privilege THEN NULL;
                WHEN duplicate_column    THEN NULL;
            END;
            BEGIN
                ALTER TABLE "user" ADD COLUMN dnd_enabled BOOLEAN NOT NULL DEFAULT false;
            EXCEPTION
                WHEN insufficient_privilege THEN NULL;
                WHEN duplicate_column    THEN NULL;
            END;
            BEGIN
                ALTER TABLE "user" ADD COLUMN onboarding_completed BOOLEAN NOT NULL DEFAULT false;
            EXCEPTION
                WHEN insufficient_privilege THEN NULL;
                WHEN duplicate_column    THEN NULL;
            END;
            BEGIN
                ALTER TABLE "user" ADD COLUMN onboarding_completed_at TIMESTAMPTZ;
            EXCEPTION
                WHEN insufficient_privilege THEN NULL;
                WHEN duplicate_column    THEN NULL;
            END;
        END;
        $$;
    """))


def downgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text("""
        DO $$
        BEGIN
            ALTER TABLE "user" DROP COLUMN IF EXISTS sound_profile;
            ALTER TABLE "user" DROP COLUMN IF EXISTS sound_enabled;
            ALTER TABLE "user" DROP COLUMN IF EXISTS dnd_enabled;
            ALTER TABLE "user" DROP COLUMN IF EXISTS onboarding_completed;
            ALTER TABLE "user" DROP COLUMN IF EXISTS onboarding_completed_at;
        EXCEPTION
            WHEN insufficient_privilege THEN NULL;
        END;
        $$;
    """))
