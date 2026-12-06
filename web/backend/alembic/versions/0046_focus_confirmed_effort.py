"""Explicit private Quest effort contributions from completed Focus history."""
from alembic import op
import sqlalchemy as sa

revision = "0046_focus_confirmed_effort"
down_revision = "0045_vault_item_export_grants"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "confirmed_focus_effort",
        sa.Column("focus_session_id", sa.Uuid(), sa.ForeignKey("focus_session.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("vault_id", sa.Uuid(), sa.ForeignKey("vault.id", ondelete="CASCADE"), nullable=False),
        sa.Column("quest_id", sa.Uuid(), sa.ForeignKey("quest.id", ondelete="CASCADE"), nullable=False),
        sa.Column("operation_id", sa.Uuid(), nullable=False),
        sa.Column("focus_revision", sa.String(), nullable=False),
        sa.Column("quest_revision", sa.String(), nullable=False),
        sa.Column("minutes", sa.Integer(), nullable=False),
        sa.Column("confirmed_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("user_id", "operation_id", name="uq_confirmed_focus_effort_operation"),
        sa.CheckConstraint("minutes BETWEEN 1 AND 180", name="ck_confirmed_focus_effort_minutes"),
    )
    op.create_index("ix_confirmed_focus_effort_user_id", "confirmed_focus_effort", ["user_id"])
    op.create_index("ix_confirmed_focus_effort_quest_id", "confirmed_focus_effort", ["quest_id"])
    op.execute("ALTER TABLE confirmed_focus_effort ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE confirmed_focus_effort FORCE ROW LEVEL SECURITY")
    owner = """user_id = synapse_current_user_id()
        AND EXISTS (SELECT 1 FROM vault v WHERE v.id = confirmed_focus_effort.vault_id
            AND v.user_id = confirmed_focus_effort.user_id AND v.vault_type = 'cloud' AND NOT v.is_deleted)"""
    op.execute(f"CREATE POLICY focus_effort_read ON confirmed_focus_effort FOR SELECT USING ({owner})")
    op.execute(f"""CREATE POLICY focus_effort_confirm ON confirmed_focus_effort FOR INSERT WITH CHECK ({owner}
        AND EXISTS (SELECT 1 FROM focus_session s WHERE s.id = confirmed_focus_effort.focus_session_id
            AND s.user_id = confirmed_focus_effort.user_id AND s.vault_id = confirmed_focus_effort.vault_id
            AND s.quest_id = confirmed_focus_effort.quest_id AND s.mode = 'work' AND NOT s.is_deleted
            AND s.hlc_timestamp = confirmed_focus_effort.focus_revision
            AND confirmed_focus_effort.minutes * 60 <= s.elapsed_seconds)
        AND EXISTS (SELECT 1 FROM quest q WHERE q.id = confirmed_focus_effort.quest_id
            AND q.vault_id = confirmed_focus_effort.vault_id AND NOT q.is_deleted AND q.status <> 'done'
            AND q.hlc_timestamp = confirmed_focus_effort.quest_revision))""")
    op.execute("REVOKE ALL ON confirmed_focus_effort FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON confirmed_focus_effort TO synapse_api")


def downgrade() -> None:
    op.drop_table("confirmed_focus_effort")
