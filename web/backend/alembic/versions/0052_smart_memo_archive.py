"""Separate reversible source archive from Trash."""
from alembic import op
import sqlalchemy as sa

revision = "0052_smart_memo_archive"
down_revision = "0051_smart_memo_origins"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("capture_item", sa.Column("archived_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT 1 FROM capture_item WHERE archived_at IS NOT NULL LIMIT 1")).first() is not None:
        raise RuntimeError("Downgrade would discard retained Capture archive state.")
    op.drop_column("capture_item", "archived_at")
