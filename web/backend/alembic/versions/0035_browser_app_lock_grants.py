"""Keep direct App Lock writes within the original enrollment contract."""

from alembic import op

revision = "0035_browser_app_lock_grants"
down_revision = "0034_guest_cleanup_checkpoint"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Legacy schema defaults grant DELETE on new tables. App Lock is retired
    # through authorized account erasure via the foreign key, not a direct API delete.
    op.execute("REVOKE ALL ON browser_app_lock FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT, UPDATE ON browser_app_lock TO synapse_api")


def downgrade() -> None:
    raise RuntimeError("Do not restore broad App Lock privileges.")
