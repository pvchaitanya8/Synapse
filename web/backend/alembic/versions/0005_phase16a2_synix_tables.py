"""Phase 16A.2: synix_conversation and synix_message tables with sources_json

Revision ID: 0005
Revises: 0004_phase15_onboarding_sound
Create Date: 2026-04-26

Adds the synix_conversation and synix_message tables to the backend database.
The synix_message table includes a sources_json JSONB column for storing
citation PageRef arrays alongside assistant messages.
"""

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "0005_phase16a2_synix_tables"
down_revision = "0004b_create_user_onboarding"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # -- synix_conversation --
    op.create_table(
        "synix_conversation",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(), nullable=False, server_default="New Chat"),
        sa.Column(
            "model_id",
            sa.String(),
            nullable=False,
            server_default="gemma-4-e4b-it-Q4_K_M.gguf",
        ),
        sa.Column("system_prompt", sa.String(), nullable=True),
        sa.Column("hlc_timestamp", sa.String(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column(
            "created_at",
            sa.DateTime(),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
    )
    op.create_index(
        "ix_synix_conversation_user_id",
        "synix_conversation",
        ["user_id"],
    )
    op.create_index(
        "ix_synix_conversation_hlc_timestamp",
        "synix_conversation",
        ["hlc_timestamp"],
    )

    # -- synix_message --
    op.create_table(
        "synix_message",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False, server_default=""),
        sa.Column("token_count", sa.Integer(), nullable=True),
        sa.Column("latency_ms", sa.Integer(), nullable=True),
        sa.Column("sources_json", sa.Text(), nullable=True),
        sa.Column("hlc_timestamp", sa.String(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column(
            "created_at",
            sa.DateTime(),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(
            ["conversation_id"], ["synix_conversation.id"]
        ),
    )
    op.create_index(
        "ix_synix_message_conversation_id",
        "synix_message",
        ["conversation_id"],
    )
    op.create_index(
        "ix_synix_message_hlc_timestamp",
        "synix_message",
        ["hlc_timestamp"],
    )

    # -- RLS policies -- (one statement per op.execute — asyncpg rejects multi-statement strings)
    op.execute("ALTER TABLE synix_conversation ENABLE ROW LEVEL SECURITY")
    op.execute(
        """
        CREATE POLICY synix_conversation_user_isolation ON synix_conversation
            USING (user_id = current_setting('app.current_user_id')::uuid)
        """
    )
    op.execute("ALTER TABLE synix_message ENABLE ROW LEVEL SECURITY")
    op.execute(
        """
        CREATE POLICY synix_message_user_isolation ON synix_message
            USING (conversation_id IN (
                SELECT id FROM synix_conversation
                WHERE user_id = current_setting('app.current_user_id')::uuid
            ))
        """
    )


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS synix_message_user_isolation ON synix_message;")
    op.execute(
        "DROP POLICY IF EXISTS synix_conversation_user_isolation ON synix_conversation;"
    )
    op.drop_table("synix_message")
    op.drop_table("synix_conversation")
