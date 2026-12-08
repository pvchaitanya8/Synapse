"""Add RPG quest properties.

Revision ID: 0016_quest_rpg_properties
Revises: 0015_quest_collection_groups
Create Date: 2026-06-09 00:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = "0016_quest_rpg_properties"
down_revision = "0015_quest_collection_groups"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("quest", sa.Column("start_date", sa.String(), nullable=True))
    op.add_column("quest", sa.Column("category", sa.String(), nullable=True))
    op.add_column("quest", sa.Column("icon_emoji", sa.String(), nullable=True))
    op.create_index(op.f("ix_quest_category"), "quest", ["category"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_quest_category"), table_name="quest")
    op.drop_column("quest", "icon_emoji")
    op.drop_column("quest", "category")
    op.drop_column("quest", "start_date")
