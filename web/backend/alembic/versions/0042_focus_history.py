"""Private completed Focus history, without resurrectable live timer state."""
from alembic import op
import sqlalchemy as sa

revision = "0042_focus_history"
down_revision = "0041_quest_completion_effects"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "focus_session",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("vault_id", sa.Uuid(), sa.ForeignKey("vault.id", ondelete="CASCADE"), nullable=False),
        sa.Column("quest_id", sa.Uuid(), sa.ForeignKey("quest.id", ondelete="SET NULL")),
        sa.Column("mode", sa.String(), nullable=False),
        sa.Column("planned_seconds", sa.Integer(), nullable=False),
        sa.Column("elapsed_seconds", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("completed_at", sa.DateTime(), nullable=False),
        sa.Column("hlc_timestamp", sa.String(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("mode IN ('work', 'break')", name="ck_focus_mode"),
        sa.CheckConstraint("planned_seconds BETWEEN 60 AND 10800 AND planned_seconds % 60 = 0", name="ck_focus_duration"),
        sa.CheckConstraint("elapsed_seconds = planned_seconds", name="ck_focus_completed"),
        sa.CheckConstraint("completed_at >= started_at", name="ck_focus_interval"),
    )
    op.create_index("ix_focus_session_user_id", "focus_session", ["user_id"])
    op.create_index("ix_focus_session_vault_id", "focus_session", ["vault_id"])
    op.create_index("ix_focus_history_interval", "focus_session", ["user_id", "vault_id", "completed_at", "id"])
    op.create_index("ix_focus_session_hlc_timestamp", "focus_session", ["hlc_timestamp"])
    op.execute("ALTER TABLE focus_session ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE focus_session FORCE ROW LEVEL SECURITY")
    scope = """user_id = synapse_current_user_id()
        AND EXISTS (SELECT 1 FROM vault v WHERE v.id = focus_session.vault_id
          AND v.user_id = focus_session.user_id AND v.vault_type = 'cloud' AND NOT v.is_deleted)"""
    op.execute(f"CREATE POLICY focus_owner_read ON focus_session FOR SELECT USING ({scope})")
    op.execute(f"""CREATE POLICY focus_owner_add ON focus_session FOR INSERT WITH CHECK ({scope}
        AND (quest_id IS NULL OR EXISTS (SELECT 1 FROM quest q WHERE q.id = focus_session.quest_id
          AND q.vault_id = focus_session.vault_id AND NOT q.is_deleted)))""")
    # Account/Vault erasure cascades retain their existing authority. Ordinary
    # callers cannot rewrite a completed interval or convert it into live state.
    op.execute("REVOKE ALL ON focus_session FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON focus_session TO synapse_api")


def downgrade() -> None:
    op.drop_table("focus_session")
