"""Bind eligible Smart Memo text to a newly authored private Capture revision."""

from alembic import op
import sqlalchemy as sa

revision = "0051_smart_memo_origins"
down_revision = "0050_graph_checkpoints"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "smart_memo_origin",
        sa.Column("capture_id", sa.Uuid(), sa.ForeignKey("capture_item.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("vault_id", sa.Uuid(), nullable=False),
        sa.Column("capture_revision", sa.String(), nullable=False),
        sa.Column("content_digest", sa.String(64), nullable=False),
        sa.ForeignKeyConstraint(
            ["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
            name="fk_smart_memo_origin_vault_owner",
        ),
        sa.CheckConstraint("content_digest ~ '^[0-9a-f]{64}$'", name="ck_smart_memo_origin_digest"),
    )
    op.create_index("ix_smart_memo_origin_vault_owner", "smart_memo_origin", ["vault_id", "user_id"])
    op.execute("ALTER TABLE smart_memo_origin ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE smart_memo_origin FORCE ROW LEVEL SECURITY")
    scope = """user_id = synapse_current_user_id() AND EXISTS (
        SELECT 1 FROM vault v WHERE v.id = smart_memo_origin.vault_id AND v.user_id = smart_memo_origin.user_id
        AND v.vault_type = 'cloud' AND NOT v.is_deleted) AND EXISTS (
        SELECT 1 FROM capture_item c WHERE c.id = smart_memo_origin.capture_id
        AND c.vault_id = smart_memo_origin.vault_id AND c.user_id = smart_memo_origin.user_id)"""
    op.execute(f"CREATE POLICY smart_memo_origin_read ON smart_memo_origin FOR SELECT USING ({scope})")
    op.execute(f"CREATE POLICY smart_memo_origin_add ON smart_memo_origin FOR INSERT WITH CHECK ({scope})")
    op.execute("REVOKE ALL ON smart_memo_origin FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON smart_memo_origin TO synapse_api")
    op.drop_constraint("ck_synix_source_grant_scope", "synix_source_grant", type_="check")
    op.create_check_constraint(
        "ck_synix_source_grant_scope", "synix_source_grant",
        "category IN ('page', 'collection_record', 'calendar', 'smart_memo') AND revision > 0",
    )


def downgrade() -> None:
    op.execute("ALTER TABLE smart_memo_origin NO FORCE ROW LEVEL SECURITY")
    if op.get_bind().execute(sa.text("SELECT 1 FROM smart_memo_origin LIMIT 1")).first() is not None:
        raise RuntimeError("Downgrade would discard retained Smart Memo source provenance.")
    op.drop_constraint("ck_synix_source_grant_scope", "synix_source_grant", type_="check")
    op.create_check_constraint(
        "ck_synix_source_grant_scope", "synix_source_grant",
        "category IN ('page', 'collection_record', 'calendar') AND revision > 0",
    )
    op.drop_table("smart_memo_origin")
