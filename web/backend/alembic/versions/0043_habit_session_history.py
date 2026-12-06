"""Add reviewed Habit schedules/sessions without inventing legacy awards."""
from alembic import op
import sqlalchemy as sa

revision = "0043_habit_session_history"
down_revision = "0042_focus_history"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("habit", sa.Column("history_version", sa.Integer(), nullable=False, server_default="1"))
    op.create_table("habit_schedule_version",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("habit_id", sa.Uuid(), sa.ForeignKey("habit.id", ondelete="CASCADE"), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("configuration", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("habit_id", "version", name="uq_habit_schedule_version"))
    op.create_table("habit_session_effect",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("habit_id", sa.Uuid(), sa.ForeignKey("habit.id", ondelete="CASCADE"), nullable=False),
        sa.Column("schedule_id", sa.Uuid(), sa.ForeignKey("habit_schedule_version.id"), nullable=False),
        sa.Column("completed_at", sa.DateTime(), nullable=False),
        sa.Column("completed_date", sa.Date(), nullable=False),
        sa.Column("timezone", sa.String(), nullable=False),
        sa.Column("period_key", sa.String(), nullable=False),
        sa.Column("unit", sa.String(), nullable=False),
        sa.Column("amount", sa.Numeric(32, 6), nullable=False),
        sa.Column("rule_snapshot", sa.Text(), nullable=False),
        sa.Column("award", sa.Numeric(32, 6), nullable=False),
        sa.Column("revision", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("reversed_at", sa.DateTime()),
        sa.Column("undo_operation_id", sa.Uuid()),
        sa.CheckConstraint("amount > 0 AND unit IN ('sessions','quantity','minutes') AND award >= 0", name="ck_habit_session_units"))
    for table in ("habit_schedule_version", "habit_session_effect"):
        op.create_index(f"ix_{table}_user_id", table, ["user_id"])
        op.create_index(f"ix_{table}_habit_id", table, ["habit_id"])
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        owned = f"""user_id = synapse_current_user_id()
            AND EXISTS (SELECT 1 FROM habit h JOIN vault v ON v.id = h.vault_id
              WHERE h.id = {table}.habit_id AND h.user_id = {table}.user_id
              AND v.user_id = {table}.user_id AND v.vault_type = 'cloud' AND NOT v.is_deleted)"""
        read = "user_id = synapse_current_user_id()" if table == "habit_session_effect" else owned
        # Earned private awards survive source Habit/Vault Trash, as the Quest
        # ledger does. History routes independently require current Vault access.
        op.execute(f"CREATE POLICY {table}_owner_read ON {table} FOR SELECT USING ({read})")
        active = f"{owned} AND EXISTS (SELECT 1 FROM habit h WHERE h.id = {table}.habit_id AND NOT h.is_deleted)"
        if table == "habit_session_effect":
            active += """ AND EXISTS (SELECT 1 FROM habit_schedule_version s WHERE s.id = habit_session_effect.schedule_id
                AND s.habit_id = habit_session_effect.habit_id AND s.user_id = habit_session_effect.user_id)"""
        op.execute(f"CREATE POLICY {table}_owner_add ON {table} FOR INSERT WITH CHECK ({active})")
        op.execute(f"REVOKE ALL ON {table} FROM PUBLIC, synapse_api")
        op.execute(f"GRANT SELECT, INSERT ON {table} TO synapse_api")
    op.execute("""CREATE POLICY habit_session_owner_reverse ON habit_session_effect FOR UPDATE
        USING (user_id = synapse_current_user_id() AND EXISTS (SELECT 1 FROM habit h JOIN vault v ON v.id=h.vault_id
          WHERE h.id=habit_session_effect.habit_id AND h.user_id=habit_session_effect.user_id
          AND NOT h.is_deleted AND v.user_id=habit_session_effect.user_id AND v.vault_type='cloud' AND NOT v.is_deleted))
        WITH CHECK (user_id = synapse_current_user_id())""")
    op.execute("GRANT UPDATE(reversed_at,undo_operation_id) ON habit_session_effect TO synapse_api")
    op.create_index("ix_habit_session_interval", "habit_session_effect", ["habit_id", "completed_date", "id"])
    # No backfill: original completions, dates, counters and User.xp_total remain.


def downgrade() -> None:
    op.drop_table("habit_session_effect")
    op.drop_table("habit_schedule_version")
    op.drop_column("habit", "history_version")
