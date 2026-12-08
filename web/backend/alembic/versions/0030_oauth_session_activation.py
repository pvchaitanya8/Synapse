"""Separate pending native broker authority from activated sessions.

Existing sessions remain NULL/unchanged. Application rollback must understand
activation and the new native audience; do not run a destructive downgrade.
"""
from alembic import op
import sqlalchemy as sa

revision = "0030_oauth_session_activation"
down_revision = "0029_oauth_handoff"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user_session", sa.Column("activation_attempt_id", sa.String(43), nullable=True))


def downgrade() -> None:
    raise RuntimeError("Preserve pending native authority and the additive column. Qualify an activation-aware application rollback; schema downgrade is not supported.")
