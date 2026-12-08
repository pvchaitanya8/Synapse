from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID, uuid4

from sqlmodel import Field, SQLModel
from sqlalchemy import CheckConstraint, Column, ForeignKeyConstraint, Index, Numeric, Text, UniqueConstraint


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


class BrowserOperationReceipt(SQLModel, table=True):
    __tablename__ = "browser_operation_receipt"

    user_id: UUID = Field(foreign_key="user.id", primary_key=True, nullable=False, ondelete="CASCADE")
    operation_id: str = Field(primary_key=True, max_length=128)
    request_hash: str = Field(nullable=False, max_length=64)
    response_json: str | None = Field(default=None)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)


class QuestCompletionEffect(SQLModel, table=True):
    """Server-owned transition evidence; never a writable sync entity."""
    __tablename__ = "quest_completion_effect"
    __table_args__ = (UniqueConstraint("quest_id", "completed_revision", name="uq_quest_completion_revision"),)

    id: UUID = Field(primary_key=True)
    user_id: UUID = Field(primary_key=True, foreign_key="user.id", ondelete="CASCADE", index=True)
    vault_id: UUID = Field(foreign_key="vault.id", ondelete="CASCADE")
    quest_id: UUID = Field(foreign_key="quest.id", ondelete="CASCADE", index=True)
    completed_revision: str
    completed_at: str
    previous_status: str
    rule_snapshot: str
    award: Decimal = Field(sa_column=Column(Numeric(32, 6), nullable=False))
    effects_json: str
    created_at: datetime = Field(default_factory=utc_now)
    reversed_at: datetime | None = Field(default=None)
    undo_operation_id: UUID | None = Field(default=None)
    retained_successor: bool = Field(default=False)


class FocusSession(SyncMixin, table=True):
    """Completed private history only; never a synchronized running timer."""
    __tablename__ = "focus_session"

    id: UUID = Field(primary_key=True)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True, ondelete="CASCADE")
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True, ondelete="CASCADE")
    quest_id: UUID | None = Field(default=None, foreign_key="quest.id", ondelete="SET NULL")
    mode: str
    planned_seconds: int
    elapsed_seconds: int
    started_at: datetime
    completed_at: datetime


class ConfirmedFocusEffort(SQLModel, table=True):
    """One explicit contribution from a completed Focus session to its Quest."""
    __tablename__ = "confirmed_focus_effort"
    __table_args__ = (
        UniqueConstraint("user_id", "operation_id", name="uq_confirmed_focus_effort_operation"),
        CheckConstraint("minutes BETWEEN 1 AND 180", name="ck_confirmed_focus_effort_minutes"),
    )

    focus_session_id: UUID = Field(primary_key=True, foreign_key="focus_session.id", ondelete="CASCADE")
    user_id: UUID = Field(foreign_key="user.id", ondelete="CASCADE", index=True)
    vault_id: UUID = Field(foreign_key="vault.id", ondelete="CASCADE")
    quest_id: UUID = Field(foreign_key="quest.id", ondelete="CASCADE", index=True)
    operation_id: UUID
    focus_revision: str
    quest_revision: str
    minutes: int
    confirmed_at: datetime = Field(default_factory=utc_now)


class UserSession(SQLModel, table=True):
    __tablename__ = "user_session"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    refresh_token_hash: str = Field(nullable=False)
    device_name: str | None = Field(default=None)
    ip_address: str | None = Field(default=None)
    is_revoked: bool = Field(default=False, nullable=False)
    # NULL retains ordinary/activated-session semantics. A broker-issued
    # pending session is bound to its exact receipt and cannot authorize use.
    activation_attempt_id: str | None = Field(default=None, max_length=43)
    browser_unlocked: bool = Field(default=False, nullable=False)
    browser_lock_epoch: int = Field(default=0, nullable=False)
    expires_at: datetime = Field(nullable=False)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)


