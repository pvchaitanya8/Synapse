"""Create user_onboarding table

Revision ID: 0004b_create_user_onboarding
Revises: 0004_phase15_onboarding_sound
Create Date: 2026-04-26

Extracted from 0004 so that this table is always created regardless of
whether the ALTER TABLE "user" operations in 0004 succeed or fail.
"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "0004b_create_user_onboarding"
down_revision = "0004_phase15_onboarding_sound"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_onboarding",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id"),
    )
    # Default privileges are scoped to postgres-created objects only.
    # Explicitly grant DML to the restricted app role so it can use this table.
    op.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON user_onboarding TO synapse_api"
    ))


def downgrade() -> None:
    op.execute(sa.text(
        "REVOKE SELECT, INSERT, UPDATE, DELETE ON user_onboarding FROM synapse_api"
    ))
    op.drop_table("user_onboarding")
