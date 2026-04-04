# LLD 1: Synapse Unified Data Schema

> The foundational schema that encryption, sync, and AI all depend on.

---

## Table of Contents

1. [Design Principles](#design-principles)
2. [Schema Legend](#schema-legend)
3. [Entity Relationship Diagram](#entity-relationship-diagram)
4. [Entity Catalog](#entity-catalog)
   - [Domain A: Identity & Security](#domain-a-identity--security)
   - [Domain B: Vaults & Knowledge](#domain-b-vaults--knowledge)
   - [Domain C: Actionable Data](#domain-c-actionable-data)
   - [Domain D: Quick Capture](#domain-d-quick-capture)
   - [Domain E: Notifications](#domain-e-notifications)
   - [Domain F: AI & Embeddings](#domain-f-ai--embeddings)
   - [Domain G: User Settings & Configuration](#domain-g-user-settings--configuration)
5. [Sync Metadata Mixin](#sync-metadata-mixin)
6. [Dual-Database Mapping](#dual-database-mapping)
7. [Schema Design Decisions](#schema-design-decisions)

---

## Design Principles

1. **Schema-First**: Every downstream system (encryption, sync, AI) depends on this schema. It is the single source of truth.
2. **Block-Level Granularity**: Pages are arrays of blocks. This enables block-level sync (no full-page overwrites), precise RAG retrieval (fetch the exact paragraph), and fine-grained version history.
3. **Dual-Database Portability**: Every entity must be expressible in both PostgreSQL (cloud) and SQLite (local) via SQLModel. Column types are chosen for cross-compatibility.
4. **Sync-Aware by Default**: All cloud-synced entities inherit the `SyncMixin` providing HLC timestamps and tombstone soft deletes.
5. **AI-Indexable Where Needed**: Entities that participate in RAG/semantic search are marked for embedding indexing. The schema separates content from its vector representation.
6. **Privacy Boundary Encoded in Schema**: The `vault_type` discriminator determines whether an entity can participate in sync, AI, or MCP access. This is enforced at the query layer, not just the UI.

---

## Schema Legend

| Annotation | Meaning |
|---|---|
| `PK` | Primary Key |
| `FK` | Foreign Key |
| `UK` | Unique Key |
| `SYNC` | Field participates in cloud synchronization |
| `LOCAL_ONLY` | Field exists only in local SQLite, never synced |
| `AI_INDEX` | Field is embedded into pgvector/ChromaDB for semantic search |
| `ENCRYPTED` | Field is encrypted at rest (SQLCipher for local, PostgreSQL TDE for cloud) |
| `HLC` | Hybrid Logical Clock timestamp |

---

## Entity Relationship Diagram

```mermaid
erDiagram
    %% ═══════════════════════════════════════════════════════════
    %% DOMAIN A: IDENTITY & SECURITY
    %% ═══════════════════════════════════════════════════════════

    USER {
        uuid id PK
        string email UK
        string display_name
        string avatar_url
        string google_oauth_id UK "OAuth2 provider subject ID"
        string onboarding_status "ENUM: pending, completed"
        datetime created_at
        datetime updated_at
    }

    USER_SESSION {
        uuid id PK
        uuid user_id FK
        string device_type "ENUM: desktop, mobile"
        string jwt_refresh_token_hash "Hashed - never stored raw"
        datetime issued_at
        datetime expires_at
        boolean is_revoked
    }

    %% NOTE: vault.meta file (DEK/KEK) is NOT a DB entity.
    %% It is a local filesystem JSON file outside the database.

    %% ═══════════════════════════════════════════════════════════
    %% DOMAIN B: VAULTS & KNOWLEDGE
    %% ═══════════════════════════════════════════════════════════

    VAULT {
        uuid id PK
        uuid user_id FK
        string name
        string vault_type "ENUM: cloud, local"
        string icon_emoji "Optional display icon"
        string hlc_timestamp "HLC - Cloud vaults only"
        boolean is_deleted "Tombstone - Cloud only"
        datetime created_at
        datetime updated_at
    }

    FOLDER {
        uuid id PK
        uuid vault_id FK
        uuid parent_folder_id FK "Nullable - self referencing for nesting"
        string name
        string hlc_timestamp "HLC - Cloud vaults only"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    PAGE {
        uuid id PK
        uuid vault_id FK
        uuid folder_id FK "Nullable - can be unfiled"
        string title
        string icon_emoji "Page icon"
        string cover_image_url "Optional header image"
        boolean exclude_from_ai "The lock toggle"
        boolean is_pinned
        integer word_count "Cached - for Knowledge Graph node sizing"
        string hlc_timestamp "HLC - Cloud vaults only"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    BLOCK {
        uuid id PK
        uuid page_id FK
        string block_type "ENUM: text, heading_1, heading_2, heading_3, bulleted_list, numbered_list, toggle, quote, callout, code, divider, image, table, embed"
        text content "ENCRYPTED - Rich text as JSON"
        string content_hash "SHA-256 for fast diff comparison"
        string ordering_index "LexoRank string for fractional indexing"
        json properties "Block-specific metadata like language for code or checked for todo"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    CANVAS {
        uuid id PK
        uuid vault_id FK
        uuid folder_id FK "Nullable"
        string title
        string icon_emoji
        boolean exclude_from_ai "The lock toggle"
        json viewport_state "Camera position and zoom level"
        string hlc_timestamp "HLC - Cloud vaults only"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    CANVAS_NODE {
        uuid id PK
        uuid canvas_id FK
        string node_type "ENUM: sticky, text, shape, image, embed, page_link"
        text content "ENCRYPTED"
        string content_hash "SHA-256"
        float position_x "Spatial X coordinate"
        float position_y "Spatial Y coordinate"
        float width
        float height
        string color "Hex color code"
        json properties "Node-specific styles and metadata"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    CANVAS_EDGE {
        uuid id PK
        uuid canvas_id FK
        uuid source_node_id FK
        uuid target_node_id FK
        string label "Optional edge label"
        string edge_style "ENUM: straight, curved, step"
        string color
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    TAG {
        uuid id PK
        uuid user_id FK
        string name UK "Per-user unique"
        string color "Hex color code"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    ENTITY_TAG {
        uuid id PK
        uuid tag_id FK
        uuid entity_id "Polymorphic - Page, Canvas, or Capture item"
        string entity_type "ENUM: page, canvas, capture_item"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
    }

    KNOWLEDGE_GRAPH_EDGE {
        uuid id PK
        uuid source_entity_id "Page or Canvas UUID"
        string source_entity_type "ENUM: page, canvas"
        uuid target_entity_id "Page or Canvas UUID"
        string target_entity_type "ENUM: page, canvas"
        string link_type "ENUM: supports, refutes, example_of, related_to, citation, custom"
        string custom_label "User-defined label if link_type is custom"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    PAGE_VERSION {
        uuid id PK
        uuid page_id FK
        string version_type "ENUM: auto_snapshot, named_milestone"
        text delta_patch "diff-match-patch payload"
        text full_content "Stored only for named milestones"
        string milestone_name "Nullable - user-defined label"
        datetime snapshotted_at
        datetime expires_at "Auto-snapshots: created_at + 90 days. Milestones: null - kept forever"
    }

    CANVAS_VERSION {
        uuid id PK
        uuid canvas_id FK
        string version_type "ENUM: auto_snapshot, named_milestone"
        json delta_patch "Diff of node and edge arrays"
        json full_snapshot "Stored only for named milestones"
        string milestone_name "Nullable"
        datetime snapshotted_at
        datetime expires_at
    }

    FILE_ATTACHMENT {
        uuid id PK
        uuid user_id FK
        uuid entity_id "Polymorphic - Block, Canvas Node, Quest, or Capture Item"
        string entity_type "ENUM: block, canvas_node, quest, capture_item"
        string filename
        string mime_type
        integer size_bytes "Max 10 MB"
        string storage_location "ENUM: local_encrypted, cloud_r2"
        string cloud_object_key "S3/R2 key - null for local only"
        string local_encrypted_path "Local FS path - null for cloud only"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
    }

    %% ═══════════════════════════════════════════════════════════
    %% DOMAIN C: ACTIONABLE DATA (Always Cloud-Synced)
    %% ═══════════════════════════════════════════════════════════

    QUEST_COLLECTION {
        uuid id PK
        uuid user_id FK
        string name
        string icon_emoji "Collection logo"
        string collection_type "ENUM: user_created, inbox"
        integer sort_order
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    QUEST {
        uuid id PK
        uuid user_id FK
        uuid collection_id FK "Nullable - null means Inbox"
        string title
        text notes "Markdown-enabled"
        string priority "ENUM: none, low, medium, high, urgent"
        boolean is_completed
        datetime completed_at "Nullable"
        datetime due_date "Nullable"
        string repeat_rule "RRULE string or null"
        uuid origin_page_id FK "Nullable - source page via smart trigger"
        uuid origin_block_id FK "Nullable - source block via smart trigger"
        boolean is_in_my_day "Pinned to My Day view"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    QUEST_SUBTASK {
        uuid id PK
        uuid quest_id FK
        string title
        boolean is_completed
        integer sort_order
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    QUEST_REMINDER {
        uuid id PK
        uuid quest_id FK
        datetime remind_at
        boolean is_fired
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
    }

    HABIT {
        uuid id PK
        uuid user_id FK
        string title
        string frequency "ENUM: daily, weekly, custom"
        string custom_schedule "Nullable - cron-like for custom"
        integer current_streak
        integer longest_streak
        string color "Hex color"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    HABIT_LOG {
        uuid id PK
        uuid habit_id FK
        date completed_date "One entry per day"
        string hlc_timestamp "HLC"
        datetime created_at
    }

    CALENDAR_EVENT {
        uuid id PK
        uuid user_id FK
        string title
        text description "Nullable"
        datetime start_time
        datetime end_time
        boolean is_all_day
        string repeat_rule "RRULE string or null"
        string color "Hex color"
        uuid linked_page_id FK "Nullable - linked vault page"
        uuid linked_canvas_id FK "Nullable - linked canvas"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    CALENDAR_EVENT_REMINDER {
        uuid id PK
        uuid event_id FK
        integer minutes_before "Reminder offset"
        boolean is_fired
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
    }

    TIME_BLOCK {
        uuid id PK
        uuid user_id FK
        string title "e.g. Deep Work, Reading"
        datetime start_time
        datetime end_time
        string color
        string block_category "ENUM: deep_work, break, exercise, custom"
        boolean sync_to_calendar "False for Sectograph-only blocks"
        string hlc_timestamp "HLC"
        boolean is_deleted "Tombstone"
        datetime created_at
        datetime updated_at
    }

    %% ═══════════════════════════════════════════════════════════
    %% DOMAIN D: QUICK CAPTURE (Append-Only, Cloud-Synced)
    %% ═══════════════════════════════════════════════════════════

    CAPTURE_ITEM {
        uuid id PK
        uuid user_id FK
        string capture_type "ENUM: text, checklist, voice_memo, sketch, photo, web_clip"
        text content "Raw text or transcription"
        string source_url "Nullable - for web clips"
        string cleaned_html "Nullable - reader mode content for web clips"
        string voice_audio_path "Nullable - local or R2 path"
        string transcription_status "ENUM: pending, processing, completed, failed"
        string category "Nullable - user category"
        string color "Hex color"
        boolean is_processed "Has been filed into a vault"
        uuid filed_to_page_id FK "Nullable - if moved to a vault page"
        string hlc_timestamp "HLC"
        datetime created_at
    }

    %% ═══════════════════════════════════════════════════════════
    %% DOMAIN E: NOTIFICATIONS (Cloud-Synced)
    %% ═══════════════════════════════════════════════════════════

    NOTIFICATION {
        uuid id PK
        uuid user_id FK
        string priority_level "ENUM: p1_critical, p2_actionable, p3_contextual, p4_silent"
        string title
        text body "Nullable"
        string source_module "ENUM: quests, calendar, synix, system, security"
        uuid source_entity_id "Nullable - the quest or event that triggered it"
        string source_entity_type "Nullable - ENUM: quest, calendar_event, page, system"
        string status "ENUM: unread, read, snoozed, dismissed, archived"
        datetime snoozed_until "Nullable"
        boolean is_redacted "True if from exclude_from_ai page"
        string hlc_timestamp "HLC"
        datetime created_at
        datetime read_at "Nullable"
    }

    %% ═══════════════════════════════════════════════════════════
    %% DOMAIN F: AI & EMBEDDINGS
    %% ═══════════════════════════════════════════════════════════

    EMBEDDING_INDEX {
        uuid id PK
        uuid entity_id "The block, canvas node, or capture item"
        string entity_type "ENUM: block, canvas_node, capture_item"
        string content_hash "SHA-256 - skip re-embedding if unchanged"
        vector embedding "pgvector 384-dim for cloud, ChromaDB for local"
        string model_version "e.g. all-MiniLM-L6-v2"
        string store_type "ENUM: pgvector, chromadb"
        datetime indexed_at
    }

    SYNIX_CONVERSATION {
        uuid id PK
        uuid user_id FK
        string title "Auto-generated or user-named"
        datetime created_at
        datetime updated_at
    }

    SYNIX_MESSAGE {
        uuid id PK
        uuid conversation_id FK
        string role "ENUM: user, assistant, tool"
        text content
        json tool_calls "Nullable - LangGraph tool invocations"
        json citations "Array of source_page_id, block_id, snippet"
        integer token_count "For usage tracking"
        datetime created_at
    }

    %% ═══════════════════════════════════════════════════════════
    %% DOMAIN G: USER SETTINGS & CONFIGURATION
    %% ═══════════════════════════════════════════════════════════

    USER_SETTINGS {
        uuid id PK
        uuid user_id FK
        string theme "ENUM: light, dark, system"
        string accent_color "Hex"
        boolean reduce_motion
        boolean high_contrast
        string notification_tone "ENUM: digital, melodic, stringed, signal, resonance"
        boolean ui_soundscape_enabled
        float ui_sound_volume "0.0 to 1.0"
        string operating_mode "ENUM: full, minimal"
        boolean default_exclude_from_ai "Default lock toggle for new pages"
        integer app_lock_timeout_seconds "0 means lock on close only"
        string hlc_timestamp "HLC"
        datetime updated_at
    }

    AI_ENGINE_CONFIG {
        uuid id PK
        uuid user_id FK
        string config_name "User label"
        string engine_type "ENUM: cloud_api, local_inference, custom_endpoint"
        string provider "ENUM: openai, anthropic, google, ollama, lmstudio, custom"
        string api_key_encrypted "Encrypted API key - null for local"
        string endpoint_url "e.g. http://localhost:11434"
        string model_id "e.g. gpt-4o, llama3.1:8b"
        boolean is_active
        string capability_tier "ENUM: tier1_agentic, tier2_conversational, tier3_lightweight, untested"
        json benchmark_results "Nullable - Test My LLMs scorecard"
        string hlc_timestamp "HLC"
        datetime created_at
        datetime updated_at
    }

    %% ═══════════════════════════════════════════════════════════
    %% RELATIONSHIPS
    %% ═══════════════════════════════════════════════════════════

    USER ||--o{ VAULT : "owns"
    USER ||--o{ USER_SESSION : "authenticates via"
    USER ||--o{ QUEST_COLLECTION : "organizes"
    USER ||--o{ QUEST : "creates"
    USER ||--o{ HABIT : "tracks"
    USER ||--o{ CALENDAR_EVENT : "schedules"
    USER ||--o{ TIME_BLOCK : "plans"
    USER ||--o{ CAPTURE_ITEM : "captures"
    USER ||--o{ NOTIFICATION : "receives"
    USER ||--o{ TAG : "defines"
    USER ||--|| USER_SETTINGS : "configures"
    USER ||--o{ AI_ENGINE_CONFIG : "configures"
    USER ||--o{ SYNIX_CONVERSATION : "converses"

    VAULT ||--o{ FOLDER : "contains"
    VAULT ||--o{ PAGE : "contains"
    VAULT ||--o{ CANVAS : "contains"

    FOLDER ||--o{ FOLDER : "nests"
    FOLDER ||--o{ PAGE : "groups"
    FOLDER ||--o{ CANVAS : "groups"

    PAGE ||--o{ BLOCK : "composed of"
    PAGE ||--o{ PAGE_VERSION : "tracks history"

    CANVAS ||--o{ CANVAS_NODE : "contains"
    CANVAS ||--o{ CANVAS_EDGE : "connects"
    CANVAS ||--o{ CANVAS_VERSION : "tracks history"

    CANVAS_NODE ||--o{ CANVAS_EDGE : "connects from"
    CANVAS_NODE ||--o{ CANVAS_EDGE : "connects to"

    TAG ||--o{ ENTITY_TAG : "applied via"

    QUEST_COLLECTION ||--o{ QUEST : "contains"
    QUEST ||--o{ QUEST_SUBTASK : "breaks down"
    QUEST ||--o{ QUEST_REMINDER : "reminds via"
    QUEST }o--o| PAGE : "originates from"
    QUEST }o--o| BLOCK : "originates from block"

    HABIT ||--o{ HABIT_LOG : "logs completions"

    CALENDAR_EVENT ||--o{ CALENDAR_EVENT_REMINDER : "reminds via"
    CALENDAR_EVENT }o--o| PAGE : "links to"
    CALENDAR_EVENT }o--o| CANVAS : "links to"

    CAPTURE_ITEM }o--o| PAGE : "filed to"

    SYNIX_CONVERSATION ||--o{ SYNIX_MESSAGE : "contains"
```

---

## Entity Catalog

### Domain A: Identity & Security

#### `USER`
The root identity record created during Google OAuth2 sign-up.

| Field | Type | Cloud PG | Local SQLite | Notes |
|---|---|---|---|---|
| `id` | UUID | ✅ PK | ✅ PK | |
| `email` | String | ✅ Unique | ❌ Not stored locally | |
| `display_name` | String | ✅ | ✅ Cached | |
| `avatar_url` | String | ✅ | ❌ | |
| `google_oauth_id` | String | ✅ Unique | ❌ | Server-side only |
| `onboarding_status` | Enum | ✅ | ❌ | |
| `created_at` | DateTime | ✅ | ✅ | |
| `updated_at` | DateTime | ✅ | ✅ | |

> **Security Note**: There is NO `hashed_password` column. Authentication is Google OAuth2 only. Local encryption uses the DEK/KEK architecture stored in a `vault.meta` JSON file on the filesystem, completely outside the database.

#### `USER_SESSION`
Cloud-only. Tracks JWT refresh tokens for session management and revocation.

---

### Domain B: Vaults & Knowledge

#### `VAULT`
Logical container. The `vault_type` discriminator is the **privacy boundary**:
- `cloud` → sync enabled, AI enabled, all modules integrated
- `local` → air-gapped, zero sync, zero AI, desktop-only

#### `PAGE` → `BLOCK` (1:N)
Pages are Notion-style documents composed of ordered blocks. Key design:
- `BLOCK.ordering_index` uses **LexoRank** (fractional string indexing) — enables inserting between blocks without renumbering all siblings. Same algorithm used by Jira and Linear.
- `BLOCK.content_hash` (SHA-256) — the sync engine compares hashes to skip unchanged blocks during delta sync, and the embedding pipeline skips re-indexing blocks whose content hasn't changed.
- `BLOCK.content` — stored as a JSON structure containing rich-text attributes (bold, italic, links, inline code). Encrypted at rest by SQLCipher (local) or PostgreSQL TDE (cloud).

#### `CANVAS` → `CANVAS_NODE` + `CANVAS_EDGE`
Canvases are FigJam-style spatial documents. Unlike Pages (linear blocks), Canvases use a **node-edge graph model**:
- Nodes have `(position_x, position_y, width, height)` for spatial layout
- Edges connect source → target nodes with optional labels
- The `viewport_state` on Canvas stores the user's last camera position for seamless resume

#### `KNOWLEDGE_GRAPH_EDGE`
Powers the Obsidian-like knowledge graph. These are **typed, directed links** between any Page or Canvas:
- `link_type` ENUM: `supports`, `refutes`, `example_of`, `related_to`, `citation`, `custom`
- Enables graph queries: "Find all notes that *refute* Theory A" or "Shortest path between Idea X and Paper Y"

#### `PAGE_VERSION` / `CANVAS_VERSION`
Version history with two modes:
- `auto_snapshot`: Delta-diff stored via `diff-match-patch`. 90-day retention, then auto-purged by Celery worker.
- `named_milestone`: Full content snapshot. Stored forever. User names them (e.g., "Final Draft v2").

#### `FILE_ATTACHMENT`
Polymorphic attachment system — can belong to a Block, Canvas Node, Quest, or Capture Item.
- `storage_location` discriminator: `local_encrypted` (on-disk AES-256) vs `cloud_r2` (S3/R2)
- Max 10 MB per attachment (as per ideation doc)

#### `TAG` / `ENTITY_TAG`
Cross-cutting tagging via a polymorphic join table:
- Tags are per-user, uniquely named
- Can be applied to Pages, Canvases, and Capture Items
- `entity_type` discriminator prevents accidental cross-table joins

---

### Domain C: Actionable Data

All entities in this domain are **always cloud-synced** and inherit sync metadata.

#### `QUEST`
Core task entity with full property set from ideation doc §3:
- `origin_page_id` + `origin_block_id` — double link back to the exact paragraph that generated the task via `/[]` smart trigger. Enables "scroll to source block" UI.
- `repeat_rule` — stored as iCalendar RRULE string for maximum compatibility
- `is_in_my_day` — separate flag from due date; user can manually add any task to My Day

#### `QUEST_COLLECTION`
User-created task lists. The `inbox` collection type is a system default — holds uncategorized tasks.

#### `HABIT` / `HABIT_LOG`
- Streak calculation is derived from `HABIT_LOG` entries — not stored as a cached value that could desync. Correction: `current_streak` and `longest_streak` ARE cached on the `HABIT` row for fast reads, but recalculated from logs on any conflict resolution.
- One `HABIT_LOG` per day per habit prevents double-counting.

#### `CALENDAR_EVENT`
Proprietary calendar. No external Google Calendar dependency.
- `linked_page_id` / `linked_canvas_id` — direct linking to vault content for context
- `repeat_rule` — RRULE for recurring events
- Sectograph reads from this table + `TIME_BLOCK`

#### `TIME_BLOCK`
Sectograph-specific personal time blocks.
- `sync_to_calendar = false` → visible only on Sectograph, doesn't clutter Calendar View
- Separate from `CALENDAR_EVENT` to maintain the "no calendar clutter" principle from the ideation doc

---

### Domain D: Quick Capture

#### `CAPTURE_ITEM`
**Append-only** — no conflicts possible. New items are only ever inserted, never updated (except `is_processed` and `filed_to_page_id` when the user files the capture into a vault).
- `capture_type` covers all input methods from the ideation: text, checklist, voice memo, sketch, photo, web clip
- `cleaned_html` stores the reader-mode extraction for web clips
- `transcription_status` tracks the async Whisper.cpp pipeline

---

### Domain E: Notifications

#### `NOTIFICATION`
Maps directly to the P1-P4 priority system from the ideation doc:
- `priority_level`: `p1_critical` (overrides DND), `p2_actionable` (standard push), `p3_contextual` (silent/batched), `p4_silent` (logged only)
- `status` tracks the cross-device read-sync lifecycle: `unread → read/snoozed/dismissed/archived`
- `is_redacted` — true when the notification originates from a page with `exclude_from_ai = true`, triggers content redaction on lock screens
- `snoozed_until` — supports the "Snooze to My Day" quick action

---

### Domain F: AI & Embeddings

#### `EMBEDDING_INDEX`
The bridge between content and vector search.
- **Cloud**: pgvector column (384-dimensional for `all-MiniLM-L6-v2`)
- **Local**: ChromaDB collection (same dimensions, same model)
- `content_hash` — if the source block's hash hasn't changed, skip re-embedding. Critical for Celery worker efficiency.
- `model_version` — enables future migrations when upgrading embedding models

#### `SYNIX_CONVERSATION` / `SYNIX_MESSAGE`
Conversational memory for the Synix agent.
- `citations` — JSON array storing `{source_page_id, block_id, snippet}` for the "Trust Through Citation" requirement
- `tool_calls` — serialized LangGraph tool invocations for debugging and LangSmith tracing
- `token_count` — enables usage tracking and cost estimation

---

### Domain G: User Settings & Configuration

#### `USER_SETTINGS`
Single row per user. Covers ideation doc §Settings:
- `operating_mode`: `full` vs `minimal` (the AI kill switch)
- `default_exclude_from_ai` — controls the default lock toggle posture for new pages
- `app_lock_timeout_seconds` — configurable auto-lock duration

#### `AI_ENGINE_CONFIG`
One row per configured LLM endpoint. Users can have multiple:
- `api_key_encrypted` — encrypted at rest, never stored plaintext
- `capability_tier` — set by the "Test My LLMs" benchmark
- `benchmark_results` — the full scorecard JSON from the diagnostic

---

## Sync Metadata Mixin

The following fields are applied as a **SQLModel mixin** (not a separate table) to all cloud-synced entities:

```python
class SyncMixin:
    hlc_timestamp: str          # Hybrid Logical Clock - "wall_time:counter:node_id" (counter is 6-digit zero-padded)
    is_deleted: bool = False    # Tombstone for soft deletes - never hard-delete synced data
    updated_at: datetime        # Client-side modification time (used alongside HLC)
    created_at: datetime
```

### HLC Format
```
"1711814400000:000042:desktop_abc123"
 ├── physical time (ms since epoch, 13 digits)
 ├── logical counter (6-digit zero-padded, monotonic within same ms)
 └── node identifier (device ID string)
```

> **CRITICAL: Counter must always be zero-padded to 6 digits.**
> Without zero-padding, lexicographic `ORDER BY hlc_timestamp ASC` breaks
> when counter digits overflow (e.g., `"9999"` sorts AFTER `"10000"`).
> The sync outbox push relies on `ORDER BY hlc_timestamp ASC` on a TEXT
> column — incorrect ordering silently violates causal consistency.
>
> Format string: `f"{physical_time_ms}:{counter:06d}:{node_id}"`
> Max counter per millisecond per node: 999,999 (sufficient for any workload).

### Entities That Inherit SyncMixin

| Entity | Sync Strategy | Notes |
|---|---|---|
| `VAULT` (cloud only) | LWW on HLC | |
| `FOLDER` | LWW on HLC | |
| `PAGE` | LWW on HLC (metadata only) | Content sync is block-level |
| `BLOCK` | **Block-Level LWW on HLC** | Core sync unit for pages |
| `CANVAS` | LWW on HLC (metadata only) | Content sync is node-level |
| `CANVAS_NODE` | LWW on HLC | Spatial position + content |
| `CANVAS_EDGE` | LWW on HLC | |
| `TAG` | LWW on HLC | |
| `ENTITY_TAG` | LWW on HLC | |
| `KNOWLEDGE_GRAPH_EDGE` | LWW on HLC | |
| `QUEST` | LWW on HLC | |
| `QUEST_SUBTASK` | LWW on HLC | |
| `QUEST_REMINDER` | LWW on HLC | |
| `QUEST_COLLECTION` | LWW on HLC | |
| `HABIT` | LWW on HLC | |
| `HABIT_LOG` | LWW on HLC | |
| `CALENDAR_EVENT` | LWW on HLC | |
| `CALENDAR_EVENT_REMINDER` | LWW on HLC | |
| `TIME_BLOCK` | LWW on HLC | |
| `CAPTURE_ITEM` | **Append-only** | No conflicts possible |
| `NOTIFICATION` | LWW on HLC | Cross-device read-sync |
| `USER_SETTINGS` | LWW on HLC | |
| `AI_ENGINE_CONFIG` | LWW on HLC | |
| `FILE_ATTACHMENT` | LWW on HLC | Binary synced via R2 |

### Entities That Do NOT Sync

| Entity | Reason |
|---|---|
| `USER` | Server-managed, not client-synced |
| `USER_SESSION` | Server-only session management |
| `PAGE_VERSION` / `CANVAS_VERSION` | Cloud: written server-side. Local: written to shadow table |
| `EMBEDDING_INDEX` | Computed independently on cloud (Celery) and local (bundled model) |
| `SYNIX_CONVERSATION` / `SYNIX_MESSAGE` | Cloud-only, not synced to local |

---

## Dual-Database Mapping

Every synced entity exists in **both** databases, with these differences:

| Aspect | PostgreSQL (Cloud) | SQLite + SQLCipher (Local) |
|---|---|---|
| **Primary Key** | UUID (pg `uuid` type) | UUID (stored as TEXT) |
| **HLC Timestamp** | TEXT column, indexed | TEXT column, indexed |
| **Vector Embeddings** | pgvector `vector(384)` column | Separate ChromaDB collection |
| **JSON Fields** | Native JSONB | TEXT (JSON serialized) |
| **Row Level Security** | ✅ RLS policies per user_id (see [RLS Policy Specification](#rls-policy-specification)) | N/A — single-user DB |
| **Encryption** | PostgreSQL TDE + TLS | SQLCipher AES-256 |
| **Tombstones** | Retained for 30 days, then hard-purged | Retained for 30 days, then hard-purged |
| **Version History** | `PAGE_VERSION` table with 90-day auto-cleanup | `page_versions` shadow table, no auto-cleanup |

### Local-Only Tables (Desktop SQLite)

These tables exist **only** in the local SQLite database and are never synced:

| Table | Purpose |
|---|---|
| `sync_outbox` | Pending changes queue (outbox pattern) |
| `sync_cursor` | Last-synced HLC position per entity type |
| `vault_meta` (file, not table) | `{argon2_salt, argon2_params, AES-256-GCM(DEK, KEK)}` |
| Local Vault entities | All entities belonging to `vault_type = 'local'` |

### Cloud-Only Tables (PostgreSQL)

| Table | Purpose |
|---|---|
| `USER_SESSION` | JWT refresh token management |
| `SYNIX_CONVERSATION` / `SYNIX_MESSAGE` | AI conversation history |
| `scheduled_jobs` | Celery beat task registry |

---

## RLS Policy Specification

> [!CAUTION]
> **Without these policies, a SQL injection or ORM bug exposes ALL users' data.**
> The application MUST connect to PostgreSQL as a restricted role, never as a superuser.
> Railway deployments use superuser by default — this must be overridden.

### Database Role Setup

```sql
-- 1. Create a restricted application role (NOT superuser)
CREATE ROLE synapse_app LOGIN PASSWORD 'env:DATABASE_APP_PASSWORD';

-- 2. Grant schema-level access (no superuser privileges)
GRANT USAGE ON SCHEMA public TO synapse_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO synapse_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO synapse_app;

-- 3. Revoke superuser connection from application
-- The migration role (synapse_admin) retains superuser for schema changes only
```

### RLS Policies

```sql
-- Enable RLS on every multi-tenant table
ALTER TABLE vault ENABLE ROW LEVEL SECURITY;
ALTER TABLE page ENABLE ROW LEVEL SECURITY;
ALTER TABLE block ENABLE ROW LEVEL SECURITY;
ALTER TABLE folder ENABLE ROW LEVEL SECURITY;
ALTER TABLE canvas ENABLE ROW LEVEL SECURITY;
ALTER TABLE canvas_node ENABLE ROW LEVEL SECURITY;
ALTER TABLE canvas_edge ENABLE ROW LEVEL SECURITY;
ALTER TABLE tag ENABLE ROW LEVEL SECURITY;
ALTER TABLE entity_tag ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_graph_edge ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_subtask ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_reminder ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_collection ENABLE ROW LEVEL SECURITY;
ALTER TABLE habit ENABLE ROW LEVEL SECURITY;
ALTER TABLE habit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_event_reminder ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_block ENABLE ROW LEVEL SECURITY;
ALTER TABLE capture_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE canvas_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE embedding_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE synix_conversation ENABLE ROW LEVEL SECURITY;
ALTER TABLE synix_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_engine_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_session ENABLE ROW LEVEL SECURITY;

-- Tier 1: Direct user_id column (most tables)
CREATE POLICY user_isolation_vault ON vault
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_quest ON quest
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_capture ON capture_item
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_settings ON user_settings
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_ai_config ON ai_engine_config
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_session ON user_session
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_habit ON habit
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_notification ON notification
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_conversation ON synix_conversation
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_calendar ON calendar_event
    USING (user_id = current_setting('app.current_user_id')::uuid);

CREATE POLICY user_isolation_time_block ON time_block
    USING (user_id = current_setting('app.current_user_id')::uuid);

-- Tier 2: Indirect via parent FK (vault_id → user_id)
-- Uses EXISTS + JOIN instead of nested IN (SELECT...) to prevent
-- catastrophic nested loop scans on tables with millions of rows.
CREATE POLICY user_isolation_page ON page
    USING (EXISTS (
        SELECT 1 FROM vault v
        WHERE v.id = page.vault_id
        AND v.user_id = current_setting('app.current_user_id')::uuid
    ));

CREATE POLICY user_isolation_folder ON folder
    USING (EXISTS (
        SELECT 1 FROM vault v
        WHERE v.id = folder.vault_id
        AND v.user_id = current_setting('app.current_user_id')::uuid
    ));

CREATE POLICY user_isolation_canvas ON canvas
    USING (EXISTS (
        SELECT 1 FROM vault v
        WHERE v.id = canvas.vault_id
        AND v.user_id = current_setting('app.current_user_id')::uuid
    ));

-- Tier 3: Indirect via grandparent FK (page_id → vault_id → user_id)
-- Flat JOIN avoids double-nested subquery that triggers worst-case planner behavior.
CREATE POLICY user_isolation_block ON block
    USING (EXISTS (
        SELECT 1 FROM page p
        JOIN vault v ON p.vault_id = v.id
        WHERE p.id = block.page_id
        AND v.user_id = current_setting('app.current_user_id')::uuid
    ));

CREATE POLICY user_isolation_page_version ON page_version
    USING (EXISTS (
        SELECT 1 FROM page p
        JOIN vault v ON p.vault_id = v.id
        WHERE p.id = page_version.page_id
        AND v.user_id = current_setting('app.current_user_id')::uuid
    ));

-- Tier 3: Canvas children (canvas_node, canvas_edge)
CREATE POLICY user_isolation_canvas_node ON canvas_node
    USING (EXISTS (
        SELECT 1 FROM canvas c
        JOIN vault v ON c.vault_id = v.id
        WHERE c.id = canvas_node.canvas_id
        AND v.user_id = current_setting('app.current_user_id')::uuid
    ));

CREATE POLICY user_isolation_canvas_edge ON canvas_edge
    USING (EXISTS (
        SELECT 1 FROM canvas c
        JOIN vault v ON c.vault_id = v.id
        WHERE c.id = canvas_edge.canvas_id
        AND v.user_id = current_setting('app.current_user_id')::uuid
    ));
```

### FastAPI Middleware Integration

```python
# In every request handler, BEFORE any query:
async def set_rls_context(db: AsyncSession, user_id: str):
    """Set the PostgreSQL session variable used by RLS policies."""
    await db.execute(
        text("SET LOCAL app.current_user_id = :uid"),
        {"uid": user_id}
    )
    # SET LOCAL scopes to the current transaction only.
    # If the transaction is rolled back or commits, the variable is cleared.
    # This prevents user_id leaking between requests in connection pools.
```

### RLS Enforcement Rules

| Rule | Enforcement |
|---|---|
| App connects as `synapse_app` role, **never** `postgres` superuser | Environment config + CI check |
| `SET LOCAL` (not `SET`) to scope variable to transaction | Prevents connection pool leaks |
| Migration role (`synapse_admin`) is superuser but never used at runtime | Separate connection string for Alembic only |
| RLS bypass test: CI runs a query as `synapse_app` for user_A, asserts zero rows for user_B's vault | Automated security regression test |

---

## Schema Design Decisions

### 1. Why LexoRank for `ordering_index`?
Integer ordering requires renumbering all siblings on insert/move. LexoRank uses fractional strings — inserting between items A ("aaaa") and B ("aaab") produces "aaaai" without touching any other row. Same algorithm used by Jira, Linear, and Notion internally.

### 2. Why polymorphic `entity_id` + `entity_type` instead of separate join tables?
Entities like `TAG`, `FILE_ATTACHMENT`, and `NOTIFICATION` can link to multiple parent types. A polymorphic pattern with a discriminator column is simpler than 4 separate join tables, and SQLModel handles it cleanly with runtime validation.

### 3. Why separate `CANVAS_NODE`/`CANVAS_EDGE` vs reusing `BLOCK`?
Blocks are linear and ordered (LexoRank). Canvas nodes are spatial (x/y coordinates). They have fundamentally different data models, sync semantics (block-level LWW vs node-level LWW), and rendering pipelines. Forcing them into the same table would require nullable columns for either spatial or ordering data — a schema smell.

### 4. Why `content_hash` on both `BLOCK` and `CANVAS_NODE`?
Three consumers depend on fast "has this content changed?" checks:
1. **Sync engine** — skip uploading unchanged blocks during delta sync
2. **Embedding pipeline** — skip re-vectorizing unchanged content
3. **Version history** — detect "significant changes" for AI-suggested milestones

SHA-256 is computed client-side at write time. Negligible CPU cost, massive bandwidth and compute savings.

### 5. Why `CAPTURE_ITEM` is append-only?
The ideation doc explicitly states Quick Capture has "no conflicts possible." Append-only semantics guarantee this — items are inserted with a UUID and HLC, and never updated (except the one-time `is_processed` flag when the user files it). No two devices can conflict on an insert.

### 6. Why `TIME_BLOCK` is separate from `CALENDAR_EVENT`?
The Sectograph ideation explicitly states personal time blocks should NOT sync back to the calendar. They serve different purposes:
- `CALENDAR_EVENT` = formal schedule (meetings, deadlines)
- `TIME_BLOCK` = personal planning (deep work, breaks)

Merging them would require complex filtering logic and violate the "no calendar clutter" principle.

### 7. Why store `current_streak` on `HABIT` if it can be derived from `HABIT_LOG`?
Performance. Calculating streaks from raw log entries on every page load requires a self-join with gap detection. Caching it on the parent row enables instant reads. The cached value is **recalculated from logs during conflict resolution** to prevent desynced streak counts.

### 8. Why zero-pad the HLC counter to 6 digits?
The HLC timestamp is stored as a TEXT column and used in `ORDER BY hlc_timestamp ASC` queries (sync outbox push, pull cursor). Without zero-padding, lexicographic ordering breaks when the counter exceeds 4 digits:

```
"1711814400000:9999:node_a"   → sorts AFTER  (9 > 1)
"1711814400000:10000:node_a"  → sorts BEFORE (1 < 9) ← WRONG
```

Zero-padding to 6 digits (`000042` instead of `42`) guarantees correct lexicographic ordering up to 999,999 operations per millisecond per node — far beyond any realistic workload. This allows `ORDER BY hlc_timestamp ASC` on TEXT columns to produce causally correct results without a custom comparator in SQL.
