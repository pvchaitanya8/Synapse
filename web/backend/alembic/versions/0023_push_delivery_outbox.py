"""Durable, account-scoped push attempts; existing notifications are unchanged."""
from alembic import op
import sqlalchemy as sa

revision = "0023_push_delivery_outbox"
down_revision = "0022_private_media"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "push_delivery",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("notification_id", sa.Uuid(), sa.ForeignKey("notification_event.id", ondelete="CASCADE"), nullable=False),
        sa.Column("push_token_id", sa.Uuid(), sa.ForeignKey("push_token.id", ondelete="CASCADE"), nullable=False),
        sa.Column("occurrence_fire_at", sa.DateTime(), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("state", sa.String(), nullable=False, server_default="queued"),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("receipt_attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("next_attempt_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("lease_id", sa.Uuid()),
        sa.Column("lease_until", sa.DateTime()),
        sa.Column("ticket_id", sa.String()),
        sa.Column("accepted_at", sa.DateTime()),
        sa.Column("last_error_code", sa.String()),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("notification_id", "occurrence_fire_at", "push_token_id", name="push_delivery_occurrence_device"),
        sa.CheckConstraint("attempts >= 0 AND receipt_attempts >= 0", name="push_delivery_attempts"),
        sa.CheckConstraint("state IN ('queued','sending','accepted','checking','provider_received','failed','cancelled','unknown')", name="push_delivery_state"),
    )
    for column in ("user_id", "notification_id", "push_token_id", "state", "next_attempt_at"):
        op.create_index(f"ix_push_delivery_{column}", "push_delivery", [column])
    op.execute("ALTER TABLE push_delivery ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE push_delivery FORCE ROW LEVEL SECURITY")
    op.execute("""CREATE POLICY push_delivery_owner ON push_delivery
        USING (user_id = synapse_current_user_id())
        WITH CHECK (user_id = synapse_current_user_id()
            AND EXISTS (SELECT 1 FROM notification_event n JOIN vault v ON v.id = n.vault_id
                WHERE n.id = push_delivery.notification_id AND v.user_id = push_delivery.user_id)
            AND EXISTS (SELECT 1 FROM push_token t
                WHERE t.id = push_delivery.push_token_id AND t.user_id = push_delivery.user_id))""")
    op.execute("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synapse_api') THEN
            GRANT SELECT, INSERT, UPDATE, DELETE ON push_delivery TO synapse_api;
        END IF;
    END $$""")


def downgrade() -> None:
    op.drop_table("push_delivery")
