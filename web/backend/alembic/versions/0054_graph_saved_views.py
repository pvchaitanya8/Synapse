"""Store owner-only Graph presets without retaining entities or relationships."""
from alembic import op
import sqlalchemy as sa

revision = "0054_graph_saved_views"
down_revision = "0053_notification_ack"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "graph_saved_view",
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("vault_id", sa.Uuid(), primary_key=True),
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("settings", sa.Text(), nullable=False),
        sa.Column("archived_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                                name="fk_graph_saved_view_vault_owner"),
        sa.CheckConstraint("octet_length(settings) <= 512", name="ck_graph_saved_view_settings_size"),
    )
    op.execute("ALTER TABLE graph_saved_view ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE graph_saved_view FORCE ROW LEVEL SECURITY")
    scope = """user_id = synapse_current_user_id() AND EXISTS (
        SELECT 1 FROM vault v WHERE v.id = graph_saved_view.vault_id AND v.user_id = graph_saved_view.user_id
        AND v.vault_type = 'cloud' AND NOT v.is_deleted)"""
    op.execute(f"CREATE POLICY graph_saved_view_read ON graph_saved_view FOR SELECT USING ({scope})")
    op.execute(f"CREATE POLICY graph_saved_view_add ON graph_saved_view FOR INSERT WITH CHECK ({scope})")
    op.execute(f"CREATE POLICY graph_saved_view_archive ON graph_saved_view FOR UPDATE USING ({scope}) WITH CHECK ({scope})")
    op.execute("REVOKE ALL ON graph_saved_view FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT, UPDATE (archived_at) ON graph_saved_view TO synapse_api")


def downgrade() -> None:
    op.execute("ALTER TABLE graph_saved_view NO FORCE ROW LEVEL SECURITY")
    if op.get_bind().execute(sa.text("SELECT 1 FROM graph_saved_view LIMIT 1")).first() is not None:
        raise RuntimeError("Downgrade would discard saved Graph views.")
    op.drop_table("graph_saved_view")