class OAuthHandoff(SQLModel, table=True):
    """Short-lived authentication material, never synced customer content."""
    __tablename__ = "oauth_handoff"
    __table_args__ = (
        CheckConstraint("platform IN ('desktop', 'mobile')", name="oauth_handoff_platform"),
        CheckConstraint("status IN ('pending','authorized','redeeming','complete','acknowledged','failed','cancelled','expired')", name="oauth_handoff_status"),
        CheckConstraint("payload_kind IN ('code','tokens') OR payload_kind IS NULL", name="oauth_handoff_payload_kind"),
        CheckConstraint("(ciphertext IS NULL) = (payload_kind IS NULL)", name="oauth_handoff_payload_pair"),
    )
    id: str = Field(primary_key=True, max_length=43)
    challenge: str = Field(nullable=False, max_length=43)
    nonce: str = Field(nullable=False, max_length=43)
    platform: str = Field(nullable=False, max_length=16)
    status: str = Field(default="pending", nullable=False, max_length=16)
    expected_user_id: UUID | None = Field(default=None, foreign_key="user.id", ondelete="CASCADE")
    expected_session_id: UUID | None = Field(default=None, foreign_key="user_session.id", ondelete="CASCADE")
    created_user_id: UUID | None = Field(default=None, foreign_key="user.id", ondelete="CASCADE")
    created_session_id: UUID | None = Field(default=None, foreign_key="user_session.id", ondelete="CASCADE")
    ciphertext: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    payload_kind: str | None = Field(default=None, max_length=16)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)
    expires_at: datetime = Field(nullable=False, index=True)
    redemption_started_at: datetime | None = Field(default=None)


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
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_vault_id_owner"),
        CheckConstraint("role_policy_version IN (10, 11)", name="ck_vault_role_policy_version"),
    )

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    name: str = Field(nullable=False)
    vault_type: str = Field(nullable=False)  # "cloud" | "local"
    icon_emoji: str | None = Field(default=None)
    role_policy_version: int = Field(default=11, nullable=False)


class VaultMembership(SQLModel, table=True):
    __tablename__ = "vault_membership"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "owner_id"], ["vault.id", "vault.user_id"],
                             ondelete="CASCADE", name="fk_vault_membership_owner"),
        CheckConstraint("role IN ('editor', 'viewer')", name="ck_vault_membership_role"),
        CheckConstraint("user_id <> owner_id AND revision > 0", name="ck_vault_membership_identity"),
    )

    vault_id: UUID = Field(primary_key=True)
    user_id: UUID = Field(foreign_key="user.id", ondelete="CASCADE", primary_key=True)
    owner_id: UUID = Field(nullable=False)
    role: str = Field(nullable=False)
    revision: int = Field(default=1, nullable=False)
    revoked: bool = Field(default=False, nullable=False)


class VaultItemExportGrant(SQLModel, table=True):
    """Explicit selected-item export permission; it never grants content read access."""
    __tablename__ = "vault_item_export_grant"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "owner_id"], ["vault.id", "vault.user_id"],
                             ondelete="CASCADE", name="fk_vault_export_grant_owner"),
        ForeignKeyConstraint(["vault_id", "user_id"], ["vault_membership.vault_id", "vault_membership.user_id"],
                             ondelete="CASCADE", name="fk_vault_export_grant_member"),
        CheckConstraint("entity_type IN ('page', 'collection', 'canvas')", name="ck_vault_export_grant_type"),
        CheckConstraint("user_id <> owner_id AND revision > 0 AND membership_revision > 0", name="ck_vault_export_grant_identity"),
    )

    vault_id: UUID = Field(primary_key=True)
    user_id: UUID = Field(foreign_key="user.id", ondelete="CASCADE", primary_key=True)
    entity_type: str = Field(primary_key=True)
    entity_id: UUID = Field(primary_key=True)
    owner_id: UUID = Field(nullable=False)
    membership_revision: int = Field(nullable=False)
    revision: int = Field(default=1, nullable=False)
    revoked: bool = Field(default=False, nullable=False)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)


class SynixSourceGrant(SQLModel, table=True):
    __tablename__ = "synix_source_grant"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                             name="fk_synix_source_grant_vault_owner"),
        CheckConstraint("category IN ('page', 'collection_record', 'calendar', 'smart_memo') AND revision > 0",
                        name="ck_synix_source_grant_scope"),
    )

    vault_id: UUID = Field(primary_key=True)
    user_id: UUID = Field(primary_key=True)
    category: str = Field(primary_key=True)
    enabled: bool = Field(nullable=False)
    revision: int = Field(nullable=False)
    updated_at: datetime = Field(default_factory=utc_now, nullable=False)


class SynixProviderConsent(SQLModel, table=True):
    __tablename__ = "synix_provider_consent"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                             name="fk_synix_provider_consent_vault_owner"),
        CheckConstraint("provider = 'openai' AND route = 'simulation' AND revision > 0",
                        name="ck_synix_provider_consent_route"),
        CheckConstraint("request_limit BETWEEN 1 AND 100 AND requests_used BETWEEN 0 AND request_limit "
                        "AND max_output_tokens BETWEEN 1 AND 8192",
                        name="ck_synix_provider_consent_limits"),
    )

    vault_id: UUID = Field(primary_key=True)
    user_id: UUID = Field(primary_key=True)
    provider: str = Field(primary_key=True)
    route: str = Field(primary_key=True)
    enabled: bool = Field(nullable=False)
    revision: int = Field(nullable=False)
    request_limit: int = Field(nullable=False)
    requests_used: int = Field(nullable=False)
    max_output_tokens: int = Field(nullable=False)
    updated_at: datetime = Field(default_factory=utc_now, nullable=False)


