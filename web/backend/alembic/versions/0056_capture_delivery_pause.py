"""Persist Capture notification pause independently of provider outcomes."""
from alembic import op
import sqlalchemy as sa

revision = "0056_capture_delivery_pause"
down_revision = "0055_capture_filing"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("push_delivery", sa.Column("source_paused", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.execute("ALTER TABLE push_delivery NO FORCE ROW LEVEL SECURITY")
    if op.get_bind().execute(sa.text("SELECT 1 FROM push_delivery WHERE source_paused LIMIT 1")).first() is not None:
        raise RuntimeError("Downgrade would discard retained Capture notification pauses.")
    op.drop_column("push_delivery", "source_paused")
    op.execute("ALTER TABLE push_delivery FORCE ROW LEVEL SECURITY")
