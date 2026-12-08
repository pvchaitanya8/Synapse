"""Retain owner-captured Graph identities without storing past titles."""
from alembic import op
import sqlalchemy as sa

revision = "0050_graph_checkpoints"
down_revision = "0049_synix_calendar_grant"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "graph_checkpoint",
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("vault_id", sa.Uuid(), primary_key=True),
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("identities", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                                name="fk_graph_checkpoint_vault_owner"),
        sa.CheckConstraint("octet_length(identities) <= 100000", name="ck_graph_checkpoint_bounded"),
    )
    op.create_index("ix_graph_checkpoint_history", "graph_checkpoint", ["user_id", "vault_id", "created_at", "id"])
    op.execute("ALTER TABLE graph_checkpoint ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE graph_checkpoint FORCE ROW LEVEL SECURITY")
    scope = """user_id = synapse_current_user_id() AND EXISTS (
        SELECT 1 FROM vault v WHERE v.id = graph_checkpoint.vault_id AND v.user_id = graph_checkpoint.user_id
        AND v.vault_type = 'cloud' AND NOT v.is_deleted)"""
    op.execute(f"CREATE POLICY graph_checkpoint_read ON graph_checkpoint FOR SELECT USING ({scope})")
    op.execute(f"CREATE POLICY graph_checkpoint_add ON graph_checkpoint FOR INSERT WITH CHECK ({scope})")
    op.execute("REVOKE ALL ON graph_checkpoint FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON graph_checkpoint TO synapse_api")


def downgrade() -> None:
    op.execute("ALTER TABLE graph_checkpoint NO FORCE ROW LEVEL SECURITY")
    retained = op.get_bind().execute(sa.text("SELECT 1 FROM graph_checkpoint LIMIT 1")).first()
    if retained is not None:
        raise RuntimeError("Downgrade would discard retained Graph checkpoints.")
    op.drop_table("graph_checkpoint")
