"""Explicit selected-item export grants, without enabling shared Vault access."""
from alembic import op
import sqlalchemy as sa

revision = "0045_vault_item_export_grants"
down_revision = "0044_habit_legacy_baseline"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("vault_item_export_grant",
        sa.Column("vault_id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("entity_type", sa.String(), primary_key=True),
        sa.Column("entity_id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.Uuid(), nullable=False),
        sa.Column("membership_revision", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("revoked", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["vault_id", "owner_id"], ["vault.id", "vault.user_id"],
                                ondelete="CASCADE", name="fk_vault_export_grant_owner"),
        sa.ForeignKeyConstraint(["vault_id", "user_id"], ["vault_membership.vault_id", "vault_membership.user_id"],
                                ondelete="CASCADE", name="fk_vault_export_grant_member"),
        sa.CheckConstraint("entity_type IN ('page', 'collection', 'canvas')", name="ck_vault_export_grant_type"),
        sa.CheckConstraint("user_id <> owner_id AND revision > 0 AND membership_revision > 0", name="ck_vault_export_grant_identity"))
    op.execute("ALTER TABLE vault_item_export_grant ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE vault_item_export_grant FORCE ROW LEVEL SECURITY")
    op.execute("""CREATE POLICY vault_export_grant_read ON vault_item_export_grant FOR SELECT USING (
      owner_id = synapse_current_user_id() OR (
        user_id = synapse_current_user_id() AND EXISTS (
          SELECT 1 FROM vault_membership m WHERE m.vault_id = vault_item_export_grant.vault_id
          AND m.user_id = vault_item_export_grant.user_id AND m.owner_id = vault_item_export_grant.owner_id
          AND m.revision = vault_item_export_grant.membership_revision AND NOT m.revoked)))""")
    owner = """owner_id = synapse_current_user_id() AND EXISTS (
      SELECT 1 FROM vault v WHERE v.id = vault_item_export_grant.vault_id
      AND v.user_id = vault_item_export_grant.owner_id AND v.vault_type = 'cloud' AND NOT v.is_deleted)"""
    op.execute(f"CREATE POLICY vault_export_grant_add ON vault_item_export_grant FOR INSERT WITH CHECK ({owner})")
    # Same lock/read distinction as the approved membership policy: recipients
    # can hold their own grant while relying on it, but every new row value
    # still requires the active Cloud Owner. This grants no recipient write.
    op.execute(f"""CREATE POLICY vault_export_grant_change ON vault_item_export_grant FOR UPDATE
      USING (user_id = synapse_current_user_id() OR ({owner})) WITH CHECK ({owner})""")
    op.execute("REVOKE ALL ON vault_item_export_grant FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT ON vault_item_export_grant TO synapse_api")
    op.execute("GRANT UPDATE (revision, membership_revision, revoked) ON vault_item_export_grant TO synapse_api")
    # No historical permission is inferred, backfilled, exported or restored.
    # The existing shared-Vault feature flag remains unchanged and disabled.


def downgrade() -> None:
    op.drop_table("vault_item_export_grant")
