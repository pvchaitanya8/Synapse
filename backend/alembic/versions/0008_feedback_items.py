"""Add feedback_item table for beta user feedback

Revision ID: 0008_feedback_items
Revises: 0007_block_page_fk
Create Date: 2026-05-01
"""
import sqlalchemy as sa
from alembic import op

revision = "0008_feedback_items"
down_revision = "0007_block_page_fk"


def upgrade() -> None:
    op.create_table(
        "feedback_item",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("severity", sa.String(), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=True),
        sa.Column("screen", sa.String(length=100), nullable=True),
        sa.Column("app_version", sa.String(length=50), nullable=True),
        sa.Column("platform", sa.String(length=20), nullable=True),
        sa.Column("resolved", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("hlc_timestamp", sa.String(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
    )
    op.create_index("ix_feedback_item_user_id", "feedback_item", ["user_id"])
    op.create_index("ix_feedback_item_hlc_timestamp", "feedback_item", ["hlc_timestamp"])

    # Enable Row Level Security — Tier 1 (direct user_id column).
    # Mirrors the pattern in 0002_rls_bootstrap / rls_policies.sql.
    op.execute("ALTER TABLE feedback_item ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE feedback_item FORCE ROW LEVEL SECURITY")
    op.execute("DROP POLICY IF EXISTS user_isolation_feedback_item ON feedback_item")
    op.execute(
        "CREATE POLICY user_isolation_feedback_item ON feedback_item "
        "USING (user_id = synapse_current_user_id()) "
        "WITH CHECK (user_id = synapse_current_user_id())"
    )


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS user_isolation_feedback_item ON feedback_item")
    op.execute("ALTER TABLE feedback_item DISABLE ROW LEVEL SECURITY")
    op.drop_index("ix_feedback_item_hlc_timestamp", table_name="feedback_item")
    op.drop_index("ix_feedback_item_user_id", table_name="feedback_item")
    op.drop_table("feedback_item")
