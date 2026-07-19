from datetime import date, datetime, timezone
from uuid import UUID, uuid4

from sqlmodel import Field, SQLModel


def utc_now() -> datetime:
    # Store UTC as naive datetime because DB columns are TIMESTAMP WITHOUT TIME ZONE.
    return datetime.now(timezone.utc).replace(tzinfo=None)


class SyncMixin(SQLModel):
    hlc_timestamp: str = Field(nullable=False, index=True)
    is_deleted: bool = Field(default=False, nullable=False)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)
    updated_at: datetime = Field(
        default_factory=utc_now,
        nullable=False,
        sa_column_kwargs={"onupdate": utc_now},
    )


class User(SQLModel, table=True):
    __tablename__ = "user"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    email: str = Field(nullable=False, unique=True, index=True)
    google_oauth_id: str = Field(nullable=False, unique=True, index=True)
    name: str = Field(nullable=False)
    picture: str | None = Field(default=None)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)
    # Phase 14 — gamification
    xp_total: int = Field(default=0, nullable=False)
    quest_streak: int = Field(default=0, nullable=False)
    last_quest_complete_date: date | None = Field(default=None)


class UserSession(SQLModel, table=True):
    __tablename__ = "user_session"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    refresh_token_hash: str = Field(nullable=False)
    device_name: str | None = Field(default=None)
    ip_address: str | None = Field(default=None)
    is_revoked: bool = Field(default=False, nullable=False)
    expires_at: datetime = Field(nullable=False)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)


class PushToken(SQLModel, table=True):
    __tablename__ = "push_token"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    token: str = Field(nullable=False, unique=True)
    device_name: str | None = Field(default=None)
    platform: str = Field(default="unknown", nullable=False)  # "ios" | "android" | "unknown"
    is_active: bool = Field(default=True, nullable=False)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)
    updated_at: datetime = Field(default_factory=utc_now, nullable=False)


class Vault(SyncMixin, table=True):
    __tablename__ = "vault"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    name: str = Field(nullable=False)
    vault_type: str = Field(nullable=False)  # "cloud" | "local"
    icon_emoji: str | None = Field(default=None)


class Folder(SyncMixin, table=True):
    __tablename__ = "folder"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    parent_folder_id: UUID | None = Field(default=None, foreign_key="folder.id", index=True)
    name: str = Field(nullable=False)


class Page(SyncMixin, table=True):
    __tablename__ = "page"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    folder_id: UUID | None = Field(default=None, foreign_key="folder.id", index=True)
    title: str = Field(nullable=False)
    icon_emoji: str | None = Field(default=None)
    cover_image_url: str | None = Field(default=None)
    emoji: str | None = Field(default=None, max_length=10)
    banner_url: str | None = Field(default=None, max_length=500)
    exclude_from_ai: bool = Field(default=False, nullable=False)
    is_pinned: bool = Field(default=False, nullable=False)
    word_count: int = Field(default=0, nullable=False)


class Canvas(SyncMixin, table=True):
    __tablename__ = "canvas"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    folder_id: UUID | None = Field(default=None, foreign_key="folder.id", index=True)
    title: str = Field(nullable=False)
    icon_emoji: str | None = Field(default=None)
    exclude_from_ai: bool = Field(default=False, nullable=False)
    viewport_state: str | None = Field(default=None)


class Block(SyncMixin, table=True):
    __tablename__ = "block"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    page_id: UUID = Field(foreign_key="page.id", nullable=False, index=True)
    block_type: str = Field(nullable=False)
    content: str = Field(nullable=False)
    content_hash: str = Field(nullable=False)
    ordering_index: str = Field(nullable=False, index=True)
    properties: str | None = Field(default=None)


