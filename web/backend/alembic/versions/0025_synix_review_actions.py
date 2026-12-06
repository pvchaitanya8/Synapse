"""Add durable reviewed AI proposals without rewriting legacy conversations."""
from alembic import op
import sqlalchemy as sa

revision = "0025_synix_review_actions"
down_revision = "0024_calendar_deletion_batches"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "synix_review_action",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("vault_id", sa.Uuid(), sa.ForeignKey("vault.id"), nullable=False),
        sa.Column("conversation_id", sa.Uuid(), sa.ForeignKey("synix_conversation.id"), nullable=False),
        sa.Column("message_id", sa.Uuid(), sa.ForeignKey("synix_message.id"), nullable=False),
        sa.Column("action_type", sa.String(), nullable=False),
        sa.Column("label", sa.String(), nullable=False),
        sa.Column("rationale", sa.String(), nullable=False),
        sa.Column("confidence", sa.Float(), nullable=False),
        sa.Column("payload_json", sa.String(), nullable=False),
        sa.Column("context_json", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("created_entity_id", sa.Uuid(), nullable=True),
        sa.Column("hlc_timestamp", sa.String(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("status IN ('pending', 'accepted', 'dismissed')", name="synix_review_status"),
    )
    for field in ("user_id", "vault_id", "conversation_id", "message_id", "hlc_timestamp"):
        op.create_index(f"ix_synix_review_action_{field}", "synix_review_action", [field])
    op.execute("ALTER TABLE synix_review_action ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE synix_review_action FORCE ROW LEVEL SECURITY")
    op.execute("""CREATE POLICY synix_review_owner ON synix_review_action
        USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
        WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            AND EXISTS (SELECT 1 FROM vault v WHERE v.id = synix_review_action.vault_id AND v.user_id = synix_review_action.user_id)
            AND EXISTS (SELECT 1 FROM synix_conversation c WHERE c.id = synix_review_action.conversation_id AND c.user_id = synix_review_action.user_id)
            AND EXISTS (SELECT 1 FROM synix_message m WHERE m.id = synix_review_action.message_id AND m.conversation_id = synix_review_action.conversation_id))""")
    op.execute("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synapse_api') THEN
            EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON synix_review_action TO synapse_api';
        END IF;
    END $$""")


def downgrade() -> None:
    op.drop_table("synix_review_action")
