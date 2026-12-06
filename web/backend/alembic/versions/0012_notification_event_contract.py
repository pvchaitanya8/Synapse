"""Add notification_event contract table.

Revision ID: 0012_notification_event_contract
Revises: 0011_phase20_page_visual_meta
Create Date: 2026-05-11
"""

from alembic import op
import sqlalchemy as sa


revision = "0012_notification_event_contract"
down_revision = "0011_phase20_page_visual_meta"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "notification_event",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("vault_id", sa.UUID(), nullable=False),
        sa.Column("source_module", sa.String(), nullable=False),
        sa.Column("source_entity_id", sa.UUID(), nullable=False),
        sa.Column("fire_at", sa.DateTime(), nullable=False),
        sa.Column("priority", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("payload", sa.Text(), nullable=False),
        sa.Column("hlc_timestamp", sa.String(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["vault_id"], ["vault.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_notification_event_vault_id"), "notification_event", ["vault_id"])
    op.create_index(op.f("ix_notification_event_source_module"), "notification_event", ["source_module"])
    op.create_index(op.f("ix_notification_event_source_entity_id"), "notification_event", ["source_entity_id"])
    op.create_index(op.f("ix_notification_event_fire_at"), "notification_event", ["fire_at"])
    op.create_index(op.f("ix_notification_event_status"), "notification_event", ["status"])
    op.create_index(op.f("ix_notification_event_hlc_timestamp"), "notification_event", ["hlc_timestamp"])
    op.create_index(
        "ix_notification_event_q_cards_source",
        "notification_event",
        ["source_module", "source_entity_id"],
    )

    op.execute("ALTER TABLE notification_event ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE notification_event FORCE ROW LEVEL SECURITY")
    op.execute("DROP POLICY IF EXISTS user_isolation_notification_event ON notification_event")
    op.execute(
        "CREATE POLICY user_isolation_notification_event ON notification_event "
        "USING (EXISTS (SELECT 1 FROM vault v "
        "WHERE v.id = notification_event.vault_id AND v.user_id = synapse_current_user_id())) "
        "WITH CHECK (EXISTS (SELECT 1 FROM vault v "
        "WHERE v.id = notification_event.vault_id AND v.user_id = synapse_current_user_id()))"
    )


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS user_isolation_notification_event ON notification_event")
    op.execute("ALTER TABLE notification_event DISABLE ROW LEVEL SECURITY")
    op.drop_index("ix_notification_event_q_cards_source", table_name="notification_event")
    op.drop_index(op.f("ix_notification_event_hlc_timestamp"), table_name="notification_event")
    op.drop_index(op.f("ix_notification_event_status"), table_name="notification_event")
    op.drop_index(op.f("ix_notification_event_fire_at"), table_name="notification_event")
    op.drop_index(op.f("ix_notification_event_source_entity_id"), table_name="notification_event")
    op.drop_index(op.f("ix_notification_event_source_module"), table_name="notification_event")
    op.drop_index(op.f("ix_notification_event_vault_id"), table_name="notification_event")
    op.drop_table("notification_event")
