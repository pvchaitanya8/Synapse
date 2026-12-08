"""Keep private standalone Capture filing evidence from verified writes."""
from alembic import op
import sqlalchemy as sa

revision = "0055_capture_filing"
down_revision = "0054_graph_saved_views"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "capture_filing",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("capture_id", sa.Uuid(), sa.ForeignKey("capture_item.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("vault_id", sa.Uuid(), nullable=False),
        sa.Column("source_revision", sa.String(), nullable=False),
        sa.Column("page_id", sa.Uuid(), sa.ForeignKey("page.id", ondelete="CASCADE")),
        sa.Column("quest_id", sa.Uuid(), sa.ForeignKey("quest.id", ondelete="CASCADE")),
        sa.ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                                name="fk_capture_filing_vault_owner"),
        sa.CheckConstraint("(page_id IS NOT NULL) <> (quest_id IS NOT NULL)", name="ck_capture_filing_one_target"),
        sa.UniqueConstraint("page_id", name="uq_capture_filing_page"),
        sa.UniqueConstraint("quest_id", name="uq_capture_filing_quest"),
    )
    op.create_index("ix_capture_filing_source", "capture_filing", ["capture_id", "id"])
    op.execute("ALTER TABLE capture_filing ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE capture_filing FORCE ROW LEVEL SECURITY")
    scope = """user_id = synapse_current_user_id() AND EXISTS (
        SELECT 1 FROM vault v WHERE v.id = capture_filing.vault_id AND v.user_id = capture_filing.user_id
        AND v.vault_type = 'cloud' AND NOT v.is_deleted)"""
    source = """EXISTS (SELECT 1 FROM capture_item c
        WHERE c.id = capture_filing.capture_id AND c.user_id = capture_filing.user_id
        AND c.vault_id = capture_filing.vault_id AND NOT c.is_deleted AND c.is_triaged
        AND c.triaged_to_id = COALESCE(capture_filing.page_id, capture_filing.quest_id)
        AND c.triaged_to_type = CASE WHEN capture_filing.page_id IS NULL THEN 'quest' ELSE 'page' END)"""
    target = """((capture_filing.page_id IS NOT NULL AND EXISTS (SELECT 1 FROM page p
          WHERE p.id = capture_filing.page_id AND p.vault_id = capture_filing.vault_id AND NOT p.is_deleted))
        OR (capture_filing.quest_id IS NOT NULL AND EXISTS (SELECT 1 FROM quest q
          WHERE q.id = capture_filing.quest_id AND q.vault_id = capture_filing.vault_id AND NOT q.is_deleted)))"""
    op.execute(f"CREATE POLICY capture_filing_read ON capture_filing FOR SELECT USING ({scope})")
    op.execute(f"CREATE POLICY capture_filing_add ON capture_filing FOR INSERT WITH CHECK ({scope} AND {source} AND {target})")
    op.execute("REVOKE ALL ON capture_filing FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON capture_filing TO synapse_api")


def downgrade() -> None:
    op.execute("ALTER TABLE capture_filing NO FORCE ROW LEVEL SECURITY")
    if op.get_bind().execute(sa.text("SELECT 1 FROM capture_filing LIMIT 1")).first() is not None:
        raise RuntimeError("Downgrade would discard Capture filing evidence.")
    op.drop_table("capture_filing")
