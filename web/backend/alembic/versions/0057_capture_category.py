"""Store an optional category on the original Capture."""
from alembic import op
import sqlalchemy as sa

revision = "0057_capture_category"
down_revision = "0056_capture_delivery_pause"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("capture_item", sa.Column("category_id", sa.Uuid(), nullable=True))
    op.create_foreign_key("fk_capture_item_category", "capture_item", "tag", ["category_id"], ["id"], ondelete="SET NULL")
    op.create_index("ix_capture_item_category_id", "capture_item", ["category_id"])


def downgrade() -> None:
    op.execute("ALTER TABLE capture_item NO FORCE ROW LEVEL SECURITY")
    if op.get_bind().execute(sa.text("SELECT 1 FROM capture_item WHERE category_id IS NOT NULL LIMIT 1")).first() is not None:
        raise RuntimeError("Downgrade would discard retained Capture categories.")
    op.drop_index("ix_capture_item_category_id", table_name="capture_item")
    op.drop_constraint("fk_capture_item_category", "capture_item", type_="foreignkey")
    op.drop_column("capture_item", "category_id")
    op.execute("ALTER TABLE capture_item FORCE ROW LEVEL SECURITY")
