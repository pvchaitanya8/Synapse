"""Store creator-private Collection view configuration separately from records."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op


revision = "0037_databank_saved_views"
down_revision = "0036_databank_collections"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "databank_view",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("collection_id", sa.Uuid(), nullable=False),
        sa.Column("vault_id", sa.Uuid(), nullable=False),
        sa.Column("creator_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("config", postgresql.JSONB(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("schema_revision", sa.Integer(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["collection_id", "vault_id"], ["databank_collection.id", "databank_collection.vault_id"],
            name="fk_databank_view_collection_vault", ondelete="CASCADE",
        ),
        sa.CheckConstraint("revision > 0 AND schema_revision > 0", name="ck_databank_view_revisions"),
        sa.CheckConstraint("jsonb_typeof(config) = 'object'", name="ck_databank_view_config"),
    )
    op.create_index("ix_databank_view_creator", "databank_view", ["collection_id", "creator_id", "is_deleted"])
    op.execute("ALTER TABLE databank_view ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE databank_view FORCE ROW LEVEL SECURITY")
    scope = """
        creator_id = synapse_current_user_id()
        AND EXISTS (
            SELECT 1 FROM databank_collection AS collection
            WHERE collection.id = databank_view.collection_id AND collection.vault_id = databank_view.vault_id
        )
    """
    op.execute(f"CREATE POLICY databank_view_creator ON databank_view USING ({scope}) WITH CHECK ({scope})")
    op.execute("REVOKE ALL ON databank_view FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT, UPDATE ON databank_view TO synapse_api")


def downgrade() -> None:
    raise RuntimeError("Preserve saved Databank views.")