class SynixSessionMode(SQLModel, table=True):
    __tablename__ = "synix_session_mode"
    __table_args__ = (CheckConstraint("generation > 0", name="ck_synix_session_mode_generation"),)

    session_id: UUID = Field(foreign_key="user_session.id", ondelete="CASCADE", primary_key=True)
    user_id: UUID = Field(foreign_key="user.id", ondelete="CASCADE", nullable=False)
    minimal: bool
    generation: int


class SynixConnectedOperation(SQLModel, table=True):
    __tablename__ = "synix_connected_operation"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                             name="fk_synix_connected_vault_owner"),
        CheckConstraint("status IN ('pending', 'complete', 'cancelled', 'failed')", name="ck_synix_connected_status"),
        CheckConstraint("(status = 'complete') = (result IS NOT NULL)", name="ck_synix_connected_result"),
    )

    user_id: UUID = Field(primary_key=True)
    operation_id: UUID = Field(primary_key=True)
    vault_id: UUID = Field(nullable=False)
    session_id: UUID = Field(foreign_key="user_session.id", ondelete="CASCADE")
    request_hash: str = Field(max_length=64)
    authority_hash: str = Field(max_length=64)
    status: str
    result: str | None = None
    created_at: datetime = Field(default_factory=utc_now)


class GraphCheckpoint(SQLModel, table=True):
    __tablename__ = "graph_checkpoint"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                             name="fk_graph_checkpoint_vault_owner"),
        CheckConstraint("octet_length(identities) <= 100000", name="ck_graph_checkpoint_bounded"),
        Index("ix_graph_checkpoint_history", "user_id", "vault_id", "created_at", "id"),
    )

    user_id: UUID = Field(primary_key=True)
    vault_id: UUID = Field(primary_key=True)
    id: UUID = Field(primary_key=True)
    created_at: datetime = Field(default_factory=utc_now)
    identities: str = Field(sa_column=Column(Text, nullable=False))


class GraphSavedView(SQLModel, table=True):
    __tablename__ = "graph_saved_view"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                             name="fk_graph_saved_view_vault_owner"),
        CheckConstraint("octet_length(settings) <= 512", name="ck_graph_saved_view_settings_size"),
    )

    user_id: UUID = Field(primary_key=True)
    vault_id: UUID = Field(primary_key=True)
    id: UUID = Field(primary_key=True)
    name: str = Field(max_length=80)
    settings: str = Field(sa_column=Column(Text, nullable=False))
    archived_at: datetime | None = None


class Folder(SyncMixin, table=True):
    __tablename__ = "folder"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    parent_folder_id: UUID | None = Field(default=None, foreign_key="folder.id", index=True)
    name: str = Field(nullable=False)


class Page(SyncMixin, table=True):
    __tablename__ = "page"
    __table_args__ = (UniqueConstraint("id", "vault_id", name="uq_page_id_vault"),)

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    folder_id: UUID | None = Field(default=None, foreign_key="folder.id", index=True)
    title: str = Field(nullable=False)
    icon_emoji: str | None = Field(default=None)
    cover_image_url: str | None = Field(default=None)
    emoji: str | None = Field(default=None, max_length=10)
    banner_url: str | None = Field(default=None, max_length=500)
    exclude_from_ai: bool = Field(default=False, nullable=False)
    ai_lineage_known: bool = Field(default=False, nullable=False)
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


