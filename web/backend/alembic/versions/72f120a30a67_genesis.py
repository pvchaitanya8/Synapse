"""genesis

Revision ID: 72f120a30a67
Revises: 
Create Date: 2026-04-19 20:37:09.851730

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '72f120a30a67'
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# All tables derived from backend/db/models.py (SQLModel definitions).
# Order respects foreign key dependencies.

def upgrade() -> None:
    # ── Auth & Identity ───────────────────────────────────────────────────
    op.create_table('user',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('email', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('google_oauth_id', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('name', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('picture', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('email'),
        sa.UniqueConstraint('google_oauth_id'),
    )
    op.create_index(op.f('ix_user_email'), 'user', ['email'], unique=True)
    op.create_index(op.f('ix_user_google_oauth_id'), 'user', ['google_oauth_id'], unique=True)

    op.create_table('user_session',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('refresh_token_hash', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('device_name', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('ip_address', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('is_revoked', sa.Boolean(), nullable=False),
        sa.Column('expires_at', sa.DateTime(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['user.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_user_session_user_id'), 'user_session', ['user_id'])

    op.create_table('push_token',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('token', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('device_name', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('platform', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_active', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['user.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('token'),
    )
    op.create_index(op.f('ix_push_token_user_id'), 'push_token', ['user_id'])

    # ── Vaults ────────────────────────────────────────────────────────────
    op.create_table('vault',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('name', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('vault_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('icon_emoji', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['user.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_vault_hlc_timestamp'), 'vault', ['hlc_timestamp'])
    op.create_index(op.f('ix_vault_user_id'), 'vault', ['user_id'])

    # ── Folders ───────────────────────────────────────────────────────────
    op.create_table('folder',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('parent_folder_id', sa.Uuid(), nullable=True),
        sa.Column('name', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['parent_folder_id'], ['folder.id']),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_folder_hlc_timestamp'), 'folder', ['hlc_timestamp'])
    op.create_index(op.f('ix_folder_parent_folder_id'), 'folder', ['parent_folder_id'])
    op.create_index(op.f('ix_folder_vault_id'), 'folder', ['vault_id'])

    # ── Pages ─────────────────────────────────────────────────────────────
    op.create_table('page',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('folder_id', sa.Uuid(), nullable=True),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('icon_emoji', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('cover_image_url', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('exclude_from_ai', sa.Boolean(), nullable=False),
        sa.Column('is_pinned', sa.Boolean(), nullable=False),
        sa.Column('word_count', sa.Integer(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['folder_id'], ['folder.id']),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_page_folder_id'), 'page', ['folder_id'])
    op.create_index(op.f('ix_page_hlc_timestamp'), 'page', ['hlc_timestamp'])
    op.create_index(op.f('ix_page_vault_id'), 'page', ['vault_id'])

    # ── Blocks ────────────────────────────────────────────────────────────
    op.create_table('block',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('page_id', sa.Uuid(), nullable=False),
        sa.Column('block_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('content', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('content_hash', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('ordering_index', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('properties', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_block_hlc_timestamp'), 'block', ['hlc_timestamp'])
    op.create_index(op.f('ix_block_ordering_index'), 'block', ['ordering_index'])
    op.create_index(op.f('ix_block_page_id'), 'block', ['page_id'])

    # ── Canvas ────────────────────────────────────────────────────────────
    op.create_table('canvas',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('folder_id', sa.Uuid(), nullable=True),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('icon_emoji', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('exclude_from_ai', sa.Boolean(), nullable=False),
        sa.Column('viewport_state', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['folder_id'], ['folder.id']),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_canvas_hlc_timestamp'), 'canvas', ['hlc_timestamp'])
    op.create_index(op.f('ix_canvas_vault_id'), 'canvas', ['vault_id'])

    op.create_table('canvas_node',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('canvas_id', sa.Uuid(), nullable=False),
        sa.Column('node_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('content', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('content_hash', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('position_x', sa.Float(), nullable=False),
        sa.Column('position_y', sa.Float(), nullable=False),
        sa.Column('width', sa.Float(), nullable=False),
        sa.Column('height', sa.Float(), nullable=False),
        sa.Column('color', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('properties', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['canvas_id'], ['canvas.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_canvas_node_canvas_id'), 'canvas_node', ['canvas_id'])
    op.create_index(op.f('ix_canvas_node_hlc_timestamp'), 'canvas_node', ['hlc_timestamp'])

    op.create_table('canvas_edge',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('canvas_id', sa.Uuid(), nullable=False),
        sa.Column('source_node_id', sa.Uuid(), nullable=False),
        sa.Column('target_node_id', sa.Uuid(), nullable=False),
        sa.Column('label', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('edge_style', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('color', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['canvas_id'], ['canvas.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_canvas_edge_canvas_id'), 'canvas_edge', ['canvas_id'])
    op.create_index(op.f('ix_canvas_edge_hlc_timestamp'), 'canvas_edge', ['hlc_timestamp'])
    op.create_index(op.f('ix_canvas_edge_source_node_id'), 'canvas_edge', ['source_node_id'])
    op.create_index(op.f('ix_canvas_edge_target_node_id'), 'canvas_edge', ['target_node_id'])

    # ── Quests ────────────────────────────────────────────────────────────
    op.create_table('quest_collection',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('name', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('icon_emoji', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('color', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('ordering_index', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_quest_collection_hlc_timestamp'), 'quest_collection', ['hlc_timestamp'])
    op.create_index(op.f('ix_quest_collection_vault_id'), 'quest_collection', ['vault_id'])

    op.create_table('quest',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('collection_id', sa.Uuid(), nullable=True),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('description', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('status', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('priority', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('due_date', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('completed_at', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('ordering_index', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_pinned', sa.Boolean(), nullable=False),
        sa.Column('exclude_from_ai', sa.Boolean(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['collection_id'], ['quest_collection.id']),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_quest_collection_id'), 'quest', ['collection_id'])
    op.create_index(op.f('ix_quest_hlc_timestamp'), 'quest', ['hlc_timestamp'])
    op.create_index(op.f('ix_quest_vault_id'), 'quest', ['vault_id'])

    op.create_table('quest_subtask',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('quest_id', sa.Uuid(), nullable=False),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_completed', sa.Boolean(), nullable=False),
        sa.Column('ordering_index', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['quest_id'], ['quest.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_quest_subtask_hlc_timestamp'), 'quest_subtask', ['hlc_timestamp'])
    op.create_index(op.f('ix_quest_subtask_quest_id'), 'quest_subtask', ['quest_id'])

    op.create_table('quest_reminder',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('quest_id', sa.Uuid(), nullable=False),
        sa.Column('remind_at', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('reminder_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_triggered', sa.Boolean(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['quest_id'], ['quest.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_quest_reminder_hlc_timestamp'), 'quest_reminder', ['hlc_timestamp'])
    op.create_index(op.f('ix_quest_reminder_quest_id'), 'quest_reminder', ['quest_id'])

    # ── Calendar ──────────────────────────────────────────────────────────
    op.create_table('calendar_event',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('description', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('start_time', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('end_time', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_all_day', sa.Boolean(), nullable=False),
        sa.Column('location', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('color', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('recurrence_rule', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('source', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('external_id', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('exclude_from_ai', sa.Boolean(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_calendar_event_external_id'), 'calendar_event', ['external_id'])
    op.create_index(op.f('ix_calendar_event_hlc_timestamp'), 'calendar_event', ['hlc_timestamp'])
    op.create_index(op.f('ix_calendar_event_vault_id'), 'calendar_event', ['vault_id'])

    op.create_table('calendar_event_reminder',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('event_id', sa.Uuid(), nullable=False),
        sa.Column('remind_at', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('offset_minutes', sa.Integer(), nullable=False),
        sa.Column('reminder_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_triggered', sa.Boolean(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['event_id'], ['calendar_event.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_calendar_event_reminder_event_id'), 'calendar_event_reminder', ['event_id'])
    op.create_index(op.f('ix_calendar_event_reminder_hlc_timestamp'), 'calendar_event_reminder', ['hlc_timestamp'])

    # ── Time Blocks ───────────────────────────────────────────────────────
    op.create_table('time_block',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('start_time', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('end_time', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('color', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('quest_id', sa.Uuid(), nullable=True),
        sa.Column('page_id', sa.Uuid(), nullable=True),
        sa.Column('is_completed', sa.Boolean(), nullable=False),
        sa.Column('notes', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['page_id'], ['page.id']),
        sa.ForeignKeyConstraint(['quest_id'], ['quest.id']),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_time_block_hlc_timestamp'), 'time_block', ['hlc_timestamp'])
    op.create_index(op.f('ix_time_block_vault_id'), 'time_block', ['vault_id'])

    # ── Tags ──────────────────────────────────────────────────────────────
    op.create_table('tag',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('name', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('color', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('icon_emoji', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_tag_hlc_timestamp'), 'tag', ['hlc_timestamp'])
    op.create_index(op.f('ix_tag_vault_id'), 'tag', ['vault_id'])

    op.create_table('entity_tag',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('tag_id', sa.Uuid(), nullable=False),
        sa.Column('entity_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('entity_id', sa.Uuid(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['tag_id'], ['tag.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_entity_tag_entity_id'), 'entity_tag', ['entity_id'])
    op.create_index(op.f('ix_entity_tag_entity_type'), 'entity_tag', ['entity_type'])
    op.create_index(op.f('ix_entity_tag_hlc_timestamp'), 'entity_tag', ['hlc_timestamp'])
    op.create_index(op.f('ix_entity_tag_tag_id'), 'entity_tag', ['tag_id'])

    # ── Knowledge Graph ───────────────────────────────────────────────────
    op.create_table('knowledge_graph_edge',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=False),
        sa.Column('source_entity_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('source_entity_id', sa.Uuid(), nullable=False),
        sa.Column('target_entity_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('target_entity_id', sa.Uuid(), nullable=False),
        sa.Column('edge_type', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('notes', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_knowledge_graph_edge_hlc_timestamp'), 'knowledge_graph_edge', ['hlc_timestamp'])
    op.create_index(op.f('ix_knowledge_graph_edge_source_entity_id'), 'knowledge_graph_edge', ['source_entity_id'])
    op.create_index(op.f('ix_knowledge_graph_edge_target_entity_id'), 'knowledge_graph_edge', ['target_entity_id'])
    op.create_index(op.f('ix_knowledge_graph_edge_vault_id'), 'knowledge_graph_edge', ['vault_id'])

    # ── Page Versions ─────────────────────────────────────────────────────
    op.create_table('page_version',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('page_id', sa.Uuid(), nullable=False),
        sa.Column('version_number', sa.Integer(), nullable=False),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('content_snapshot', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('word_count', sa.Integer(), nullable=False),
        sa.Column('created_by', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['page_id'], ['page.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_page_version_hlc_timestamp'), 'page_version', ['hlc_timestamp'])
    op.create_index(op.f('ix_page_version_page_id'), 'page_version', ['page_id'])

    # ── Capture Items ─────────────────────────────────────────────────────
    op.create_table('capture_item',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('vault_id', sa.Uuid(), nullable=True),
        sa.Column('title', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('body', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('source', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_triaged', sa.Boolean(), nullable=False),
        sa.Column('triaged_to_type', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('triaged_to_id', sa.Uuid(), nullable=True),
        sa.Column('hlc_timestamp', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('is_deleted', sa.Boolean(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['user.id']),
        sa.ForeignKeyConstraint(['vault_id'], ['vault.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_capture_item_hlc_timestamp'), 'capture_item', ['hlc_timestamp'])
    op.create_index(op.f('ix_capture_item_user_id'), 'capture_item', ['user_id'])
    op.create_index(op.f('ix_capture_item_vault_id'), 'capture_item', ['vault_id'])


def downgrade() -> None:
    op.drop_table('capture_item')
    op.drop_table('page_version')
    op.drop_table('knowledge_graph_edge')
    op.drop_table('entity_tag')
    op.drop_table('tag')
    op.drop_table('time_block')
    op.drop_table('calendar_event_reminder')
    op.drop_table('calendar_event')
    op.drop_table('quest_reminder')
    op.drop_table('quest_subtask')
    op.drop_table('quest')
    op.drop_table('quest_collection')
    op.drop_table('canvas_edge')
    op.drop_table('canvas_node')
    op.drop_table('canvas')
    op.drop_table('block')
    op.drop_table('page')
    op.drop_table('folder')
    op.drop_table('vault')
    op.drop_table('push_token')
    op.drop_table('user_session')
    op.drop_table('user')
