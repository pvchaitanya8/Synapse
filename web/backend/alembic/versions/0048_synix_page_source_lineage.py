"""Keep unknown-origin ordinary Pages outside connected Synix retrieval."""
from alembic import op
import sqlalchemy as sa

revision = "0048_synix_page_source_lineage"
down_revision = "0047_synix_positive_grants"
branch_labels = None
depends_on = None


def upgrade():
    # Absence of a retained Capture or import row is not evidence of authorship.
    op.add_column("page", sa.Column("ai_lineage_known", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade():
    known = op.get_bind().execute(sa.text("SELECT 1 FROM page WHERE ai_lineage_known LIMIT 1")).first()
    if known is not None:
        raise RuntimeError("Downgrade would discard recorded Page lineage.")
    op.drop_column("page", "ai_lineage_known")
