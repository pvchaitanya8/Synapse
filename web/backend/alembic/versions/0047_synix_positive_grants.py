"""Independent private source grants and simulated provider consent."""
from alembic import op
import sqlalchemy as sa

revision = "0047_synix_positive_grants"
down_revision = "0046_focus_confirmed_effort"
branch_labels = None
depends_on = None


def protect(table: str, mutable: str, scope: str | None = None) -> None:
    owner = scope or f"""user_id = synapse_current_user_id() AND EXISTS (
        SELECT 1 FROM vault v WHERE v.id = {table}.vault_id AND v.user_id = {table}.user_id
          AND v.vault_type = 'cloud' AND NOT v.is_deleted)"""
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(f"CREATE POLICY synix_owner_read ON {table} FOR SELECT USING ({owner})")
    op.execute(f"CREATE POLICY synix_owner_add ON {table} FOR INSERT WITH CHECK ({owner})")
    op.execute(f"CREATE POLICY synix_owner_change ON {table} FOR UPDATE USING ({owner}) WITH CHECK ({owner})")
    op.execute(f"REVOKE ALL ON {table} FROM PUBLIC, synapse_api")
    op.execute(f"GRANT SELECT, INSERT ON {table} TO synapse_api")
    op.execute(f"GRANT UPDATE ({mutable}) ON {table} TO synapse_api")


def upgrade() -> None:
    # Never infer a clean origin for retained records. A Capture source row can
    # be inaccessible to the reader or gone after its source account is erased.
    op.add_column("databank_record", sa.Column("ai_lineage_known", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table(
        "synix_source_grant",
        sa.Column("vault_id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("category", sa.String(), primary_key=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                                name="fk_synix_source_grant_vault_owner"),
        sa.CheckConstraint("category IN ('page', 'collection_record') AND revision > 0",
                           name="ck_synix_source_grant_scope"),
    )
    op.create_table(
        "synix_provider_consent",
        sa.Column("vault_id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("provider", sa.String(), primary_key=True),
        sa.Column("route", sa.String(), primary_key=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("request_limit", sa.Integer(), nullable=False),
        sa.Column("requests_used", sa.Integer(), nullable=False),
        sa.Column("max_output_tokens", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                                name="fk_synix_provider_consent_vault_owner"),
        sa.CheckConstraint("provider = 'openai' AND route = 'simulation' AND revision > 0",
                           name="ck_synix_provider_consent_route"),
        sa.CheckConstraint("request_limit BETWEEN 1 AND 100 AND requests_used BETWEEN 0 AND request_limit "
                           "AND max_output_tokens BETWEEN 1 AND 8192", name="ck_synix_provider_consent_limits"),
    )
    protect("synix_source_grant", "enabled, revision, updated_at")
    protect("synix_provider_consent", "enabled, revision, request_limit, requests_used, max_output_tokens, updated_at")
    op.create_table(
        "synix_session_mode",
        sa.Column("session_id", sa.Uuid(), sa.ForeignKey("user_session.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("minimal", sa.Boolean(), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.CheckConstraint("generation > 0", name="ck_synix_session_mode_generation"),
    )
    protect("synix_session_mode", "minimal, generation", """user_id = synapse_current_user_id() AND EXISTS (
        SELECT 1 FROM user_session s WHERE s.id = synix_session_mode.session_id AND s.user_id = synix_session_mode.user_id)""")
    op.create_table(
        "synix_connected_operation",
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("operation_id", sa.Uuid(), primary_key=True),
        sa.Column("vault_id", sa.Uuid(), nullable=False),
        sa.Column("session_id", sa.Uuid(), sa.ForeignKey("user_session.id", ondelete="CASCADE"), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("authority_hash", sa.String(64), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("result", sa.Text()),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                                name="fk_synix_connected_vault_owner"),
        sa.CheckConstraint("status IN ('pending', 'complete', 'cancelled', 'failed')", name="ck_synix_connected_status"),
        sa.CheckConstraint("(status = 'complete') = (result IS NOT NULL)", name="ck_synix_connected_result"),
    )
    protect("synix_connected_operation", "status, result")
    # Start with no grant or provider consent for any existing account.


def downgrade() -> None:
    op.drop_table("synix_connected_operation")
    op.drop_table("synix_session_mode")
    op.drop_table("synix_provider_consent")
    op.drop_table("synix_source_grant")
    op.drop_column("databank_record", "ai_lineage_known")
