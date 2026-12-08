"""Add page visual metadata aliases.

Revision ID: 0011_phase20_page_visual_meta
Revises: 0010_analytics_events
Create Date: 2026-05-03
"""

from alembic import op
import sqlalchemy as sa


revision = "0011_phase20_page_visual_meta"
down_revision = "0010_analytics_events"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("page", sa.Column("emoji", sa.String(length=10), nullable=True))
    op.add_column("page", sa.Column("banner_url", sa.String(length=500), nullable=True))
    op.execute("UPDATE page SET emoji = icon_emoji WHERE emoji IS NULL")
    op.execute("UPDATE page SET banner_url = cover_image_url WHERE banner_url IS NULL")


def downgrade() -> None:
    op.drop_column("page", "banner_url")
    op.drop_column("page", "emoji")
