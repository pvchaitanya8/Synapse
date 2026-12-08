"""Track confirmed cleanup of a retired synthetic guest workspace."""
from alembic import op
import sqlalchemy as sa

revision = "0034_guest_cleanup_checkpoint"
down_revision = "0033_browser_lock_epoch"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("web_guest_admission", sa.Column("cleanup_started_at", sa.DateTime(timezone=True)))
    op.add_column("web_guest_admission", sa.Column("cleanup_completed_at", sa.DateTime(timezone=True)))
    op.execute("""
        CREATE INDEX web_guest_cleanup_pending ON web_guest_admission (cleanup_due_at)
        WHERE cleanup_completed_at IS NULL AND retired_at IS NOT NULL
    """)


def downgrade() -> None:
    raise RuntimeError("Preserve synthetic guest cleanup receipts.")
