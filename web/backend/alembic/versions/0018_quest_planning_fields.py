"""Add quest planning fields.

Revision ID: 0018_quest_planning_fields
Revises: 0017_flat_quest_collections
Create Date: 2026-06-10
"""

from alembic import op
import sqlalchemy as sa


revision = "0018_quest_planning_fields"
down_revision = "0017_flat_quest_collections"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("quest", sa.Column("my_day_date", sa.String(), nullable=True))
    op.add_column("quest", sa.Column("estimate_minutes", sa.Integer(), nullable=True))
    op.add_column("quest", sa.Column("energy_level", sa.String(), nullable=True))
    op.create_index(op.f("ix_quest_my_day_date"), "quest", ["my_day_date"])
    op.create_index(op.f("ix_quest_energy_level"), "quest", ["energy_level"])


def downgrade() -> None:
    op.drop_index(op.f("ix_quest_energy_level"), table_name="quest")
    op.drop_index(op.f("ix_quest_my_day_date"), table_name="quest")
    op.drop_column("quest", "energy_level")
    op.drop_column("quest", "estimate_minutes")
    op.drop_column("quest", "my_day_date")
