"""Persist Vault-scoped Databank Collections and Page-backed record metadata."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op


revision = "0036_databank_collections"
down_revision = "0035_browser_app_lock_grants"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_unique_constraint("uq_page_id_vault", "page", ["id", "vault_id"])
    op.create_table(
        "databank_collection",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("vault_id", sa.Uuid(), sa.ForeignKey("vault.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("properties", postgresql.JSONB(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("schema_revision", sa.Integer(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False),
        sa.UniqueConstraint("id", "vault_id", name="uq_databank_collection_id_vault"),
        sa.CheckConstraint("revision > 0 AND schema_revision > 0", name="ck_databank_collection_revisions"),
        sa.CheckConstraint("jsonb_typeof(properties) = 'array'", name="ck_databank_collection_properties"),
    )
    op.create_index("ix_databank_collection_vault", "databank_collection", ["vault_id", "is_deleted"])
    op.create_table(
        "databank_record",
        sa.Column("page_id", sa.Uuid(), primary_key=True),
        sa.Column("collection_id", sa.Uuid(), nullable=False),
        sa.Column("vault_id", sa.Uuid(), nullable=False),
        sa.Column("property_values", postgresql.JSONB(), nullable=False),
        sa.Column("historical_values", postgresql.JSONB(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["page_id", "vault_id"], ["page.id", "page.vault_id"],
            name="fk_databank_record_page_vault", ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["collection_id", "vault_id"], ["databank_collection.id", "databank_collection.vault_id"],
            name="fk_databank_record_collection_vault", ondelete="CASCADE",
        ),
        sa.CheckConstraint("revision > 0", name="ck_databank_record_revision"),
        sa.CheckConstraint("jsonb_typeof(property_values) = 'object'", name="ck_databank_record_values"),
        sa.CheckConstraint(
            "jsonb_typeof(historical_values) = 'array'", name="ck_databank_record_historical_values"
        ),
    )
    op.create_index("ix_databank_record_collection", "databank_record", ["collection_id", "vault_id"])

    for table in ("databank_collection", "databank_record"):
        scope = f"""
            EXISTS (
                SELECT 1 FROM vault
                WHERE vault.id = {table}.vault_id
                  AND vault.user_id = synapse_current_user_id()
                  AND vault.vault_type = 'cloud'
                  AND NOT vault.is_deleted
            )
        """
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY databank_owner ON {table} USING ({scope}) WITH CHECK ({scope})")
        op.execute(f"REVOKE ALL ON {table} FROM PUBLIC, synapse_api")
        op.execute(f"GRANT SELECT, INSERT, UPDATE ON {table} TO synapse_api")


def downgrade() -> None:
    raise RuntimeError("Preserve Databank Collections and record metadata.")
