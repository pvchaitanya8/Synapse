"""Remove quest collection groups.

Revision ID: 0017_flat_quest_collections
Revises: 0016_quest_rpg_properties
Create Date: 2026-06-10
"""

from alembic import op
import sqlalchemy as sa


revision = "0017_flat_quest_collections"
down_revision = "0016_quest_rpg_properties"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE quest_collection SET group_id = NULL WHERE group_id IS NOT NULL")
    op.execute("DROP POLICY IF EXISTS user_isolation_quest_collection_group ON quest_collection_group")
    op.execute("ALTER TABLE quest_collection_group DISABLE ROW LEVEL SECURITY")
    op.drop_constraint("fk_quest_collection_group_id_quest_collection_group", "quest_collection", type_="foreignkey")
    op.drop_index(op.f("ix_quest_collection_group_id"), table_name="quest_collection")
    op.drop_column("quest_collection", "group_id")
    op.drop_index(op.f("ix_quest_collection_group_vault_id"), table_name="quest_collection_group")
    op.drop_index(op.f("ix_quest_collection_group_hlc_timestamp"), table_name="quest_collection_group")
    op.drop_table("quest_collection_group")


def downgrade() -> None:
    op.create_table(
        "quest_collection_group",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("vault_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("icon_emoji", sa.String(), nullable=True),
        sa.Column("ordering_index", sa.String(), nullable=False),
        sa.Column("hlc_timestamp", sa.String(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["vault_id"], ["vault.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_quest_collection_group_hlc_timestamp"), "quest_collection_group", ["hlc_timestamp"])
    op.create_index(op.f("ix_quest_collection_group_vault_id"), "quest_collection_group", ["vault_id"])
    op.add_column("quest_collection", sa.Column("group_id", sa.Uuid(), nullable=True))
    op.create_index(op.f("ix_quest_collection_group_id"), "quest_collection", ["group_id"])
    op.create_foreign_key(
        "fk_quest_collection_group_id_quest_collection_group",
        "quest_collection",
        "quest_collection_group",
        ["group_id"],
        ["id"],
    )
    op.execute("ALTER TABLE quest_collection_group ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE quest_collection_group FORCE ROW LEVEL SECURITY")
    op.execute(
        """
        CREATE POLICY user_isolation_quest_collection_group ON quest_collection_group
            USING (EXISTS (
                SELECT 1 FROM vault v
                WHERE v.id = quest_collection_group.vault_id
                  AND v.user_id = synapse_current_user_id()
            ))
            WITH CHECK (EXISTS (
                SELECT 1 FROM vault v
                WHERE v.id = quest_collection_group.vault_id
                  AND v.user_id = synapse_current_user_id()
            ))
        """
    )