class MediaAsset(SQLModel, table=True):
    """Immutable private cloud image metadata; references live inside document payloads."""
    __tablename__ = "media_asset"

    id: UUID = Field(primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", ondelete="CASCADE", nullable=False, index=True)
    vault_id: UUID = Field(foreign_key="vault.id", ondelete="CASCADE", nullable=False, index=True)
    page_id: UUID | None = Field(default=None, foreign_key="page.id", ondelete="CASCADE", index=True)
    canvas_id: UUID | None = Field(default=None, foreign_key="canvas.id", ondelete="CASCADE", index=True)
    filename: str = Field(max_length=255)
    mime_type: str = Field(max_length=32)
    size_bytes: int
    sha256: str = Field(max_length=64)
    storage_key: str
    width: int
    height: int
    created_at: datetime = Field(default_factory=utc_now, nullable=False)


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
    properties: str | None = Field(default=None)


class QuestCollection(SyncMixin, table=True):
    __tablename__ = "quest_collection"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    name: str = Field(nullable=False)
    icon_emoji: str | None = Field(default=None)
    color: str | None = Field(default=None)
    ordering_index: str = Field(nullable=False)
    # Server-owned generation; NULL is unknown legacy deletion history.
    deletion_batch_id: UUID | None = Field(default=None, nullable=True)


class QuestCollectionDetachment(SQLModel, table=True):
    """Immutable membership evidence, not a copy of Quest content or ordering."""
    __tablename__ = "quest_collection_detachment"

    collection_id: UUID = Field(foreign_key="quest_collection.id", ondelete="CASCADE", primary_key=True)
    deletion_batch_id: UUID = Field(primary_key=True)
    quest_id: UUID = Field(foreign_key="quest.id", ondelete="CASCADE", primary_key=True)
    vault_id: UUID = Field(foreign_key="vault.id", ondelete="CASCADE", nullable=False, index=True)
    detached_revision: str = Field(nullable=False)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)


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
    # Server-owned lifecycle provenance; NULL means legacy/unknown history.
    deleted_with_quest: bool | None = Field(default=None, nullable=True)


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
    # Server-owned provenance. Null on legacy tombstones; never infer a cohort from time.
    deletion_batch_id: str | None = Field(default=None, max_length=36)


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
    acknowledged_at: datetime | None = None
    acknowledged_fire_at: datetime | None = None


class PushDelivery(SQLModel, table=True):
    __tablename__ = "push_delivery"
    __table_args__ = (
        UniqueConstraint("notification_id", "occurrence_fire_at", "push_token_id", name="push_delivery_occurrence_device"),
        CheckConstraint("attempts >= 0 AND receipt_attempts >= 0", name="push_delivery_attempts"),
        CheckConstraint("state IN ('queued','sending','accepted','checking','provider_received','failed','cancelled','unknown')", name="push_delivery_state"),
    )

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True, ondelete="CASCADE")
    notification_id: UUID = Field(foreign_key="notification_event.id", nullable=False, index=True, ondelete="CASCADE")
    push_token_id: UUID = Field(foreign_key="push_token.id", nullable=False, index=True, ondelete="CASCADE")
    occurrence_fire_at: datetime = Field(nullable=False)
    message: str = Field(nullable=False)
    state: str = Field(default="queued", nullable=False, index=True)
    attempts: int = Field(default=0, nullable=False)
    receipt_attempts: int = Field(default=0, nullable=False)
    next_attempt_at: datetime = Field(nullable=False, index=True)
    expires_at: datetime = Field(nullable=False)
    lease_id: UUID | None = Field(default=None)
    lease_until: datetime | None = Field(default=None)
    ticket_id: str | None = Field(default=None)
    accepted_at: datetime | None = Field(default=None)
    last_error_code: str | None = Field(default=None)
    source_paused: bool = Field(default=False, nullable=False)
    is_deleted: bool = Field(default=False, nullable=False)
    created_at: datetime = Field(default_factory=utc_now, nullable=False)
    updated_at: datetime = Field(default_factory=utc_now, nullable=False)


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
    category_id: UUID | None = Field(default=None, foreign_key="tag.id", ondelete="SET NULL", index=True)
    is_pinned: bool = Field(default=False, nullable=False)
    reminder_at: datetime | None = Field(default=None)
    audio_url: str | None = Field(default=None)
    audio_transcription: str | None = Field(default=None)
    archived_at: datetime | None = Field(default=None)


class CaptureFiling(SQLModel, table=True):
    """Immutable origin of a transactionally filed standalone Page or Quest."""

    __tablename__ = "capture_filing"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                             name="fk_capture_filing_vault_owner"),
        CheckConstraint("(page_id IS NOT NULL) <> (quest_id IS NOT NULL)", name="ck_capture_filing_one_target"),
        UniqueConstraint("page_id", name="uq_capture_filing_page"),
        UniqueConstraint("quest_id", name="uq_capture_filing_quest"),
        Index("ix_capture_filing_source", "capture_id", "id"),
    )

    id: UUID = Field(default_factory=uuid4, primary_key=True)
    capture_id: UUID = Field(foreign_key="capture_item.id", nullable=False, ondelete="CASCADE")
    user_id: UUID = Field(nullable=False)
    vault_id: UUID = Field(nullable=False)
    source_revision: str = Field(nullable=False)
    page_id: UUID | None = Field(default=None, foreign_key="page.id", ondelete="CASCADE")
    quest_id: UUID | None = Field(default=None, foreign_key="quest.id", ondelete="CASCADE")


