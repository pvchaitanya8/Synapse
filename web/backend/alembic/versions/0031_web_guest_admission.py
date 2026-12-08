"""Add invitation and session authority for the isolated Web demo."""
from alembic import op
import sqlalchemy as sa

revision = "0031_web_guest_admission"
down_revision = "0030_oauth_session_activation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "web_guest_admission",
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("invitation_digest", sa.String(64), nullable=False, unique=True),
        sa.Column("invitation_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("session_digest", sa.String(64), unique=True),
        sa.Column("guest_id", sa.Uuid, unique=True),
        sa.Column("vault_id", sa.Uuid, unique=True),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("last_activity_at", sa.DateTime(timezone=True)),
        sa.Column("display_name", sa.String(80)),
        sa.Column("avatar", sa.String(20)),
        sa.Column("pin_choice_complete", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("pin_verifier", sa.String(128)),
        sa.Column("locked", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("lock_epoch", sa.Integer, nullable=False, server_default="0"),
        sa.Column("failed_attempts", sa.Integer, nullable=False, server_default="0"),
        sa.Column("cooldown_until", sa.DateTime(timezone=True)),
        sa.Column("retired_at", sa.DateTime(timezone=True)),
        sa.Column("cleanup_due_at", sa.DateTime(timezone=True)),
    )
    # The schema owner administers invitations and sweeps expirations. The API
    # role can only select/update a row proven by its invitation/session digest.
    op.execute("ALTER TABLE web_guest_admission ENABLE ROW LEVEL SECURITY")
    op.execute("REVOKE ALL ON web_guest_admission FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, UPDATE ON web_guest_admission TO synapse_api")
    op.execute("""
        CREATE POLICY web_guest_credential_scope ON web_guest_admission
        FOR ALL TO synapse_api
        USING (
            invitation_digest = current_setting('app.web_guest_invitation', true)
            OR session_digest = current_setting('app.web_guest_session', true)
        )
        WITH CHECK (
            invitation_digest = current_setting('app.web_guest_invitation', true)
            OR session_digest = current_setting('app.web_guest_session', true)
        )
    """)


def downgrade() -> None:
    raise RuntimeError("Retain guest retirement and cleanup records before changing application versions.")