class CanvasNode(SyncMixin, table=True):
    __tablename__ = "canvas_node"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    canvas_id: UUID = Field(foreign_key="canvas.id", nullable=False, index=True)
    node_type: str = Field(nullable=False)
    content: str = Field(nullable=False)
    content_hash: str = Field(nullable=False)
    position_x: float = Field(nullable=False)
    position_y: float = Field(nullable=False)
    width: float = Field(nullable=False)
    height: float = Field(nullable=False)
    color: str | None = Field(default=None)
    properties: str | None = Field(default=None)


class CanvasEdge(SyncMixin, table=True):
    __tablename__ = "canvas_edge"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    canvas_id: UUID = Field(foreign_key="canvas.id", nullable=False, index=True)
    source_node_id: UUID = Field(nullable=False, index=True)
    target_node_id: UUID = Field(nullable=False, index=True)
    label: str | None = Field(default=None)
    edge_style: str = Field(nullable=False)
    color: str | None = Field(default=None)


class QuestCollection(SyncMixin, table=True):
    __tablename__ = "quest_collection"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    name: str = Field(nullable=False)
    icon_emoji: str | None = Field(default=None)
    color: str | None = Field(default=None)
    ordering_index: str = Field(nullable=False)


class Quest(SyncMixin, table=True):
    __tablename__ = "quest"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    collection_id: UUID | None = Field(
        default=None, foreign_key="quest_collection.id", index=True
    )
    title: str = Field(nullable=False)
    description: str | None = Field(default=None)
    status: str = Field(default="todo", nullable=False)
    priority: str = Field(default="none", nullable=False)
    start_date: str | None = Field(default=None)
    due_date: str | None = Field(default=None)
    category: str | None = Field(default=None, index=True)
    icon_emoji: str | None = Field(default=None)
    my_day_date: str | None = Field(default=None, index=True)
    estimate_minutes: int | None = Field(default=None)
    energy_level: str | None = Field(default=None, index=True)
    completed_at: str | None = Field(default=None)
    ordering_index: str = Field(nullable=False)
    is_pinned: bool = Field(default=False, nullable=False)
    exclude_from_ai: bool = Field(default=False, nullable=False)
    # Phase 14 additions
    is_starred: bool = Field(default=False, nullable=False)
    rrule: str | None = Field(default=None)


class QuestSubtask(SyncMixin, table=True):
    __tablename__ = "quest_subtask"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    quest_id: UUID = Field(foreign_key="quest.id", nullable=False, index=True)
    title: str = Field(nullable=False)
    is_completed: bool = Field(default=False, nullable=False)
    ordering_index: str = Field(nullable=False)


class QuestReminder(SyncMixin, table=True):
    __tablename__ = "quest_reminder"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    quest_id: UUID = Field(foreign_key="quest.id", nullable=False, index=True)
    remind_at: str = Field(nullable=False)
    reminder_type: str = Field(default="notification", nullable=False)
    is_triggered: bool = Field(default=False, nullable=False)


class CalendarEvent(SyncMixin, table=True):
    __tablename__ = "calendar_event"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    title: str = Field(nullable=False)
    description: str | None = Field(default=None)
    start_time: str = Field(nullable=False)
    end_time: str = Field(nullable=False)
    is_all_day: bool = Field(default=False, nullable=False)
    location: str | None = Field(default=None)
    color: str | None = Field(default=None)
    recurrence_rule: str | None = Field(default=None)
    source: str = Field(default="manual", nullable=False)
    external_id: str | None = Field(default=None, index=True)
    exclude_from_ai: bool = Field(default=False, nullable=False)
    # Phase 14 addition
    timezone: str = Field(default="UTC", nullable=False)


class CalendarEventReminder(SyncMixin, table=True):
    __tablename__ = "calendar_event_reminder"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    event_id: UUID = Field(foreign_key="calendar_event.id", nullable=False, index=True)
    remind_at: str = Field(nullable=False)
    offset_minutes: int = Field(nullable=False)
    reminder_type: str = Field(default="notification", nullable=False)
    is_triggered: bool = Field(default=False, nullable=False)


