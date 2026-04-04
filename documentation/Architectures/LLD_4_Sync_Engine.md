# LLD 4: Sync Engine — Offline-First Synchronization

> The outbox pattern, HLC clock, delta protocol, and every conflict resolution edge case that keeps Synapse's data consistent across Desktop and Cloud.

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Hybrid Logical Clock (HLC) Implementation](#hybrid-logical-clock-hlc-implementation)
3. [Local Sync Tables (Desktop SQLite)](#local-sync-tables-desktop-sqlite)
4. [Sequence Diagrams](#sequence-diagrams)
   - [Flow 1: Write → Outbox (Local Capture)](#flow-1-write--outbox-local-capture)
   - [Flow 2: Push Sync (Desktop → Cloud)](#flow-2-push-sync-desktop--cloud)
   - [Flow 3: Pull Sync (Cloud → Desktop)](#flow-3-pull-sync-cloud--desktop)
   - [Flow 4: Full Sync Cycle (Push + Pull)](#flow-4-full-sync-cycle-push--pull)
   - [Flow 5: Block-Level Conflict Resolution](#flow-5-block-level-conflict-resolution)
   - [Flow 6: Tombstone Sync (Soft Deletes)](#flow-6-tombstone-sync-soft-deletes)
   - [Flow 7: File Attachment Sync](#flow-7-file-attachment-sync)
   - [Flow 8: Mobile Thin-Client Write](#flow-8-mobile-thin-client-write)
   - [Flow 9: Reconnection After Extended Offline](#flow-9-reconnection-after-extended-offline)
5. [State Machine: Sync Engine Lifecycle](#state-machine-sync-engine-lifecycle)
6. [Entity Sync Strategy Matrix](#entity-sync-strategy-matrix)
7. [API Contract: Sync Endpoints](#api-contract-sync-endpoints)
8. [Edge Cases & Failure Modes](#edge-cases--failure-modes)
9. [Sync Invariants](#sync-invariants)

---

## Architecture Overview

```mermaid
flowchart TD
    subgraph Desktop ["Desktop Client (Offline-First)"]
        direction TB
        App[React UI + Tauri]
        CloudDB[(cloud_cache.db<br/>SQLCipher)]
        Outbox[(sync_outbox)]
        Cursor[(sync_cursor)]
        HLC[HLC Clock<br/>Node: desktop_abc123]

        App -->|Write| CloudDB
        CloudDB -->|Trigger| Outbox
        Outbox -->|Read cursor| Cursor
        App -->|Generate timestamp| HLC
    end

    subgraph SyncEngine ["Sync Engine (Tauri Background Thread)"]
        Push[Push Worker<br/>Batch outbox → API]
        Pull[Pull Worker<br/>API → Apply local]
        Conflict[Conflict Resolver<br/>HLC Compare + Version History]

        Push --> Conflict
        Pull --> Conflict
    end

    subgraph Cloud ["Cloud Backend"]
        API[FastAPI BFF<br/>POST /sync/push<br/>GET /sync/pull]
        PG[(PostgreSQL + RLS)]
        WS[WebSocket Hub<br/>Change Notifications]
        Redis[(Redis DB1<br/>Pub-Sub)]

        API <--> PG
        API --> WS
        WS --> Redis
    end

    subgraph Mobile ["Mobile (Thin Client)"]
        MobileApp[React Native]
        MobileApp <-->|Direct REST| API
        WS -->|Push Updates| MobileApp
    end

    CloudDB <--> Push
    Pull <--> CloudDB
    Push <-->|HTTPS TLS| API
    Pull <-->|HTTPS TLS| API
    WS -.->|"Nudge: new data available"| SyncEngine

    style Desktop fill:#e3f2fd,stroke:#1565c0
    style Cloud fill:#f3e5f5,stroke:#7b1fa2
    style Mobile fill:#fff3e0,stroke:#e65100
    style SyncEngine fill:#e8f5e9,stroke:#2e7d32
```

### Desktop vs Mobile: Two Fundamentally Different Sync Models

| Aspect | Desktop (Thick Client) | Mobile (Thin Client) |
|---|---|---|
| **Local Database** | SQLite + SQLCipher (cloud_cache.db) | None — no local DB |
| **Sync Pattern** | Outbox → Push/Pull batches | Direct REST API calls |
| **Offline Support** | Full — works indefinitely offline | None — requires network |
| **Conflict Handling** | HLC comparison on push/pull | Server always wins (no local state) |
| **Write Path** | Write local → queue → push async | Write directly to API |
| **Read Path** | Read from local cache | Read directly from API |

---

## Hybrid Logical Clock (HLC) Implementation

### HLC Structure

```
"1711814400000:000042:desktop_abc123"
 │                │    │
 │                │    └── node_id: unique device identifier
 │                └── counter: 6-digit zero-padded monotonic counter
 └── physical_time: milliseconds since Unix epoch
```

> **Format string:** `f"{physical_time_ms}:{counter:06d}:{node_id}"`
> Counter is ALWAYS 6 digits (e.g., `000001`, not `1`). This ensures
> correct lexicographic ordering via `ORDER BY hlc_timestamp ASC` on TEXT columns.

### HLC Rules (Lamport + Physical Time Hybrid)

```mermaid
flowchart TD
    Event[Local Write Event]
    
    Event --> GetTime[Get system wall clock: now_ms]
    GetTime --> Compare{now_ms > last_hlc.physical_time?}
    
    Compare -->|Yes: clock advanced normally| NewHLC["HLC = now_ms:000000:node_id"]
    Compare -->|No: clock skew or same ms| Increment["HLC = last_hlc.physical_time<br/>: pad6(last_hlc.counter + 1)<br/>: node_id"]
    
    NewHLC --> Store[Store as event's hlc_timestamp]
    Increment --> Store
    Store --> UpdateLocal[last_hlc = new HLC]

    style Event fill:#fff9c4
    style Store fill:#c8e6c9
```

### HLC Comparison for LWW

```python
def hlc_compare(a: str, b: str) -> int:
    """Returns positive if a > b, negative if a < b, 0 if equal."""
    a_time, a_counter, a_node = a.split(":")
    b_time, b_counter, b_node = b.split(":")
    
    # 1. Compare physical time first
    if int(a_time) != int(b_time):
        return int(a_time) - int(b_time)
    
    # 2. Same physical time → compare logical counter
    if int(a_counter) != int(b_counter):
        return int(a_counter) - int(b_counter)
    
    # 3. Same time AND counter → deterministic tiebreak on node_id
    # This ensures total ordering even in the rarest edge case
    return (a_node > b_node) - (a_node < b_node)
```

### Why HLC, Not Simple Timestamps?

| Problem | Wall Clock Only | HLC |
|---|---|---|
| **Clock skew** | Device A's clock is 5 minutes ahead → its writes always "win" even if older | Physical time anchors to reality, but logical counter preserves causality |
| **Same-millisecond events** | Undeterministic ordering | Counter guarantees total ordering within same ms |
| **Offline for days** | Old timestamps lose to newer ones even if the edit was more recent in user intent | HLC captures causal ordering: events from the same session maintain their sequence |

---

## Local Sync Tables (Desktop SQLite)

These exist only in `cloud_cache.db` and are never synced to the cloud.

### `sync_outbox`

```sql
CREATE TABLE sync_outbox (
    id          TEXT PRIMARY KEY,       -- UUID
    entity_type TEXT NOT NULL,          -- 'block', 'quest', 'page', etc.
    entity_id   TEXT NOT NULL,          -- UUID of the changed entity
    operation   TEXT NOT NULL,          -- 'INSERT', 'UPDATE', 'DELETE'
    hlc_timestamp TEXT NOT NULL,        -- HLC of the change
    payload     TEXT,                   -- Full JSON snapshot of entity at write-time
    status      TEXT NOT NULL DEFAULT 'pending',  -- 'pending', 'syncing', 'synced', 'failed'
    retry_count INTEGER DEFAULT 0,
    last_error  TEXT,                   -- Last failure reason
    created_at  TEXT NOT NULL,          -- ISO8601
    synced_at   TEXT                    -- ISO8601, set on success
);

CREATE INDEX idx_outbox_status ON sync_outbox(status, created_at);
CREATE INDEX idx_outbox_entity ON sync_outbox(entity_type, entity_id);
```

### `sync_cursor`

```sql
CREATE TABLE sync_cursor (
    entity_type TEXT PRIMARY KEY,   -- 'block', 'quest', 'page', etc.
    last_pulled_hlc TEXT NOT NULL,  -- HLC of the last successfully pulled change
    last_pushed_hlc TEXT NOT NULL,  -- HLC of the last successfully pushed change
    updated_at  TEXT NOT NULL       -- ISO8601
);
```

### `hlc_state`

```sql
CREATE TABLE hlc_state (
    id          INTEGER PRIMARY KEY CHECK (id = 1),  -- Singleton row
    node_id     TEXT NOT NULL,           -- Device unique ID (generated on first run)
    physical_time INTEGER NOT NULL,      -- Last physical time used
    counter     INTEGER NOT NULL DEFAULT 0  -- Logical counter
);
```

---

## Sequence Diagrams

### Flow 1: Write → Outbox (Local Capture)

```mermaid
sequenceDiagram
    autonumber
    participant UI as React UI
    participant HLC as HLC Clock
    participant DB as cloud_cache.db
    participant Outbox as sync_outbox
    participant Sync as Sync Engine<br/>Background Thread

    Note over UI,Sync: User edits a block in a Cloud Vault page

    UI->>HLC: generate_hlc()
    HLC->>HLC: now_ms = Date.now()<br/>Compare with last_hlc
    HLC-->>UI: "1711900000000:000001:desktop_a1"

    UI->>UI: Compute content_hash = SHA-256(new_content)

    UI->>DB: BEGIN TRANSACTION
    UI->>DB: UPDATE block SET<br/>content = new_content,<br/>content_hash = new_hash,<br/>hlc_timestamp = "1711900000000:000001:desktop_a1",<br/>updated_at = NOW()<br/>WHERE id = block_1
    
    UI->>Outbox: INSERT INTO sync_outbox VALUES (<br/>  id: uuid(),<br/>  entity_type: 'block',<br/>  entity_id: 'block_1',<br/>  operation: 'UPDATE',<br/>  hlc_timestamp: "1711900000000:000001:desktop_a1",<br/>  payload: {full block JSON snapshot},<br/>  status: 'pending'<br/>)
    UI->>DB: COMMIT

    Note over UI,Outbox: Write + outbox entry in SINGLE transaction<br/>guarantees atomic capture — no change is ever<br/>written without being queued for sync.

    UI-->>Sync: Signal: "new outbox entry"
    
    alt Online
        Sync->>Sync: Debounce 500ms, then trigger push cycle
    else Offline
        Sync->>Sync: Queued. Will push on reconnect.
    end
```

### Flow 2: Push Sync (Desktop → Cloud)

```mermaid
sequenceDiagram
    autonumber
    participant Sync as Sync Engine
    participant Outbox as sync_outbox
    participant API as FastAPI
    participant PG as PostgreSQL

    Note over Sync,PG: Push worker runs on interval + signal

    Sync->>Outbox: SELECT * FROM sync_outbox<br/>WHERE status = 'pending'<br/>ORDER BY hlc_timestamp ASC<br/>LIMIT 100
    Outbox-->>Sync: [change_1, change_2, ..., change_N]

    alt No pending changes
        Sync->>Sync: Sleep until next interval or signal
    else Has pending changes
        Sync->>Outbox: UPDATE sync_outbox<br/>SET status = 'syncing'<br/>WHERE id IN (batch_ids)

        Sync->>API: POST /api/v1/sync/push<br/>Authorization: Bearer JWT<br/>Content-Type: application/json<br/>{<br/>  device_id: "desktop_a1",<br/>  changes: [<br/>    { entity_type, entity_id, operation,<br/>      hlc_timestamp, payload }<br/>  ]<br/>}

        Note over API: === Server-Side Processing ===

        API->>API: Validate JWT → extract user_id
        API->>API: Enforce RLS: all entity_ids must belong to user

        loop For each change in batch
            API->>PG: SELECT hlc_timestamp FROM {entity_type}<br/>WHERE id = {entity_id}
            
            alt Entity doesn't exist (INSERT)
                API->>PG: INSERT INTO {entity_type}<br/>VALUES (payload)
                Note over API: Accepted ✅
            else Incoming HLC > Existing HLC (UPDATE wins)
                API->>PG: UPDATE {entity_type}<br/>SET (all columns) = payload<br/>WHERE id = entity_id
                Note over API: Accepted ✅
            else Incoming HLC <= Existing HLC (stale write)
                Note over API: Rejected — a newer write already exists.<br/>Server returns conflict for this entity.
            end
        end

        API-->>Sync: {<br/>  accepted: [entity_ids...],<br/>  conflicts: [{ entity_id, server_hlc,<br/>    server_payload }],<br/>  server_hlc: "current server HLC"<br/>}

        Sync->>Outbox: UPDATE sync_outbox<br/>SET status = 'synced', synced_at = NOW()<br/>WHERE entity_id IN (accepted)

        opt Has conflicts
            Sync->>Sync: Route to Conflict Resolver<br/>(see Flow 5)
        end
    end
```

### Flow 3: Pull Sync (Cloud → Desktop)

```mermaid
sequenceDiagram
    autonumber
    participant Sync as Sync Engine
    participant Cursor as sync_cursor
    participant API as FastAPI
    participant PG as PostgreSQL
    participant DB as cloud_cache.db
    participant Embed as Local Embedder

    Note over Sync,Embed: Pull worker fetches changes since last cursor

    Sync->>Cursor: SELECT last_pulled_hlc<br/>FROM sync_cursor<br/>WHERE entity_type = 'all'
    Cursor-->>Sync: "1711800000000:0000:server"

    Sync->>API: GET /api/v1/sync/pull<br/>?since_hlc=1711800000000:0000:server<br/>&limit=500<br/>Authorization: Bearer JWT

    API->>PG: SELECT * FROM (<br/>  SELECT *, 'block' as _type FROM block<br/>    WHERE user_id = X AND hlc_timestamp > since_hlc<br/>  UNION ALL<br/>  SELECT *, 'quest' as _type FROM quest<br/>    WHERE user_id = X AND hlc_timestamp > since_hlc<br/>  UNION ALL<br/>  -- ... all synced entity types<br/>) ORDER BY hlc_timestamp ASC<br/>LIMIT 500

    PG-->>API: [changes ordered by HLC]
    API-->>Sync: {<br/>  changes: [...],<br/>  has_more: true/false,<br/>  latest_hlc: "1711900000000:0050:server"<br/>}

    loop For each pulled change
        Sync->>DB: SELECT hlc_timestamp, content_hash<br/>FROM {entity_type} WHERE id = {entity_id}

        alt Entity doesn't exist locally
            Sync->>DB: INSERT INTO {entity_type}<br/>VALUES (server payload)

        else Server HLC > Local HLC
            Sync->>DB: UPDATE {entity_type}<br/>SET (all columns) = server payload<br/>WHERE id = entity_id

        else Server HLC <= Local HLC
            Note over Sync: Local is newer — skip.<br/>Local change will be pushed in next cycle.

        else Same entity is in outbox (pending push)
            Note over Sync: CONFLICT — both sides changed.<br/>Route to Conflict Resolver.
        end

        opt Entity is a Block with changed content_hash
            Sync->>Sync: Queue block for re-embedding<br/>(NOT immediate — added to embedding_queue)
        end
    end

    Note over Sync,Embed: === Throttled Embedding Queue ===<br/>Blocks are re-embedded in background with<br/>concurrency = 1, batch_size = 10, yield 100ms<br/>between batches to prevent CPU meltdown.<br/>UI shows: "🔍 Indexing 47/200 notes..."<br/>Queue persists across app lock/unlock cycles.

    Sync->>Embed: Process embedding_queue<br/>(batch of 10, then yield 100ms)

    Sync->>Cursor: UPDATE sync_cursor<br/>SET last_pulled_hlc = latest_hlc

    opt has_more = true
        Sync->>Sync: Immediately trigger next pull page
    end
```

### Flow 4: Full Sync Cycle (Push + Pull)

```mermaid
sequenceDiagram
    autonumber
    participant Trigger as Trigger
    participant Sync as Sync Engine
    participant API as FastAPI

    Note over Trigger,API: A full sync cycle is ALWAYS Push-then-Pull

    alt Triggered by
        Trigger->>Sync: Network reconnect detected
    else
        Trigger->>Sync: Periodic timer (every 30s when online)
    else
        Trigger->>Sync: WebSocket nudge from server
    else
        Trigger->>Sync: User writes to outbox (debounced 500ms)
    end

    Sync->>Sync: Acquire sync lock (prevent concurrent cycles)

    rect rgb(230, 243, 255)
        Note over Sync,API: Phase 1: PUSH (local changes → cloud)
        Sync->>API: Push all pending outbox entries<br/>(Flow 2 — batched, ordered by HLC)
        API-->>Sync: Accepted + Conflicts
    end

    rect rgb(243, 229, 245)
        Note over Sync,API: Phase 2: PULL (cloud changes → local)
        Sync->>API: Pull all changes since cursor<br/>(Flow 3 — paginated, ordered by HLC)
        API-->>Sync: Changes + has_more flag
    end

    Sync->>Sync: Release sync lock

    Note over Sync: Push-then-Pull order is critical:<br/>1. Our changes arrive at server first<br/>2. Server resolves conflicts with our HLCs present<br/>3. Pull brings back any remaining server changes<br/>4. No race condition on conflict resolution
```

### Flow 5: Block-Level Conflict Resolution

```mermaid
sequenceDiagram
    autonumber
    participant Sync as Sync Engine
    participant Resolver as Conflict Resolver
    participant DB as cloud_cache.db
    participant History as page_version table
    participant API as FastAPI<br/>(if server-side)

    Note over Sync,API: CASE 1: Different blocks on same page — NO CONFLICT

    Sync->>Resolver: Desktop changed block_1, Server has updated block_2
    Resolver->>Resolver: block_1.id ≠ block_2.id<br/>→ Different blocks, merge cleanly
    Resolver->>DB: Apply block_2 update from server
    Resolver->>Resolver: block_1 stays in outbox → will push next cycle
    Note over Resolver: RESULT: Both edits preserved ✅

    Note over Sync,API: CASE 2: Same block edited — LWW via HLC

    Sync->>Resolver: Desktop has block_1 (hlc=...0100:desktop)<br/>Server has block_1 (hlc=...0200:mobile)

    Resolver->>Resolver: Compare HLCs:<br/>server_hlc "...0200" > desktop_hlc "...0100"

    alt Server wins (server HLC is newer)
        Resolver->>History: INSERT INTO page_version<br/>version_type='auto_snapshot'<br/>delta_patch=diff(desktop_content, server_content)
        Note over History: Desktop's overwritten version preserved ✅
        
        Resolver->>DB: UPDATE block SET content = server_content<br/>WHERE id = block_1
        Resolver->>DB: DELETE FROM sync_outbox<br/>WHERE entity_id = block_1

        Note over Resolver: === Conflict Notification ===
        Resolver->>DB: INSERT INTO notification<br/>priority = 'P2',<br/>title = 'Sync conflict resolved',<br/>body = 'A newer version of a block in "Page Title"<br/>was synced. Your version was saved to Version History.',<br/>action_url = '/page/{page_id}/history'
        Note over Resolver: User sees: "⚡ Sync conflict resolved on<br/>'Page Title'. Your version saved to history. [View History]"

        Note over Resolver: Server version accepted. Desktop version in history.
    else Desktop wins (desktop HLC is newer)
        Note over Resolver: Keep desktop version locally.<br/>It will push and overwrite server in next cycle.
        Resolver->>Resolver: Leave outbox entry intact → will push
    end

    Note over Sync,API: CASE 3: Ordering conflict — LexoRank merge

    Sync->>Resolver: Desktop inserted block_3 at ordering_index "aaac"<br/>Server also inserted block_4 at ordering_index "aaac"
    
    Resolver->>Resolver: Detect ordering collision:<br/>Two different blocks with same ordering_index
    Resolver->>Resolver: Tiebreak: sort by block UUID<br/>block_3 (uuid) < block_4 (uuid)
    Resolver->>DB: block_3.ordering_index = "aaac"<br/>block_4.ordering_index = recompute_lexorank("aaac", next)
    Note over Resolver: Both blocks preserved, deterministic ordering ✅
```

### Flow 6: Tombstone Sync (Soft Deletes)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Desktop UI
    participant DB as cloud_cache.db
    participant Outbox as sync_outbox
    participant API as FastAPI
    participant PG as PostgreSQL
    participant Celery as Celery Worker

    Note over UI,Celery: User deletes a block — SOFT DELETE, never hard delete

    U->>UI: Delete block_2 from page

    UI->>DB: UPDATE block SET<br/>is_deleted = true,<br/>hlc_timestamp = new_hlc<br/>WHERE id = block_2

    Note over DB: Block is NOT physically removed.<br/>is_deleted = true acts as a tombstone.<br/>Content remains for version history.

    UI->>Outbox: INSERT INTO sync_outbox<br/>operation = 'DELETE'<br/>entity_type = 'block'<br/>entity_id = block_2<br/>payload = { is_deleted: true, hlc_timestamp: ... }

    Outbox->>API: Push cycle syncs the tombstone
    API->>PG: UPDATE block SET is_deleted = true<br/>WHERE id = block_2

    Note over PG: All SELECT queries filter: WHERE is_deleted = false<br/>Tombstoned rows are invisible to the app and API.

    Note over Celery: === Tombstone Garbage Collection ===

    Celery->>Celery: Scheduled job: daily at 03:00 UTC
    Celery->>PG: DELETE FROM block<br/>WHERE is_deleted = true<br/>AND updated_at < NOW() - INTERVAL '30 days'

    Note over Celery: Hard delete only after 30 days.<br/>This gives all devices time to pull the tombstone<br/>and removes the entity from their local cache.

    Celery->>PG: DELETE FROM sync_outbox WHERE status = 'synced'<br/>AND synced_at < NOW() - INTERVAL '7 days'

    Note over Celery: Outbox entries cleaned after 7 days post-sync.

    Note over Celery: === R2 Orphan Cleanup ===

    Celery->>Celery: Scheduled job: daily at 04:00 UTC
    Celery->>R2: LIST objects under users/{user_id}/
    Celery->>PG: SELECT cloud_object_key FROM file_attachment<br/>WHERE user_id = X
    Celery->>Celery: Diff: orphans = R2_keys - DB_keys<br/>Filter: only objects older than 24 hours<br/>(grace period for in-flight two-phase syncs)
    Celery->>R2: DELETE orphaned objects

    Note over Celery: Prevents storage cost leaks from<br/>failed two-phase file syncs (binary uploaded<br/>but metadata push failed).
```

### Flow 7: File Attachment Sync

```mermaid
sequenceDiagram
    autonumber
    participant UI as Desktop UI
    participant DB as cloud_cache.db
    participant Outbox as sync_outbox
    participant Tauri as Tauri Crypto
    participant Sync as Sync Engine
    participant API as FastAPI
    participant R2 as S3 / R2

    Note over UI,R2: User attaches a file to a block in a Cloud Vault

    Note over UI,DB: === Step 1: Insert metadata as PENDING ===

    UI->>DB: INSERT INTO file_attachment<br/>entity_type='block',<br/>storage_location='pending_upload',<br/>cloud_object_key=null
    UI->>Outbox: INSERT INTO sync_outbox<br/>entity_type='file_attachment',<br/>operation='INSERT', status='pending'

    Note over Sync,R2: === Step 2: Upload binary to R2 ===

    Sync->>API: POST /api/v1/files/upload<br/>Content-Type: multipart/form-data<br/>{ file: binary, entity_id: block_1,<br/>  entity_type: 'block' }
    API->>R2: PUT users/{user_id}/{file_uuid}<br/>Binary upload
    R2-->>API: { key: "users/abc/file_uuid" }
    API-->>Sync: { cloud_object_key: "users/abc/file_uuid" }

    Note over Sync,DB: === Step 3: Promote metadata to UPLOADED ===

    Sync->>DB: UPDATE file_attachment<br/>SET storage_location = 'cloud_r2',<br/>cloud_object_key = "users/abc/file_uuid"<br/>WHERE id = attachment_id
    Sync->>Outbox: INSERT INTO sync_outbox<br/>entity_type='file_attachment',<br/>operation='UPDATE', status='pending'

    Note over Sync: Normal outbox push syncs the updated<br/>metadata row. Other devices see<br/>storage_location = 'cloud_r2' and<br/>can download the binary.

    Note over Sync,R2: === Failure Modes ===

    Note over Sync: If Step 2 fails (upload error):<br/>Metadata stays as 'pending_upload'.<br/>No dangling R2 objects. Retry on next cycle.

    Note over Sync: If Step 3 fails (DB update error):<br/>R2 has the binary, DB says 'pending_upload'.<br/>R2 orphan cleanup job handles this—<br/>binary is older than 24h with no 'cloud_r2' reference.

    Note over Sync,R2: On another device (pull):<br/>1. Pull metadata — only if storage_location='cloud_r2'<br/>2. Download binary: GET /files/{cloud_object_key}<br/>3. Cache locally for display
```

### Flow 8: Mobile Thin-Client Write

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant Mobile as Mobile UI<br/>React Native
    participant API as FastAPI
    participant PG as PostgreSQL
    participant Redis as Redis DB1<br/>Pub-Sub
    participant Desktop as Desktop<br/>WebSocket Client

    Note over U,Desktop: Mobile has NO local database.<br/>All writes go directly to the cloud API.

    U->>Mobile: Create new Quest:<br/>"Buy groceries by 6pm"

    Mobile->>API: POST /api/v1/quests<br/>{<br/>  title: "Buy groceries",<br/>  due_date: "2026-04-04T18:00:00Z",<br/>  priority: "medium",<br/>  hlc_timestamp: mobile_hlc<br/>}

    API->>API: Validate request schema
    API->>API: Generate server-side HLC if mobile doesn't provide one
    API->>PG: INSERT INTO quest<br/>VALUES (...)

    API->>Redis: PUBLISH user_channel:<br/>{ type: "quest_created", quest_id: new_uuid }

    API-->>Mobile: 201 Created { quest: {...} }

    Note over Redis,Desktop: Desktop receives WebSocket nudge

    Redis-->>Desktop: WebSocket: { type: "quest_created" }
    Desktop->>Desktop: Trigger pull sync cycle
    Desktop->>API: GET /api/v1/sync/pull?since_hlc=...
    API-->>Desktop: [new quest entity]
    Desktop->>Desktop: INSERT into cloud_cache.db
```

### Flow 9: Reconnection After Extended Offline

```mermaid
sequenceDiagram
    autonumber
    participant Sync as Sync Engine
    participant Net as Network Monitor
    participant Outbox as sync_outbox
    participant API as FastAPI

    Note over Sync,API: Desktop was offline for 3 days.<br/>Outbox has 47 pending changes.<br/>Server has 120 changes from mobile.

    Net->>Sync: Network restored ✅

    Sync->>Sync: Acquire sync lock

    rect rgb(255, 243, 224)
        Note over Sync: === Pre-Flight Check ===
        Sync->>API: GET /api/v1/sync/status<br/>Authorization: Bearer JWT
        API-->>Sync: { server_latest_hlc, total_pending: 120 }
        Sync->>Outbox: SELECT COUNT(*) FROM sync_outbox<br/>WHERE status = 'pending'
        Outbox-->>Sync: 47 pending
    end

    rect rgb(230, 243, 255)
        Note over Sync: === Phase 1: Push all 47 local changes ===
        loop Batch push (100 items per batch)
            Sync->>API: POST /sync/push { changes: [batch] }
            API-->>Sync: { accepted: [...], conflicts: [...] }
            Sync->>Sync: Handle conflicts per Flow 5
            Sync->>Outbox: Mark batch as synced
        end
    end

    rect rgb(243, 229, 245)
        Note over Sync: === Phase 2: Pull all 120 server changes ===
        loop Paginated pull (500 items per page)
            Sync->>API: GET /sync/pull?since_hlc=cursor&limit=500
            API-->>Sync: { changes: [...], has_more: bool }
            Sync->>Sync: Apply each change to local DB<br/>Handle conflicts per Flow 5
        end
    end

    Sync->>Sync: Release sync lock
    Sync->>Sync: Resume normal 30s sync interval

    Note over Sync,API: Total sync time for 167 entities:<br/>~2-5 seconds on broadband.<br/>User sees a progress indicator only if > 3 seconds.
```

---

## State Machine: Sync Engine Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Idle: App unlocked

    Idle --> Pushing: Outbox has pending changes<br/>OR sync timer fires
    Idle --> Pushing: WebSocket nudge received
    Idle --> Offline: Network lost

    Pushing --> Pulling: Push complete
    Pushing --> RetryWait: Push failed (network error)
    Pushing --> Idle: Nothing to push

    Pulling --> Idle: Pull complete, no more pages
    Pulling --> Pulling: has_more = true (next page)
    Pulling --> RetryWait: Pull failed (network error)

    RetryWait --> Pushing: Retry after backoff<br/>(1s, 2s, 4s, 8s, max 30s)
    RetryWait --> Offline: Max retries exceeded

    Offline --> Pushing: Network restored
    
    Idle --> Locked: App Lock triggered
    Pushing --> Locked: App Lock triggered<br/>(abort gracefully)
    Pulling --> Locked: App Lock triggered<br/>(abort gracefully)
    Locked --> Idle: App unlocked

    state Idle {
        [*] --> Waiting
        Waiting --> TimerArmed: Start 30s interval
        TimerArmed --> Waiting: Timer fires → trigger cycle
    }
```

### Sync Timing

| Trigger | Behavior |
|---|---|
| **User write** | Debounce 500ms → push immediately |
| **Periodic timer** | Every 30 seconds when online and idle |
| **WebSocket nudge** | Immediate pull cycle (another device changed something) |
| **Network restore** | Immediate full push + pull cycle |
| **App unlock** | Immediate full push + pull cycle |
| **Retry backoff** | Exponential: 1s → 2s → 4s → 8s → 16s → 30s (cap) |

---

## Entity Sync Strategy Matrix

| Entity | Sync Direction | Strategy | Conflict Rule | Special Handling |
|---|---|---|---|---|
| `VAULT` (cloud) | Bi-directional | LWW HLC | Metadata only (name, icon) | `vault_type='local'` NEVER syncs |
| `FOLDER` | Bi-directional | LWW HLC | Metadata only | Nested folder moves require parent validation |
| `PAGE` | Bi-directional | LWW HLC | **Metadata only.** Content sync is via BLOCK. | `exclude_from_ai` flag syncs but doesn't affect sync itself |
| `BLOCK` | Bi-directional | **Block-Level LWW HLC** | Core sync unit. Overwritten version → page_version | content_hash compared to skip unchanged blocks |
| `CANVAS` | Bi-directional | LWW HLC | Metadata only. Spatial sync is via CANVAS_NODE. | viewport_state is per-device, NOT synced |
| `CANVAS_NODE` | Bi-directional | LWW HLC | Node-level LWW on spatial + content | Position conflicts: LWW applies (latest move wins) |
| `CANVAS_EDGE` | Bi-directional | LWW HLC | Edge-level LWW | If source or target node tombstoned → auto-tombstone edge |
| `TAG` | Bi-directional | LWW HLC | Name + color updates | Unique name enforced server-side per user |
| `ENTITY_TAG` | Bi-directional | LWW HLC | Tag assignment either exists or doesn't | |
| `KNOWLEDGE_GRAPH_EDGE` | Bi-directional | LWW HLC | Edge metadata (link_type, label) | If source/target entity deleted → auto-tombstone |
| `FILE_ATTACHMENT` | Bi-directional | LWW HLC | Metadata + binary (two-phase) | Binary upload → R2, metadata via normal push |
| `QUEST` | Bi-directional | LWW HLC | Full entity LWW | `origin_block_id` link is immutable after creation |
| `QUEST_SUBTASK` | Bi-directional | LWW HLC | Subtask-level LWW | sort_order conflicts: LWW on parent quest HLC |
| `QUEST_REMINDER` | Bi-directional | LWW HLC | Reminder-level LWW | `is_fired` transitions from false→true only |
| `QUEST_COLLECTION` | Bi-directional | LWW HLC | Full entity LWW | `inbox` type is system-managed, never deleted |
| `HABIT` | Bi-directional | LWW HLC | Full entity LWW | streak recalculated from logs on conflict |
| `HABIT_LOG` | Bi-directional | LWW HLC | Append-leaning (one per day) | Duplicate date check on apply |
| `CALENDAR_EVENT` | Bi-directional | LWW HLC | Full entity LWW | Linked page/canvas IDs validated on apply |
| `CALENDAR_EVENT_REMINDER` | Bi-directional | LWW HLC | Reminder-level LWW | |
| `TIME_BLOCK` | Bi-directional | LWW HLC | Full entity LWW | |
| `CAPTURE_ITEM` | **Append-only** | Insert-only, no updates | **No conflicts possible** | Only `is_processed` and `filed_to_page_id` updatable |
| `NOTIFICATION` | Bi-directional | LWW HLC | Status transitions (read-sync) | `unread → read` is the primary sync event |
| `USER_SETTINGS` | Bi-directional | LWW HLC | Full entity LWW | Single row per user |
| `AI_ENGINE_CONFIG` | Bi-directional | LWW HLC | Full entity LWW | `api_key_encrypted` syncs encrypted |

---

## API Contract: Sync Endpoints

### `POST /api/v1/sync/push`

```json
// Request
{
  "device_id": "desktop_abc123",
  "changes": [
    {
      "entity_type": "block",
      "entity_id": "550e8400-...",
      "operation": "UPDATE",
      "hlc_timestamp": "1711900000000:000001:desktop_abc123",
      "payload": { /* full entity snapshot */ }
    }
  ]
}

// Response 200 OK
{
  "accepted": ["550e8400-..."],
  "conflicts": [
    {
      "entity_type": "block",
      "entity_id": "660f9500-...",
      "client_hlc": "1711900000000:000001:desktop_abc123",
      "server_hlc": "1711900001000:000003:mobile_b2c4",
      "server_payload": { /* current server state */ }
    }
  ],
  "server_hlc": "1711900001000:000010:server"
}
```

### Rate Limiting & Drift Guards

> [!CAUTION]
> **Rate limiting is a LAUNCH-DAY requirement, not a 1,000 DAU concern.**
> A single malicious user with a script can hammer `POST /sync/push` on the day
> you post to Product Hunt and take down the Railway database for everyone.
> `slowapi` is a ~15-minute FastAPI integration. Ship it before public launch.

| Endpoint | Rate Limit | Enforcement |
|---|---|---|
| `POST /sync/push` | Max 100 changes per request, max 10 requests/min per user | FastAPI middleware (Redis-backed token bucket via `slowapi`) |
| `GET /sync/pull` | Max 5 requests/min per user | Same |
| `POST /files/upload` | Max 5 uploads/min per user, max 50MB per file | Same + `Content-Length` header check |
| All endpoints | HTTP 429 on violation | Response includes `Retry-After` header |

#### Server-Side HLC Clock Drift Guard

```python
MAX_CLOCK_DRIFT_MS = 5 * 60 * 1000  # 5 minutes

def validate_hlc_drift(incoming_hlc: str, server_time_ms: int) -> None:
    client_time = int(incoming_hlc.split(":")[0])
    if client_time > server_time_ms + MAX_CLOCK_DRIFT_MS:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "CLOCK_DRIFT",
                "message": "Client clock is too far ahead of server time.",
                "server_time_ms": server_time_ms,
                "client_time_ms": client_time,
                "max_drift_ms": MAX_CLOCK_DRIFT_MS
            }
        )
```

When a client receives `CLOCK_DRIFT`, it must:
1. Reset its local `hlc_state.physical_time` to `server_time_ms`
2. Reset its `hlc_state.counter` to `0`
3. Retry the push with corrected HLCs

### `GET /api/v1/sync/pull`

```
GET /api/v1/sync/pull?since_hlc={hlc}&limit=500&entity_types=block,quest,page

// Response 200 OK
{
  "changes": [
    {
      "entity_type": "quest",
      "entity_id": "770a0600-...",
      "operation": "INSERT",
      "hlc_timestamp": "1711900001000:000003:mobile_b2c4",
      "payload": { /* full entity snapshot */ }
    }
  ],
  "has_more": false,
  "latest_hlc": "1711900001000:000050:server",
  "total_remaining": 0
}
```

### `GET /api/v1/sync/status`

```
// Response 200 OK
{
  "server_latest_hlc": "1711900001000:000050:server",
  "pending_for_device": 120,
  "device_last_seen_hlc": "1711800000000:000000:server",
  "server_time_ms": 1711900002000
}
```

---

## Edge Cases & Failure Modes

| Scenario | Behavior | Recovery |
|---|---|---|
| **Push fails mid-batch** | Outbox entries remain `status='syncing'`. | On next cycle, entries with `status='syncing'` older than 60s are reset to `pending`. |
| **Pull fails mid-page** | `sync_cursor` not updated (only updates after successful page). | Next pull retries from the same cursor position. |
| **Duplicate push** | Server UPSERT is idempotent — same HLC + same payload = no-op. | Safe to retry. |
| **Clock skew > 5 minutes** | HLC uses `max(system_time, last_hlc_time + 1)`. | Counter increments protect causal ordering even with large skew. |
| **Device clock jumps backward** | HLC physical time never goes backward — uses max of (system, last_used). | Counter serves as tiebreaker. |
| **Entity deleted while offline** | Pull delivers tombstone. Local version overwritten with `is_deleted=true`. | If local had edits, they're lost — tombstone wins (intentional: delete is destructive). |
| **Outbox grows very large** | Large batch splits into 100-item chunks. | Progress indicator shown to user after 3 seconds. |
| **JWT expires during sync** | 401 response triggers silent token refresh. | Sync retries with new token. No user interruption. |
| **Server down** | Push/pull fails with 5xx. | Exponential backoff. App works fully offline. |
| **Two new blocks at same LexoRank** | UUID-based tiebreak recomputes one block's ordering_index. | Deterministic, no user action needed. |
| **Parent deleted, child exists** | Cascading tombstone: if page is deleted, all its blocks are also tombstoned. | Server validates referential integrity before accepting deletes. |
| **`viewport_state` on Canvas** | **NOT synced** — this is per-device camera position. | Each device maintains its own viewport. |
| **HLC future clock poisoning** | Server rejects any HLC with `physical_time > server_time + 5 minutes`. Returns `CLOCK_DRIFT` error with server time. | Client resets its HLC state to server time and retries. |
| **LexoRank string degradation** | When any `ordering_index` exceeds 50 characters, a background rebalance is triggered for that page. | Rebalance reassigns all blocks to evenly-spaced LexoRank values ("a", "b", "c", ...). New indexes sync via normal push. |
| **R2 file orphan (failed two-phase sync)** | Binary uploaded to R2 but metadata push failed → orphaned object with no DB reference. | Daily Celery job at 04:00 UTC diffs R2 objects against `file_attachment` table. Deletes orphans older than 24 hours. |
| **JWT expires while offline** | JWT gates **sync only**, not local access. Local data is gated by PIN+DEK (LLD 3), completely independent of JWT. | User continues full offline access. On reconnect, silent OAuth re-auth → new JWT → sync resumes. |

---

## Sync Invariants

These must hold true at ALL times.

| # | Invariant | Enforcement |
|---|---|---|
| 1 | **Every local write is captured in the outbox** | Write + outbox INSERT in a single SQLite transaction. |
| 2 | **Outbox entries are ordered by HLC** | Push always sends `ORDER BY hlc_timestamp ASC`. Causal ordering preserved. |
| 3 | **Push always precedes Pull** | Prevents race where pulling old server state overwrites unpushed local changes. |
| 4 | **HLC never goes backward** | `max(system_time, last_hlc + 1)` guarantees monotonic advancement. |
| 5 | **Sync cursor only advances on success** | `sync_cursor.last_pulled_hlc` updated AFTER all changes in a page are applied. |
| 6 | **Tombstones are never hard-deleted immediately** | 30-day retention ensures all devices have time to pull the delete signal. |
| 7 | **Local Vault entities NEVER enter the outbox** | Query filter: `JOIN vault ON vault_type = 'cloud'`. Enforced at write-capture layer. |
| 8 | **Conflicts always preserve the loser** | Overwritten version is inserted into `page_version` / `canvas_version` as auto_snapshot. |
| 9 | **File attachment sync is three-phase** | Step 1: Insert metadata with `storage_location='pending_upload'`. Step 2: Upload binary to R2. Step 3: Update metadata to `storage_location='cloud_r2'`. Other devices only download files with `cloud_r2` status. Prevents both orphaned binaries AND dangling references. |
| 10 | **Sync is idempotent** | Duplicate push with same HLC = no-op. Safe to retry any failed batch. |
| 11 | **Only one sync cycle runs at a time** | Mutex lock prevents concurrent push/pull from racing on outbox or cursor. |
| 12 | **Mobile writes always succeed** | Mobile is online-only — writes go directly to PostgreSQL via REST API. No outbox needed. |
| 13 | **Server rejects future-poisoned HLCs** | `MAX_CLOCK_DRIFT_MS = 300000` (5 min). Any HLC with physical_time beyond this is rejected with `CLOCK_DRIFT`. |
| 14 | **R2 orphans are garbage-collected** | Daily Celery job diffs R2 object keys against `file_attachment.cloud_object_key`. Orphans older than 24h are deleted. |
| 15 | **Conflict resolution always notifies the user** | When LWW overwrites a local edit, a P2 notification is created with a link to Version History. |
| 16 | **Local embedding is throttled** | Re-embedding queue processes blocks in batches of 10 with 100ms yield. Prevents CPU meltdown on large pull syncs. |
| 17 | **HLC counter is always 6-digit zero-padded** | Format: `f"{ts}:{counter:06d}:{node}"`. Guarantees correct `ORDER BY hlc_timestamp ASC` on TEXT columns without lexicographic overflow bugs. |
