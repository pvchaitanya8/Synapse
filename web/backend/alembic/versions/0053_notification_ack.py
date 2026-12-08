"""Record explicit acknowledgment of a Critical notification occurrence."""
from alembic import op
import sqlalchemy as sa

revision = "0053_notification_ack"
down_revision = "0052_smart_memo_archive"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("notification_event", sa.Column("acknowledged_at", sa.DateTime(), nullable=True))
    op.add_column("notification_event", sa.Column("acknowledged_fire_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    raise RuntimeError("Use a forward migration to preserve Critical notification acknowledgments.")
