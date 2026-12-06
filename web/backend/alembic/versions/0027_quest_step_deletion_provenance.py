"""Record future Quest cascade deletions without inventing legacy provenance."""
from alembic import op
import sqlalchemy as sa

revision = "0027_quest_step_provenance"
down_revision = "0026_quest_ordering_repair"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("quest_subtask", sa.Column("deleted_with_quest", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("quest_subtask", "deleted_with_quest")
