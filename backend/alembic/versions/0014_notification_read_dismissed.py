"""Add notification read and dismissed flags.

Revision ID: 0014_notification_read_dismissed
Revises: 0013_habit_streak_normalization
Create Date: 2026-05-19
"""

from alembic import op
import sqlalchemy as sa


revision = "0014_notification_read_dismissed"
down_revision = "0013_habit_streak_normalization"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "notification_event",
        sa.Column("is_read", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "notification_event",
        sa.Column("is_dismissed", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index(op.f("ix_notification_event_is_read"), "notification_event", ["is_read"])
    op.create_index(
        op.f("ix_notification_event_is_dismissed"),
        "notification_event",
        ["is_dismissed"],
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_notification_event_is_dismissed"), table_name="notification_event")
    op.drop_index(op.f("ix_notification_event_is_read"), table_name="notification_event")
    op.drop_column("notification_event", "is_dismissed")
    op.drop_column("notification_event", "is_read")
