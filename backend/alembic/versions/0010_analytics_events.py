"""Add analytics_event table for opt-in usage telemetry

Revision ID: 0010_analytics_events
Revises: 0008_feedback_items
Create Date: 2026-05-02
"""
import sqlalchemy as sa
from alembic import op

revision = "0010_analytics_events"
down_revision = "0008_feedback_items"


def upgrade() -> None:
    op.create_table(
        "analytics_event",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("properties", sa.Text(), nullable=True),
        sa.Column("app_version", sa.String(32), nullable=True),
        sa.Column("platform", sa.String(20), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
    )
    op.create_index("ix_analytics_event_user_id", "analytics_event", ["user_id"])
    op.create_index("ix_analytics_event_event_type", "analytics_event", ["event_type"])

    op.execute("ALTER TABLE analytics_event ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE analytics_event FORCE ROW LEVEL SECURITY")
    op.execute("DROP POLICY IF EXISTS user_isolation_analytics_event ON analytics_event")
    op.execute(
        "CREATE POLICY user_isolation_analytics_event ON analytics_event "
        "USING (user_id = synapse_current_user_id()) "
        "WITH CHECK (user_id = synapse_current_user_id())"
    )


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS user_isolation_analytics_event ON analytics_event")
    op.execute("ALTER TABLE analytics_event DISABLE ROW LEVEL SECURITY")
    op.drop_index("ix_analytics_event_event_type", table_name="analytics_event")
    op.drop_index("ix_analytics_event_user_id", table_name="analytics_event")
    op.drop_table("analytics_event")