class TimeBlock(SyncMixin, table=True):
    __tablename__ = "time_block"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    title: str = Field(nullable=False)
    start_time: str = Field(nullable=False)
    end_time: str = Field(nullable=False)
    color: str | None = Field(default=None)
    quest_id: UUID | None = Field(default=None, foreign_key="quest.id", index=True)
    page_id: UUID | None = Field(default=None, foreign_key="page.id", index=True)
    is_completed: bool = Field(default=False, nullable=False)
    notes: str | None = Field(default=None)


class Tag(SyncMixin, table=True):
    __tablename__ = "tag"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    name: str = Field(nullable=False)
    color: str | None = Field(default=None)
    icon_emoji: str | None = Field(default=None)


class EntityTag(SyncMixin, table=True):
    __tablename__ = "entity_tag"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    tag_id: UUID = Field(foreign_key="tag.id", nullable=False, index=True)
    entity_type: str = Field(nullable=False, index=True)
    entity_id: UUID = Field(nullable=False, index=True)


class KnowledgeGraphEdge(SyncMixin, table=True):
    __tablename__ = "knowledge_graph_edge"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    source_entity_type: str = Field(nullable=False)
    source_entity_id: UUID = Field(nullable=False, index=True)
    target_entity_type: str = Field(nullable=False)
    target_entity_id: UUID = Field(nullable=False, index=True)
    edge_type: str = Field(default="related_to", nullable=False)
    notes: str | None = Field(default=None)


class NotificationEvent(SyncMixin, table=True):
    __tablename__ = "notification_event"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    source_module: str = Field(nullable=False, index=True)
    source_entity_id: UUID = Field(nullable=False, index=True)
    fire_at: datetime = Field(nullable=False, index=True)
    priority: str = Field(default="normal", nullable=False)
    status: str = Field(default="scheduled", nullable=False, index=True)
    payload: str = Field(nullable=False)
    is_read: bool = Field(default=False, nullable=False, index=True)
    is_dismissed: bool = Field(default=False, nullable=False, index=True)


class PageVersion(SyncMixin, table=True):
    __tablename__ = "page_version"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    page_id: UUID = Field(foreign_key="page.id", nullable=False, index=True)
    version_number: int = Field(nullable=False)
    title: str = Field(nullable=False)
    content_snapshot: str = Field(nullable=False)
    word_count: int = Field(default=0, nullable=False)
    created_by: str = Field(default="user", nullable=False)


class CaptureItem(SyncMixin, table=True):
    __tablename__ = "capture_item"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    vault_id: UUID | None = Field(default=None, foreign_key="vault.id", index=True)
    title: str = Field(nullable=False)
    body: str = Field(default="", nullable=False)
    source: str = Field(default="manual", nullable=False)
    is_triaged: bool = Field(default=False, nullable=False)
    triaged_to_type: str | None = Field(default=None)
    triaged_to_id: UUID | None = Field(default=None)
    # Phase 14 additions
    color: str = Field(default="default", nullable=False)
    is_pinned: bool = Field(default=False, nullable=False)
    reminder_at: datetime | None = Field(default=None)
    audio_url: str | None = Field(default=None)
    audio_transcription: str | None = Field(default=None)


class Habit(SyncMixin, table=True):
    __tablename__ = "habit"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    vault_id: UUID | None = Field(default=None, foreign_key="vault.id", index=True)
    name: str = Field(nullable=False)
    icon_emoji: str | None = Field(default=None)
    target_frequency: str = Field(default="daily", nullable=False)  # 'daily'|'weekly'|'custom'
    target_count: int = Field(default=1, nullable=False)
    recurrence_rule: str | None = Field(default=None)
    timezone: str = Field(default="UTC", nullable=False)
    current_streak: int = Field(default=0, nullable=False)
    longest_streak: int = Field(default=0, nullable=False)
    total_completions: int = Field(default=0, nullable=False)
    color: str = Field(default="#0044FF", nullable=False)


