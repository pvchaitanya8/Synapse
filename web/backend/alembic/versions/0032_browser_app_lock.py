"""Persist regular browser App Lock enrollment and session state."""
from alembic import op
import sqlalchemy as sa

revision = "0032_browser_app_lock"
down_revision = "0031_web_guest_admission"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user_session", sa.Column("browser_unlocked", sa.Boolean, nullable=False, server_default=sa.false()))
    op.create_table(
        "browser_app_lock",
        sa.Column("user_id", sa.Uuid, sa.ForeignKey("user.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("passphrase_verifier", sa.String(128), nullable=False),
        sa.Column("recovery_verifier", sa.String(128), nullable=False),
        sa.Column("failed_attempts", sa.Integer, nullable=False, server_default="0"),
        sa.Column("cooldown_until", sa.DateTime(timezone=True)),
    )
    op.execute("ALTER TABLE browser_app_lock ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE browser_app_lock FORCE ROW LEVEL SECURITY")
    op.execute("GRANT SELECT, INSERT, UPDATE ON browser_app_lock TO synapse_api")
    op.execute("""
        CREATE POLICY browser_app_lock_owner ON browser_app_lock TO synapse_api
        USING (user_id = synapse_current_user_id())
        WITH CHECK (user_id = synapse_current_user_id())
    """)


def downgrade() -> None:
    raise RuntimeError("Preserve enrolled browser protection and user-held recovery authority.")
