"""Preserve exact upload acknowledgments for uncertain network retries."""
from alembic import op
import sqlalchemy as sa

revision = "0021_upload_acknowledgments"
down_revision = "0020_canvas_edge_properties"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("browser_operation_receipt", sa.Column("response_json", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("browser_operation_receipt", "response_json")
