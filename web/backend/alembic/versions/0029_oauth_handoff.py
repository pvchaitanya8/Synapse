"""Add isolated, temporary proof-bound native/mobile OAuth handoff.

No customer table is rewritten. Ephemeral attempt cleanup can erase only
expired authentication rows; it has no authority over content or captures.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0029_oauth_handoff"
down_revision = "0028_synix_planning_history"
branch_labels = None
depends_on = None

ATTEMPT = "id = NULLIF(current_setting('app.oauth_attempt_id', true), '')"
EXPIRED = "expires_at <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND current_setting('app.oauth_cleanup', true) = 'on'"
POLICIES = (
    f"CREATE POLICY oauth_attempt_select ON oauth_handoff FOR SELECT USING (({ATTEMPT}) OR ({EXPIRED}))",
    f"CREATE POLICY oauth_attempt_insert ON oauth_handoff FOR INSERT WITH CHECK ({ATTEMPT})",
    # FOR UPDATE SKIP LOCKED in the bounded cleanup CTE also needs UPDATE
    # visibility. Its cleanup branch cannot make an expired row live again.
    f"CREATE POLICY oauth_attempt_update ON oauth_handoff FOR UPDATE USING (({ATTEMPT}) OR ({EXPIRED})) WITH CHECK (({ATTEMPT}) OR ({EXPIRED}))",
    f"CREATE POLICY oauth_expired_delete ON oauth_handoff FOR DELETE USING ({EXPIRED})",
)


def upgrade() -> None:
    uuid = postgresql.UUID(as_uuid=True)
    op.create_table("oauth_handoff",
        sa.Column("id", sa.String(43), primary_key=True),
        sa.Column("challenge", sa.String(43), nullable=False),
        sa.Column("nonce", sa.String(43), nullable=False),
        sa.Column("platform", sa.String(16), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("expected_user_id", uuid, sa.ForeignKey("user.id", ondelete="CASCADE")),
        sa.Column("expected_session_id", uuid, sa.ForeignKey("user_session.id", ondelete="CASCADE")),
        sa.Column("created_user_id", uuid, sa.ForeignKey("user.id", ondelete="CASCADE")),
        sa.Column("created_session_id", uuid, sa.ForeignKey("user_session.id", ondelete="CASCADE")),
        sa.Column("ciphertext", sa.Text()), sa.Column("payload_kind", sa.String(16)),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("redemption_started_at", sa.DateTime()),
        sa.CheckConstraint("platform IN ('desktop','mobile')", name="oauth_handoff_platform"),
        sa.CheckConstraint("status IN ('pending','authorized','redeeming','complete','acknowledged','failed','cancelled','expired')", name="oauth_handoff_status"),
        sa.CheckConstraint("payload_kind IN ('code','tokens') OR payload_kind IS NULL", name="oauth_handoff_payload_kind"),
        sa.CheckConstraint("(ciphertext IS NULL) = (payload_kind IS NULL)", name="oauth_handoff_payload_pair"))
    op.create_index("ix_oauth_handoff_expires_at", "oauth_handoff", ["expires_at"])
    op.execute("ALTER TABLE oauth_handoff ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE oauth_handoff FORCE ROW LEVEL SECURITY")
    for policy in POLICIES:
        op.execute(policy)
    op.execute("""DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='synapse_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON oauth_handoff TO synapse_api;
        END IF; END $$""")


def downgrade() -> None:
    # Preserve live operational credentials if an older application is restored.
    # Additive table may remain unused; destructive rollback needs a separate plan.
    raise RuntimeError('OAuth handoff downgrade is not supported. Preserve the additive table during compatible application rollback.')
