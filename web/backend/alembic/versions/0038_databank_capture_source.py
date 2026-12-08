"""Preserve the original Capture identity for a filed Databank record."""

import sqlalchemy as sa

from alembic import op


revision = "0038_databank_capture_source"
down_revision = "0037_databank_saved_views"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "databank_capture_source",
        sa.Column("record_id", sa.Uuid(), sa.ForeignKey("databank_record.page_id", ondelete="CASCADE"), primary_key=True),
        sa.Column("capture_id", sa.Uuid(), sa.ForeignKey("capture_item.id", ondelete="CASCADE"), nullable=False),
        sa.Column("capture_revision", sa.String(96), nullable=False),
        sa.Column("disposition", sa.String(12), nullable=False),
        sa.CheckConstraint("disposition IN ('keep','archive')", name="ck_databank_capture_disposition"),
    )
    op.create_index("ix_databank_capture_source_capture", "databank_capture_source", ["capture_id"])
    op.execute("ALTER TABLE databank_capture_source ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE databank_capture_source FORCE ROW LEVEL SECURITY")
    op.execute("""
        CREATE POLICY databank_capture_read ON databank_capture_source FOR SELECT
        USING (EXISTS (SELECT 1 FROM databank_record WHERE page_id = record_id))
    """)
    op.execute("""
        CREATE POLICY databank_capture_insert ON databank_capture_source FOR INSERT WITH CHECK (
            EXISTS (
                SELECT 1 FROM databank_record AS record
                JOIN capture_item AS capture ON capture.vault_id = record.vault_id
                WHERE record.page_id = databank_capture_source.record_id
                  AND capture.id = databank_capture_source.capture_id
                  AND capture.user_id = synapse_current_user_id()
                  AND NOT capture.is_deleted
            )
        )
    """)
    op.execute("REVOKE ALL ON databank_capture_source FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON databank_capture_source TO synapse_api")


def downgrade() -> None:
    raise RuntimeError("Preserve filed Capture source references.")
