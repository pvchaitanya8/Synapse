"""Keep future planning coverage without inventing legacy snapshots."""
from alembic import op
import sqlalchemy as sa

revision = "0028_synix_planning_history"
down_revision = "0027_quest_step_provenance"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("synix_message", sa.Column("planning_context_json", sa.Text(), nullable=True))
    # Legacy Synix policies did not protect table owners or missing context.
    owner = "user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid"
    message_owner = f"conversation_id IN (SELECT id FROM synix_conversation WHERE {owner})"
    for table, policy, predicate in [
        ("synix_conversation", "synix_conversation_user_isolation", owner),
        ("synix_message", "synix_message_user_isolation", message_owner),
    ]:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(f"ALTER POLICY {policy} ON {table} USING ({predicate}) WITH CHECK ({predicate})")


def downgrade() -> None:
    # Retain the privacy repair even if historical coverage is rolled back.
    op.drop_column("synix_message", "planning_context_json")
