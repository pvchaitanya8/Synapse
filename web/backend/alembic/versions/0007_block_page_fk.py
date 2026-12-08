"""Add explicit FK constraint from block.page_id to page.id

Revision ID: 0007_block_page_fk
Revises: 0006_user_exit_survey
Create Date: 2026-05-01
"""
from alembic import op

revision = "0007_block_page_fk"
down_revision = "0006_user_exit_survey"


def upgrade() -> None:
    op.create_foreign_key(
        "fk_block_page_id",
        "block", "page",
        ["page_id"], ["id"],
        ondelete="CASCADE",
    )


def downgrade() -> None:
    op.drop_constraint("fk_block_page_id", "block", type_="foreignkey")
