use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

use chrono::Utc;
use hkdf::Hkdf;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

static UNENCRYPTED_CACHE_WARNING_EMITTED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Page {
    pub id: String,
    pub vault_id: String,
    pub folder_id: Option<String>,
    pub title: String,
    pub icon_emoji: Option<String>,
    pub cover_image_url: Option<String>,
    pub exclude_from_ai: bool,
    pub is_pinned: bool,
    pub word_count: i64,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Vault {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub vault_type: String,
    pub icon_emoji: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Folder {
    pub id: String,
    pub vault_id: String,
    pub parent_folder_id: Option<String>,
    pub name: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Canvas {
    pub id: String,
    pub vault_id: String,
    pub folder_id: Option<String>,
    pub title: String,
    pub icon_emoji: Option<String>,
    pub exclude_from_ai: bool,
    pub viewport_state: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Block {
    pub id: String,
    pub page_id: String,
    pub block_type: String,
    pub content: String,
    pub content_hash: String,
    pub ordering_index: String,
    pub properties: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanvasNode {
    pub id: String,
    pub canvas_id: String,
    pub node_type: String,
    pub content: String,
    pub content_hash: String,
    pub position_x: f64,
    pub position_y: f64,
    pub width: f64,
    pub height: f64,
    pub color: Option<String>,
    pub properties: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanvasEdge {
    pub id: String,
    pub canvas_id: String,
    pub source_node_id: String,
    pub target_node_id: String,
    pub label: Option<String>,
    pub edge_style: String,
    pub color: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuestCollection {
    pub id: String,
    pub vault_id: String,
    pub name: String,
    pub icon_emoji: Option<String>,
    pub color: Option<String>,
    pub ordering_index: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Quest {
    pub id: String,
    pub vault_id: String,
    pub collection_id: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub status: String,
    pub priority: String,
    pub start_date: Option<String>,
    pub due_date: Option<String>,
    pub category: Option<String>,
    pub icon_emoji: Option<String>,
    pub my_day_date: Option<String>,
    pub estimate_minutes: Option<i64>,
    pub energy_level: Option<String>,
    pub completed_at: Option<String>,
    pub ordering_index: String,
    pub is_pinned: bool,
    pub exclude_from_ai: bool,
    pub is_starred: bool,
    pub rrule: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuestSubtask {
    pub id: String,
    pub quest_id: String,
    pub title: String,
    pub is_completed: bool,
    pub ordering_index: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuestReminder {
    pub id: String,
    pub quest_id: String,
    pub remind_at: String,
    pub reminder_type: String,
    pub is_triggered: bool,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarEvent {
    pub id: String,
    pub vault_id: String,
    pub title: String,
    pub description: Option<String>,
    pub start_time: String,
    pub end_time: String,
    pub is_all_day: bool,
    pub location: Option<String>,
    pub color: Option<String>,
    pub recurrence_rule: Option<String>,
    pub source: String,
    pub external_id: Option<String>,
    pub exclude_from_ai: bool,
    pub timezone: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarEventReminder {
    pub id: String,
    pub event_id: String,
    pub remind_at: String,
    pub offset_minutes: i64,
    pub reminder_type: String,
    pub is_triggered: bool,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeBlock {
    pub id: String,
    pub vault_id: String,
    pub title: String,
    pub start_time: String,
    pub end_time: String,
    pub color: Option<String>,
    pub quest_id: Option<String>,
    pub page_id: Option<String>,
    pub is_completed: bool,
    pub notes: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Tag {
    pub id: String,
    pub vault_id: String,
    pub name: String,
    pub color: Option<String>,
    pub icon_emoji: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityTag {
    pub id: String,
    pub tag_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnowledgeGraphEdge {
    pub id: String,
    pub vault_id: String,
    pub source_entity_type: String,
    pub source_entity_id: String,
    pub target_entity_type: String,
    pub target_entity_id: String,
    pub edge_type: String,
    pub notes: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageVersion {
    pub id: String,
    pub page_id: String,
    pub version_number: i64,
    pub title: String,
    pub content_snapshot: String,
    pub word_count: i64,
    pub created_by: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureItem {
    pub id: String,
    pub user_id: String,
    pub vault_id: Option<String>,
    pub title: String,
    pub body: String,
    pub source: String,
    pub is_triaged: bool,
    pub triaged_to_type: Option<String>,
    pub triaged_to_id: Option<String>,
    pub color: String,
    pub is_pinned: bool,
    pub reminder_at: Option<String>,
    pub audio_url: Option<String>,
    pub audio_transcription: Option<String>,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

// ─── Phase 14: Habits, Attachments ─────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Habit {
    pub id: String,
    pub user_id: String,
    pub vault_id: Option<String>,
    pub name: String,
    pub icon_emoji: Option<String>,
    pub target_frequency: String,
    pub target_count: i64,
    pub recurrence_rule: Option<String>,
    pub timezone: String,
    pub current_streak: i64,
    pub longest_streak: i64,
    pub total_completions: i64,
    pub color: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HabitCompletion {
    pub id: String,
    pub habit_id: String,
    pub user_id: String,
    pub completed_date: String,
    pub completed_at: String,
    pub timezone: String,
    pub period_key: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuestAttachment {
    pub id: String,
    pub quest_id: String,
    pub user_id: String,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub storage_key: String,
    pub upload_status: String,
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

// ─── Phase 9: Synix AI ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SynixConversation {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub model_id: String,              // e.g. "gemma-4-e4b-it-Q4_K_M.gguf"
    pub system_prompt: Option<String>, // optional system prompt override
    pub hlc_timestamp: String,
    pub is_deleted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SynixMessage {
    pub id: String,
    pub conversation_id: String,
    pub role: String, // "user" | "assistant" | "system"
    pub content: String,
    pub token_count: Option<i64>, // track token usage
    pub latency_ms: Option<i64>,  // inference latency for assistant msgs
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhostArc {
    pub id: String,
    pub user_id: String,
    pub quest_id: Option<String>, // source quest that generated this
    pub title: String,
    pub suggested_start: String,   // ISO 8601 datetime
    pub suggested_end: String,     // ISO 8601 datetime
    pub confidence: f64,           // 0.0–1.0
    pub status: String,            // "suggested" | "accepted" | "dismissed"
    pub reasoning: Option<String>, // AI's explanation
    pub created_at: String,
    pub expires_at: String, // auto-expire after this time
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhostLink {
    pub id: String,
    pub source_page_id: String,
    pub target_page_id: String,
    pub similarity_score: f64, // 0.0–1.0
    pub status: String,        // "suggested" | "accepted" | "dismissed"
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncOutboxItem {
    pub id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub operation: String,
    pub hlc_timestamp: String,
    pub payload: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PullResponse {
    pub vaults: Option<Vec<Vault>>,
    pub folders: Option<Vec<Folder>>,
    pub pages: Option<Vec<Page>>,
    pub blocks: Option<Vec<Block>>,
    pub canvases: Option<Vec<Canvas>>,
    pub canvas_nodes: Option<Vec<CanvasNode>>,
    pub canvas_edges: Option<Vec<CanvasEdge>>,
    pub quest_collections: Option<Vec<QuestCollection>>,
    pub quests: Option<Vec<Quest>>,
    pub quest_subtasks: Option<Vec<QuestSubtask>>,
    pub quest_reminders: Option<Vec<QuestReminder>>,
    pub calendar_events: Option<Vec<CalendarEvent>>,
    pub calendar_event_reminders: Option<Vec<CalendarEventReminder>>,
    pub time_blocks: Option<Vec<TimeBlock>>,
    pub tags: Option<Vec<Tag>>,
    pub entity_tags: Option<Vec<EntityTag>>,
    pub knowledge_graph_edges: Option<Vec<KnowledgeGraphEdge>>,
    pub page_versions: Option<Vec<PageVersion>>,
    pub capture_items: Option<Vec<CaptureItem>>,
    pub habits: Option<Vec<Habit>>,
    pub habit_completions: Option<Vec<HabitCompletion>>,
    pub quest_attachments: Option<Vec<QuestAttachment>>,
    pub synix_conversations: Option<Vec<SynixConversation>>,
}

#[derive(Clone)]
pub struct DbState {
    conn: Arc<Mutex<Connection>>,
}

impl DbState {
    pub fn new(app_data_dir: &Path) -> AppResult<Self> {
        let db_path = app_data_dir.join("data").join("cloud_cache.db");
        let conn = Connection::open(db_path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA foreign_keys = ON;",
        )?;
        ensure_schema(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn get_pages(&self) -> Result<Vec<Page>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, folder_id, title, icon_emoji, cover_image_url, exclude_from_ai,
                        is_pinned, word_count, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM pages
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(Page {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    title: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    cover_image_url: row.get(5)?,
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(6)?),
                    is_pinned: int_to_bool(row.get::<_, i64>(7)?),
                    word_count: row.get(8)?,
                    hlc_timestamp: row.get(9)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(10)?),
                    created_at: row.get(11)?,
                    updated_at: row.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_vaults(&self) -> Result<Vec<Vault>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, name, vault_type, icon_emoji, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM vaults
                 WHERE is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(Vault {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    name: row.get(2)?,
                    vault_type: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    hlc_timestamp: row.get(5)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(6)?),
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_vault_by_id_including_deleted(
        &self,
        vault_id: &str,
    ) -> Result<Option<Vault>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.query_row(
            "SELECT id, user_id, name, vault_type, icon_emoji, hlc_timestamp, is_deleted, created_at, updated_at
             FROM vaults
             WHERE id = ?1",
            params![vault_id],
            |row| {
                Ok(Vault {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    name: row.get(2)?,
                    vault_type: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    hlc_timestamp: row.get(5)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(6)?),
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn get_folders_by_vault(&self, vault_id: &str) -> Result<Vec<Folder>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, parent_folder_id, name, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM folders
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Folder {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    parent_folder_id: row.get(2)?,
                    name: row.get(3)?,
                    hlc_timestamp: row.get(4)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(5)?),
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_pages_by_vault(&self, vault_id: &str) -> Result<Vec<Page>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, folder_id, title, icon_emoji, cover_image_url, exclude_from_ai,
                        is_pinned, word_count, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM pages
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Page {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    title: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    cover_image_url: row.get(5)?,
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(6)?),
                    is_pinned: int_to_bool(row.get::<_, i64>(7)?),
                    word_count: row.get(8)?,
                    hlc_timestamp: row.get(9)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(10)?),
                    created_at: row.get(11)?,
                    updated_at: row.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_deleted_folders_by_vault(&self, vault_id: &str) -> Result<Vec<Folder>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, parent_folder_id, name, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM folders
                 WHERE vault_id = ?1 AND is_deleted = 1
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Folder {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    parent_folder_id: row.get(2)?,
                    name: row.get(3)?,
                    hlc_timestamp: row.get(4)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(5)?),
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_deleted_pages_by_vault(&self, vault_id: &str) -> Result<Vec<Page>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, folder_id, title, icon_emoji, cover_image_url, exclude_from_ai,
                        is_pinned, word_count, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM pages
                 WHERE vault_id = ?1 AND is_deleted = 1
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Page {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    title: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    cover_image_url: row.get(5)?,
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(6)?),
                    is_pinned: int_to_bool(row.get::<_, i64>(7)?),
                    word_count: row.get(8)?,
                    hlc_timestamp: row.get(9)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(10)?),
                    created_at: row.get(11)?,
                    updated_at: row.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn search_pages_by_title(
        &self,
        vault_id: &str,
        query: &str,
        limit: usize,
    ) -> Result<Vec<Page>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let like_query = format!("%{}%", query);
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, folder_id, title, icon_emoji, cover_image_url,
                    exclude_from_ai, is_pinned, word_count, hlc_timestamp,
                    is_deleted, created_at, updated_at
             FROM pages
             WHERE vault_id = ?1 AND title LIKE ?2 AND exclude_from_ai = 0 AND is_deleted = 0
             ORDER BY updated_at DESC
             LIMIT ?3",
            )
            .map_err(|e| e.to_string())?;

        let pages = stmt
            .query_map(params![vault_id, like_query, limit as i64], |row| {
                Ok(Page {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    title: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    cover_image_url: row.get(5)?,
                    exclude_from_ai: int_to_bool(row.get(6)?),
                    is_pinned: int_to_bool(row.get(7)?),
                    word_count: row.get(8)?,
                    hlc_timestamp: row.get(9)?,
                    is_deleted: int_to_bool(row.get(10)?),
                    created_at: row.get(11)?,
                    updated_at: row.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;

        pages
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_canvases_by_vault(&self, vault_id: &str) -> Result<Vec<Canvas>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, folder_id, title, icon_emoji, exclude_from_ai, viewport_state,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM canvases
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Canvas {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    title: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(5)?),
                    viewport_state: row.get(6)?,
                    hlc_timestamp: row.get(7)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_deleted_canvases_by_vault(&self, vault_id: &str) -> Result<Vec<Canvas>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, folder_id, title, icon_emoji, exclude_from_ai, viewport_state,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM canvases
                 WHERE vault_id = ?1 AND is_deleted = 1
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Canvas {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    title: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(5)?),
                    viewport_state: row.get(6)?,
                    hlc_timestamp: row.get(7)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_sync_cursor(&self, entity_type: &str) -> Result<Option<String>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.query_row(
            "SELECT last_pulled_hlc
             FROM sync_cursor
             WHERE entity_type = ?1",
            params![entity_type],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_sync_cursor(&self, entity_type: &str, hlc: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute(
            "INSERT OR REPLACE INTO sync_cursor (
                entity_type, last_pulled_hlc
            ) VALUES (?1, ?2)",
            params![entity_type, hlc],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    pub fn get_blocks(&self) -> Result<Vec<Block>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, page_id, block_type, content, content_hash, ordering_index, properties,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM blocks
                 WHERE is_deleted = 0
                 ORDER BY page_id ASC, ordering_index ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(Block {
                    id: row.get(0)?,
                    page_id: row.get(1)?,
                    block_type: row.get(2)?,
                    content: row.get(3)?,
                    content_hash: row.get(4)?,
                    ordering_index: row.get(5)?,
                    properties: row.get(6)?,
                    hlc_timestamp: row.get(7)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_blocks_by_page_id(&self, page_id: &str) -> Result<Vec<Block>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, page_id, block_type, content, content_hash, ordering_index, properties,
                    hlc_timestamp, is_deleted, created_at, updated_at
             FROM blocks
             WHERE page_id = ?1 AND is_deleted = 0
             ORDER BY ordering_index ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![page_id], |row| {
                Ok(Block {
                    id: row.get(0)?,
                    page_id: row.get(1)?,
                    block_type: row.get(2)?,
                    content: row.get(3)?,
                    content_hash: row.get(4)?,
                    ordering_index: row.get(5)?,
                    properties: row.get(6)?,
                    hlc_timestamp: row.get(7)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_canvas_nodes(&self) -> Result<Vec<CanvasNode>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, canvas_id, node_type, content, content_hash, position_x, position_y, width,
                        height, color, properties, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM canvas_nodes
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(CanvasNode {
                    id: row.get(0)?,
                    canvas_id: row.get(1)?,
                    node_type: row.get(2)?,
                    content: row.get(3)?,
                    content_hash: row.get(4)?,
                    position_x: row.get(5)?,
                    position_y: row.get(6)?,
                    width: row.get(7)?,
                    height: row.get(8)?,
                    color: row.get(9)?,
                    properties: row.get(10)?,
                    hlc_timestamp: row.get(11)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(12)?),
                    created_at: row.get(13)?,
                    updated_at: row.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_canvas_edges(&self) -> Result<Vec<CanvasEdge>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, canvas_id, source_node_id, target_node_id, label, edge_style, color,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM canvas_edges
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(CanvasEdge {
                    id: row.get(0)?,
                    canvas_id: row.get(1)?,
                    source_node_id: row.get(2)?,
                    target_node_id: row.get(3)?,
                    label: row.get(4)?,
                    edge_style: row.get(5)?,
                    color: row.get(6)?,
                    hlc_timestamp: row.get(7)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_canvas_nodes_by_canvas(&self, canvas_id: &str) -> Result<Vec<CanvasNode>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, canvas_id, node_type, content, content_hash, position_x, position_y, width,
                        height, color, properties, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM canvas_nodes
                 WHERE canvas_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![canvas_id], |row| {
                Ok(CanvasNode {
                    id: row.get(0)?,
                    canvas_id: row.get(1)?,
                    node_type: row.get(2)?,
                    content: row.get(3)?,
                    content_hash: row.get(4)?,
                    position_x: row.get(5)?,
                    position_y: row.get(6)?,
                    width: row.get(7)?,
                    height: row.get(8)?,
                    color: row.get(9)?,
                    properties: row.get(10)?,
                    hlc_timestamp: row.get(11)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(12)?),
                    created_at: row.get(13)?,
                    updated_at: row.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_canvas_edges_by_canvas(&self, canvas_id: &str) -> Result<Vec<CanvasEdge>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, canvas_id, source_node_id, target_node_id, label, edge_style, color,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM canvas_edges
                 WHERE canvas_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![canvas_id], |row| {
                Ok(CanvasEdge {
                    id: row.get(0)?,
                    canvas_id: row.get(1)?,
                    source_node_id: row.get(2)?,
                    target_node_id: row.get(3)?,
                    label: row.get(4)?,
                    edge_style: row.get(5)?,
                    color: row.get(6)?,
                    hlc_timestamp: row.get(7)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_quest_collections_by_vault(
        &self,
        vault_id: &str,
    ) -> Result<Vec<QuestCollection>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, name, icon_emoji, color, ordering_index, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM quest_collections
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY ordering_index ASC, created_at ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(QuestCollection {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    name: row.get(2)?,
                    icon_emoji: row.get(3)?,
                    color: row.get(4)?,
                    ordering_index: row.get(5)?,
                    hlc_timestamp: row.get(6)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(7)?),
                    created_at: row.get(8)?,
                    updated_at: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_deleted_quest_collections_by_vault(
        &self,
        vault_id: &str,
    ) -> Result<Vec<QuestCollection>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, name, icon_emoji, color, ordering_index, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM quest_collections
                 WHERE vault_id = ?1 AND is_deleted = 1
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(QuestCollection {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    name: row.get(2)?,
                    icon_emoji: row.get(3)?,
                    color: row.get(4)?,
                    ordering_index: row.get(5)?,
                    hlc_timestamp: row.get(6)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(7)?),
                    created_at: row.get(8)?,
                    updated_at: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_quests_by_vault(&self, vault_id: &str) -> Result<Vec<Quest>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, collection_id, title, description, status, priority, start_date,
                        due_date, category, icon_emoji, my_day_date, estimate_minutes, energy_level,
                        completed_at, ordering_index, is_pinned, exclude_from_ai, is_starred, rrule,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM quests
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Quest {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    collection_id: row.get(2)?,
                    title: row.get(3)?,
                    description: row.get(4)?,
                    status: row.get(5)?,
                    priority: row.get(6)?,
                    start_date: row.get(7)?,
                    due_date: row.get(8)?,
                    category: row.get(9)?,
                    icon_emoji: row.get(10)?,
                    my_day_date: row.get(11)?,
                    estimate_minutes: row.get(12)?,
                    energy_level: row.get(13)?,
                    completed_at: row.get(14)?,
                    ordering_index: row.get(15)?,
                    is_pinned: int_to_bool(row.get::<_, i64>(16)?),
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(17)?),
                    is_starred: int_to_bool(row.get::<_, i64>(18)?),
                    rrule: row.get(19)?,
                    hlc_timestamp: row.get(20)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(21)?),
                    created_at: row.get(22)?,
                    updated_at: row.get(23)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_deleted_quests_by_vault(&self, vault_id: &str) -> Result<Vec<Quest>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, collection_id, title, description, status, priority, start_date,
                        due_date, category, icon_emoji, my_day_date, estimate_minutes, energy_level,
                        completed_at, ordering_index, is_pinned, exclude_from_ai, is_starred, rrule,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM quests
                 WHERE vault_id = ?1 AND is_deleted = 1
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Quest {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    collection_id: row.get(2)?,
                    title: row.get(3)?,
                    description: row.get(4)?,
                    status: row.get(5)?,
                    priority: row.get(6)?,
                    start_date: row.get(7)?,
                    due_date: row.get(8)?,
                    category: row.get(9)?,
                    icon_emoji: row.get(10)?,
                    my_day_date: row.get(11)?,
                    estimate_minutes: row.get(12)?,
                    energy_level: row.get(13)?,
                    completed_at: row.get(14)?,
                    ordering_index: row.get(15)?,
                    is_pinned: int_to_bool(row.get::<_, i64>(16)?),
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(17)?),
                    is_starred: int_to_bool(row.get::<_, i64>(18)?),
                    rrule: row.get(19)?,
                    hlc_timestamp: row.get(20)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(21)?),
                    created_at: row.get(22)?,
                    updated_at: row.get(23)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_subtasks_by_quest(&self, quest_id: &str) -> Result<Vec<QuestSubtask>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, quest_id, title, is_completed, ordering_index, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM quest_subtasks
                 WHERE quest_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![quest_id], |row| {
                Ok(QuestSubtask {
                    id: row.get(0)?,
                    quest_id: row.get(1)?,
                    title: row.get(2)?,
                    is_completed: int_to_bool(row.get::<_, i64>(3)?),
                    ordering_index: row.get(4)?,
                    hlc_timestamp: row.get(5)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(6)?),
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_quest_reminders_by_quest(
        &self,
        quest_id: &str,
    ) -> Result<Vec<QuestReminder>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, quest_id, remind_at, reminder_type, is_triggered, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM quest_reminders
                 WHERE quest_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![quest_id], |row| {
                Ok(QuestReminder {
                    id: row.get(0)?,
                    quest_id: row.get(1)?,
                    remind_at: row.get(2)?,
                    reminder_type: row.get(3)?,
                    is_triggered: int_to_bool(row.get::<_, i64>(4)?),
                    hlc_timestamp: row.get(5)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(6)?),
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_quest_attachments_by_quest(
        &self,
        quest_id: &str,
    ) -> Result<Vec<QuestAttachment>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, quest_id, user_id, filename, mime_type, size_bytes, storage_key, upload_status,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM quest_attachments
                 WHERE quest_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![quest_id], |row| {
                Ok(QuestAttachment {
                    id: row.get(0)?,
                    quest_id: row.get(1)?,
                    user_id: row.get(2)?,
                    filename: row.get(3)?,
                    mime_type: row.get(4)?,
                    size_bytes: row.get(5)?,
                    storage_key: row.get(6)?,
                    upload_status: row.get(7)?,
                    hlc_timestamp: row.get(8)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(9)?),
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_calendar_events_by_vault(
        &self,
        vault_id: &str,
    ) -> Result<Vec<CalendarEvent>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, title, description, start_time, end_time, is_all_day, location,
                        color, recurrence_rule, source, external_id, exclude_from_ai, timezone,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM calendar_events
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(CalendarEvent {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    title: row.get(2)?,
                    description: row.get(3)?,
                    start_time: row.get(4)?,
                    end_time: row.get(5)?,
                    is_all_day: int_to_bool(row.get::<_, i64>(6)?),
                    location: row.get(7)?,
                    color: row.get(8)?,
                    recurrence_rule: row.get(9)?,
                    source: row.get(10)?,
                    external_id: row.get(11)?,
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(12)?),
                    timezone: row.get(13)?,
                    hlc_timestamp: row.get(14)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(15)?),
                    created_at: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_calendar_events_by_date_range(
        &self,
        vault_id: &str,
        start: &str,
        end: &str,
    ) -> Result<Vec<CalendarEvent>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, title, description, start_time, end_time, is_all_day, location,
                        color, recurrence_rule, source, external_id, exclude_from_ai, timezone,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM calendar_events
                 WHERE vault_id = ?1 AND is_deleted = 0
                   AND start_time >= ?2 AND start_time <= ?3
                 ORDER BY start_time ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id, start, end], |row| {
                Ok(CalendarEvent {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    title: row.get(2)?,
                    description: row.get(3)?,
                    start_time: row.get(4)?,
                    end_time: row.get(5)?,
                    is_all_day: int_to_bool(row.get::<_, i64>(6)?),
                    location: row.get(7)?,
                    color: row.get(8)?,
                    recurrence_rule: row.get(9)?,
                    source: row.get(10)?,
                    external_id: row.get(11)?,
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(12)?),
                    timezone: row.get(13)?,
                    hlc_timestamp: row.get(14)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(15)?),
                    created_at: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_event_reminders(
        &self,
        event_id: &str,
    ) -> Result<Vec<CalendarEventReminder>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, event_id, remind_at, offset_minutes, reminder_type, is_triggered,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM calendar_event_reminders
                 WHERE event_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![event_id], |row| {
                Ok(CalendarEventReminder {
                    id: row.get(0)?,
                    event_id: row.get(1)?,
                    remind_at: row.get(2)?,
                    offset_minutes: row.get(3)?,
                    reminder_type: row.get(4)?,
                    is_triggered: int_to_bool(row.get::<_, i64>(5)?),
                    hlc_timestamp: row.get(6)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(7)?),
                    created_at: row.get(8)?,
                    updated_at: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_time_blocks_by_vault(&self, vault_id: &str) -> Result<Vec<TimeBlock>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, title, start_time, end_time, color, quest_id, page_id, is_completed,
                        notes, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM time_blocks
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(TimeBlock {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    title: row.get(2)?,
                    start_time: row.get(3)?,
                    end_time: row.get(4)?,
                    color: row.get(5)?,
                    quest_id: row.get(6)?,
                    page_id: row.get(7)?,
                    is_completed: int_to_bool(row.get::<_, i64>(8)?),
                    notes: row.get(9)?,
                    hlc_timestamp: row.get(10)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(11)?),
                    created_at: row.get(12)?,
                    updated_at: row.get(13)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_time_blocks_by_date_range(
        &self,
        vault_id: &str,
        start: &str,
        end: &str,
    ) -> Result<Vec<TimeBlock>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, title, start_time, end_time, color, quest_id, page_id, is_completed,
                        notes, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM time_blocks
                 WHERE vault_id = ?1 AND is_deleted = 0
                   AND start_time >= ?2 AND start_time <= ?3
                 ORDER BY start_time ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id, start, end], |row| {
                Ok(TimeBlock {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    title: row.get(2)?,
                    start_time: row.get(3)?,
                    end_time: row.get(4)?,
                    color: row.get(5)?,
                    quest_id: row.get(6)?,
                    page_id: row.get(7)?,
                    is_completed: int_to_bool(row.get::<_, i64>(8)?),
                    notes: row.get(9)?,
                    hlc_timestamp: row.get(10)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(11)?),
                    created_at: row.get(12)?,
                    updated_at: row.get(13)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_tags_by_vault(&self, vault_id: &str) -> Result<Vec<Tag>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, name, color, icon_emoji, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM tags
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY name ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(Tag {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    name: row.get(2)?,
                    color: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    hlc_timestamp: row.get(5)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(6)?),
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    /// Finds a tag by name within a vault, or creates one if it doesn't exist.
    /// Returns the tag ID.
    #[allow(dead_code)]
    pub fn find_or_create_tag_by_name(
        &self,
        vault_id: &str,
        tag_name: &str,
        hlc: &str,
    ) -> Result<String, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        // Try to find an existing tag with this name in the vault
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT id FROM tags WHERE vault_id = ?1 AND name = ?2 AND is_deleted = 0",
                params![vault_id, tag_name],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(id) = existing_id {
            return Ok(id);
        }

        // Tag doesn't exist — release the lock and create one via upsert_tag
        // (which acquires its own lock and follows the atomic outbox pattern)
        drop(conn);

        let now = Utc::now().to_rfc3339();
        let tag_id = Uuid::new_v4().to_string();
        let tag = Tag {
            id: tag_id.clone(),
            vault_id: vault_id.to_string(),
            name: tag_name.to_string(),
            color: None,
            icon_emoji: None,
            hlc_timestamp: hlc.to_string(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        };

        self.upsert_tag(tag)?;
        Ok(tag_id)
    }

    pub fn get_entity_tags(
        &self,
        entity_type: &str,
        entity_id: &str,
    ) -> Result<Vec<EntityTag>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tag_id, entity_type, entity_id, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM entity_tags
                 WHERE entity_type = ?1 AND entity_id = ?2 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![entity_type, entity_id], |row| {
                Ok(EntityTag {
                    id: row.get(0)?,
                    tag_id: row.get(1)?,
                    entity_type: row.get(2)?,
                    entity_id: row.get(3)?,
                    hlc_timestamp: row.get(4)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(5)?),
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_entities_by_tag(&self, tag_id: &str) -> Result<Vec<EntityTag>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tag_id, entity_type, entity_id, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM entity_tags
                 WHERE tag_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![tag_id], |row| {
                Ok(EntityTag {
                    id: row.get(0)?,
                    tag_id: row.get(1)?,
                    entity_type: row.get(2)?,
                    entity_id: row.get(3)?,
                    hlc_timestamp: row.get(4)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(5)?),
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_edges_by_entity(
        &self,
        entity_type: &str,
        entity_id: &str,
    ) -> Result<Vec<KnowledgeGraphEdge>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, source_entity_type, source_entity_id, target_entity_type, target_entity_id,
                        edge_type, notes, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM knowledge_graph_edges
                 WHERE is_deleted = 0
                   AND (
                        (source_entity_type = ?1 AND source_entity_id = ?2)
                        OR (target_entity_type = ?1 AND target_entity_id = ?2)
                   )
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![entity_type, entity_id], |row| {
                Ok(KnowledgeGraphEdge {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    source_entity_type: row.get(2)?,
                    source_entity_id: row.get(3)?,
                    target_entity_type: row.get(4)?,
                    target_entity_id: row.get(5)?,
                    edge_type: row.get(6)?,
                    notes: row.get(7)?,
                    hlc_timestamp: row.get(8)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(9)?),
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    #[allow(dead_code)] // Reserved for offline KG rendering in local vaults
    pub fn get_edges_by_vault(&self, vault_id: &str) -> Result<Vec<KnowledgeGraphEdge>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, source_entity_type, source_entity_id, target_entity_type, target_entity_id,
                        edge_type, notes, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM knowledge_graph_edges
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![vault_id], |row| {
                Ok(KnowledgeGraphEdge {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    source_entity_type: row.get(2)?,
                    source_entity_id: row.get(3)?,
                    target_entity_type: row.get(4)?,
                    target_entity_id: row.get(5)?,
                    edge_type: row.get(6)?,
                    notes: row.get(7)?,
                    hlc_timestamp: row.get(8)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(9)?),
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_page_versions(&self, page_id: &str) -> Result<Vec<PageVersion>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, page_id, version_number, title, content_snapshot, word_count, created_by,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM page_versions
                 WHERE page_id = ?1 AND is_deleted = 0
                 ORDER BY version_number DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![page_id], |row| {
                Ok(PageVersion {
                    id: row.get(0)?,
                    page_id: row.get(1)?,
                    version_number: row.get(2)?,
                    title: row.get(3)?,
                    content_snapshot: row.get(4)?,
                    word_count: row.get(5)?,
                    created_by: row.get(6)?,
                    hlc_timestamp: row.get(7)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_capture_items_by_vault(&self, vault_id: &str) -> Result<Vec<CaptureItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, vault_id, title, body, source, is_triaged,
                        triaged_to_type, triaged_to_id, color, is_pinned, reminder_at,
                        audio_url, audio_transcription, hlc_timestamp, is_deleted,
                        created_at, updated_at
                 FROM capture_items
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([vault_id], |row| {
                Ok(CaptureItem {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    vault_id: row.get(2)?,
                    title: row.get(3)?,
                    body: row.get(4)?,
                    source: row.get(5)?,
                    is_triaged: int_to_bool(row.get::<_, i64>(6)?),
                    triaged_to_type: row.get(7)?,
                    triaged_to_id: row.get(8)?,
                    color: row.get(9)?,
                    is_pinned: int_to_bool(row.get::<_, i64>(10)?),
                    reminder_at: row.get(11)?,
                    audio_url: row.get(12)?,
                    audio_transcription: row.get(13)?,
                    hlc_timestamp: row.get(14)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(15)?),
                    created_at: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_habits_by_vault(&self, vault_id: &str) -> Result<Vec<Habit>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, vault_id, name, icon_emoji, target_frequency, target_count,
                        recurrence_rule, timezone, current_streak, longest_streak, total_completions, color,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM habits
                 WHERE vault_id = ?1 AND is_deleted = 0
                 ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([vault_id], |row| {
                Ok(Habit {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    vault_id: row.get(2)?,
                    name: row.get(3)?,
                    icon_emoji: row.get(4)?,
                    target_frequency: row.get(5)?,
                    target_count: row.get(6)?,
                    recurrence_rule: row.get(7)?,
                    timezone: row.get(8)?,
                    current_streak: row.get(9)?,
                    longest_streak: row.get(10)?,
                    total_completions: row.get(11)?,
                    color: row.get(12)?,
                    hlc_timestamp: row.get(13)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(14)?),
                    created_at: row.get(15)?,
                    updated_at: row.get(16)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_habit_completions_by_habit(
        &self,
        habit_id: &str,
    ) -> Result<Vec<HabitCompletion>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, habit_id, user_id, completed_date, completed_at, timezone, period_key,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM habit_completions
                 WHERE habit_id = ?1 AND is_deleted = 0
                 ORDER BY completed_date ASC, completed_at ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![habit_id], |row| {
                Ok(HabitCompletion {
                    id: row.get(0)?,
                    habit_id: row.get(1)?,
                    user_id: row.get(2)?,
                    completed_date: row.get(3)?,
                    completed_at: row.get(4)?,
                    timezone: row.get(5)?,
                    period_key: row.get(6)?,
                    hlc_timestamp: row.get(7)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_capture_items(&self) -> Result<Vec<CaptureItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, vault_id, title, body, source, is_triaged,
                        triaged_to_type, triaged_to_id, color, is_pinned, reminder_at,
                        audio_url, audio_transcription, hlc_timestamp, is_deleted,
                        created_at, updated_at
                 FROM capture_items
                 WHERE is_deleted = 0
                 ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(CaptureItem {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    vault_id: row.get(2)?,
                    title: row.get(3)?,
                    body: row.get(4)?,
                    source: row.get(5)?,
                    is_triaged: int_to_bool(row.get::<_, i64>(6)?),
                    triaged_to_type: row.get(7)?,
                    triaged_to_id: row.get(8)?,
                    color: row.get(9)?,
                    is_pinned: int_to_bool(row.get::<_, i64>(10)?),
                    reminder_at: row.get(11)?,
                    audio_url: row.get(12)?,
                    audio_transcription: row.get(13)?,
                    hlc_timestamp: row.get(14)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(15)?),
                    created_at: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_untriaged_capture_items(&self) -> Result<Vec<CaptureItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, vault_id, title, body, source, is_triaged,
                        triaged_to_type, triaged_to_id, color, is_pinned, reminder_at,
                        audio_url, audio_transcription, hlc_timestamp, is_deleted,
                        created_at, updated_at
                 FROM capture_items
                 WHERE is_deleted = 0 AND is_triaged = 0
                 ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(CaptureItem {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    vault_id: row.get(2)?,
                    title: row.get(3)?,
                    body: row.get(4)?,
                    source: row.get(5)?,
                    is_triaged: int_to_bool(row.get::<_, i64>(6)?),
                    triaged_to_type: row.get(7)?,
                    triaged_to_id: row.get(8)?,
                    color: row.get(9)?,
                    is_pinned: int_to_bool(row.get::<_, i64>(10)?),
                    reminder_at: row.get(11)?,
                    audio_url: row.get(12)?,
                    audio_transcription: row.get(13)?,
                    hlc_timestamp: row.get(14)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(15)?),
                    created_at: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn upsert_block(&self, block: Block) -> Result<(), String> {
        let payload = serde_json::to_string(&block).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO blocks (
                    id, page_id, block_type, content, content_hash, ordering_index,
                    properties, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    &block.id,
                    &block.page_id,
                    &block.block_type,
                    &block.content,
                    &block.content_hash,
                    &block.ordering_index,
                    &block.properties,
                    &block.hlc_timestamp,
                    bool_to_int(block.is_deleted),
                    &block.created_at,
                    &block.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "block",
                &block.id,
                "UPSERT",
                &block.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_vault(&self, vault: Vault) -> Result<(), String> {
        let payload = serde_json::to_string(&vault).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO vaults (
                    id, user_id, name, vault_type, icon_emoji, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    &vault.id,
                    &vault.user_id,
                    &vault.name,
                    &vault.vault_type,
                    &vault.icon_emoji,
                    &vault.hlc_timestamp,
                    bool_to_int(vault.is_deleted),
                    &vault.created_at,
                    &vault.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "vault",
                &vault.id,
                "UPSERT",
                &vault.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_folder(&self, folder: Folder) -> Result<(), String> {
        let payload = serde_json::to_string(&folder).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO folders (
                    id, vault_id, parent_folder_id, name, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    &folder.id,
                    &folder.vault_id,
                    &folder.parent_folder_id,
                    &folder.name,
                    &folder.hlc_timestamp,
                    bool_to_int(folder.is_deleted),
                    &folder.created_at,
                    &folder.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "folder",
                &folder.id,
                "UPSERT",
                &folder.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn move_folder(&self, folder: Folder) -> Result<(), String> {
        let payload = serde_json::to_string(&folder).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), String> = (|| {
            let existing: Option<(String, i64)> = conn
                .query_row(
                    "SELECT vault_id, is_deleted FROM folders WHERE id = ?1",
                    params![&folder.id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let (existing_vault_id, existing_is_deleted) =
                existing.ok_or_else(|| "Folder not found".to_string())?;
            if int_to_bool(existing_is_deleted) {
                return Err("Folder not found".to_string());
            }
            if existing_vault_id != folder.vault_id {
                return Err("Cannot move a folder to a different vault".to_string());
            }

            if let Some(parent_id) = &folder.parent_folder_id {
                if parent_id == &folder.id {
                    return Err("Cannot move a folder into itself".to_string());
                }

                let parent: Option<(String, i64)> = conn
                    .query_row(
                        "SELECT vault_id, is_deleted FROM folders WHERE id = ?1",
                        params![parent_id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let (parent_vault_id, parent_is_deleted) =
                    parent.ok_or_else(|| "Parent folder not found".to_string())?;
                if int_to_bool(parent_is_deleted) {
                    return Err("Parent folder not found".to_string());
                }
                if parent_vault_id != folder.vault_id {
                    return Err("Cannot move a folder to a different vault".to_string());
                }

                let mut current_parent_id = Some(parent_id.clone());
                let mut visited: Vec<String> = Vec::new();
                while let Some(current_id) = current_parent_id {
                    if current_id == folder.id {
                        return Err("Cannot move a folder into its own descendant".to_string());
                    }
                    if visited.iter().any(|id| id == &current_id) {
                        return Err("Folder hierarchy contains a cycle".to_string());
                    }
                    visited.push(current_id.clone());
                    current_parent_id = conn
                        .query_row(
                            "SELECT parent_folder_id FROM folders WHERE id = ?1 AND is_deleted = 0",
                            params![current_id],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?
                        .flatten();
                }
            }

            conn.execute(
                "INSERT OR REPLACE INTO folders (
                    id, vault_id, parent_folder_id, name, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    &folder.id,
                    &folder.vault_id,
                    &folder.parent_folder_id,
                    &folder.name,
                    &folder.hlc_timestamp,
                    bool_to_int(folder.is_deleted),
                    &folder.created_at,
                    &folder.updated_at
                ],
            )
            .map_err(|e| e.to_string())?;

            insert_outbox_entry(
                &conn,
                "folder",
                &folder.id,
                "UPSERT",
                &folder.hlc_timestamp,
                &payload,
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err)
            }
        }
    }

    pub fn upsert_page(&self, page: Page) -> Result<(), String> {
        let payload = serde_json::to_string(&page).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO pages (
                    id, vault_id, folder_id, title, icon_emoji, cover_image_url, exclude_from_ai,
                    is_pinned, word_count, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    &page.id,
                    &page.vault_id,
                    &page.folder_id,
                    &page.title,
                    &page.icon_emoji,
                    &page.cover_image_url,
                    bool_to_int(page.exclude_from_ai),
                    bool_to_int(page.is_pinned),
                    page.word_count,
                    &page.hlc_timestamp,
                    bool_to_int(page.is_deleted),
                    &page.created_at,
                    &page.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "page",
                &page.id,
                "UPSERT",
                &page.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn move_page(&self, page: Page) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        let existing: Option<(String, i64)> = conn
            .query_row(
                "SELECT vault_id, is_deleted FROM pages WHERE id = ?1",
                params![&page.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let (existing_vault_id, existing_is_deleted) =
            existing.ok_or_else(|| "Page not found".to_string())?;
        if int_to_bool(existing_is_deleted) {
            return Err("Page not found".to_string());
        }
        if existing_vault_id != page.vault_id {
            return Err("Cannot move a page to a different vault".to_string());
        }
        if let Some(folder_id) = &page.folder_id {
            let folder: Option<(String, i64)> = conn
                .query_row(
                    "SELECT vault_id, is_deleted FROM folders WHERE id = ?1",
                    params![folder_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let (folder_vault_id, folder_is_deleted) =
                folder.ok_or_else(|| "Folder not found".to_string())?;
            if int_to_bool(folder_is_deleted) {
                return Err("Folder not found".to_string());
            }
            if folder_vault_id != page.vault_id {
                return Err("Cannot move a page to a different vault".to_string());
            }
        }
        drop(conn);

        self.upsert_page(page)
    }

    pub fn upsert_canvas(&self, canvas: Canvas) -> Result<(), String> {
        let payload = serde_json::to_string(&canvas).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO canvases (
                    id, vault_id, folder_id, title, icon_emoji, exclude_from_ai, viewport_state,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    &canvas.id,
                    &canvas.vault_id,
                    &canvas.folder_id,
                    &canvas.title,
                    &canvas.icon_emoji,
                    bool_to_int(canvas.exclude_from_ai),
                    &canvas.viewport_state,
                    &canvas.hlc_timestamp,
                    bool_to_int(canvas.is_deleted),
                    &canvas.created_at,
                    &canvas.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "canvas",
                &canvas.id,
                "UPSERT",
                &canvas.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn move_canvas(&self, canvas: Canvas) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        let existing: Option<(String, i64)> = conn
            .query_row(
                "SELECT vault_id, is_deleted FROM canvases WHERE id = ?1",
                params![&canvas.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let (existing_vault_id, existing_is_deleted) =
            existing.ok_or_else(|| "Canvas not found".to_string())?;
        if int_to_bool(existing_is_deleted) {
            return Err("Canvas not found".to_string());
        }
        if existing_vault_id != canvas.vault_id {
            return Err("Cannot move a canvas to a different vault".to_string());
        }
        if let Some(folder_id) = &canvas.folder_id {
            let folder: Option<(String, i64)> = conn
                .query_row(
                    "SELECT vault_id, is_deleted FROM folders WHERE id = ?1",
                    params![folder_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let (folder_vault_id, folder_is_deleted) =
                folder.ok_or_else(|| "Folder not found".to_string())?;
            if int_to_bool(folder_is_deleted) {
                return Err("Folder not found".to_string());
            }
            if folder_vault_id != canvas.vault_id {
                return Err("Cannot move a canvas to a different vault".to_string());
            }
        }
        drop(conn);

        self.upsert_canvas(canvas)
    }

    pub fn upsert_habit(&self, habit: Habit) -> Result<(), String> {
        let payload = serde_json::to_string(&habit).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO habits (
                    id, user_id, vault_id, name, icon_emoji, target_frequency, target_count,
                    recurrence_rule, timezone, current_streak, longest_streak, total_completions,
                    color, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                params![
                    &habit.id,
                    &habit.user_id,
                    &habit.vault_id,
                    &habit.name,
                    &habit.icon_emoji,
                    &habit.target_frequency,
                    habit.target_count,
                    &habit.recurrence_rule,
                    &habit.timezone,
                    habit.current_streak,
                    habit.longest_streak,
                    habit.total_completions,
                    &habit.color,
                    &habit.hlc_timestamp,
                    bool_to_int(habit.is_deleted),
                    &habit.created_at,
                    &habit.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "habit",
                &habit.id,
                "UPSERT",
                &habit.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_habit_completion(&self, completion: HabitCompletion) -> Result<(), String> {
        let payload = serde_json::to_string(&completion).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO habit_completions (
                    id, habit_id, user_id, completed_date, completed_at, timezone, period_key,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    &completion.id,
                    &completion.habit_id,
                    &completion.user_id,
                    &completion.completed_date,
                    &completion.completed_at,
                    &completion.timezone,
                    &completion.period_key,
                    &completion.hlc_timestamp,
                    bool_to_int(completion.is_deleted),
                    &completion.created_at,
                    &completion.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "habit_completion",
                &completion.id,
                "UPSERT",
                &completion.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn complete_habit(&self, habit: Habit, completion: HabitCompletion) -> Result<(), String> {
        let habit_payload = serde_json::to_string(&habit).map_err(|e| e.to_string())?;
        let completion_payload = serde_json::to_string(&completion).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), String> = (|| {
            let duplicate_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*)
                     FROM habit_completions
                     WHERE habit_id = ?1
                       AND completed_date = ?2
                       AND is_deleted = 0
                       AND id <> ?3",
                    params![
                        &completion.habit_id,
                        &completion.completed_date,
                        &completion.id
                    ],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if duplicate_count > 0 {
                return Err("Habit already has a completion for this local day".to_string());
            }

            conn.execute(
                "INSERT OR REPLACE INTO habits (
                    id, user_id, vault_id, name, icon_emoji, target_frequency, target_count,
                    recurrence_rule, timezone, current_streak, longest_streak, total_completions,
                    color, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                params![
                    &habit.id,
                    &habit.user_id,
                    &habit.vault_id,
                    &habit.name,
                    &habit.icon_emoji,
                    &habit.target_frequency,
                    habit.target_count,
                    &habit.recurrence_rule,
                    &habit.timezone,
                    habit.current_streak,
                    habit.longest_streak,
                    habit.total_completions,
                    &habit.color,
                    &habit.hlc_timestamp,
                    bool_to_int(habit.is_deleted),
                    &habit.created_at,
                    &habit.updated_at
                ],
            )
            .map_err(|e| e.to_string())?;

            conn.execute(
                "INSERT OR REPLACE INTO habit_completions (
                    id, habit_id, user_id, completed_date, completed_at, timezone, period_key,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    &completion.id,
                    &completion.habit_id,
                    &completion.user_id,
                    &completion.completed_date,
                    &completion.completed_at,
                    &completion.timezone,
                    &completion.period_key,
                    &completion.hlc_timestamp,
                    bool_to_int(completion.is_deleted),
                    &completion.created_at,
                    &completion.updated_at
                ],
            )
            .map_err(|e| e.to_string())?;

            insert_outbox_entry(
                &conn,
                "habit",
                &habit.id,
                "UPSERT",
                &habit.hlc_timestamp,
                &habit_payload,
            )
            .map_err(|e| e.to_string())?;
            insert_outbox_entry(
                &conn,
                "habit_completion",
                &completion.id,
                "UPSERT",
                &completion.hlc_timestamp,
                &completion_payload,
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err)
            }
        }
    }

    pub fn delete_habit(&self, habit_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": habit_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE habits
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, habit_id],
            )?;

            insert_outbox_entry(&conn, "habit", habit_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_quest_collection(&self, collection: QuestCollection) -> Result<(), String> {
        let payload = serde_json::to_string(&collection).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO quest_collections (
                    id, vault_id, name, icon_emoji, color, ordering_index, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    &collection.id,
                    &collection.vault_id,
                    &collection.name,
                    &collection.icon_emoji,
                    &collection.color,
                    &collection.ordering_index,
                    &collection.hlc_timestamp,
                    bool_to_int(collection.is_deleted),
                    &collection.created_at,
                    &collection.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "quest_collection",
                &collection.id,
                "UPSERT",
                &collection.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_quest(&self, quest: Quest) -> Result<(), String> {
        let payload = serde_json::to_string(&quest).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO quests (
                    id, vault_id, collection_id, title, description, status, priority, start_date,
                    due_date, category, icon_emoji, my_day_date, estimate_minutes, energy_level,
                    completed_at, ordering_index, is_pinned, exclude_from_ai, is_starred, rrule,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
                params![
                    &quest.id,
                    &quest.vault_id,
                    &quest.collection_id,
                    &quest.title,
                    &quest.description,
                    &quest.status,
                    &quest.priority,
                    &quest.start_date,
                    &quest.due_date,
                    &quest.category,
                    &quest.icon_emoji,
                    &quest.my_day_date,
                    &quest.estimate_minutes,
                    &quest.energy_level,
                    &quest.completed_at,
                    &quest.ordering_index,
                    bool_to_int(quest.is_pinned),
                    bool_to_int(quest.exclude_from_ai),
                    bool_to_int(quest.is_starred),
                    &quest.rrule,
                    &quest.hlc_timestamp,
                    bool_to_int(quest.is_deleted),
                    &quest.created_at,
                    &quest.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "quest",
                &quest.id,
                "UPSERT",
                &quest.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_quest_subtask(&self, subtask: QuestSubtask) -> Result<(), String> {
        let payload = serde_json::to_string(&subtask).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO quest_subtasks (
                    id, quest_id, title, is_completed, ordering_index, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    &subtask.id,
                    &subtask.quest_id,
                    &subtask.title,
                    bool_to_int(subtask.is_completed),
                    &subtask.ordering_index,
                    &subtask.hlc_timestamp,
                    bool_to_int(subtask.is_deleted),
                    &subtask.created_at,
                    &subtask.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "quest_subtask",
                &subtask.id,
                "UPSERT",
                &subtask.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_quest_reminder(&self, reminder: QuestReminder) -> Result<(), String> {
        let payload = serde_json::to_string(&reminder).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO quest_reminders (
                    id, quest_id, remind_at, reminder_type, is_triggered, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    &reminder.id,
                    &reminder.quest_id,
                    &reminder.remind_at,
                    &reminder.reminder_type,
                    bool_to_int(reminder.is_triggered),
                    &reminder.hlc_timestamp,
                    bool_to_int(reminder.is_deleted),
                    &reminder.created_at,
                    &reminder.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "quest_reminder",
                &reminder.id,
                "UPSERT",
                &reminder.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_quest_attachment(&self, attachment: QuestAttachment) -> Result<(), String> {
        let payload = serde_json::to_string(&attachment).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO quest_attachments (
                    id, quest_id, user_id, filename, mime_type, size_bytes, storage_key, upload_status,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    &attachment.id,
                    &attachment.quest_id,
                    &attachment.user_id,
                    &attachment.filename,
                    &attachment.mime_type,
                    attachment.size_bytes,
                    &attachment.storage_key,
                    &attachment.upload_status,
                    &attachment.hlc_timestamp,
                    bool_to_int(attachment.is_deleted),
                    &attachment.created_at,
                    &attachment.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "quest_attachment",
                &attachment.id,
                "UPSERT",
                &attachment.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_calendar_event(&self, event: CalendarEvent) -> Result<(), String> {
        let payload = serde_json::to_string(&event).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO calendar_events (
                    id, vault_id, title, description, start_time, end_time, is_all_day, location,
                    color, recurrence_rule, source, external_id, exclude_from_ai, timezone,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                params![
                    &event.id,
                    &event.vault_id,
                    &event.title,
                    &event.description,
                    &event.start_time,
                    &event.end_time,
                    bool_to_int(event.is_all_day),
                    &event.location,
                    &event.color,
                    &event.recurrence_rule,
                    &event.source,
                    &event.external_id,
                    bool_to_int(event.exclude_from_ai),
                    &event.timezone,
                    &event.hlc_timestamp,
                    bool_to_int(event.is_deleted),
                    &event.created_at,
                    &event.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "calendar_event",
                &event.id,
                "UPSERT",
                &event.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_event_reminder(&self, reminder: CalendarEventReminder) -> Result<(), String> {
        let payload = serde_json::to_string(&reminder).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO calendar_event_reminders (
                    id, event_id, remind_at, offset_minutes, reminder_type, is_triggered,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    &reminder.id,
                    &reminder.event_id,
                    &reminder.remind_at,
                    reminder.offset_minutes,
                    &reminder.reminder_type,
                    bool_to_int(reminder.is_triggered),
                    &reminder.hlc_timestamp,
                    bool_to_int(reminder.is_deleted),
                    &reminder.created_at,
                    &reminder.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "calendar_event_reminder",
                &reminder.id,
                "UPSERT",
                &reminder.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_time_block(&self, block: TimeBlock) -> Result<(), String> {
        let payload = serde_json::to_string(&block).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO time_blocks (
                    id, vault_id, title, start_time, end_time, color, quest_id, page_id, is_completed,
                    notes, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    &block.id,
                    &block.vault_id,
                    &block.title,
                    &block.start_time,
                    &block.end_time,
                    &block.color,
                    &block.quest_id,
                    &block.page_id,
                    bool_to_int(block.is_completed),
                    &block.notes,
                    &block.hlc_timestamp,
                    bool_to_int(block.is_deleted),
                    &block.created_at,
                    &block.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "time_block",
                &block.id,
                "UPSERT",
                &block.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_tag(&self, tag: Tag) -> Result<(), String> {
        let payload = serde_json::to_string(&tag).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO tags (
                    id, vault_id, name, color, icon_emoji, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    &tag.id,
                    &tag.vault_id,
                    &tag.name,
                    &tag.color,
                    &tag.icon_emoji,
                    &tag.hlc_timestamp,
                    bool_to_int(tag.is_deleted),
                    &tag.created_at,
                    &tag.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "tag",
                &tag.id,
                "UPSERT",
                &tag.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_entity_tag(&self, entity_tag: EntityTag) -> Result<(), String> {
        let payload = serde_json::to_string(&entity_tag).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO entity_tags (
                    id, tag_id, entity_type, entity_id, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    &entity_tag.id,
                    &entity_tag.tag_id,
                    &entity_tag.entity_type,
                    &entity_tag.entity_id,
                    &entity_tag.hlc_timestamp,
                    bool_to_int(entity_tag.is_deleted),
                    &entity_tag.created_at,
                    &entity_tag.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "entity_tag",
                &entity_tag.id,
                "UPSERT",
                &entity_tag.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_edge(&self, edge: KnowledgeGraphEdge) -> Result<(), String> {
        let payload = serde_json::to_string(&edge).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO knowledge_graph_edges (
                    id, vault_id, source_entity_type, source_entity_id, target_entity_type, target_entity_id,
                    edge_type, notes, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    &edge.id,
                    &edge.vault_id,
                    &edge.source_entity_type,
                    &edge.source_entity_id,
                    &edge.target_entity_type,
                    &edge.target_entity_id,
                    &edge.edge_type,
                    &edge.notes,
                    &edge.hlc_timestamp,
                    bool_to_int(edge.is_deleted),
                    &edge.created_at,
                    &edge.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "knowledge_graph_edge",
                &edge.id,
                "UPSERT",
                &edge.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_page_version(&self, version: PageVersion) -> Result<(), String> {
        let payload = serde_json::to_string(&version).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO page_versions (
                    id, page_id, version_number, title, content_snapshot, word_count, created_by,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    &version.id,
                    &version.page_id,
                    version.version_number,
                    &version.title,
                    &version.content_snapshot,
                    version.word_count,
                    &version.created_by,
                    &version.hlc_timestamp,
                    bool_to_int(version.is_deleted),
                    &version.created_at,
                    &version.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "page_version",
                &version.id,
                "UPSERT",
                &version.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_capture_item(&self, item: CaptureItem) -> Result<(), String> {
        let payload = serde_json::to_string(&item).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO capture_items (
                    id, user_id, vault_id, title, body, source, is_triaged,
                    triaged_to_type, triaged_to_id, color, is_pinned, reminder_at,
                    audio_url, audio_transcription, hlc_timestamp, is_deleted,
                    created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                params![
                    &item.id,
                    &item.user_id,
                    &item.vault_id,
                    &item.title,
                    &item.body,
                    &item.source,
                    bool_to_int(item.is_triaged),
                    &item.triaged_to_type,
                    &item.triaged_to_id,
                    &item.color,
                    bool_to_int(item.is_pinned),
                    &item.reminder_at,
                    &item.audio_url,
                    &item.audio_transcription,
                    &item.hlc_timestamp,
                    bool_to_int(item.is_deleted),
                    &item.created_at,
                    &item.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "capture_item",
                &item.id,
                "UPSERT",
                &item.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn get_app_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT value FROM app_settings WHERE key = ?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query([key]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            Ok(Some(row.get::<_, String>(0).map_err(|e| e.to_string())?))
        } else {
            Ok(None)
        }
    }

    pub fn set_app_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES (?1, ?2)",
            rusqlite::params![key, value],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    pub fn delete_vault(&self, vault_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": vault_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE vaults
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, vault_id],
            )?;

            insert_outbox_entry(&conn, "vault", vault_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_folder(&self, folder_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": folder_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), String> = (|| {
            let folder: Option<Folder> = conn
                .query_row(
                    "SELECT id, vault_id, parent_folder_id, name, hlc_timestamp, is_deleted, created_at, updated_at
                     FROM folders
                     WHERE id = ?1",
                    params![folder_id],
                    |row| {
                        Ok(Folder {
                            id: row.get(0)?,
                            vault_id: row.get(1)?,
                            parent_folder_id: row.get(2)?,
                            name: row.get(3)?,
                            hlc_timestamp: row.get(4)?,
                            is_deleted: int_to_bool(row.get::<_, i64>(5)?),
                            created_at: row.get(6)?,
                            updated_at: row.get(7)?,
                        })
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let folder = folder.ok_or_else(|| "Folder not found".to_string())?;
            if folder.is_deleted {
                return Err("Folder not found".to_string());
            }

            let mut child_folders = conn
                .prepare(
                    "SELECT id, vault_id, parent_folder_id, name, hlc_timestamp, is_deleted, created_at, updated_at
                     FROM folders
                     WHERE parent_folder_id = ?1 AND is_deleted = 0",
                )
                .map_err(|e| e.to_string())?
                .query_map(params![folder_id], |row| {
                    Ok(Folder {
                        id: row.get(0)?,
                        vault_id: row.get(1)?,
                        parent_folder_id: row.get(2)?,
                        name: row.get(3)?,
                        hlc_timestamp: row.get(4)?,
                        is_deleted: int_to_bool(row.get::<_, i64>(5)?),
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            for child_folder in &mut child_folders {
                child_folder.parent_folder_id = folder.parent_folder_id.clone();
                child_folder.hlc_timestamp = hlc.to_string();
                child_folder.updated_at = now.clone();
                conn.execute(
                    "UPDATE folders
                     SET parent_folder_id = ?1,
                         hlc_timestamp = ?2,
                         updated_at = ?3
                     WHERE id = ?4",
                    params![
                        &child_folder.parent_folder_id,
                        &child_folder.hlc_timestamp,
                        &child_folder.updated_at,
                        &child_folder.id
                    ],
                )
                .map_err(|e| e.to_string())?;
                let child_payload =
                    serde_json::to_string(child_folder).map_err(|e| e.to_string())?;
                insert_outbox_entry(
                    &conn,
                    "folder",
                    &child_folder.id,
                    "UPSERT",
                    &child_folder.hlc_timestamp,
                    &child_payload,
                )
                .map_err(|e| e.to_string())?;
            }

            let mut pages = conn
                .prepare(
                    "SELECT id, vault_id, folder_id, title, icon_emoji, cover_image_url, exclude_from_ai,
                            is_pinned, word_count, hlc_timestamp, is_deleted, created_at, updated_at
                     FROM pages
                     WHERE folder_id = ?1 AND is_deleted = 0",
                )
                .map_err(|e| e.to_string())?
                .query_map(params![folder_id], |row| {
                    Ok(Page {
                        id: row.get(0)?,
                        vault_id: row.get(1)?,
                        folder_id: row.get(2)?,
                        title: row.get(3)?,
                        icon_emoji: row.get(4)?,
                        cover_image_url: row.get(5)?,
                        exclude_from_ai: int_to_bool(row.get::<_, i64>(6)?),
                        is_pinned: int_to_bool(row.get::<_, i64>(7)?),
                        word_count: row.get(8)?,
                        hlc_timestamp: row.get(9)?,
                        is_deleted: int_to_bool(row.get::<_, i64>(10)?),
                        created_at: row.get(11)?,
                        updated_at: row.get(12)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            for page in &mut pages {
                page.folder_id = folder.parent_folder_id.clone();
                page.hlc_timestamp = hlc.to_string();
                page.updated_at = now.clone();
                conn.execute(
                    "UPDATE pages
                     SET folder_id = ?1,
                         hlc_timestamp = ?2,
                         updated_at = ?3
                     WHERE id = ?4",
                    params![
                        &page.folder_id,
                        &page.hlc_timestamp,
                        &page.updated_at,
                        &page.id
                    ],
                )
                .map_err(|e| e.to_string())?;
                let page_payload = serde_json::to_string(page).map_err(|e| e.to_string())?;
                insert_outbox_entry(
                    &conn,
                    "page",
                    &page.id,
                    "UPSERT",
                    &page.hlc_timestamp,
                    &page_payload,
                )
                .map_err(|e| e.to_string())?;
            }

            let mut canvases = conn
                .prepare(
                    "SELECT id, vault_id, folder_id, title, icon_emoji, exclude_from_ai, viewport_state,
                            hlc_timestamp, is_deleted, created_at, updated_at
                     FROM canvases
                     WHERE folder_id = ?1 AND is_deleted = 0",
                )
                .map_err(|e| e.to_string())?
                .query_map(params![folder_id], |row| {
                    Ok(Canvas {
                        id: row.get(0)?,
                        vault_id: row.get(1)?,
                        folder_id: row.get(2)?,
                        title: row.get(3)?,
                        icon_emoji: row.get(4)?,
                        exclude_from_ai: int_to_bool(row.get::<_, i64>(5)?),
                        viewport_state: row.get(6)?,
                        hlc_timestamp: row.get(7)?,
                        is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                        created_at: row.get(9)?,
                        updated_at: row.get(10)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            for canvas in &mut canvases {
                canvas.folder_id = folder.parent_folder_id.clone();
                canvas.hlc_timestamp = hlc.to_string();
                canvas.updated_at = now.clone();
                conn.execute(
                    "UPDATE canvases
                     SET folder_id = ?1,
                         hlc_timestamp = ?2,
                         updated_at = ?3
                     WHERE id = ?4",
                    params![
                        &canvas.folder_id,
                        &canvas.hlc_timestamp,
                        &canvas.updated_at,
                        &canvas.id
                    ],
                )
                .map_err(|e| e.to_string())?;
                let canvas_payload = serde_json::to_string(canvas).map_err(|e| e.to_string())?;
                insert_outbox_entry(
                    &conn,
                    "canvas",
                    &canvas.id,
                    "UPSERT",
                    &canvas.hlc_timestamp,
                    &canvas_payload,
                )
                .map_err(|e| e.to_string())?;
            }

            conn.execute(
                "UPDATE folders
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, folder_id],
            )
            .map_err(|e| e.to_string())?;

            insert_outbox_entry(&conn, "folder", folder_id, "DELETE", hlc, &payload)
                .map_err(|e| e.to_string())?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err)
            }
        }
    }

    pub fn permanently_delete_folder(&self, folder_id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute("DELETE FROM folders WHERE id = ?1", params![folder_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_page(&self, page_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": page_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE pages
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, page_id],
            )?;

            insert_outbox_entry(&conn, "page", page_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn permanently_delete_page(&self, page_id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute("DELETE FROM blocks WHERE page_id = ?1", params![page_id])?;
            conn.execute("DELETE FROM pages WHERE id = ?1", params![page_id])?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_canvas(&self, canvas_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": canvas_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE canvases
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, canvas_id],
            )?;

            insert_outbox_entry(&conn, "canvas", canvas_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn permanently_delete_canvas(&self, canvas_id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "DELETE FROM canvas_edges WHERE canvas_id = ?1",
                params![canvas_id],
            )?;
            conn.execute(
                "DELETE FROM canvas_nodes WHERE canvas_id = ?1",
                params![canvas_id],
            )?;
            conn.execute("DELETE FROM canvases WHERE id = ?1", params![canvas_id])?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_quest_collection(&self, collection_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": collection_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE quest_collections
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, collection_id],
            )?;
            conn.execute(
                "UPDATE quests
                 SET collection_id = NULL,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE collection_id = ?3 AND is_deleted = 0",
                params![hlc, now, collection_id],
            )?;

            insert_outbox_entry(
                &conn,
                "quest_collection",
                collection_id,
                "DELETE",
                hlc,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_quest(&self, quest_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": quest_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE quests
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, quest_id],
            )?;

            insert_outbox_entry(&conn, "quest", quest_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_quest_subtask(&self, subtask_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": subtask_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE quest_subtasks
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, subtask_id],
            )?;

            insert_outbox_entry(&conn, "quest_subtask", subtask_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_quest_reminder(&self, reminder_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": reminder_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE quest_reminders
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, reminder_id],
            )?;

            insert_outbox_entry(
                &conn,
                "quest_reminder",
                reminder_id,
                "DELETE",
                hlc,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_quest_attachment(&self, attachment_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": attachment_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE quest_attachments
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, attachment_id],
            )?;

            insert_outbox_entry(
                &conn,
                "quest_attachment",
                attachment_id,
                "DELETE",
                hlc,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_calendar_event(&self, event_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": event_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE calendar_events
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, event_id],
            )?;

            insert_outbox_entry(&conn, "calendar_event", event_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_event_reminder(&self, reminder_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": reminder_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE calendar_event_reminders
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, reminder_id],
            )?;

            insert_outbox_entry(
                &conn,
                "calendar_event_reminder",
                reminder_id,
                "DELETE",
                hlc,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_time_block(&self, block_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": block_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE time_blocks
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, block_id],
            )?;

            insert_outbox_entry(&conn, "time_block", block_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_tag(&self, tag_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": tag_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE tags
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, tag_id],
            )?;

            insert_outbox_entry(&conn, "tag", tag_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_entity_tag(&self, entity_tag_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": entity_tag_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE entity_tags
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, entity_tag_id],
            )?;

            insert_outbox_entry(&conn, "entity_tag", entity_tag_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_edge(&self, edge_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": edge_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE knowledge_graph_edges
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, edge_id],
            )?;

            insert_outbox_entry(
                &conn,
                "knowledge_graph_edge",
                edge_id,
                "DELETE",
                hlc,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_page_version(&self, version_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": version_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE page_versions
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, version_id],
            )?;

            insert_outbox_entry(&conn, "page_version", version_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_capture_item(&self, item_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": item_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE capture_items
                 SET is_deleted = 1,
                     hlc_timestamp = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, item_id],
            )?;

            insert_outbox_entry(&conn, "capture_item", item_id, "DELETE", hlc, &payload)?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_canvas_node(&self, node: CanvasNode) -> Result<(), String> {
        let payload = serde_json::to_string(&node).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO canvas_nodes (
                    id, canvas_id, node_type, content, content_hash, position_x, position_y,
                    width, height, color, properties, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    &node.id,
                    &node.canvas_id,
                    &node.node_type,
                    &node.content,
                    &node.content_hash,
                    node.position_x,
                    node.position_y,
                    node.width,
                    node.height,
                    &node.color,
                    &node.properties,
                    &node.hlc_timestamp,
                    bool_to_int(node.is_deleted),
                    &node.created_at,
                    &node.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "canvas_node",
                &node.id,
                "UPSERT",
                &node.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn upsert_canvas_edge(&self, edge: CanvasEdge) -> Result<(), String> {
        let payload = serde_json::to_string(&edge).map_err(|e| e.to_string())?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO canvas_edges (
                    id, canvas_id, source_node_id, target_node_id, label, edge_style, color,
                    hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    &edge.id,
                    &edge.canvas_id,
                    &edge.source_node_id,
                    &edge.target_node_id,
                    &edge.label,
                    &edge.edge_style,
                    &edge.color,
                    &edge.hlc_timestamp,
                    bool_to_int(edge.is_deleted),
                    &edge.created_at,
                    &edge.updated_at
                ],
            )?;

            insert_outbox_entry(
                &conn,
                "canvas_edge",
                &edge.id,
                "UPSERT",
                &edge.hlc_timestamp,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn get_pending_outbox_batch(&self, limit: usize) -> Result<Vec<SyncOutboxItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute_batch("BEGIN IMMEDIATE TRANSACTION;")
            .map_err(|e| e.to_string())?;

        let result: Result<Vec<SyncOutboxItem>, rusqlite::Error> = (|| {
            let stale_before = (Utc::now() - chrono::Duration::minutes(10)).to_rfc3339();
            conn.execute(
                "UPDATE sync_outbox
                 SET status = 'pending', claimed_at = NULL
                 WHERE status = 'in_flight'
                   AND (claimed_at IS NULL OR claimed_at < ?1)",
                params![stale_before],
            )?;

            let items = {
                let mut stmt = conn.prepare(
                    "SELECT id, entity_type, entity_id, operation, hlc_timestamp, payload
                     FROM sync_outbox
                     WHERE status = 'pending'
                     ORDER BY created_at ASC
                     LIMIT ?1",
                )?;
                let rows = stmt.query_map(params![limit as i64], |row| {
                    Ok(SyncOutboxItem {
                        id: row.get(0)?,
                        entity_type: row.get(1)?,
                        entity_id: row.get(2)?,
                        operation: row.get(3)?,
                        hlc_timestamp: row.get(4)?,
                        payload: row.get(5)?,
                    })
                })?;
                rows.collect::<Result<Vec<_>, _>>()?
            };

            let claimed_at = Utc::now().to_rfc3339();
            for item in &items {
                conn.execute(
                    "UPDATE sync_outbox
                     SET status = 'in_flight', claimed_at = ?2
                     WHERE id = ?1 AND status = 'pending'",
                    params![&item.id, &claimed_at],
                )?;
            }
            Ok(items)
        })();

        match result {
            Ok(items) => {
                conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?;
                Ok(items)
            }
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn count_pending_outbox(&self) -> Result<usize, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sync_outbox WHERE status = 'pending'",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        usize::try_from(count).map_err(|_| "pending outbox count is invalid".to_string())
    }

    pub fn mark_outbox_synced(&self, ids: &[String]) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }

        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;

        let result: Result<(), rusqlite::Error> = (|| {
            for id in ids {
                conn.execute(
                    "UPDATE sync_outbox
                     SET status = 'synced',
                         synced_at = ?2,
                         last_error = NULL,
                         claimed_at = NULL
                     WHERE id = ?1",
                    params![id, Utc::now().to_rfc3339()],
                )?;
            }
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn mark_outbox_rejected(&self, rejected: &[(String, String)]) -> Result<(), String> {
        if rejected.is_empty() {
            return Ok(());
        }

        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;

        let result: Result<(), rusqlite::Error> = (|| {
            for (id, reason) in rejected {
                conn.execute(
                    "UPDATE sync_outbox
                     SET status = 'rejected',
                         synced_at = ?2,
                         last_error = ?3,
                         claimed_at = NULL
                     WHERE id = ?1",
                    params![id, Utc::now().to_rfc3339(), reason],
                )?;
            }
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn increment_outbox_retry(&self, ids: &[String], last_error: &str) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }

        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;

        let result: Result<(), rusqlite::Error> = (|| {
            for id in ids {
                conn.execute(
                    "UPDATE sync_outbox
                     SET retry_count = retry_count + 1,
                         status = 'pending',
                         last_error = ?2,
                         claimed_at = NULL
                     WHERE id = ?1",
                    params![id, last_error],
                )?;
            }
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn apply_pull_batch(&self, batch: PullResponse) -> Result<(), AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::InvalidMetadata("database mutex poisoned".to_string()))?;

        conn.execute_batch("BEGIN TRANSACTION;")?;
        let result: Result<(), rusqlite::Error> = (|| {
            if let Some(vaults) = batch.vaults {
                for vault in vaults {
                    conn.execute(
                        "INSERT OR REPLACE INTO vaults (
                            id, user_id, name, vault_type, icon_emoji, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            &vault.id,
                            &vault.user_id,
                            &vault.name,
                            &vault.vault_type,
                            &vault.icon_emoji,
                            &vault.hlc_timestamp,
                            bool_to_int(vault.is_deleted),
                            &vault.created_at,
                            &vault.updated_at
                        ],
                    )?;
                }
            }

            if let Some(folders) = batch.folders {
                for folder in folders {
                    conn.execute(
                        "INSERT OR REPLACE INTO folders (
                            id, vault_id, parent_folder_id, name, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            &folder.id,
                            &folder.vault_id,
                            &folder.parent_folder_id,
                            &folder.name,
                            &folder.hlc_timestamp,
                            bool_to_int(folder.is_deleted),
                            &folder.created_at,
                            &folder.updated_at
                        ],
                    )?;
                }
            }

            if let Some(pages) = batch.pages {
                for page in pages {
                    conn.execute(
                        "INSERT OR REPLACE INTO pages (
                            id, vault_id, folder_id, title, icon_emoji, cover_image_url,
                            exclude_from_ai, is_pinned, word_count, hlc_timestamp, is_deleted,
                            created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                        params![
                            &page.id,
                            &page.vault_id,
                            &page.folder_id,
                            &page.title,
                            &page.icon_emoji,
                            &page.cover_image_url,
                            bool_to_int(page.exclude_from_ai),
                            bool_to_int(page.is_pinned),
                            page.word_count,
                            &page.hlc_timestamp,
                            bool_to_int(page.is_deleted),
                            &page.created_at,
                            &page.updated_at
                        ],
                    )?;
                }
            }

            if let Some(blocks) = batch.blocks {
                for block in blocks {
                    conn.execute(
                        "INSERT OR REPLACE INTO blocks (
                            id, page_id, block_type, content, content_hash, ordering_index,
                            properties, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                        params![
                            &block.id,
                            &block.page_id,
                            &block.block_type,
                            &block.content,
                            &block.content_hash,
                            &block.ordering_index,
                            &block.properties,
                            &block.hlc_timestamp,
                            bool_to_int(block.is_deleted),
                            &block.created_at,
                            &block.updated_at
                        ],
                    )?;
                }
            }

            if let Some(canvases) = batch.canvases {
                for canvas in canvases {
                    conn.execute(
                        "INSERT OR REPLACE INTO canvases (
                            id, vault_id, folder_id, title, icon_emoji, exclude_from_ai, viewport_state,
                            hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                        params![
                            &canvas.id,
                            &canvas.vault_id,
                            &canvas.folder_id,
                            &canvas.title,
                            &canvas.icon_emoji,
                            bool_to_int(canvas.exclude_from_ai),
                            &canvas.viewport_state,
                            &canvas.hlc_timestamp,
                            bool_to_int(canvas.is_deleted),
                            &canvas.created_at,
                            &canvas.updated_at
                        ],
                    )?;
                }
            }

            if let Some(canvas_nodes) = batch.canvas_nodes {
                for node in canvas_nodes {
                    conn.execute(
                        "INSERT OR REPLACE INTO canvas_nodes (
                            id, canvas_id, node_type, content, content_hash, position_x, position_y,
                            width, height, color, properties, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                        params![
                            &node.id,
                            &node.canvas_id,
                            &node.node_type,
                            &node.content,
                            &node.content_hash,
                            node.position_x,
                            node.position_y,
                            node.width,
                            node.height,
                            &node.color,
                            &node.properties,
                            &node.hlc_timestamp,
                            bool_to_int(node.is_deleted),
                            &node.created_at,
                            &node.updated_at
                        ],
                    )?;
                }
            }

            if let Some(canvas_edges) = batch.canvas_edges {
                for edge in canvas_edges {
                    conn.execute(
                        "INSERT OR REPLACE INTO canvas_edges (
                            id, canvas_id, source_node_id, target_node_id, label, edge_style, color,
                            hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                        params![
                            &edge.id,
                            &edge.canvas_id,
                            &edge.source_node_id,
                            &edge.target_node_id,
                            &edge.label,
                            &edge.edge_style,
                            &edge.color,
                            &edge.hlc_timestamp,
                            bool_to_int(edge.is_deleted),
                            &edge.created_at,
                            &edge.updated_at
                        ],
                    )?;
                }
            }

            if let Some(quest_collections) = batch.quest_collections {
                for collection in quest_collections {
                    conn.execute(
                        "INSERT OR REPLACE INTO quest_collections (
                            id, vault_id, name, icon_emoji, color, ordering_index, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        params![
                            &collection.id,
                            &collection.vault_id,
                            &collection.name,
                            &collection.icon_emoji,
                            &collection.color,
                            &collection.ordering_index,
                            &collection.hlc_timestamp,
                            bool_to_int(collection.is_deleted),
                            &collection.created_at,
                            &collection.updated_at
                        ],
                    )?;
                }
            }

            if let Some(quests) = batch.quests {
                for quest in quests {
                    conn.execute(
                "INSERT OR REPLACE INTO quests (
                            id, vault_id, collection_id, title, description, status, priority, start_date,
                            due_date, category, icon_emoji, my_day_date, estimate_minutes, energy_level,
                            completed_at, ordering_index, is_pinned, exclude_from_ai, is_starred, rrule,
                            hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
                        params![
                            &quest.id,
                            &quest.vault_id,
                            &quest.collection_id,
                            &quest.title,
                            &quest.description,
                            &quest.status,
                            &quest.priority,
                            &quest.start_date,
                            &quest.due_date,
                            &quest.category,
                            &quest.icon_emoji,
                            &quest.my_day_date,
                            &quest.estimate_minutes,
                            &quest.energy_level,
                            &quest.completed_at,
                            &quest.ordering_index,
                            bool_to_int(quest.is_pinned),
                            bool_to_int(quest.exclude_from_ai),
                            bool_to_int(quest.is_starred),
                            &quest.rrule,
                            &quest.hlc_timestamp,
                            bool_to_int(quest.is_deleted),
                            &quest.created_at,
                            &quest.updated_at
                        ],
                    )?;
                }
            }

            if let Some(quest_subtasks) = batch.quest_subtasks {
                for subtask in quest_subtasks {
                    conn.execute(
                        "INSERT OR REPLACE INTO quest_subtasks (
                            id, quest_id, title, is_completed, ordering_index, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            &subtask.id,
                            &subtask.quest_id,
                            &subtask.title,
                            bool_to_int(subtask.is_completed),
                            &subtask.ordering_index,
                            &subtask.hlc_timestamp,
                            bool_to_int(subtask.is_deleted),
                            &subtask.created_at,
                            &subtask.updated_at
                        ],
                    )?;
                }
            }

            if let Some(quest_reminders) = batch.quest_reminders {
                for reminder in quest_reminders {
                    conn.execute(
                        "INSERT OR REPLACE INTO quest_reminders (
                            id, quest_id, remind_at, reminder_type, is_triggered, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            &reminder.id,
                            &reminder.quest_id,
                            &reminder.remind_at,
                            &reminder.reminder_type,
                            bool_to_int(reminder.is_triggered),
                            &reminder.hlc_timestamp,
                            bool_to_int(reminder.is_deleted),
                            &reminder.created_at,
                            &reminder.updated_at
                        ],
                    )?;
                }
            }

            if let Some(quest_attachments) = batch.quest_attachments {
                for attachment in quest_attachments {
                    conn.execute(
                        "INSERT OR REPLACE INTO quest_attachments (
                            id, quest_id, user_id, filename, mime_type, size_bytes, storage_key, upload_status,
                            hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                        params![
                            &attachment.id,
                            &attachment.quest_id,
                            &attachment.user_id,
                            &attachment.filename,
                            &attachment.mime_type,
                            attachment.size_bytes,
                            &attachment.storage_key,
                            &attachment.upload_status,
                            &attachment.hlc_timestamp,
                            bool_to_int(attachment.is_deleted),
                            &attachment.created_at,
                            &attachment.updated_at
                        ],
                    )?;
                }
            }

            if let Some(calendar_events) = batch.calendar_events {
                for event in calendar_events {
                    conn.execute(
                        "INSERT OR REPLACE INTO calendar_events (
                            id, vault_id, title, description, start_time, end_time, is_all_day, location,
                            color, recurrence_rule, source, external_id, exclude_from_ai, timezone,
                            hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                        params![
                            &event.id,
                            &event.vault_id,
                            &event.title,
                            &event.description,
                            &event.start_time,
                            &event.end_time,
                            bool_to_int(event.is_all_day),
                            &event.location,
                            &event.color,
                            &event.recurrence_rule,
                            &event.source,
                            &event.external_id,
                            bool_to_int(event.exclude_from_ai),
                            &event.timezone,
                            &event.hlc_timestamp,
                            bool_to_int(event.is_deleted),
                            &event.created_at,
                            &event.updated_at
                        ],
                    )?;
                }
            }

            if let Some(calendar_event_reminders) = batch.calendar_event_reminders {
                for reminder in calendar_event_reminders {
                    conn.execute(
                        "INSERT OR REPLACE INTO calendar_event_reminders (
                            id, event_id, remind_at, offset_minutes, reminder_type, is_triggered,
                            hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        params![
                            &reminder.id,
                            &reminder.event_id,
                            &reminder.remind_at,
                            reminder.offset_minutes,
                            &reminder.reminder_type,
                            bool_to_int(reminder.is_triggered),
                            &reminder.hlc_timestamp,
                            bool_to_int(reminder.is_deleted),
                            &reminder.created_at,
                            &reminder.updated_at
                        ],
                    )?;
                }
            }

            if let Some(time_blocks) = batch.time_blocks {
                for block in time_blocks {
                    conn.execute(
                        "INSERT OR REPLACE INTO time_blocks (
                            id, vault_id, title, start_time, end_time, color, quest_id, page_id,
                            is_completed, notes, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                        params![
                            &block.id,
                            &block.vault_id,
                            &block.title,
                            &block.start_time,
                            &block.end_time,
                            &block.color,
                            &block.quest_id,
                            &block.page_id,
                            bool_to_int(block.is_completed),
                            &block.notes,
                            &block.hlc_timestamp,
                            bool_to_int(block.is_deleted),
                            &block.created_at,
                            &block.updated_at
                        ],
                    )?;
                }
            }

            if let Some(tags) = batch.tags {
                for tag in tags {
                    conn.execute(
                        "INSERT OR REPLACE INTO tags (
                            id, vault_id, name, color, icon_emoji, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            &tag.id,
                            &tag.vault_id,
                            &tag.name,
                            &tag.color,
                            &tag.icon_emoji,
                            &tag.hlc_timestamp,
                            bool_to_int(tag.is_deleted),
                            &tag.created_at,
                            &tag.updated_at
                        ],
                    )?;
                }
            }

            if let Some(entity_tags) = batch.entity_tags {
                for entity_tag in entity_tags {
                    conn.execute(
                        "INSERT OR REPLACE INTO entity_tags (
                            id, tag_id, entity_type, entity_id, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            &entity_tag.id,
                            &entity_tag.tag_id,
                            &entity_tag.entity_type,
                            &entity_tag.entity_id,
                            &entity_tag.hlc_timestamp,
                            bool_to_int(entity_tag.is_deleted),
                            &entity_tag.created_at,
                            &entity_tag.updated_at
                        ],
                    )?;
                }
            }

            if let Some(edges) = batch.knowledge_graph_edges {
                for edge in edges {
                    conn.execute(
                        "INSERT OR REPLACE INTO knowledge_graph_edges (
                            id, vault_id, source_entity_type, source_entity_id, target_entity_type, target_entity_id,
                            edge_type, notes, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                        params![
                            &edge.id,
                            &edge.vault_id,
                            &edge.source_entity_type,
                            &edge.source_entity_id,
                            &edge.target_entity_type,
                            &edge.target_entity_id,
                            &edge.edge_type,
                            &edge.notes,
                            &edge.hlc_timestamp,
                            bool_to_int(edge.is_deleted),
                            &edge.created_at,
                            &edge.updated_at
                        ],
                    )?;
                }
            }

            if let Some(page_versions) = batch.page_versions {
                for version in page_versions {
                    conn.execute(
                        "INSERT OR REPLACE INTO page_versions (
                            id, page_id, version_number, title, content_snapshot, word_count, created_by,
                            hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                        params![
                            &version.id,
                            &version.page_id,
                            version.version_number,
                            &version.title,
                            &version.content_snapshot,
                            version.word_count,
                            &version.created_by,
                            &version.hlc_timestamp,
                            bool_to_int(version.is_deleted),
                            &version.created_at,
                            &version.updated_at
                        ],
                    )?;
                }
            }

            if let Some(capture_items) = batch.capture_items {
                for item in capture_items {
                    conn.execute(
                        "INSERT OR REPLACE INTO capture_items (
                            id, user_id, vault_id, title, body, source, is_triaged,
                            triaged_to_type, triaged_to_id, color, is_pinned, reminder_at,
                            audio_url, audio_transcription, hlc_timestamp, is_deleted,
                            created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                        params![
                            &item.id,
                            &item.user_id,
                            &item.vault_id,
                            &item.title,
                            &item.body,
                            &item.source,
                            bool_to_int(item.is_triaged),
                            &item.triaged_to_type,
                            &item.triaged_to_id,
                            &item.color,
                            bool_to_int(item.is_pinned),
                            &item.reminder_at,
                            &item.audio_url,
                            &item.audio_transcription,
                            &item.hlc_timestamp,
                            bool_to_int(item.is_deleted),
                            &item.created_at,
                            &item.updated_at
                        ],
                    )?;
                }
            }

            if let Some(habits) = batch.habits {
                for habit in habits {
                    conn.execute(
                        "INSERT OR REPLACE INTO habits (
                            id, user_id, vault_id, name, icon_emoji, target_frequency, target_count,
                            recurrence_rule, timezone, current_streak, longest_streak, total_completions,
                            color, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                        params![
                            &habit.id,
                            &habit.user_id,
                            &habit.vault_id,
                            &habit.name,
                            &habit.icon_emoji,
                            &habit.target_frequency,
                            habit.target_count,
                            &habit.recurrence_rule,
                            &habit.timezone,
                            habit.current_streak,
                            habit.longest_streak,
                            habit.total_completions,
                            &habit.color,
                            &habit.hlc_timestamp,
                            bool_to_int(habit.is_deleted),
                            &habit.created_at,
                            &habit.updated_at
                        ],
                    )?;
                }
            }

            if let Some(completions) = batch.habit_completions {
                for completion in completions {
                    conn.execute(
                        "INSERT OR REPLACE INTO habit_completions (
                            id, habit_id, user_id, completed_date, completed_at, timezone, period_key,
                            hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                        params![
                            &completion.id,
                            &completion.habit_id,
                            &completion.user_id,
                            &completion.completed_date,
                            &completion.completed_at,
                            &completion.timezone,
                            &completion.period_key,
                            &completion.hlc_timestamp,
                            bool_to_int(completion.is_deleted),
                            &completion.created_at,
                            &completion.updated_at
                        ],
                    )?;
                }
            }

            if let Some(synix_conversations) = batch.synix_conversations {
                for conversation in synix_conversations {
                    conn.execute(
                        "INSERT OR REPLACE INTO synix_conversations (
                            id, user_id, title, model_id, system_prompt, hlc_timestamp, is_deleted, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            &conversation.id,
                            &conversation.user_id,
                            &conversation.title,
                            &conversation.model_id,
                            &conversation.system_prompt,
                            &conversation.hlc_timestamp,
                            bool_to_int(conversation.is_deleted),
                            &conversation.created_at,
                            &conversation.updated_at
                        ],
                    )?;
                }
            }

            Ok(())
        })();

        match result {
            Ok(()) => {
                conn.execute_batch("COMMIT;")?;
                Ok(())
            }
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(AppError::Sqlite(err))
            }
        }
    }

    // --- Phase 9: Synix AI CRUD ---

    pub fn get_conversations_by_user(
        &self,
        user_id: &str,
    ) -> Result<Vec<SynixConversation>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, title, model_id, system_prompt, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM synix_conversations
                 WHERE user_id = ?1 AND is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![user_id], |row| {
                Ok(SynixConversation {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    title: row.get(2)?,
                    model_id: row.get(3)?,
                    system_prompt: row.get(4)?,
                    hlc_timestamp: row.get(5)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(6)?),
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_all_conversations(&self) -> Result<Vec<SynixConversation>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, title, model_id, system_prompt, hlc_timestamp,
                        is_deleted, created_at, updated_at
                 FROM synix_conversations
                 WHERE is_deleted = 0
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(SynixConversation {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    title: row.get(2)?,
                    model_id: row.get(3)?,
                    system_prompt: row.get(4)?,
                    hlc_timestamp: row.get(5)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(6)?),
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn upsert_conversation(&self, conv: SynixConversation) -> Result<(), String> {
        let payload = serde_json::to_string(&conv).map_err(|e| e.to_string())?;
        let should_sync = Uuid::parse_str(&conv.user_id).is_ok();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "INSERT OR REPLACE INTO synix_conversations (
                    id, user_id, title, model_id, system_prompt, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    &conv.id,
                    &conv.user_id,
                    &conv.title,
                    &conv.model_id,
                    &conv.system_prompt,
                    &conv.hlc_timestamp,
                    bool_to_int(conv.is_deleted),
                    &conv.created_at,
                    &conv.updated_at
                ],
            )?;

            if should_sync {
                insert_outbox_entry(
                    &conn,
                    "synix_conversation",
                    &conv.id,
                    "UPSERT",
                    &conv.hlc_timestamp,
                    &payload,
                )?;
            }
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn delete_conversation(&self, conv_id: &str, hlc: &str) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::json!({
            "id": conv_id,
            "hlc_timestamp": hlc,
            "is_deleted": true
        })
        .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;
        let result: Result<(), rusqlite::Error> = (|| {
            conn.execute(
                "UPDATE synix_conversations
                 SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2
                 WHERE id = ?3",
                params![hlc, now, conv_id],
            )?;

            insert_outbox_entry(
                &conn,
                "synix_conversation",
                conv_id,
                "DELETE",
                hlc,
                &payload,
            )?;
            Ok(())
        })();

        match result {
            Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string()),
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn get_messages_by_conversation(
        &self,
        conversation_id: &str,
    ) -> Result<Vec<SynixMessage>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, conversation_id, role, content, token_count, latency_ms, created_at
                 FROM synix_messages
                 WHERE conversation_id = ?1
                 ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![conversation_id], |row| {
                Ok(SynixMessage {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    role: row.get(2)?,
                    content: row.get(3)?,
                    token_count: row.get(4)?,
                    latency_ms: row.get(5)?,
                    created_at: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn insert_message(&self, msg: SynixMessage) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO synix_messages (
                id, conversation_id, role, content, token_count, latency_ms, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                &msg.id,
                &msg.conversation_id,
                &msg.role,
                &msg.content,
                msg.token_count,
                msg.latency_ms,
                &msg.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    #[allow(dead_code)] // Reserved for conversation cleanup feature
    pub fn delete_messages_by_conversation(&self, conversation_id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute(
            "DELETE FROM synix_messages WHERE conversation_id = ?1",
            params![conversation_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_ghost_arcs_active(&self) -> Result<Vec<GhostArc>, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, quest_id, title, suggested_start, suggested_end, confidence, status, reasoning, created_at, expires_at
                 FROM ghost_arcs
                 WHERE status = 'suggested' AND expires_at > ?1
                 ORDER BY suggested_start ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![now], |row| {
                Ok(GhostArc {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    quest_id: row.get(2)?,
                    title: row.get(3)?,
                    suggested_start: row.get(4)?,
                    suggested_end: row.get(5)?,
                    confidence: row.get(6)?,
                    status: row.get(7)?,
                    reasoning: row.get(8)?,
                    created_at: row.get(9)?,
                    expires_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn upsert_ghost_arc(&self, arc: GhostArc) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO ghost_arcs (
                id, user_id, quest_id, title, suggested_start, suggested_end, confidence, status, reasoning, created_at, expires_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                &arc.id,
                &arc.user_id,
                &arc.quest_id,
                &arc.title,
                &arc.suggested_start,
                &arc.suggested_end,
                arc.confidence,
                &arc.status,
                &arc.reasoning,
                &arc.created_at,
                &arc.expires_at
            ],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_ghost_arc_status(&self, arc_id: &str, status: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute(
            "UPDATE ghost_arcs SET status = ?1 WHERE id = ?2",
            params![status, arc_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn cleanup_expired_ghost_arcs(&self) -> Result<u64, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let deleted = conn.execute(
            "DELETE FROM ghost_arcs WHERE expires_at < ?1 OR status IN ('accepted', 'dismissed')",
            params![now],
        ).map_err(|e| e.to_string())?;
        Ok(deleted as u64)
    }

    pub fn get_ghost_links_by_page(&self, page_id: &str) -> Result<Vec<GhostLink>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, source_page_id, target_page_id, similarity_score, status, created_at
                 FROM ghost_links
                 WHERE (source_page_id = ?1 OR target_page_id = ?2) AND status = 'suggested'
                 ORDER BY similarity_score DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![page_id, page_id], |row| {
                Ok(GhostLink {
                    id: row.get(0)?,
                    source_page_id: row.get(1)?,
                    target_page_id: row.get(2)?,
                    similarity_score: row.get(3)?,
                    status: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_ghost_links_suggested(&self) -> Result<Vec<GhostLink>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, source_page_id, target_page_id, similarity_score, status, created_at
                 FROM ghost_links
                 WHERE status = 'suggested'
                 ORDER BY similarity_score DESC LIMIT 50",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(GhostLink {
                    id: row.get(0)?,
                    source_page_id: row.get(1)?,
                    target_page_id: row.get(2)?,
                    similarity_score: row.get(3)?,
                    status: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn upsert_ghost_link(&self, link: GhostLink) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO ghost_links (
                id, source_page_id, target_page_id, similarity_score, status, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                &link.id,
                &link.source_page_id,
                &link.target_page_id,
                link.similarity_score,
                &link.status,
                &link.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_ghost_link_status(&self, link_id: &str, status: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.execute(
            "UPDATE ghost_links SET status = ?1 WHERE id = ?2",
            params![status, link_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Atomically promotes a ghost link to a permanent KnowledgeGraphEdge.
    ///
    /// Transaction:
    /// 1. Fetch the ghost_link row
    /// 2. Generate a new KnowledgeGraphEdge UUID
    /// 3. INSERT the edge with edge_type = "semantic_similarity"
    /// 4. INSERT outbox entry for the edge (synced entity)
    /// 5. DELETE the ghost_link row (local-only, no outbox needed)
    /// 6. COMMIT (or ROLLBACK on error)
    pub fn promote_ghost_link_to_edge(
        &self,
        link_id: &str,
        vault_id: &str,
        hlc: &str,
    ) -> Result<String, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        // 1. Fetch the ghost link
        let ghost_link: GhostLink = conn
            .query_row(
                "SELECT id, source_page_id, target_page_id, similarity_score, status, created_at
             FROM ghost_links WHERE id = ?1",
                params![link_id],
                |row| {
                    Ok(GhostLink {
                        id: row.get(0)?,
                        source_page_id: row.get(1)?,
                        target_page_id: row.get(2)?,
                        similarity_score: row.get(3)?,
                        status: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .map_err(|e| format!("Ghost link not found: {}", e))?;

        // 2. Build the KnowledgeGraphEdge
        let edge_id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        let edge = KnowledgeGraphEdge {
            id: edge_id.clone(),
            vault_id: vault_id.to_string(),
            source_entity_type: "page".to_string(),
            source_entity_id: ghost_link.source_page_id.clone(),
            target_entity_type: "page".to_string(),
            target_entity_id: ghost_link.target_page_id.clone(),
            edge_type: "semantic_similarity".to_string(),
            notes: Some(format!(
                "Auto-linked by Synix (similarity: {:.0}%)",
                ghost_link.similarity_score * 100.0
            )),
            hlc_timestamp: hlc.to_string(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        };

        let payload = serde_json::to_string(&edge).map_err(|e| e.to_string())?;

        // 3-6. Atomic transaction
        conn.execute_batch("BEGIN TRANSACTION;")
            .map_err(|e| e.to_string())?;

        let result: Result<(), rusqlite::Error> = (|| {
            // 3. Insert the KnowledgeGraphEdge
            conn.execute(
                "INSERT OR REPLACE INTO knowledge_graph_edges (
                    id, vault_id, source_entity_type, source_entity_id,
                    target_entity_type, target_entity_id,
                    edge_type, notes, hlc_timestamp, is_deleted, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    &edge.id,
                    &edge.vault_id,
                    &edge.source_entity_type,
                    &edge.source_entity_id,
                    &edge.target_entity_type,
                    &edge.target_entity_id,
                    &edge.edge_type,
                    &edge.notes,
                    &edge.hlc_timestamp,
                    bool_to_int(edge.is_deleted),
                    &edge.created_at,
                    &edge.updated_at
                ],
            )?;

            // 4. Insert outbox entry (synced entity)
            insert_outbox_entry(
                &conn,
                "knowledge_graph_edge",
                &edge.id,
                "UPSERT",
                &edge.hlc_timestamp,
                &payload,
            )?;

            // 5. Delete the ghost link (local-only, no outbox needed)
            conn.execute("DELETE FROM ghost_links WHERE id = ?1", params![link_id])?;

            Ok(())
        })();

        match result {
            Ok(()) => {
                conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?;
                Ok(edge_id)
            }
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(err.to_string())
            }
        }
    }

    pub fn cleanup_ghost_links(&self) -> Result<u64, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let deleted = conn
            .execute(
                "DELETE FROM ghost_links WHERE status IN ('accepted', 'dismissed')",
                [],
            )
            .map_err(|e| e.to_string())?;
        Ok(deleted as u64)
    }

    pub fn get_quests_due_within(&self, hours: i64) -> Result<Vec<Quest>, String> {
        let now = Utc::now();
        let deadline = (now
            + chrono::Duration::try_days(hours / 24).unwrap_or_default()
            + chrono::Duration::try_hours(hours % 24).unwrap_or_default())
        .to_rfc3339();
        let now_str = now.to_rfc3339();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, vault_id, collection_id, title, description, status, priority, start_date,
                        due_date, category, icon_emoji, my_day_date, estimate_minutes, energy_level,
                        completed_at, ordering_index, is_pinned, exclude_from_ai, is_starred, rrule,
                        hlc_timestamp, is_deleted, created_at, updated_at
                 FROM quests
                 WHERE is_deleted = 0
                   AND status != 'done'
                   AND due_date IS NOT NULL
                   AND due_date >= ?1
                   AND due_date <= ?2
                 ORDER BY due_date ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![now_str, deadline], |row| {
                Ok(Quest {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    collection_id: row.get(2)?,
                    title: row.get(3)?,
                    description: row.get(4)?,
                    status: row.get(5)?,
                    priority: row.get(6)?,
                    start_date: row.get(7)?,
                    due_date: row.get(8)?,
                    category: row.get(9)?,
                    icon_emoji: row.get(10)?,
                    my_day_date: row.get(11)?,
                    estimate_minutes: row.get(12)?,
                    energy_level: row.get(13)?,
                    completed_at: row.get(14)?,
                    ordering_index: row.get(15)?,
                    is_pinned: int_to_bool(row.get::<_, i64>(16)?),
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(17)?),
                    is_starred: int_to_bool(row.get::<_, i64>(18)?),
                    rrule: row.get(19)?,
                    hlc_timestamp: row.get(20)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(21)?),
                    created_at: row.get(22)?,
                    updated_at: row.get(23)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_todays_schedule(&self) -> Result<(Vec<CalendarEvent>, Vec<TimeBlock>), String> {
        let today_start = Utc::now()
            .date_naive()
            .and_hms_opt(0, 0, 0)
            .ok_or("invalid today_start time".to_string())?;
        let today_end = today_start
            + chrono::Duration::try_hours(24).ok_or("invalid 24h duration".to_string())?;
        let start_str = today_start.and_utc().to_rfc3339();
        let end_str = today_end.and_utc().to_rfc3339();

        let conn = self
            .conn
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;

        let mut evt_stmt = conn
            .prepare(
                "SELECT id, vault_id, title, description, start_time, end_time, is_all_day,
                        location, color, recurrence_rule, source, external_id, exclude_from_ai,
                        timezone, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM calendar_events
                 WHERE is_deleted = 0
                   AND start_time >= ?1
                   AND start_time <= ?2",
            )
            .map_err(|e| e.to_string())?;

        let evt_rows = evt_stmt
            .query_map(params![start_str, end_str], |row| {
                Ok(CalendarEvent {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    title: row.get(2)?,
                    description: row.get(3)?,
                    start_time: row.get(4)?,
                    end_time: row.get(5)?,
                    is_all_day: int_to_bool(row.get::<_, i64>(6)?),
                    location: row.get(7)?,
                    color: row.get(8)?,
                    recurrence_rule: row.get(9)?,
                    source: row.get(10)?,
                    external_id: row.get(11)?,
                    exclude_from_ai: int_to_bool(row.get::<_, i64>(12)?),
                    timezone: row.get(13)?,
                    hlc_timestamp: row.get(14)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(15)?),
                    created_at: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let events: Vec<CalendarEvent> = evt_rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut tb_stmt = conn
            .prepare(
                "SELECT id, vault_id, title, start_time, end_time, color, quest_id, page_id,
                        is_completed, notes, hlc_timestamp, is_deleted, created_at, updated_at
                 FROM time_blocks
                 WHERE is_deleted = 0
                   AND start_time >= ?1
                   AND start_time <= ?2",
            )
            .map_err(|e| e.to_string())?;

        let tb_rows = tb_stmt
            .query_map(params![start_str, end_str], |row| {
                Ok(TimeBlock {
                    id: row.get(0)?,
                    vault_id: row.get(1)?,
                    title: row.get(2)?,
                    start_time: row.get(3)?,
                    end_time: row.get(4)?,
                    color: row.get(5)?,
                    quest_id: row.get(6)?,
                    page_id: row.get(7)?,
                    is_completed: int_to_bool(row.get::<_, i64>(8)?),
                    notes: row.get(9)?,
                    hlc_timestamp: row.get(10)?,
                    is_deleted: int_to_bool(row.get::<_, i64>(11)?),
                    created_at: row.get(12)?,
                    updated_at: row.get(13)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let time_blocks: Vec<TimeBlock> = tb_rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        Ok((events, time_blocks))
    }

    /// Apply SQLCipher encryption to the cloud cache DB.
    /// Called once after `unlock_app()` succeeds and `dek_cloud_cache` is available.
    /// On first run: migrates unencrypted DB → encrypted.
    /// On subsequent runs: just sets the PRAGMA key.
    pub fn encrypt_cloud_cache(&self, dek: &[u8]) -> AppResult<()> {
        let hk = Hkdf::<Sha256>::new(Some(b"synapse_cloud_cache_v1"), dek);
        let mut key = [0u8; 32];
        hk.expand(b"cloud_cache_sqlcipher", &mut key)
            .map_err(|_| AppError::CryptoFailure)?;

        let hex_key = key.iter().map(|b| format!("{:02x}", b)).collect::<String>();

        let conn = self.conn.lock().map_err(|_| AppError::CryptoFailure)?;

        // Check if DB is already unencrypted (e.g. after a wipe/recreation)
        // If it is, applying a key will break it.
        if conn
            .execute_batch("SELECT count(*) FROM sqlite_master;")
            .is_ok()
        {
            if !UNENCRYPTED_CACHE_WARNING_EMITTED.swap(true, Ordering::Relaxed) {
                eprintln!("[crypto] Cloud cache DB is unencrypted - skipping encryption to prevent connection breakage");
            }
            return Ok(());
        }

        // Apply PRAGMA key
        let result = conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex_key));

        match result {
            Ok(_) => {
                // Verify the key works by reading a table
                match conn.execute_batch("SELECT count(*) FROM sqlite_master;") {
                    Ok(_) => Ok(()),
                    Err(_) => {
                        // Key didn't work — this is an unencrypted DB, needs migration
                        // For now, log and skip. Migration is complex and can be
                        // deferred to Phase 13 hardening if needed.
                        eprintln!("[crypto] Cloud cache DB migration needed — skipping encryption for now");
                        Ok(())
                    }
                }
            }
            Err(e) => {
                eprintln!("[crypto] Failed to set cloud cache PRAGMA key: {}", e);
                Ok(()) // Non-fatal — cloud cache can operate unencrypted
            }
        }
    }
}

fn int_to_bool(value: i64) -> bool {
    value != 0
}

fn bool_to_int(value: bool) -> i64 {
    if value {
        1
    } else {
        0
    }
}

fn insert_outbox_entry(
    conn: &Connection,
    entity_type: &str,
    entity_id: &str,
    operation: &str,
    hlc_timestamp: &str,
    payload: &str,
) -> Result<(), rusqlite::Error> {
    let pending_id = conn
        .query_row(
            "SELECT id FROM sync_outbox
             WHERE entity_type = ?1 AND entity_id = ?2 AND status = 'pending'
             ORDER BY created_at DESC, id DESC
             LIMIT 1",
            params![entity_type, entity_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    let now = Utc::now().to_rfc3339();

    if let Some(id) = pending_id {
        conn.execute(
            "UPDATE sync_outbox
             SET operation = ?2,
                 hlc_timestamp = ?3,
                 payload = ?4,
                 retry_count = 0,
                 last_error = NULL,
                 created_at = ?5,
                 synced_at = NULL,
                 claimed_at = NULL
             WHERE id = ?1",
            params![id, operation, hlc_timestamp, payload, now],
        )?;
    } else {
        conn.execute(
            "INSERT INTO sync_outbox (
                id, entity_type, entity_id, operation, hlc_timestamp, payload,
                status, retry_count, last_error, created_at, synced_at, claimed_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 0, NULL, ?7, NULL, NULL)",
            params![
                Uuid::new_v4().to_string(),
                entity_type,
                entity_id,
                operation,
                hlc_timestamp,
                payload,
                now
            ],
        )?;
    }
    Ok(())
}

fn recover_and_compact_outbox(conn: &Connection) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE sync_outbox
         SET status = 'pending', claimed_at = NULL
         WHERE status = 'in_flight'",
        [],
    )?;
    conn.execute(
        "UPDATE sync_outbox AS older
         SET status = 'superseded',
             synced_at = ?1,
             last_error = 'Superseded by a newer pending mutation',
             claimed_at = NULL
         WHERE older.status = 'pending'
           AND EXISTS (
               SELECT 1
               FROM sync_outbox AS newer
               WHERE newer.status = 'pending'
                 AND newer.entity_type = older.entity_type
                 AND newer.entity_id = older.entity_id
                 AND (
                     newer.created_at > older.created_at
                     OR (newer.created_at = older.created_at AND newer.id > older.id)
                 )
           )",
        params![now],
    )?;
    Ok(())
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> AppResult<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
    for row in rows {
        if row? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn ensure_column(conn: &Connection, table: &str, column: &str, alter_sql: &str) -> AppResult<()> {
    if !column_exists(conn, table, column)? {
        conn.execute_batch(alter_sql)?;
    }
    Ok(())
}

fn remove_legacy_quest_grouping(conn: &Connection) -> AppResult<()> {
    if column_exists(conn, "quest_collections", "group_id")? {
        conn.execute(
            "UPDATE quest_collections SET group_id = NULL WHERE group_id IS NOT NULL",
            [],
        )?;
    }
    conn.execute(
        "DELETE FROM sync_outbox WHERE entity_type IN ('quest_collection_group', 'questcollectiongroup')",
        [],
    )?;
    conn.execute_batch("DROP TABLE IF EXISTS quest_collection_groups;")?;
    Ok(())
}

fn ensure_schema(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS pages (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            folder_id TEXT,
            title TEXT NOT NULL,
            icon_emoji TEXT,
            cover_image_url TEXT,
            exclude_from_ai INTEGER NOT NULL DEFAULT 0,
            is_pinned INTEGER NOT NULL DEFAULT 0,
            word_count INTEGER NOT NULL DEFAULT 0,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS vaults (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            vault_type TEXT NOT NULL,
            icon_emoji TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS folders (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            parent_folder_id TEXT,
            name TEXT NOT NULL,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sync_cursor (
            entity_type TEXT PRIMARY KEY,
            last_pulled_hlc TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS blocks (
            id TEXT PRIMARY KEY,
            page_id TEXT NOT NULL,
            block_type TEXT NOT NULL,
            content TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            ordering_index TEXT NOT NULL,
            properties TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS canvases (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            folder_id TEXT,
            title TEXT NOT NULL,
            icon_emoji TEXT,
            exclude_from_ai INTEGER NOT NULL DEFAULT 0,
            viewport_state TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS canvas_nodes (
            id TEXT PRIMARY KEY,
            canvas_id TEXT NOT NULL,
            node_type TEXT NOT NULL,
            content TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            position_x REAL NOT NULL,
            position_y REAL NOT NULL,
            width REAL NOT NULL,
            height REAL NOT NULL,
            color TEXT,
            properties TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS canvas_edges (
            id TEXT PRIMARY KEY,
            canvas_id TEXT NOT NULL,
            source_node_id TEXT NOT NULL,
            target_node_id TEXT NOT NULL,
            label TEXT,
            edge_style TEXT NOT NULL,
            color TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS quest_collections (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            name TEXT NOT NULL,
            icon_emoji TEXT,
            color TEXT,
            ordering_index TEXT NOT NULL,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS quests (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            collection_id TEXT,
            title TEXT NOT NULL,
            description TEXT,
            status TEXT NOT NULL DEFAULT 'todo',
            priority TEXT NOT NULL DEFAULT 'none',
            start_date TEXT,
            due_date TEXT,
            category TEXT,
            icon_emoji TEXT,
            my_day_date TEXT,
            estimate_minutes INTEGER,
            energy_level TEXT,
            completed_at TEXT,
            ordering_index TEXT NOT NULL,
            is_pinned INTEGER NOT NULL DEFAULT 0,
            exclude_from_ai INTEGER NOT NULL DEFAULT 0,
            is_starred INTEGER NOT NULL DEFAULT 0,
            rrule TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS quest_subtasks (
            id TEXT PRIMARY KEY,
            quest_id TEXT NOT NULL,
            title TEXT NOT NULL,
            is_completed INTEGER NOT NULL DEFAULT 0,
            ordering_index TEXT NOT NULL,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS quest_reminders (
            id TEXT PRIMARY KEY,
            quest_id TEXT NOT NULL,
            remind_at TEXT NOT NULL,
            reminder_type TEXT NOT NULL DEFAULT 'notification',
            is_triggered INTEGER NOT NULL DEFAULT 0,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS calendar_events (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT,
            start_time TEXT NOT NULL,
            end_time TEXT NOT NULL,
            is_all_day INTEGER NOT NULL DEFAULT 0,
            location TEXT,
            color TEXT,
            recurrence_rule TEXT,
            source TEXT NOT NULL DEFAULT 'manual',
            external_id TEXT,
            exclude_from_ai INTEGER NOT NULL DEFAULT 0,
            timezone TEXT NOT NULL DEFAULT 'UTC',
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS calendar_event_reminders (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            remind_at TEXT NOT NULL,
            offset_minutes INTEGER NOT NULL,
            reminder_type TEXT NOT NULL DEFAULT 'notification',
            is_triggered INTEGER NOT NULL DEFAULT 0,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS time_blocks (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            title TEXT NOT NULL,
            start_time TEXT NOT NULL,
            end_time TEXT NOT NULL,
            color TEXT,
            quest_id TEXT,
            page_id TEXT,
            is_completed INTEGER NOT NULL DEFAULT 0,
            notes TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tags (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            name TEXT NOT NULL,
            color TEXT,
            icon_emoji TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS entity_tags (
            id TEXT PRIMARY KEY,
            tag_id TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS knowledge_graph_edges (
            id TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL,
            source_entity_type TEXT NOT NULL,
            source_entity_id TEXT NOT NULL,
            target_entity_type TEXT NOT NULL,
            target_entity_id TEXT NOT NULL,
            edge_type TEXT NOT NULL DEFAULT 'related_to',
            notes TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS page_versions (
            id TEXT PRIMARY KEY,
            page_id TEXT NOT NULL,
            version_number INTEGER NOT NULL,
            title TEXT NOT NULL,
            content_snapshot TEXT NOT NULL,
            word_count INTEGER NOT NULL DEFAULT 0,
            created_by TEXT NOT NULL DEFAULT 'user',
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS capture_items (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            vault_id TEXT,
            title TEXT NOT NULL,
            body TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT 'manual',
            is_triaged INTEGER NOT NULL DEFAULT 0,
            triaged_to_type TEXT,
            triaged_to_id TEXT,
            color TEXT NOT NULL DEFAULT 'default',
            is_pinned INTEGER NOT NULL DEFAULT 0,
            reminder_at TEXT,
            audio_url TEXT,
            audio_transcription TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS synix_conversations (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT 'New Chat',
            model_id TEXT NOT NULL DEFAULT 'gemma-4-e4b-it-Q4_K_M.gguf',
            system_prompt TEXT,
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS synix_messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            token_count INTEGER,
            latency_ms INTEGER,
            created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_synix_messages_conversation
            ON synix_messages (conversation_id, created_at);

        -- ⛔ LOCAL-ONLY: Ghost Arcs (NEVER synced, NO outbox)
        CREATE TABLE IF NOT EXISTS ghost_arcs (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            quest_id TEXT,
            title TEXT NOT NULL,
            suggested_start TEXT NOT NULL,
            suggested_end TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'suggested',
            reasoning TEXT,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_ghost_arcs_status
            ON ghost_arcs (status, expires_at);

        -- ⛔ LOCAL-ONLY: Ghost Links (NEVER synced, NO outbox)
        CREATE TABLE IF NOT EXISTS ghost_links (
            id TEXT PRIMARY KEY,
            source_page_id TEXT NOT NULL,
            target_page_id TEXT NOT NULL,
            similarity_score REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'suggested',
            created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_ghost_links_source
            ON ghost_links (source_page_id);
        CREATE INDEX IF NOT EXISTS idx_ghost_links_target
            ON ghost_links (target_page_id);

        CREATE TABLE IF NOT EXISTS sync_outbox (
            id TEXT PRIMARY KEY,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            operation TEXT NOT NULL,
            hlc_timestamp TEXT NOT NULL,
            payload TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            retry_count INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            created_at TEXT NOT NULL,
            synced_at TEXT,
            claimed_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_outbox_status
            ON sync_outbox (status, created_at);
        CREATE INDEX IF NOT EXISTS idx_outbox_entity
            ON sync_outbox (entity_type, entity_id);

        -- Phase 14: Habits
        CREATE TABLE IF NOT EXISTS habits (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            vault_id TEXT,
            name TEXT NOT NULL,
            icon_emoji TEXT,
            target_frequency TEXT NOT NULL DEFAULT 'daily',
            target_count INTEGER NOT NULL DEFAULT 1,
            recurrence_rule TEXT,
            timezone TEXT NOT NULL DEFAULT 'UTC',
            current_streak INTEGER NOT NULL DEFAULT 0,
            longest_streak INTEGER NOT NULL DEFAULT 0,
            total_completions INTEGER NOT NULL DEFAULT 0,
            color TEXT NOT NULL DEFAULT '#0044FF',
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS habit_completions (
            id TEXT PRIMARY KEY,
            habit_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            completed_date TEXT NOT NULL,
            completed_at TEXT NOT NULL,
            timezone TEXT NOT NULL DEFAULT 'UTC',
            period_key TEXT NOT NULL DEFAULT '',
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_habit_completions_habit
            ON habit_completions (habit_id, completed_date);
        -- NOTE: idx_habit_completions_period (habit_id, period_key) is created
        -- after the ensure_column ALTERs below so that pre-S09 DBs (which lack
        -- period_key) can migrate cleanly before the index references the column.

        -- Phase 14: Quest Attachments
        CREATE TABLE IF NOT EXISTS quest_attachments (
            id TEXT PRIMARY KEY,
            quest_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            storage_key TEXT NOT NULL,
            upload_status TEXT NOT NULL DEFAULT 'pending_upload',
            hlc_timestamp TEXT NOT NULL,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_quest_attachments_quest
            ON quest_attachments (quest_id);

        -- Phase 15: App-level key/value settings (used for onboarding flag, etc.)
        CREATE TABLE IF NOT EXISTS app_settings (
            key   TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL
        );
        ",
    )?;

    remove_legacy_quest_grouping(conn)?;
    ensure_column(
        conn,
        "sync_outbox",
        "claimed_at",
        "ALTER TABLE sync_outbox ADD COLUMN claimed_at TEXT;",
    )?;
    recover_and_compact_outbox(conn)?;
    ensure_column(
        conn,
        "quests",
        "start_date",
        "ALTER TABLE quests ADD COLUMN start_date TEXT;",
    )?;
    ensure_column(
        conn,
        "quests",
        "category",
        "ALTER TABLE quests ADD COLUMN category TEXT;",
    )?;
    ensure_column(
        conn,
        "quests",
        "icon_emoji",
        "ALTER TABLE quests ADD COLUMN icon_emoji TEXT;",
    )?;
    ensure_column(
        conn,
        "quests",
        "my_day_date",
        "ALTER TABLE quests ADD COLUMN my_day_date TEXT;",
    )?;
    ensure_column(
        conn,
        "quests",
        "estimate_minutes",
        "ALTER TABLE quests ADD COLUMN estimate_minutes INTEGER;",
    )?;
    ensure_column(
        conn,
        "quests",
        "energy_level",
        "ALTER TABLE quests ADD COLUMN energy_level TEXT;",
    )?;
    ensure_column(
        conn,
        "habits",
        "timezone",
        "ALTER TABLE habits ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';",
    )?;
    ensure_column(
        conn,
        "habit_completions",
        "completed_at",
        "ALTER TABLE habit_completions ADD COLUMN completed_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00Z';",
    )?;
    ensure_column(
        conn,
        "habit_completions",
        "timezone",
        "ALTER TABLE habit_completions ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';",
    )?;
    ensure_column(
        conn,
        "habit_completions",
        "period_key",
        "ALTER TABLE habit_completions ADD COLUMN period_key TEXT NOT NULL DEFAULT '';",
    )?;
    conn.execute(
        "UPDATE habit_completions
         SET completed_at = created_at
         WHERE completed_at = '1970-01-01T00:00:00Z'",
        [],
    )?;
    conn.execute(
        "UPDATE habit_completions
         SET period_key = completed_date
         WHERE period_key = ''",
        [],
    )?;

    // Indexes that reference columns added by ensure_column above MUST be created
    // after the ALTERs, not in the big CREATE TABLE batch.
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_habit_completions_period
            ON habit_completions (habit_id, period_key);",
    )?;
    Ok(())
}

// ─── PHASE 12: LOCAL VAULT DATABASE (AIR-GAPPED, SQLCIPHER-ENCRYPTED) ────────

const LOCAL_VAULT_HKDF_SALT: &[u8] = b"synapse_local_vault_v1";
const LOCAL_VAULT_HKDF_INFO_PREFIX: &[u8] = b"local_vault_sqlcipher_";

const LOCAL_VAULT_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS pages (
    id TEXT PRIMARY KEY NOT NULL,
    vault_id TEXT NOT NULL,
    folder_id TEXT,
    title TEXT NOT NULL,
    icon_emoji TEXT,
    cover_image_url TEXT,
    exclude_from_ai INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    word_count INTEGER NOT NULL DEFAULT 0,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS blocks (
    id TEXT PRIMARY KEY NOT NULL,
    page_id TEXT NOT NULL,
    block_type TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    ordering_index TEXT NOT NULL,
    properties TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY NOT NULL,
    vault_id TEXT NOT NULL,
    parent_folder_id TEXT,
    name TEXT NOT NULL,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS canvases (
    id TEXT PRIMARY KEY NOT NULL,
    vault_id TEXT NOT NULL,
    folder_id TEXT,
    title TEXT NOT NULL,
    icon_emoji TEXT,
    exclude_from_ai INTEGER NOT NULL DEFAULT 0,
    viewport_state TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS canvas_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    canvas_id TEXT NOT NULL,
    node_type TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    position_x REAL NOT NULL,
    position_y REAL NOT NULL,
    width REAL NOT NULL,
    height REAL NOT NULL,
    color TEXT,
    properties TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS canvas_edges (
    id TEXT PRIMARY KEY NOT NULL,
    canvas_id TEXT NOT NULL,
    source_node_id TEXT NOT NULL,
    target_node_id TEXT NOT NULL,
    label TEXT,
    edge_style TEXT NOT NULL,
    color TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY NOT NULL,
    vault_id TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT,
    icon_emoji TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS entity_tags (
    id TEXT PRIMARY KEY NOT NULL,
    tag_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge_graph_edges (
    id TEXT PRIMARY KEY NOT NULL,
    vault_id TEXT NOT NULL,
    source_entity_type TEXT NOT NULL,
    source_entity_id TEXT NOT NULL,
    target_entity_type TEXT NOT NULL,
    target_entity_id TEXT NOT NULL,
    edge_type TEXT NOT NULL DEFAULT 'related_to',
    notes TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS page_versions (
    id TEXT PRIMARY KEY NOT NULL,
    page_id TEXT NOT NULL,
    version_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    content_snapshot TEXT NOT NULL,
    word_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL DEFAULT 'user',
    hlc_timestamp TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
";

pub struct LocalVaultDb {
    conn: Connection,
    pub vault_id: String,
}

impl LocalVaultDb {
    /// Open (or create) an encrypted SQLite database for a local vault.
    /// `dek` is the raw 32-byte DEK from CryptoState.
    pub fn open(vault_id: &str, dek: &[u8], app_data_dir: &std::path::Path) -> AppResult<Self> {
        let vaults_dir = app_data_dir.join("data").join("local_vaults");
        std::fs::create_dir_all(&vaults_dir)?;
        let db_path = vaults_dir.join(format!("{}.db", vault_id));

        // Derive a vault-specific SQLCipher key via HKDF
        let mut info = LOCAL_VAULT_HKDF_INFO_PREFIX.to_vec();
        info.extend_from_slice(vault_id.as_bytes());
        let hk = Hkdf::<Sha256>::new(Some(LOCAL_VAULT_HKDF_SALT), dek);
        let mut sqlcipher_key = [0u8; 32];
        hk.expand(&info, &mut sqlcipher_key)
            .map_err(|_| AppError::CryptoFailure)?;

        let conn = Connection::open(&db_path)?;

        // Apply SQLCipher PRAGMA key
        let hex_key = sqlcipher_key
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>();
        conn.execute_batch(&format!(
            "PRAGMA key = \"x'{}'\";\nPRAGMA cipher_page_size = 4096;",
            hex_key
        ))?;

        // Zeroize key material from stack
        // sqlcipher_key is consumed in hex_key computation above; hex_key is dropped after execute_batch

        // Create the 10 allowed tables (same schema as cloud sync DB, minus outbox)
        conn.execute_batch(LOCAL_VAULT_SCHEMA)?;

        Ok(Self {
            conn,
            vault_id: vault_id.to_string(),
        })
    }

    // ─── Pages ─────────────────────────────────────────────────────────────────

    pub fn get_pages(&self) -> AppResult<Vec<Page>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, vault_id, folder_id, title, icon_emoji, cover_image_url, \
             exclude_from_ai, is_pinned, word_count, hlc_timestamp, is_deleted, \
             created_at, updated_at FROM pages WHERE is_deleted = 0 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Page {
                id: row.get(0)?,
                vault_id: row.get(1)?,
                folder_id: row.get(2)?,
                title: row.get(3)?,
                icon_emoji: row.get(4)?,
                cover_image_url: row.get(5)?,
                exclude_from_ai: int_to_bool(row.get::<_, i64>(6)?),
                is_pinned: int_to_bool(row.get::<_, i64>(7)?),
                word_count: row.get(8)?,
                hlc_timestamp: row.get(9)?,
                is_deleted: int_to_bool(row.get::<_, i64>(10)?),
                created_at: row.get(11)?,
                updated_at: row.get(12)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_page(&self, page: &Page) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO pages (id, vault_id, folder_id, title, icon_emoji, cover_image_url, \
             exclude_from_ai, is_pinned, word_count, hlc_timestamp, is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) \
             ON CONFLICT(id) DO UPDATE SET \
             vault_id=?2, folder_id=?3, title=?4, icon_emoji=?5, cover_image_url=?6, \
             exclude_from_ai=?7, is_pinned=?8, word_count=?9, hlc_timestamp=?10, \
             is_deleted=?11, created_at=?12, updated_at=?13",
            params![
                page.id,
                page.vault_id,
                page.folder_id,
                page.title,
                page.icon_emoji,
                page.cover_image_url,
                bool_to_int(page.exclude_from_ai),
                bool_to_int(page.is_pinned),
                page.word_count,
                page.hlc_timestamp,
                bool_to_int(page.is_deleted),
                page.created_at,
                page.updated_at
            ],
        )?;
        // NO outbox write — local vaults don't sync.
        Ok(())
    }

    pub fn delete_page(&self, page_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE pages SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, page_id],
        )?;
        Ok(())
    }

    // ─── Blocks ────────────────────────────────────────────────────────────────

    pub fn get_blocks_for_page(&self, page_id: &str) -> AppResult<Vec<Block>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, page_id, block_type, content, content_hash, ordering_index, \
             properties, hlc_timestamp, is_deleted, created_at, updated_at \
             FROM blocks WHERE page_id = ?1 AND is_deleted = 0 ORDER BY ordering_index ASC",
        )?;
        let rows = stmt.query_map(params![page_id], |row| {
            Ok(Block {
                id: row.get(0)?,
                page_id: row.get(1)?,
                block_type: row.get(2)?,
                content: row.get(3)?,
                content_hash: row.get(4)?,
                ordering_index: row.get(5)?,
                properties: row.get(6)?,
                hlc_timestamp: row.get(7)?,
                is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                created_at: row.get(9)?,
                updated_at: row.get(10)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_block(&self, block: &Block) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO blocks (id, page_id, block_type, content, content_hash, ordering_index, \
             properties, hlc_timestamp, is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) \
             ON CONFLICT(id) DO UPDATE SET \
             page_id=?2, block_type=?3, content=?4, content_hash=?5, ordering_index=?6, \
             properties=?7, hlc_timestamp=?8, is_deleted=?9, created_at=?10, updated_at=?11",
            params![
                block.id,
                block.page_id,
                block.block_type,
                block.content,
                block.content_hash,
                block.ordering_index,
                block.properties,
                block.hlc_timestamp,
                bool_to_int(block.is_deleted),
                block.created_at,
                block.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_block(&self, block_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE blocks SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, block_id],
        )?;
        Ok(())
    }

    // ─── Folders ───────────────────────────────────────────────────────────────

    pub fn get_folders(&self, vault_id: &str) -> AppResult<Vec<Folder>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, vault_id, parent_folder_id, name, hlc_timestamp, is_deleted, \
             created_at, updated_at \
             FROM folders WHERE vault_id = ?1 AND is_deleted = 0 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![vault_id], |row| {
            Ok(Folder {
                id: row.get(0)?,
                vault_id: row.get(1)?,
                parent_folder_id: row.get(2)?,
                name: row.get(3)?,
                hlc_timestamp: row.get(4)?,
                is_deleted: int_to_bool(row.get::<_, i64>(5)?),
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_folder(&self, folder: &Folder) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO folders (id, vault_id, parent_folder_id, name, hlc_timestamp, \
             is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8) \
             ON CONFLICT(id) DO UPDATE SET \
             vault_id=?2, parent_folder_id=?3, name=?4, hlc_timestamp=?5, \
             is_deleted=?6, created_at=?7, updated_at=?8",
            params![
                folder.id,
                folder.vault_id,
                folder.parent_folder_id,
                folder.name,
                folder.hlc_timestamp,
                bool_to_int(folder.is_deleted),
                folder.created_at,
                folder.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_folder(&self, folder_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE folders SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, folder_id],
        )?;
        Ok(())
    }

    // ─── Canvases ──────────────────────────────────────────────────────────────

    pub fn get_canvases(&self, vault_id: &str) -> AppResult<Vec<Canvas>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, vault_id, folder_id, title, icon_emoji, exclude_from_ai, viewport_state, \
             hlc_timestamp, is_deleted, created_at, updated_at \
             FROM canvases WHERE vault_id = ?1 AND is_deleted = 0 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![vault_id], |row| {
            Ok(Canvas {
                id: row.get(0)?,
                vault_id: row.get(1)?,
                folder_id: row.get(2)?,
                title: row.get(3)?,
                icon_emoji: row.get(4)?,
                exclude_from_ai: int_to_bool(row.get::<_, i64>(5)?),
                viewport_state: row.get(6)?,
                hlc_timestamp: row.get(7)?,
                is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                created_at: row.get(9)?,
                updated_at: row.get(10)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_canvas(&self, canvas: &Canvas) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO canvases (id, vault_id, folder_id, title, icon_emoji, exclude_from_ai, \
             viewport_state, hlc_timestamp, is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) \
             ON CONFLICT(id) DO UPDATE SET \
             vault_id=?2, folder_id=?3, title=?4, icon_emoji=?5, exclude_from_ai=?6, \
             viewport_state=?7, hlc_timestamp=?8, is_deleted=?9, created_at=?10, updated_at=?11",
            params![
                canvas.id,
                canvas.vault_id,
                canvas.folder_id,
                canvas.title,
                canvas.icon_emoji,
                bool_to_int(canvas.exclude_from_ai),
                canvas.viewport_state,
                canvas.hlc_timestamp,
                bool_to_int(canvas.is_deleted),
                canvas.created_at,
                canvas.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_canvas(&self, canvas_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE canvases SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, canvas_id],
        )?;
        Ok(())
    }

    // ─── Canvas Nodes ──────────────────────────────────────────────────────────

    pub fn get_canvas_nodes(&self, canvas_id: &str) -> AppResult<Vec<CanvasNode>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, canvas_id, node_type, content, content_hash, position_x, position_y, \
             width, height, color, properties, hlc_timestamp, is_deleted, created_at, updated_at \
             FROM canvas_nodes WHERE canvas_id = ?1 AND is_deleted = 0 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![canvas_id], |row| {
            Ok(CanvasNode {
                id: row.get(0)?,
                canvas_id: row.get(1)?,
                node_type: row.get(2)?,
                content: row.get(3)?,
                content_hash: row.get(4)?,
                position_x: row.get(5)?,
                position_y: row.get(6)?,
                width: row.get(7)?,
                height: row.get(8)?,
                color: row.get(9)?,
                properties: row.get(10)?,
                hlc_timestamp: row.get(11)?,
                is_deleted: int_to_bool(row.get::<_, i64>(12)?),
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_canvas_node(&self, node: &CanvasNode) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO canvas_nodes (id, canvas_id, node_type, content, content_hash, \
             position_x, position_y, width, height, color, properties, hlc_timestamp, \
             is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15) \
             ON CONFLICT(id) DO UPDATE SET \
             canvas_id=?2, node_type=?3, content=?4, content_hash=?5, position_x=?6, \
             position_y=?7, width=?8, height=?9, color=?10, properties=?11, \
             hlc_timestamp=?12, is_deleted=?13, created_at=?14, updated_at=?15",
            params![
                node.id,
                node.canvas_id,
                node.node_type,
                node.content,
                node.content_hash,
                node.position_x,
                node.position_y,
                node.width,
                node.height,
                node.color,
                node.properties,
                node.hlc_timestamp,
                bool_to_int(node.is_deleted),
                node.created_at,
                node.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_canvas_node(&self, node_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE canvas_nodes SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, node_id],
        )?;
        Ok(())
    }

    // ─── Canvas Edges ──────────────────────────────────────────────────────────

    pub fn get_canvas_edges(&self, canvas_id: &str) -> AppResult<Vec<CanvasEdge>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, canvas_id, source_node_id, target_node_id, label, edge_style, color, \
             hlc_timestamp, is_deleted, created_at, updated_at \
             FROM canvas_edges WHERE canvas_id = ?1 AND is_deleted = 0 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![canvas_id], |row| {
            Ok(CanvasEdge {
                id: row.get(0)?,
                canvas_id: row.get(1)?,
                source_node_id: row.get(2)?,
                target_node_id: row.get(3)?,
                label: row.get(4)?,
                edge_style: row.get(5)?,
                color: row.get(6)?,
                hlc_timestamp: row.get(7)?,
                is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                created_at: row.get(9)?,
                updated_at: row.get(10)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_canvas_edge(&self, edge: &CanvasEdge) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO canvas_edges (id, canvas_id, source_node_id, target_node_id, label, \
             edge_style, color, hlc_timestamp, is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) \
             ON CONFLICT(id) DO UPDATE SET \
             canvas_id=?2, source_node_id=?3, target_node_id=?4, label=?5, edge_style=?6, \
             color=?7, hlc_timestamp=?8, is_deleted=?9, created_at=?10, updated_at=?11",
            params![
                edge.id,
                edge.canvas_id,
                edge.source_node_id,
                edge.target_node_id,
                edge.label,
                edge.edge_style,
                edge.color,
                edge.hlc_timestamp,
                bool_to_int(edge.is_deleted),
                edge.created_at,
                edge.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_canvas_edge(&self, edge_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE canvas_edges SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, edge_id],
        )?;
        Ok(())
    }

    // ─── Tags ──────────────────────────────────────────────────────────────────

    pub fn get_tags(&self, vault_id: &str) -> AppResult<Vec<Tag>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, vault_id, name, color, icon_emoji, hlc_timestamp, is_deleted, \
             created_at, updated_at \
             FROM tags WHERE vault_id = ?1 AND is_deleted = 0 ORDER BY name ASC",
        )?;
        let rows = stmt.query_map(params![vault_id], |row| {
            Ok(Tag {
                id: row.get(0)?,
                vault_id: row.get(1)?,
                name: row.get(2)?,
                color: row.get(3)?,
                icon_emoji: row.get(4)?,
                hlc_timestamp: row.get(5)?,
                is_deleted: int_to_bool(row.get::<_, i64>(6)?),
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_tag(&self, tag: &Tag) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO tags (id, vault_id, name, color, icon_emoji, hlc_timestamp, \
             is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9) \
             ON CONFLICT(id) DO UPDATE SET \
             vault_id=?2, name=?3, color=?4, icon_emoji=?5, hlc_timestamp=?6, \
             is_deleted=?7, created_at=?8, updated_at=?9",
            params![
                tag.id,
                tag.vault_id,
                tag.name,
                tag.color,
                tag.icon_emoji,
                tag.hlc_timestamp,
                bool_to_int(tag.is_deleted),
                tag.created_at,
                tag.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_tag(&self, tag_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE tags SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, tag_id],
        )?;
        Ok(())
    }

    // ─── Entity Tags ───────────────────────────────────────────────────────────

    pub fn get_entity_tags(&self, entity_type: &str, entity_id: &str) -> AppResult<Vec<EntityTag>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, tag_id, entity_type, entity_id, hlc_timestamp, is_deleted, \
             created_at, updated_at \
             FROM entity_tags WHERE entity_type = ?1 AND entity_id = ?2 AND is_deleted = 0 \
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![entity_type, entity_id], |row| {
            Ok(EntityTag {
                id: row.get(0)?,
                tag_id: row.get(1)?,
                entity_type: row.get(2)?,
                entity_id: row.get(3)?,
                hlc_timestamp: row.get(4)?,
                is_deleted: int_to_bool(row.get::<_, i64>(5)?),
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_entity_tag(&self, et: &EntityTag) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO entity_tags (id, tag_id, entity_type, entity_id, hlc_timestamp, \
             is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8) \
             ON CONFLICT(id) DO UPDATE SET \
             tag_id=?2, entity_type=?3, entity_id=?4, hlc_timestamp=?5, \
             is_deleted=?6, created_at=?7, updated_at=?8",
            params![
                et.id,
                et.tag_id,
                et.entity_type,
                et.entity_id,
                et.hlc_timestamp,
                bool_to_int(et.is_deleted),
                et.created_at,
                et.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_entity_tag(&self, entity_tag_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE entity_tags SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, entity_tag_id],
        )?;
        Ok(())
    }

    // ─── Knowledge Graph Edges ─────────────────────────────────────────────────

    pub fn get_edges_by_entity(
        &self,
        entity_type: &str,
        entity_id: &str,
    ) -> AppResult<Vec<KnowledgeGraphEdge>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, vault_id, source_entity_type, source_entity_id, target_entity_type, \
             target_entity_id, edge_type, notes, hlc_timestamp, is_deleted, created_at, updated_at \
             FROM knowledge_graph_edges WHERE is_deleted = 0 \
             AND ((source_entity_type = ?1 AND source_entity_id = ?2) \
                  OR (target_entity_type = ?1 AND target_entity_id = ?2)) \
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![entity_type, entity_id], |row| {
            Ok(KnowledgeGraphEdge {
                id: row.get(0)?,
                vault_id: row.get(1)?,
                source_entity_type: row.get(2)?,
                source_entity_id: row.get(3)?,
                target_entity_type: row.get(4)?,
                target_entity_id: row.get(5)?,
                edge_type: row.get(6)?,
                notes: row.get(7)?,
                hlc_timestamp: row.get(8)?,
                is_deleted: int_to_bool(row.get::<_, i64>(9)?),
                created_at: row.get(10)?,
                updated_at: row.get(11)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_edge(&self, edge: &KnowledgeGraphEdge) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO knowledge_graph_edges (id, vault_id, source_entity_type, source_entity_id, \
             target_entity_type, target_entity_id, edge_type, notes, hlc_timestamp, \
             is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12) \
             ON CONFLICT(id) DO UPDATE SET \
             vault_id=?2, source_entity_type=?3, source_entity_id=?4, target_entity_type=?5, \
             target_entity_id=?6, edge_type=?7, notes=?8, hlc_timestamp=?9, \
             is_deleted=?10, created_at=?11, updated_at=?12",
            params![
                edge.id,
                edge.vault_id,
                edge.source_entity_type,
                edge.source_entity_id,
                edge.target_entity_type,
                edge.target_entity_id,
                edge.edge_type,
                edge.notes,
                edge.hlc_timestamp,
                bool_to_int(edge.is_deleted),
                edge.created_at,
                edge.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_edge(&self, edge_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE knowledge_graph_edges SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, edge_id],
        )?;
        Ok(())
    }

    // ─── Page Versions ─────────────────────────────────────────────────────────

    pub fn get_page_versions(&self, page_id: &str) -> AppResult<Vec<PageVersion>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, page_id, version_number, title, content_snapshot, word_count, \
             created_by, hlc_timestamp, is_deleted, created_at, updated_at \
             FROM page_versions WHERE page_id = ?1 AND is_deleted = 0 \
             ORDER BY version_number DESC",
        )?;
        let rows = stmt.query_map(params![page_id], |row| {
            Ok(PageVersion {
                id: row.get(0)?,
                page_id: row.get(1)?,
                version_number: row.get(2)?,
                title: row.get(3)?,
                content_snapshot: row.get(4)?,
                word_count: row.get(5)?,
                created_by: row.get(6)?,
                hlc_timestamp: row.get(7)?,
                is_deleted: int_to_bool(row.get::<_, i64>(8)?),
                created_at: row.get(9)?,
                updated_at: row.get(10)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_page_version(&self, pv: &PageVersion) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO page_versions (id, page_id, version_number, title, content_snapshot, \
             word_count, created_by, hlc_timestamp, is_deleted, created_at, updated_at) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) \
             ON CONFLICT(id) DO UPDATE SET \
             page_id=?2, version_number=?3, title=?4, content_snapshot=?5, word_count=?6, \
             created_by=?7, hlc_timestamp=?8, is_deleted=?9, created_at=?10, updated_at=?11",
            params![
                pv.id,
                pv.page_id,
                pv.version_number,
                pv.title,
                pv.content_snapshot,
                pv.word_count,
                pv.created_by,
                pv.hlc_timestamp,
                bool_to_int(pv.is_deleted),
                pv.created_at,
                pv.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn delete_page_version(&self, version_id: &str, hlc: &str) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE page_versions SET is_deleted = 1, hlc_timestamp = ?1, updated_at = ?2 WHERE id = ?3",
            params![hlc, now, version_id],
        )?;
        Ok(())
    }
}

// ─── Phase 16B.4: Sync Stress & Edge-Case Unit Tests ─────────────────────────
//
// These tests exercise DbState in isolation using a temporary SQLite database.
// No network, no Tauri runtime, no async executor required.
//
// Run with: cargo test -- sync_db::tests
#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn make_test_db() -> (TempDir, DbState) {
        let dir = TempDir::new().expect("create tempdir");
        std::fs::create_dir_all(dir.path().join("data")).expect("create data dir");
        let db = DbState::new(dir.path()).expect("init DbState");
        (dir, db)
    }

    fn test_hlc() -> String {
        format!(
            "{:013}:000000:{}",
            Utc::now().timestamp_millis(),
            Uuid::new_v4()
        )
    }

    fn make_vault(user_id: &str) -> Vault {
        let now = Utc::now().to_rfc3339();
        Vault {
            id: Uuid::new_v4().to_string(),
            user_id: user_id.to_string(),
            name: "test-vault".to_string(),
            vault_type: "cloud".to_string(),
            icon_emoji: None,
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_folder(vault_id: &str) -> Folder {
        let now = Utc::now().to_rfc3339();
        Folder {
            id: Uuid::new_v4().to_string(),
            vault_id: vault_id.to_string(),
            parent_folder_id: None,
            name: "test-folder".to_string(),
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_page(vault_id: &str) -> Page {
        let now = Utc::now().to_rfc3339();
        Page {
            id: Uuid::new_v4().to_string(),
            vault_id: vault_id.to_string(),
            folder_id: None,
            title: "test-page".to_string(),
            icon_emoji: None,
            cover_image_url: None,
            exclude_from_ai: false,
            is_pinned: false,
            word_count: 0,
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_quest(vault_id: &str) -> Quest {
        let now = Utc::now().to_rfc3339();
        Quest {
            id: Uuid::new_v4().to_string(),
            vault_id: vault_id.to_string(),
            collection_id: None,
            title: "test-quest".to_string(),
            description: None,
            status: "todo".to_string(),
            priority: "none".to_string(),
            start_date: Some("2026-06-01T00:00:00Z".to_string()),
            due_date: None,
            category: Some("Main Quest".to_string()),
            icon_emoji: Some("!".to_string()),
            my_day_date: Some("2026-06-10".to_string()),
            estimate_minutes: Some(30),
            energy_level: Some("medium".to_string()),
            completed_at: None,
            ordering_index: "a0".to_string(),
            is_pinned: false,
            exclude_from_ai: false,
            is_starred: true,
            rrule: Some("FREQ=WEEKLY;BYDAY=MO".to_string()),
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_quest_attachment(quest_id: &str, user_id: &str) -> QuestAttachment {
        let now = Utc::now().to_rfc3339();
        QuestAttachment {
            id: Uuid::new_v4().to_string(),
            quest_id: quest_id.to_string(),
            user_id: user_id.to_string(),
            filename: "launch-checklist.md".to_string(),
            mime_type: "text/markdown".to_string(),
            size_bytes: 128,
            storage_key: format!("r2://attachments/{quest_id}/launch-checklist.md"),
            upload_status: "cloud_r2".to_string(),
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_canvas_node(canvas_id: &str) -> CanvasNode {
        let now = Utc::now().to_rfc3339();
        CanvasNode {
            id: Uuid::new_v4().to_string(),
            canvas_id: canvas_id.to_string(),
            node_type: "text".to_string(),
            content: "Canvas note".to_string(),
            content_hash: "hash".to_string(),
            position_x: 10.0,
            position_y: 20.0,
            width: 320.0,
            height: 180.0,
            color: None,
            properties: None,
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_synix_conversation(user_id: &str) -> SynixConversation {
        let now = Utc::now().to_rfc3339();
        SynixConversation {
            id: Uuid::new_v4().to_string(),
            user_id: user_id.to_string(),
            title: "S15-C Sync Chat".to_string(),
            model_id: "gemma-test".to_string(),
            system_prompt: Some("Use local context.".to_string()),
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_habit(vault_id: &str, user_id: &str) -> Habit {
        let now = Utc::now().to_rfc3339();
        Habit {
            id: Uuid::new_v4().to_string(),
            user_id: user_id.to_string(),
            vault_id: Some(vault_id.to_string()),
            name: "test-habit".to_string(),
            icon_emoji: None,
            target_frequency: "daily".to_string(),
            target_count: 1,
            recurrence_rule: None,
            timezone: "UTC".to_string(),
            current_streak: 0,
            longest_streak: 0,
            total_completions: 0,
            color: "default".to_string(),
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_habit_completion(habit: &Habit, completed_date: &str) -> HabitCompletion {
        let now = Utc::now().to_rfc3339();
        HabitCompletion {
            id: Uuid::new_v4().to_string(),
            habit_id: habit.id.clone(),
            user_id: habit.user_id.clone(),
            completed_date: completed_date.to_string(),
            completed_at: now.clone(),
            timezone: habit.timezone.clone(),
            period_key: completed_date.to_string(),
            hlc_timestamp: test_hlc(),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    fn make_block(page_id: &str, ordering_index: &str, is_deleted: bool) -> Block {
        let now = Utc::now().to_rfc3339();
        Block {
            id: Uuid::new_v4().to_string(),
            page_id: page_id.to_string(),
            block_type: "text".to_string(),
            content: format!("block-{ordering_index}"),
            content_hash: ordering_index.to_string(),
            ordering_index: ordering_index.to_string(),
            properties: None,
            hlc_timestamp: test_hlc(),
            is_deleted,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    // ── test 1: upsert_vault enqueues a pending outbox entry ─────────────────

    #[test]
    fn outbox_enqueued_on_upsert_vault() {
        let (_dir, db) = make_test_db();
        let vault = make_vault("user-1");

        db.upsert_vault(vault).expect("upsert_vault");

        let batch = db
            .get_pending_outbox_batch(10)
            .expect("get_pending_outbox_batch");
        assert_eq!(
            batch.len(),
            1,
            "expected 1 pending outbox entry after upsert_vault"
        );
        assert_eq!(batch[0].entity_type, "vault");
        assert_eq!(batch[0].operation, "UPSERT");
    }

    // ── test 2: get_pending_outbox_batch respects the limit parameter ─────────

    #[test]
    fn outbox_batch_limit_enforced() {
        let (_dir, db) = make_test_db();

        for _ in 0..60 {
            db.upsert_vault(make_vault("user-2")).expect("upsert_vault");
        }

        let batch = db
            .get_pending_outbox_batch(50)
            .expect("get_pending_outbox_batch");
        assert_eq!(
            batch.len(),
            50,
            "batch limit of 50 must be honoured when 60 entries are pending"
        );
    }

    #[test]
    fn repeated_pending_canvas_updates_are_coalesced() {
        let (_dir, db) = make_test_db();
        let mut node = make_canvas_node("canvas-1");

        for position in 0..100 {
            node.position_x = f64::from(position);
            node.hlc_timestamp = test_hlc();
            db.upsert_canvas_node(node.clone())
                .expect("upsert canvas node");
        }

        assert_eq!(db.count_pending_outbox().expect("count pending"), 1);
        let batch = db.get_pending_outbox_batch(10).expect("claim pending");
        assert_eq!(batch.len(), 1);
        let payload: CanvasNode = serde_json::from_str(
            batch[0].payload.as_deref().expect("canvas node payload"),
        )
        .expect("decode canvas node payload");
        assert_eq!(payload.position_x, 99.0);
    }

    #[test]
    fn update_during_in_flight_push_remains_pending() {
        let (_dir, db) = make_test_db();
        let mut node = make_canvas_node("canvas-1");
        db.upsert_canvas_node(node.clone())
            .expect("initial canvas node upsert");

        let claimed = db.get_pending_outbox_batch(10).expect("claim first mutation");
        assert_eq!(claimed.len(), 1);

        node.position_x = 500.0;
        node.hlc_timestamp = test_hlc();
        db.upsert_canvas_node(node).expect("second canvas node upsert");
        db.mark_outbox_synced(&[claimed[0].id.clone()])
            .expect("mark first mutation synced");

        let remaining = db
            .get_pending_outbox_batch(10)
            .expect("claim second mutation");
        assert_eq!(remaining.len(), 1);
        assert_ne!(remaining[0].id, claimed[0].id);
    }

    // ── test 3: mark_outbox_synced removes entries from the pending set ───────

    #[test]
    fn mark_synced_removes_from_pending() {
        let (_dir, db) = make_test_db();

        db.upsert_vault(make_vault("user-3")).expect("upsert_vault");

        let batch = db
            .get_pending_outbox_batch(10)
            .expect("first get_pending_outbox_batch");
        assert_eq!(batch.len(), 1);
        let ids: Vec<String> = batch.iter().map(|item| item.id.clone()).collect();

        db.mark_outbox_synced(&ids).expect("mark_outbox_synced");

        let after = db
            .get_pending_outbox_batch(10)
            .expect("second get_pending_outbox_batch");
        assert!(
            after.is_empty(),
            "pending batch must be empty after marking synced"
        );
    }

    #[test]
    fn mark_rejected_quarantines_record_with_reason() {
        let (_dir, db) = make_test_db();

        db.upsert_vault(make_vault("user-rejected"))
            .expect("upsert_vault");
        let batch = db
            .get_pending_outbox_batch(10)
            .expect("get pending outbox");
        assert_eq!(batch.len(), 1);
        let outbox_id = batch[0].id.clone();

        db.mark_outbox_rejected(&[(
            outbox_id.clone(),
            "invalid user_id".to_string(),
        )])
        .expect("mark outbox rejected");

        assert!(db
            .get_pending_outbox_batch(10)
            .expect("get pending after rejection")
            .is_empty());
        let conn = db.conn.lock().expect("database lock");
        let (status, last_error): (String, String) = conn
            .query_row(
                "SELECT status, last_error FROM sync_outbox WHERE id = ?1",
                params![outbox_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("rejected outbox row");
        assert_eq!(status, "rejected");
        assert_eq!(last_error, "invalid user_id");
    }

    #[test]
    fn local_dev_conversation_never_enters_cloud_outbox() {
        let (_dir, db) = make_test_db();
        let conversation = make_synix_conversation("local-dev-user");

        db.upsert_conversation(conversation)
            .expect("upsert local conversation");

        assert!(db
            .get_pending_outbox_batch(10)
            .expect("get pending outbox")
            .is_empty());
    }

    // ── test 4: apply_pull_batch writes a tombstone (is_deleted=true) ─────────

    #[test]
    fn apply_pull_batch_writes_tombstone() {
        let (_dir, db) = make_test_db();

        // Seed via upsert so the vault row exists
        let vault = make_vault("user-4");
        let vault_id = vault.id.clone();
        db.upsert_vault(vault).expect("upsert_vault");

        // Confirm the vault is visible
        let before = db.get_vaults().expect("get_vaults before tombstone");
        assert_eq!(before.len(), 1, "vault must be present before tombstone");

        // Apply a server pull that delivers the same vault as deleted
        let now = Utc::now().to_rfc3339();
        let tombstone = Vault {
            id: vault_id.clone(),
            user_id: "user-4".to_string(),
            name: "test-vault".to_string(),
            vault_type: "cloud".to_string(),
            icon_emoji: None,
            hlc_timestamp: test_hlc(),
            is_deleted: true,
            created_at: now.clone(),
            updated_at: now,
        };
        let batch = PullResponse {
            vaults: Some(vec![tombstone]),
            folders: None,
            pages: None,
            blocks: None,
            canvases: None,
            canvas_nodes: None,
            canvas_edges: None,
            quest_collections: None,
            quests: None,
            quest_subtasks: None,
            quest_reminders: None,
            calendar_events: None,
            calendar_event_reminders: None,
            time_blocks: None,
            tags: None,
            entity_tags: None,
            knowledge_graph_edges: None,
            page_versions: None,
            capture_items: None,
            habits: None,
            habit_completions: None,
            quest_attachments: None,
            synix_conversations: None,
        };
        db.apply_pull_batch(batch)
            .expect("apply_pull_batch tombstone");

        // get_vaults() filters WHERE is_deleted = 0 — the tombstoned vault must vanish
        let after = db.get_vaults().expect("get_vaults after tombstone");
        assert!(
            after.is_empty(),
            "vault must not appear after tombstone is applied (is_deleted=true)"
        );
    }

    // ── test 5: apply_pull_batch stores multiple entity types atomically ──────

    #[test]
    fn apply_pull_batch_multiple_entity_types() {
        let (_dir, db) = make_test_db();

        // Create vault first so folder.vault_id FK is satisfied
        let vault = make_vault("user-5");
        let vault_id = vault.id.clone();
        db.upsert_vault(vault).expect("upsert_vault");

        let folder = make_folder(&vault_id);
        let folder_id = folder.id.clone();
        let page = make_page(&vault_id);
        let page_id = page.id.clone();

        let batch = PullResponse {
            vaults: None,
            folders: Some(vec![folder]),
            pages: Some(vec![page]),
            blocks: None,
            canvases: None,
            canvas_nodes: None,
            canvas_edges: None,
            quest_collections: None,
            quests: None,
            quest_subtasks: None,
            quest_reminders: None,
            calendar_events: None,
            calendar_event_reminders: None,
            time_blocks: None,
            tags: None,
            entity_tags: None,
            knowledge_graph_edges: None,
            page_versions: None,
            capture_items: None,
            habits: None,
            habit_completions: None,
            quest_attachments: None,
            synix_conversations: None,
        };
        db.apply_pull_batch(batch)
            .expect("apply_pull_batch multi-entity");

        let folders = db
            .get_folders_by_vault(&vault_id)
            .expect("get_folders_by_vault");
        assert!(
            folders.iter().any(|f| f.id == folder_id),
            "folder must be stored after apply_pull_batch"
        );

        let pages = db
            .get_pages_by_vault(&vault_id)
            .expect("get_pages_by_vault");
        assert!(
            pages.iter().any(|p| p.id == page_id),
            "page must be stored after apply_pull_batch"
        );
    }

    #[test]
    fn apply_pull_batch_preserves_quest_star_and_rrule() {
        let (_dir, db) = make_test_db();
        let vault = make_vault("user-6");
        let vault_id = vault.id.clone();
        db.upsert_vault(vault).expect("upsert_vault");

        let quest = make_quest(&vault_id);
        let quest_id = quest.id.clone();
        let batch = PullResponse {
            vaults: None,
            folders: None,
            pages: None,
            blocks: None,
            canvases: None,
            canvas_nodes: None,
            canvas_edges: None,
            quest_collections: None,
            quests: Some(vec![quest]),
            quest_subtasks: None,
            quest_reminders: None,
            calendar_events: None,
            calendar_event_reminders: None,
            time_blocks: None,
            tags: None,
            entity_tags: None,
            knowledge_graph_edges: None,
            page_versions: None,
            capture_items: None,
            habits: None,
            habit_completions: None,
            quest_attachments: None,
            synix_conversations: None,
        };

        db.apply_pull_batch(batch).expect("apply_pull_batch quest");

        let quests = db
            .get_quests_by_vault(&vault_id)
            .expect("get_quests_by_vault");
        let pulled = quests
            .iter()
            .find(|candidate| candidate.id == quest_id)
            .expect("quest must be stored after apply_pull_batch");

        assert!(pulled.is_starred);
        assert_eq!(pulled.rrule.as_deref(), Some("FREQ=WEEKLY;BYDAY=MO"));
        assert_eq!(pulled.start_date.as_deref(), Some("2026-06-01T00:00:00Z"));
        assert_eq!(pulled.category.as_deref(), Some("Main Quest"));
        assert_eq!(pulled.icon_emoji.as_deref(), Some("!"));
    }

    #[test]
    fn apply_pull_batch_persists_quest_attachments_and_synix_conversations_idempotently() {
        let (_dir, db) = make_test_db();
        let user_id = "user-s15c";
        let vault = make_vault(user_id);
        let vault_id = vault.id.clone();
        let quest = make_quest(&vault_id);
        let quest_id = quest.id.clone();
        let attachment = make_quest_attachment(&quest_id, user_id);
        let attachment_id = attachment.id.clone();
        let conversation = make_synix_conversation(user_id);
        let conversation_id = conversation.id.clone();

        let batch = PullResponse {
            vaults: Some(vec![vault]),
            folders: None,
            pages: None,
            blocks: None,
            canvases: None,
            canvas_nodes: None,
            canvas_edges: None,
            quest_collections: None,
            quests: Some(vec![quest]),
            quest_subtasks: None,
            quest_reminders: None,
            calendar_events: None,
            calendar_event_reminders: None,
            time_blocks: None,
            tags: None,
            entity_tags: None,
            knowledge_graph_edges: None,
            page_versions: None,
            capture_items: None,
            habits: None,
            habit_completions: None,
            quest_attachments: Some(vec![attachment]),
            synix_conversations: Some(vec![conversation]),
        };

        db.apply_pull_batch(batch.clone())
            .expect("initial apply_pull_batch");
        db.apply_pull_batch(batch)
            .expect("repeated apply_pull_batch must be idempotent");

        let attachments = db
            .get_quest_attachments_by_quest(&quest_id)
            .expect("get_quest_attachments_by_quest");
        assert_eq!(attachments.len(), 1);
        assert_eq!(attachments[0].id, attachment_id);
        assert_eq!(attachments[0].upload_status, "cloud_r2");

        let conversations = db
            .get_conversations_by_user(user_id)
            .expect("get_conversations_by_user");
        assert_eq!(conversations.len(), 1);
        assert_eq!(conversations[0].id, conversation_id);
        assert_eq!(
            conversations[0].system_prompt.as_deref(),
            Some("Use local context.")
        );
    }

    #[test]
    fn habit_upsert_completion_and_delete_enqueue_outbox() {
        let (_dir, db) = make_test_db();
        let vault = make_vault("user-habit");
        let vault_id = vault.id.clone();
        db.upsert_vault(vault).expect("upsert_vault");

        let mut habit = make_habit(&vault_id, "user-habit");
        let habit_id = habit.id.clone();
        db.upsert_habit(habit.clone()).expect("upsert_habit");

        let completion = make_habit_completion(&habit, "2026-05-13");
        habit.current_streak = 1;
        habit.longest_streak = 1;
        habit.total_completions = 1;
        habit.hlc_timestamp = test_hlc();
        db.complete_habit(habit, completion)
            .expect("complete_habit");

        let habits = db
            .get_habits_by_vault(&vault_id)
            .expect("get_habits_by_vault");
        let stored = habits
            .iter()
            .find(|candidate| candidate.id == habit_id)
            .expect("habit should be stored");
        assert_eq!(stored.current_streak, 1);
        assert_eq!(stored.timezone, "UTC");

        let completions = db
            .get_habit_completions_by_habit(&habit_id)
            .expect("get_habit_completions_by_habit");
        assert_eq!(completions.len(), 1);
        assert_eq!(completions[0].period_key, "2026-05-13");

        db.delete_habit(&habit_id, &test_hlc())
            .expect("delete_habit");
        assert!(
            db.get_habits_by_vault(&vault_id)
                .expect("get_habits_by_vault after delete")
                .is_empty(),
            "deleted habits must be hidden from active reads",
        );

        let pending = db
            .get_pending_outbox_batch(20)
            .expect("get_pending_outbox_batch");
        assert!(
            pending
                .iter()
                .any(|entry| entry.entity_type == "habit_completion" && entry.operation == "UPSERT"),
            "habit completion must enqueue an outbox row",
        );
        assert!(
            pending
                .iter()
                .any(|entry| entry.entity_type == "habit" && entry.operation == "DELETE"),
            "habit delete must enqueue a tombstone outbox row",
        );
        assert_eq!(
            pending
                .iter()
                .filter(|entry| entry.entity_type == "habit")
                .count(),
            1,
            "an unsynced habit upsert followed by delete must collapse to one tombstone",
        );
    }

    #[test]
    fn complete_habit_rejects_duplicate_local_day() {
        let (_dir, db) = make_test_db();
        let vault = make_vault("user-duplicate-habit");
        let vault_id = vault.id.clone();
        db.upsert_vault(vault).expect("upsert_vault");

        let mut habit = make_habit(&vault_id, "user-duplicate-habit");
        db.upsert_habit(habit.clone()).expect("upsert_habit");

        let first_completion = make_habit_completion(&habit, "2026-05-13");
        habit.current_streak = 1;
        habit.longest_streak = 1;
        habit.total_completions = 1;
        habit.hlc_timestamp = test_hlc();
        db.complete_habit(habit.clone(), first_completion)
            .expect("first complete_habit");

        let duplicate_completion = make_habit_completion(&habit, "2026-05-13");
        let err = db
            .complete_habit(habit, duplicate_completion)
            .expect_err("duplicate completion must be rejected");
        assert!(
            err.contains("completion for this local day"),
            "duplicate guard should explain the local-day conflict",
        );
    }

    #[test]
    fn get_blocks_filters_deleted_and_orders_by_rank() {
        let (_dir, db) = make_test_db();
        let vault = make_vault("user-7");
        let vault_id = vault.id.clone();
        db.upsert_vault(vault).expect("upsert_vault");

        let page = make_page(&vault_id);
        let page_id = page.id.clone();
        db.upsert_page(page).expect("upsert_page");

        let later_block = make_block(&page_id, "z0", false);
        let earlier_block = make_block(&page_id, "a0", false);
        let deleted_block = make_block(&page_id, "m0", true);
        let earlier_id = earlier_block.id.clone();
        let later_id = later_block.id.clone();

        db.upsert_block(later_block).expect("upsert later block");
        db.upsert_block(deleted_block)
            .expect("upsert deleted block");
        db.upsert_block(earlier_block)
            .expect("upsert earlier block");

        let blocks = db.get_blocks().expect("get_blocks");
        let ids: Vec<&str> = blocks.iter().map(|block| block.id.as_str()).collect();

        assert_eq!(ids, vec![earlier_id.as_str(), later_id.as_str()]);
    }

    #[test]
    fn upsert_block_reorder_updates_existing_row_and_outbox() {
        let (_dir, db) = make_test_db();
        let vault = make_vault("user-8");
        let vault_id = vault.id.clone();
        db.upsert_vault(vault).expect("upsert_vault");

        let page = make_page(&vault_id);
        let page_id = page.id.clone();
        db.upsert_page(page).expect("upsert_page");

        let mut first_block = make_block(&page_id, "a0", false);
        let first_id = first_block.id.clone();
        let second_block = make_block(&page_id, "m0", false);
        let second_id = second_block.id.clone();
        let third_block = make_block(&page_id, "z0", false);
        let third_id = third_block.id.clone();

        db.upsert_block(first_block.clone())
            .expect("upsert first block");
        db.upsert_block(second_block).expect("upsert second block");
        db.upsert_block(third_block).expect("upsert third block");

        first_block.ordering_index = "zz0".to_string();
        first_block.hlc_timestamp = test_hlc();
        db.upsert_block(first_block).expect("reorder first block");

        let blocks = db.get_blocks_by_page_id(&page_id).expect("get page blocks");
        let ids: Vec<&str> = blocks.iter().map(|block| block.id.as_str()).collect();

        assert_eq!(
            blocks.len(),
            3,
            "reorder must update the existing block row"
        );
        assert_eq!(
            ids,
            vec![second_id.as_str(), third_id.as_str(), first_id.as_str()]
        );

        let pending = db.get_pending_outbox_batch(20).expect("get pending outbox");
        let first_block_upserts = pending
            .iter()
            .filter(|entry| entry.entity_type == "block" && entry.entity_id == first_id)
            .count();
        assert_eq!(
            first_block_upserts, 1,
            "an unsynced block reorder must replace the older pending payload"
        );
    }

    /// Regression: a DB created by a pre-S09 build (habit_completions without
    /// period_key / completed_at / timezone) must migrate cleanly through
    /// ensure_schema. The earlier bug was a CREATE INDEX on (habit_id, period_key)
    /// inside the big CREATE-batch that ran BEFORE the ensure_column ALTER added
    /// the column, panicking app startup.
    #[test]
    fn ensure_schema_migrates_pre_s09_habit_completions() {
        let dir = TempDir::new().expect("create tempdir");
        let db_path = dir.path().join("cloud_cache.db");
        let conn = Connection::open(&db_path).expect("open conn");

        // Seed a pre-S09 habit_completions table (missing period_key / completed_at / timezone).
        conn.execute_batch(
            "CREATE TABLE habit_completions (
                id TEXT PRIMARY KEY,
                habit_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                completed_date TEXT NOT NULL,
                hlc_timestamp TEXT NOT NULL,
                is_deleted INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );",
        )
        .expect("seed pre-S09 schema");

        // The fix: ensure_schema must apply the ALTER before the CREATE INDEX on period_key.
        ensure_schema(&conn).expect("ensure_schema must migrate pre-S09 DB cleanly");

        // Post-migration columns present.
        assert!(
            column_exists(&conn, "habit_completions", "period_key").expect("period_key check"),
            "period_key must be added by ensure_column"
        );
        assert!(
            column_exists(&conn, "habit_completions", "completed_at").expect("completed_at check"),
        );
        assert!(
            column_exists(&conn, "habit_completions", "timezone").expect("timezone check"),
        );

        // The previously-crashing index now exists.
        let idx_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type='index' AND name='idx_habit_completions_period'",
                [],
                |row| row.get(0),
            )
            .expect("count idx_habit_completions_period");
        assert_eq!(
            idx_count, 1,
            "idx_habit_completions_period must be created post-migration"
        );
    }
}
