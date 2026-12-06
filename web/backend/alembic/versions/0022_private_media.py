"""Private page/canvas image storage without changing existing document IDs or payloads."""
from alembic import op
import sqlalchemy as sa

revision = "0022_private_media"
down_revision = "0021_upload_acknowledgments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "media_asset",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), nullable=False),
        sa.Column("vault_id", sa.Uuid(), sa.ForeignKey("vault.id", ondelete="CASCADE"), nullable=False),
        sa.Column("page_id", sa.Uuid(), sa.ForeignKey("page.id", ondelete="CASCADE")),
        sa.Column("canvas_id", sa.Uuid(), sa.ForeignKey("canvas.id", ondelete="CASCADE")),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("mime_type", sa.String(32), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("storage_key", sa.String(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("(page_id IS NOT NULL) <> (canvas_id IS NOT NULL)", name="media_one_parent"),
        sa.CheckConstraint("size_bytes > 0 AND size_bytes <= 26214400 AND width > 0 AND height > 0", name="media_bounds"),
    )
    for column in ("user_id", "vault_id", "page_id", "canvas_id"):
        op.create_index(f"ix_media_asset_{column}", "media_asset", [column])
    op.execute("ALTER TABLE media_asset ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE media_asset FORCE ROW LEVEL SECURITY")
    op.execute("""CREATE POLICY media_owner ON media_asset
        USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
        WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)""")
    op.execute("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synapse_api') THEN
            GRANT SELECT, INSERT, UPDATE, DELETE ON media_asset TO synapse_api;
        END IF;
    END $$""")


def downgrade() -> None:
    op.drop_table("media_asset")
