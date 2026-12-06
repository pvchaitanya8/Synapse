from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class QuestLinkRevisions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quest_hlc: str = Field(pattern=r"^\d{13}:\d{6}:[^:\s]+$", max_length=128)
    target_hlc: str = Field(pattern=r"^\d{13}:\d{6}:[^:\s]+$", max_length=128)


class SyncOutboxItem(BaseModel):
    id: str
    entity_type: str
    entity_id: str
    operation: str
    hlc_timestamp: str
    payload: dict | str | None = None
    # Omitted by native clients; explicit null means a browser expects a new entity.
    expected_hlc: str | None = None
    recovery: bool = False
    # Additive, creation-only context; omitted native/legacy requests keep their hash.
    link_revisions: QuestLinkRevisions | None = None


class PushRequest(BaseModel):
    items: list[SyncOutboxItem]
    atomic: bool = False
    operation_id: str | None = None


class RejectedSyncItem(BaseModel):
    outbox_id: str
    entity_type: str
    entity_id: str
    reason: str


class PushResponse(BaseModel):
    status: Literal["ok"] = "ok"
    accepted: int = 0
    rejected: list[RejectedSyncItem] = Field(default_factory=list)


class VaultSchema(BaseModel):
    id: str
    user_id: str
    name: str
    vault_type: str
    icon_emoji: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class FolderSchema(BaseModel):
    id: str
    vault_id: str
    parent_folder_id: str | None = None
    name: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class Page(BaseModel):
    id: str
    vault_id: str
    folder_id: str | None = None
    title: str
    icon_emoji: str | None = None
    cover_image_url: str | None = None
    exclude_from_ai: bool
    is_pinned: bool
    word_count: int
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class Block(BaseModel):
    id: str
    page_id: str
    block_type: str
    content: str
    content_hash: str
    ordering_index: str
    properties: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CanvasSchema(BaseModel):
    id: str
    vault_id: str
    folder_id: str | None = None
    title: str
    icon_emoji: str | None = None
    exclude_from_ai: bool
    viewport_state: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CanvasNode(BaseModel):
    id: str
    canvas_id: str
    node_type: str
    content: str
    content_hash: str
    position_x: float
    position_y: float
    width: float
    height: float
    color: str | None = None
    properties: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CanvasEdge(BaseModel):
    id: str
    canvas_id: str
    source_node_id: str
    target_node_id: str
    label: str | None = None
    edge_style: str
    color: str | None = None
    properties: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestCollectionSchema(BaseModel):
    id: str
    vault_id: str
    name: str
    icon_emoji: str | None = None
    color: str | None = None
    ordering_index: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestSchema(BaseModel):
    id: str
    vault_id: str
    collection_id: str | None = None
    title: str
    description: str | None = None
    status: str
    priority: str
    start_date: str | None = None
    due_date: str | None = None
    category: str | None = None
    icon_emoji: str | None = None
    my_day_date: str | None = None
    estimate_minutes: int | None = None
    energy_level: str | None = None
    completed_at: str | None = None
    ordering_index: str
    is_pinned: bool
    is_starred: bool = False
    rrule: str | None = None
    exclude_from_ai: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestSubtaskSchema(BaseModel):
    id: str
    quest_id: str
    title: str
    is_completed: bool
    ordering_index: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestReminderSchema(BaseModel):
    id: str
    quest_id: str
    remind_at: str
    reminder_type: str
    is_triggered: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestAttachmentSchema(BaseModel):
    id: str
    quest_id: str
    user_id: str
    filename: str
    mime_type: str
    size_bytes: int
    storage_key: str
    upload_status: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str
    link_available: bool | None = None


class CalendarEventSchema(BaseModel):
    id: str
    vault_id: str
    title: str
    description: str | None = None
    start_time: str
    end_time: str
    is_all_day: bool
    timezone: str = "UTC"
    deletion_batch_id: str | None = None
    location: str | None = None
    color: str | None = None
    recurrence_rule: str | None = None
    source: str
    external_id: str | None = None
    exclude_from_ai: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CalendarEventReminderSchema(BaseModel):
    id: str
    event_id: str
    remind_at: str
    offset_minutes: int
    reminder_type: str
    is_triggered: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class TimeBlockSchema(BaseModel):
    id: str
    vault_id: str
    title: str
    start_time: str
    end_time: str
    color: str | None = None
    quest_id: str | None = None
    page_id: str | None = None
    is_completed: bool
    notes: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class TagSchema(BaseModel):
    id: str
    vault_id: str
    name: str
    color: str | None = None
    icon_emoji: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class EntityTagSchema(BaseModel):
    id: str
    tag_id: str
    entity_type: str
    entity_id: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class KnowledgeGraphEdgeSchema(BaseModel):
    id: str
    vault_id: str
    source_entity_type: str
    source_entity_id: str
    target_entity_type: str
    target_entity_id: str
    edge_type: str
    notes: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class PageVersionSchema(BaseModel):
    id: str
    page_id: str
    version_number: int
    title: str
    content_snapshot: str
    word_count: int
    created_by: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CaptureItemSchema(BaseModel):
    id: str
    user_id: str
    vault_id: str | None = None
    title: str
    body: str
    source: str
    is_triaged: bool
    triaged_to_type: str | None = None
    triaged_to_id: str | None = None
    color: str = "default"
    category_id: str | None = None
    is_pinned: bool = False
    reminder_at: str | None = None
    audio_url: str | None = None
    audio_transcription: str | None = None
    archived_at: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class HabitSchema(BaseModel):
    history_version: int = 1
    id: str
    user_id: str
    vault_id: str | None = None
    name: str
    icon_emoji: str | None = None
    target_frequency: str
    target_count: int
    recurrence_rule: str | None = None
    timezone: str = "UTC"
    current_streak: int
    longest_streak: int
    total_completions: int
    color: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class HabitCompletionSchema(BaseModel):
    id: str
    habit_id: str
    user_id: str
    completed_date: str
    completed_at: str
    timezone: str = "UTC"
    period_key: str = ""
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class SynixConversationSchema(BaseModel):
    id: str
    user_id: str
    title: str
    model_id: str
    system_prompt: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class PullResponse(BaseModel):
    vaults: list[VaultSchema] | None = None
    folders: list[FolderSchema] | None = None
    pages: list[Page] | None = None
    blocks: list[Block] | None = None
    canvases: list[CanvasSchema] | None = None
    canvas_nodes: list[CanvasNode] | None = None
    canvas_edges: list[CanvasEdge] | None = None
    quest_collections: list[QuestCollectionSchema] | None = None
    quests: list[QuestSchema] | None = None
    quest_subtasks: list[QuestSubtaskSchema] | None = None
    quest_reminders: list[QuestReminderSchema] | None = None
    quest_attachments: list[QuestAttachmentSchema] | None = None
    calendar_events: list[CalendarEventSchema] | None = None
    calendar_event_reminders: list[CalendarEventReminderSchema] | None = None
    time_blocks: list[TimeBlockSchema] | None = None
    tags: list[TagSchema] | None = None
    entity_tags: list[EntityTagSchema] | None = None
    knowledge_graph_edges: list[KnowledgeGraphEdgeSchema] | None = None
    page_versions: list[PageVersionSchema] | None = None
    capture_items: list[CaptureItemSchema] | None = None
    habits: list[HabitSchema] | None = None
    habit_completions: list[HabitCompletionSchema] | None = None
    synix_conversations: list[SynixConversationSchema] | None = None
    has_more: bool = False
    next_cursor: str | None = None
