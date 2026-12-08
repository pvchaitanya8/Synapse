"""Preserve existing Calendar records; legacy deletion provenance stays unknown."""
from alembic import op
import sqlalchemy as sa

revision = "0024_calendar_deletion_batches"
down_revision = "0023_push_delivery_outbox"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("calendar_event", sa.Column("deletion_batch_id", sa.String(36), nullable=True))


def downgrade() -> None:
    op.drop_column("calendar_event", "deletion_batch_id")
