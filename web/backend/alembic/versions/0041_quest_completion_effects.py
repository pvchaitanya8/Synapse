"""Preserve new completion effects without inventing historical awards."""
from alembic import op
import sqlalchemy as sa

revision = "0041_quest_completion_effects"
down_revision = "0040_quest_collection_recovery"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "quest_completion_effect",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("vault_id", sa.Uuid(), sa.ForeignKey("vault.id", ondelete="CASCADE"), nullable=False),
        sa.Column("quest_id", sa.Uuid(), sa.ForeignKey("quest.id", ondelete="CASCADE"), nullable=False),
        sa.Column("completed_revision", sa.String(), nullable=False),
        sa.Column("completed_at", sa.String(), nullable=False),
        sa.Column("previous_status", sa.String(), nullable=False),
        sa.Column("rule_snapshot", sa.Text(), nullable=False),
        sa.Column("award", sa.Numeric(32, 6), nullable=False),
        sa.Column("effects_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("reversed_at", sa.DateTime()),
        sa.Column("undo_operation_id", sa.Uuid()),
        sa.Column("retained_successor", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.UniqueConstraint("quest_id", "completed_revision", name="uq_quest_completion_revision"),
    )
    op.create_index("ix_quest_completion_effect_user_id", "quest_completion_effect", ["user_id"])
    op.create_index("ix_quest_completion_effect_quest_id", "quest_completion_effect", ["quest_id"])
    op.create_index("uq_quest_completion_active", "quest_completion_effect", ["quest_id"], unique=True,
                    postgresql_where=sa.text("reversed_at IS NULL"))
    op.execute("ALTER TABLE quest_completion_effect ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE quest_completion_effect FORCE ROW LEVEL SECURITY")
    owned = """user_id = synapse_current_user_id()
        AND EXISTS (SELECT 1 FROM vault v WHERE v.id = quest_completion_effect.vault_id
          AND v.user_id = quest_completion_effect.user_id AND v.vault_type = 'cloud' AND NOT v.is_deleted)
        AND EXISTS (SELECT 1 FROM quest q WHERE q.id = quest_completion_effect.quest_id
          AND q.vault_id = quest_completion_effect.vault_id)"""
    # Earned account totals survive a source Vault being placed in Trash. This
    # contains only the actor's own private ledger, never another Vault's data.
    op.execute("CREATE POLICY completion_owner_read ON quest_completion_effect FOR SELECT USING (user_id = synapse_current_user_id())")
    op.execute(f"CREATE POLICY completion_owner_add ON quest_completion_effect FOR INSERT WITH CHECK ({owned})")
    op.execute(f"CREATE POLICY completion_owner_reverse ON quest_completion_effect FOR UPDATE USING ({owned}) WITH CHECK ({owned})")
    op.execute("REVOKE ALL ON quest_completion_effect FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON quest_completion_effect TO synapse_api")
    op.execute("GRANT UPDATE (reversed_at, undo_operation_id, retained_successor) ON quest_completion_effect TO synapse_api")


def downgrade() -> None:
    op.drop_table("quest_completion_effect")