class HabitCompletion(SyncMixin, table=True):
    __tablename__ = "habit_completion"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    habit_id: UUID = Field(foreign_key="habit.id", nullable=False, index=True)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    completed_date: str = Field(nullable=False)  # ISO date string 'YYYY-MM-DD'
    completed_at: datetime = Field(default_factory=utc_now, nullable=False)
    timezone: str = Field(default="UTC", nullable=False)
    period_key: str = Field(default="", nullable=False, index=True)


class QuestAttachment(SyncMixin, table=True):
    __tablename__ = "quest_attachment"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    quest_id: UUID = Field(foreign_key="quest.id", nullable=False, index=True)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    filename: str = Field(nullable=False)
    mime_type: str = Field(nullable=False)
    size_bytes: int = Field(default=0, nullable=False)
    storage_key: str = Field(nullable=False)
    upload_status: str = Field(default="pending_upload", nullable=False)  # pending_upload|cloud_r2|local


class PageTemplate(SyncMixin, table=True):
    __tablename__ = "page_template"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    vault_id: UUID | None = Field(default=None, foreign_key="vault.id", index=True)
    name: str = Field(nullable=False)
    icon_emoji: str | None = Field(default=None)
    content_snapshot: str = Field(nullable=False)  # TipTap JSON
    is_global: bool = Field(default=False, nullable=False)  # system templates


class SynixConversation(SyncMixin, table=True):
    __tablename__ = "synix_conversation"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    title: str = Field(default="New Chat", nullable=False)
    model_id: str = Field(default="gemma-4-e4b-it-Q4_K_M.gguf", nullable=False)
    system_prompt: str | None = Field(default=None)


class SynixMessageRow(SyncMixin, table=True):
    __tablename__ = "synix_message"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    conversation_id: UUID = Field(
        foreign_key="synix_conversation.id", nullable=False, index=True
    )
    role: str = Field(nullable=False)  # 'user' | 'assistant' | 'system'
    content: str = Field(default="", nullable=False)
    token_count: int | None = Field(default=None)
    latency_ms: int | None = Field(default=None)
    sources_json: str | None = Field(default=None)  # JSONB — citation PageRef array


class UserOnboarding(SQLModel, table=True):
    __tablename__ = "user_onboarding"

    user_id: UUID = Field(foreign_key="user.id", primary_key=True, nullable=False)
    completed_at: datetime = Field(default_factory=utc_now, nullable=False)


class UserExitSurvey(SQLModel, table=True):
    __tablename__ = "user_exit_survey"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    reason: str = Field(nullable=False)
    elaboration: str = Field(default="", nullable=False)
    submitted_at: datetime = Field(default_factory=utc_now, nullable=False)


class FeedbackItem(SyncMixin, table=True):
    __tablename__ = "feedback_item"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    severity: str = Field(nullable=False)  # 'bug' | 'suggestion' | 'praise' | 'other'
    title: str = Field(max_length=200, nullable=False)
    body: str | None = Field(default=None)
    screen: str | None = Field(max_length=100, default=None)
    app_version: str | None = Field(max_length=50, default=None)
    platform: str | None = Field(max_length=20, default=None)  # 'desktop' | 'mobile'
    resolved: bool = Field(default=False, nullable=False)


class AnalyticsEvent(SQLModel, table=True):
    __tablename__ = "analytics_event"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    event_type: str = Field(max_length=64, nullable=False, index=True)
    properties: str | None = Field(default=None)  # JSON string, max 1 KB; no user-generated content
    app_version: str | None = Field(max_length=32, default=None)
    platform: str = Field(max_length=20, nullable=False)  # 'desktop' | 'mobile'
    created_at: datetime = Field(default_factory=utc_now, nullable=False)
    # No SyncMixin — analytics events are append-only, server-side only, never synced
