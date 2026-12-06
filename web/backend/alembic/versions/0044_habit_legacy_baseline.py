"""Preserve retained Habit counters without guessing missing legacy history."""
from alembic import op
import sqlalchemy as sa

revision = "0044_habit_legacy_baseline"
down_revision = "0043_habit_session_history"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("habit_legacy_baseline",
        sa.Column("habit_id", sa.Uuid(), sa.ForeignKey("habit.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("total_completions", sa.Integer(), nullable=False),
        sa.Column("recorded_sessions", sa.Integer(), nullable=False),
        sa.Column("provenance", sa.String(), nullable=False),
        sa.Column("snapshot_json", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("total_completions >= 0 AND recorded_sessions >= 0", name="ck_habit_baseline_counts"),
        sa.CheckConstraint("provenance IN ('before_adoption','retained_after_adoption')", name="ck_habit_baseline_provenance"))
    op.create_index("ix_habit_legacy_baseline_user_id", "habit_legacy_baseline", ["user_id"])
    op.execute("ALTER TABLE habit_legacy_baseline ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE habit_legacy_baseline FORCE ROW LEVEL SECURITY")
    op.execute("""CREATE POLICY habit_baseline_read ON habit_legacy_baseline FOR SELECT
        USING (user_id = synapse_current_user_id())""")
    op.execute("""CREATE POLICY habit_baseline_add ON habit_legacy_baseline FOR INSERT WITH CHECK (
        user_id = synapse_current_user_id() AND EXISTS (
          SELECT 1 FROM habit h JOIN vault v ON v.id = h.vault_id
          WHERE h.id = habit_legacy_baseline.habit_id AND h.user_id = habit_legacy_baseline.user_id
          AND NOT h.is_deleted AND v.user_id = habit_legacy_baseline.user_id
          AND v.vault_type = 'cloud' AND NOT v.is_deleted))""")
    op.execute("REVOKE ALL ON habit_legacy_baseline FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON habit_legacy_baseline TO synapse_api")
    # No backfill, rewrite or privilege expansion on retained tables. The first
    # approved mutation captures its exact counter under the existing Habit lock.


def downgrade() -> None:
    op.drop_table("habit_legacy_baseline")
