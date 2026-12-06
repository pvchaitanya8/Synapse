"""Record future collection detachments without guessing legacy memberships."""
from alembic import op
import sqlalchemy as sa

revision = "0040_quest_collection_recovery"
down_revision = "0039_web_vault_authority"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("quest_collection", sa.Column("deletion_batch_id", sa.Uuid(), nullable=True))
    op.create_table(
        "quest_collection_detachment",
        sa.Column("collection_id", sa.Uuid(), sa.ForeignKey("quest_collection.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("deletion_batch_id", sa.Uuid(), primary_key=True),
        sa.Column("quest_id", sa.Uuid(), sa.ForeignKey("quest.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("vault_id", sa.Uuid(), sa.ForeignKey("vault.id", ondelete="CASCADE"), nullable=False),
        sa.Column("detached_revision", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_quest_collection_detachment_vault_id", "quest_collection_detachment", ["vault_id"])
    op.execute("ALTER TABLE quest_collection_detachment ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE quest_collection_detachment FORCE ROW LEVEL SECURITY")
    owned = """EXISTS (SELECT 1 FROM vault v
        WHERE v.id = quest_collection_detachment.vault_id
          AND v.user_id = synapse_current_user_id() AND v.vault_type = 'cloud' AND NOT v.is_deleted)
        AND EXISTS (SELECT 1 FROM quest_collection c
            WHERE c.id = quest_collection_detachment.collection_id AND c.vault_id = quest_collection_detachment.vault_id)
        AND EXISTS (SELECT 1 FROM quest q
            WHERE q.id = quest_collection_detachment.quest_id AND q.vault_id = quest_collection_detachment.vault_id)"""
    op.execute(f"CREATE POLICY owned_detachment_read ON quest_collection_detachment FOR SELECT USING ({owned})")
    op.execute(f"CREATE POLICY owned_detachment_add ON quest_collection_detachment FOR INSERT WITH CHECK ({owned})")
    op.execute("REVOKE ALL ON quest_collection_detachment FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON quest_collection_detachment TO synapse_api")


def downgrade() -> None:
    op.drop_table("quest_collection_detachment")
    op.drop_column("quest_collection", "deletion_batch_id")
