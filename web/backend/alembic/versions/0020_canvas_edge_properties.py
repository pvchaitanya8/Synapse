"""Preserve versioned diagram relationship metadata on canvas edges."""

from alembic import op
import sqlalchemy as sa


revision = "0020_canvas_edge_properties"
down_revision = "0019_browser_operation_receipts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("canvas_edge", sa.Column("properties", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("canvas_edge", "properties")
