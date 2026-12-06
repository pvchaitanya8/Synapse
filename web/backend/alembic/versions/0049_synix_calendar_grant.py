"""Extend independent Synix grants to eligible Chrono windows."""

from alembic import op

revision = "0049_synix_calendar_grant"
down_revision = "0048_synix_page_source_lineage"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("ck_synix_source_grant_scope", "synix_source_grant", type_="check")
    op.create_check_constraint(
        "ck_synix_source_grant_scope", "synix_source_grant",
        "category IN ('page', 'collection_record', 'calendar') AND revision > 0",
    )


def downgrade():
    op.drop_constraint("ck_synix_source_grant_scope", "synix_source_grant", type_="check")
    # This refuses a downgrade while new grant records must be preserved.
    op.create_check_constraint(
        "ck_synix_source_grant_scope", "synix_source_grant",
        "category IN ('page', 'collection_record') AND revision > 0",
    )
