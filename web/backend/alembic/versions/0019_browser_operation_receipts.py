"""Account-scoped idempotency receipts for browser revision writes."""
from alembic import op
import sqlalchemy as sa

revision = "0019_browser_operation_receipts"
down_revision = "0018_quest_planning_fields"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "browser_operation_receipt",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("operation_id", sa.String(128), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "operation_id"),
    )
    op.execute("ALTER TABLE browser_operation_receipt ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE browser_operation_receipt FORCE ROW LEVEL SECURITY")
    op.execute("""CREATE POLICY browser_receipt_owner ON browser_operation_receipt
        USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
        WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)""")
    op.execute("""DO $$
    BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synapse_api') THEN
            EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON browser_operation_receipt TO synapse_api';
        END IF;
    END
    $$""")


def downgrade() -> None:
    op.drop_table("browser_operation_receipt")
