"""Phase 14 schema landings — habits, quest_attachments, page_templates, column additions

Revision ID: 0003_phase14_schema_landings
Revises: 0002_rls_bootstrap
Create Date: 2026-04-24
"""
from alembic import op
import sqlalchemy as sa
import sqlmodel

# revision identifiers, used by Alembic.
revision = "0003_phase14_schema_landings"
down_revision = "0002_rls_bootstrap"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ── Column additions to existing tables ────────────────────────────────

    # User — gamification columns
    op.add_column("user", sa.Column("xp_total", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("user", sa.Column("quest_streak", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("user", sa.Column("last_quest_complete_date", sa.Date(), nullable=True))

    # Quest — starred + recurrence
    op.add_column("quest", sa.Column("is_starred", sa.Boolean(), nullable=False, server_default="false"))
    op.add_column("quest", sa.Column("rrule", sa.String(length=500), nullable=True))

    # CalendarEvent — timezone
    op.add_column("calendar_event", sa.Column("timezone", sa.String(length=50), nullable=False, server_default="UTC"))

    # CaptureItem — Phase 14 enrichments
    op.add_column("capture_item", sa.Column("color", sa.String(length=20), nullable=False, server_default="default"))
    op.add_column("capture_item", sa.Column("is_pinned", sa.Boolean(), nullable=False, server_default="false"))
    op.add_column("capture_item", sa.Column("reminder_at", sa.DateTime(), nullable=True))
    op.add_column("capture_item", sa.Column("audio_url", sa.String(length=1000), nullable=True))
    op.add_column("capture_item", sa.Column("audio_transcription", sa.Text(), nullable=True))

    # ── New tables ─────────────────────────────────────────────────────────

    # Habit
    op.create_table(
        "habit",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("vault_id", sa.Uuid(), nullable=True),
        sa.Column("name", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("icon_emoji", sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column("target_frequency", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("target_count", sa.Integer(), nullable=False),
        sa.Column("recurrence_rule", sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column("current_streak", sa.Integer(), nullable=False),
        sa.Column("longest_streak", sa.Integer(), nullable=False),
        sa.Column("total_completions", sa.Integer(), nullable=False),
        sa.Column("color", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("hlc_timestamp", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
        sa.ForeignKeyConstraint(["vault_id"], ["vault.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_habit_hlc_timestamp"), "habit", ["hlc_timestamp"])
    op.create_index(op.f("ix_habit_user_id"), "habit", ["user_id"])
    op.create_index(op.f("ix_habit_vault_id"), "habit", ["vault_id"])

    # HabitCompletion
    op.create_table(
        "habit_completion",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("habit_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("completed_date", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("hlc_timestamp", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["habit_id"], ["habit.id"]),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_habit_completion_hlc_timestamp"), "habit_completion", ["hlc_timestamp"])
    op.create_index(op.f("ix_habit_completion_habit_id"), "habit_completion", ["habit_id"])
    op.create_index(op.f("ix_habit_completion_user_id"), "habit_completion", ["user_id"])

    # QuestAttachment
    op.create_table(
        "quest_attachment",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("quest_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("filename", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("mime_type", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("storage_key", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("upload_status", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("hlc_timestamp", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["quest_id"], ["quest.id"]),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_quest_attachment_hlc_timestamp"), "quest_attachment", ["hlc_timestamp"])
    op.create_index(op.f("ix_quest_attachment_quest_id"), "quest_attachment", ["quest_id"])
    op.create_index(op.f("ix_quest_attachment_user_id"), "quest_attachment", ["user_id"])

    # PageTemplate
    op.create_table(
        "page_template",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("vault_id", sa.Uuid(), nullable=True),
        sa.Column("name", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("icon_emoji", sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column("content_snapshot", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("is_global", sa.Boolean(), nullable=False),
        sa.Column("hlc_timestamp", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
        sa.ForeignKeyConstraint(["vault_id"], ["vault.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_page_template_hlc_timestamp"), "page_template", ["hlc_timestamp"])
    op.create_index(op.f("ix_page_template_user_id"), "page_template", ["user_id"])
    op.create_index(op.f("ix_page_template_vault_id"), "page_template", ["vault_id"])

    # ── RLS policies for new tables ────────────────────────────────────────

    op.execute("ALTER TABLE habit ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY habit_user_isolation ON habit "
        "USING (user_id = (current_setting('app.current_user_id', true))::uuid)"
    )

    op.execute("ALTER TABLE habit_completion ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY habit_completion_user_isolation ON habit_completion "
        "USING (user_id = (current_setting('app.current_user_id', true))::uuid)"
    )

    op.execute("ALTER TABLE quest_attachment ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY quest_attachment_user_isolation ON quest_attachment "
        "USING (user_id = (current_setting('app.current_user_id', true))::uuid)"
    )

    op.execute("ALTER TABLE page_template ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY page_template_user_isolation ON page_template "
        "USING (user_id = (current_setting('app.current_user_id', true))::uuid)"
    )


def downgrade() -> None:
    # ── Drop RLS policies ──────────────────────────────────────────────────
    op.execute("DROP POLICY IF EXISTS page_template_user_isolation ON page_template")
    op.execute("ALTER TABLE page_template DISABLE ROW LEVEL SECURITY")
    op.execute("DROP POLICY IF EXISTS quest_attachment_user_isolation ON quest_attachment")
    op.execute("ALTER TABLE quest_attachment DISABLE ROW LEVEL SECURITY")
    op.execute("DROP POLICY IF EXISTS habit_completion_user_isolation ON habit_completion")
    op.execute("ALTER TABLE habit_completion DISABLE ROW LEVEL SECURITY")
    op.execute("DROP POLICY IF EXISTS habit_user_isolation ON habit")
    op.execute("ALTER TABLE habit DISABLE ROW LEVEL SECURITY")

    # ── Drop new tables (reverse FK order) ─────────────────────────────────
    op.drop_table("page_template")
    op.drop_table("quest_attachment")
    op.drop_table("habit_completion")
    op.drop_table("habit")

    # ── Drop added columns (reverse order) ─────────────────────────────────
    op.drop_column("capture_item", "audio_transcription")
    op.drop_column("capture_item", "audio_url")
    op.drop_column("capture_item", "reminder_at")
    op.drop_column("capture_item", "is_pinned")
    op.drop_column("capture_item", "color")

    op.drop_column("calendar_event", "timezone")

    op.drop_column("quest", "rrule")
    op.drop_column("quest", "is_starred")

    op.drop_column("user", "last_quest_complete_date")
    op.drop_column("user", "quest_streak")
    op.drop_column("user", "xp_total")
