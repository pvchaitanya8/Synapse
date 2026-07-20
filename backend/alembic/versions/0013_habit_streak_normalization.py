"""Normalize habit streak fields.

Revision ID: 0013_habit_streak_normalization
Revises: 0012_notification_event_contract
Create Date: 2026-05-13
"""

from alembic import op
import sqlalchemy as sa


revision = "0013_habit_streak_normalization"
down_revision = "0012_notification_event_contract"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("habit", sa.Column("timezone", sa.String(), nullable=False, server_default="UTC"))
    op.add_column("habit_completion", sa.Column("completed_at", sa.DateTime(), nullable=True))
    op.add_column("habit_completion", sa.Column("timezone", sa.String(), nullable=False, server_default="UTC"))
    op.add_column("habit_completion", sa.Column("period_key", sa.String(), nullable=False, server_default=""))

    op.execute("UPDATE habit_completion SET completed_at = created_at WHERE completed_at IS NULL")
    op.alter_column("habit_completion", "completed_at", nullable=False)
    op.create_index(
        op.f("ix_habit_completion_period_key"),
        "habit_completion",
        ["period_key"],
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_habit_completion_period_key"), table_name="habit_completion")
    op.drop_column("habit_completion", "period_key")
    op.drop_column("habit_completion", "timezone")
    op.drop_column("habit_completion", "completed_at")
    op.drop_column("habit", "timezone")