class SmartMemoOrigin(SQLModel, table=True):
    """Immutable eligibility evidence for a dedicated authoring path."""

    __tablename__ = "smart_memo_origin"
    __table_args__ = (
        ForeignKeyConstraint(["vault_id", "user_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
                             name="fk_smart_memo_origin_vault_owner"),
    )

    capture_id: UUID = Field(primary_key=True, foreign_key="capture_item.id", ondelete="CASCADE")
    user_id: UUID = Field(nullable=False)
    vault_id: UUID = Field(nullable=False)
    capture_revision: str = Field(nullable=False)
    content_digest: str = Field(nullable=False, max_length=64)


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
    history_version: int = Field(default=1, nullable=False)


class HabitCompletion(SyncMixin, table=True):
    __tablename__ = "habit_completion"

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    habit_id: UUID = Field(foreign_key="habit.id", nullable=False, index=True)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True)
    completed_date: str = Field(nullable=False)  # ISO date string 'YYYY-MM-DD'
    completed_at: datetime = Field(default_factory=utc_now, nullable=False)
    timezone: str = Field(default="UTC", nullable=False)
    period_key: str = Field(default="", nullable=False, index=True)


class HabitScheduleVersion(SQLModel, table=True):
    """Immutable, explicitly reviewed rules; old completion dates stay intact."""
    __tablename__ = "habit_schedule_version"
    __table_args__ = (UniqueConstraint("habit_id", "version", name="uq_habit_schedule_version"),)

    id: UUID = Field(primary_key=True)
    user_id: UUID = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    habit_id: UUID = Field(foreign_key="habit.id", index=True, ondelete="CASCADE")
    version: int
    effective_from: date
    configuration: str
    created_at: datetime = Field(default_factory=utc_now)


class HabitLegacyBaseline(SQLModel, table=True):
    """Immutable retained counter evidence, separate from new session effects."""
    __tablename__ = "habit_legacy_baseline"
    __table_args__ = (
        CheckConstraint("total_completions >= 0 AND recorded_sessions >= 0", name="ck_habit_baseline_counts"),
        CheckConstraint("provenance IN ('before_adoption','retained_after_adoption')", name="ck_habit_baseline_provenance"),
    )

    habit_id: UUID = Field(primary_key=True, foreign_key="habit.id", ondelete="CASCADE")
    user_id: UUID = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    total_completions: int
    recorded_sessions: int
    provenance: str
    snapshot_json: str
    created_at: datetime = Field(default_factory=utc_now)


class HabitSessionEffect(SQLModel, table=True):
    """Distinct private session and its exact reversible award, not a live timer."""
    __tablename__ = "habit_session_effect"

    id: UUID = Field(primary_key=True)
    user_id: UUID = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    habit_id: UUID = Field(foreign_key="habit.id", index=True, ondelete="CASCADE")
    schedule_id: UUID = Field(foreign_key="habit_schedule_version.id")
    completed_at: datetime
    completed_date: date
    timezone: str
    period_key: str
    unit: str
    amount: Decimal = Field(sa_column=Column(Numeric(32, 6), nullable=False))
    rule_snapshot: str
    award: Decimal = Field(sa_column=Column(Numeric(32, 6), nullable=False))
    revision: str
    created_at: datetime = Field(default_factory=utc_now)
    reversed_at: datetime | None = Field(default=None)
    undo_operation_id: UUID | None = Field(default=None)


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
    # Server-owned coverage metadata only; never another copy of event content.
    planning_context_json: str | None = Field(default=None, sa_column=Column(Text, nullable=True))


class SynixReviewActionRow(SyncMixin, table=True):
    """Server-owned immutable proposal; decisions are not client sync entities."""
    __tablename__ = "synix_review_action"
    __table_args__ = (CheckConstraint("status IN ('pending', 'accepted', 'dismissed')", name="synix_review_status"),)

    id: UUID = Field(default_factory=uuid4, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="user.id", nullable=False, index=True, ondelete="CASCADE")
    vault_id: UUID = Field(foreign_key="vault.id", nullable=False, index=True)
    conversation_id: UUID = Field(foreign_key="synix_conversation.id", nullable=False, index=True)
    message_id: UUID = Field(foreign_key="synix_message.id", nullable=False, index=True)
    action_type: str = Field(nullable=False)
    label: str = Field(nullable=False)
    rationale: str = Field(nullable=False)
    confidence: float = Field(nullable=False)
    payload_json: str = Field(nullable=False)
    context_json: str = Field(nullable=False)
    status: str = Field(default="pending", nullable=False)
    created_entity_id: UUID | None = Field(default=None)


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
