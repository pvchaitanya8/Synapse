"""Bind regular browser write admission to a durable lock epoch."""
from alembic import op
import sqlalchemy as sa

revision = "0033_browser_lock_epoch"
down_revision = "0032_browser_app_lock"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user_session", sa.Column("browser_lock_epoch", sa.Integer, nullable=False, server_default="0"))


def downgrade() -> None:
    raise RuntimeError("Preserve the durable browser protection epoch.")
