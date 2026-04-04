# LLD 2: The Golden Path — End-to-End Data Lifecycle Validation

> One flow that proves the entire architecture works: Create → Encrypt → Sync → Index → AI Query → Citation.

---

## Purpose

This document traces a **single user narrative** through every layer of the Synapse architecture to validate that the LLD 1 schema, the HLD components, and the ideation principles all compose correctly. If the Golden Path works, the architecture is sound.

**The Narrative:**
1. A user creates a Page with blocks in a Cloud Vault on Desktop (offline)
2. Blocks are encrypted locally via SQLCipher
3. Desktop reconnects — Sync Engine pushes block deltas to the cloud
4. Celery workers embed the blocks into pgvector
5. The user asks Synix a question via RAG
6. LangGraph retrieves the relevant blocks, the LLM generates a cited answer
7. The user creates a Quest from a block via Smart Trigger
8. The mobile app receives the new Quest in real-time

We also validate three critical edge cases:
- **Path B:** Offline conflict resolution (same block edited on two devices)
- **Path C:** Local Vault air-gap enforcement (proving AI cannot access local data)
- **Path D:** Mobile thin-client read (proving the BFF architecture)

---

## Path A: The Golden Path (Happy Path)

### A1: Page Creation & Block Writing (Desktop, Offline)

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI<br/>Tauri + React
    participant Lock as App Lock<br/>Argon2id Gate
    participant SQLite as SQLite + SQLCipher<br/>Local Cloud Cache
    participant Embed as Local Embedder<br/>all-MiniLM-L6-v2
    participant Outbox as sync_outbox<br/>Local Table

    Note over U,Outbox: PHASE 1 — Desktop is OFFLINE. User creates a page.

    U->>UI: Opens Cloud Vault "Thesis Research"
    UI->>Lock: Request DEK for vault DB
    Lock-->>UI: DEK unlocked (in RAM)

    U->>UI: Click "New Page"
    UI->>SQLite: INSERT INTO page<br/>id=uuid, vault_id=cloud_vault, title="Literature Review"<br/>exclude_from_ai=false, hlc="1711814400000:0001:desktop_a1"

    U->>UI: Types paragraph 1
    UI->>UI: Compute content_hash = SHA-256(content)
    UI->>UI: Assign ordering_index = LexoRank("aaaa")
    UI->>SQLite: INSERT INTO block<br/>id=block_1, page_id=page_1, block_type="text"<br/>content='{"text":"Smith et al. argue that..."}'<br/>content_hash="a3f2...", ordering_index="aaaa"<br/>hlc="1711814400000:0002:desktop_a1"
    
    U->>UI: Types paragraph 2
    UI->>UI: ordering_index = LexoRank between "aaaa" and end = "aaab"
    UI->>SQLite: INSERT INTO block<br/>id=block_2, page_id=page_1, block_type="text"<br/>content='{"text":"However, Jones 2023 refutes..."}'<br/>content_hash="b7e1...", ordering_index="aaab"<br/>hlc="1711814400000:0003:desktop_a1"

    Note over UI,SQLite: Data is now encrypted at rest via SQLCipher AES-256

    par Local Embedding (background, non-blocking)
        UI->>Embed: Embed block_1 content
        Embed-->>SQLite: INSERT INTO embedding_index<br/>entity_id=block_1, entity_type="block"<br/>content_hash="a3f2...", store_type="chromadb"
        UI->>Embed: Embed block_2 content
        Embed-->>SQLite: INSERT INTO embedding_index<br/>entity_id=block_2, content_hash="b7e1..."
    end

    Note over UI,Outbox: Queue changes for cloud sync

    UI->>Outbox: INSERT outbox row: page_1 (INSERT)
    UI->>Outbox: INSERT outbox row: block_1 (INSERT)
    UI->>Outbox: INSERT outbox row: block_2 (INSERT)

    Note over U,Outbox: User continues working offline. All data is local, encrypted, and queued.
```

### A2: Cloud Sync (Desktop Reconnects)

```mermaid
sequenceDiagram
    autonumber
    participant Outbox as sync_outbox
    participant Sync as Sync Engine<br/>Block-Level LWW + HLC
    participant API as FastAPI BFF<br/>HTTPS TLS
    participant PG as PostgreSQL + RLS
    participant R2 as S3 / R2
    participant Redis as Redis DB0<br/>Celery Broker

    Note over Outbox,Redis: PHASE 2 — Desktop detects network. Sync begins.

    Sync->>Outbox: SELECT * FROM sync_outbox<br/>WHERE status='pending'<br/>ORDER BY hlc_timestamp ASC
    Outbox-->>Sync: [page_1, block_1, block_2]

    Sync->>API: POST /api/v1/sync/push<br/>Authorization: Bearer JWT<br/>Body: { changes: [page_1, block_1, block_2] }

    Note over API: FastAPI validates JWT, extracts user_id,<br/>enforces RLS: user can only write to own rows

    API->>PG: BEGIN TRANSACTION
    API->>PG: UPSERT page_1<br/>ON CONFLICT (id) DO UPDATE<br/>WHERE incoming.hlc > existing.hlc
    API->>PG: UPSERT block_1<br/>ON CONFLICT (id) DO UPDATE<br/>WHERE incoming.hlc > existing.hlc
    API->>PG: UPSERT block_2<br/>(same HLC comparison)
    API->>PG: COMMIT

    API->>PG: INSERT INTO page_version<br/>version_type='auto_snapshot'<br/>delta_patch=diff(old, new)<br/>expires_at=NOW() + 90 days

    API-->>Sync: 200 OK { synced: [page_1, block_1, block_2] }
    Sync->>Outbox: UPDATE sync_outbox SET status='synced'

    Note over API,Redis: Trigger async embedding indexing

    API->>Redis: ENQUEUE celery task:<br/>index_block_embeddings([block_1, block_2])

    Note over API: Notify connected clients via WebSocket

    API->>API: WebSocket broadcast to user's mobile session:<br/>{ type: "page_created", page_id: page_1 }
```

### A3: Embedding Indexing (Celery Worker)

```mermaid
sequenceDiagram
    autonumber
    participant Redis as Redis DB0<br/>Celery Broker
    participant Worker as Celery Worker<br/>Cloud Vault Indexing
    participant PG as PostgreSQL
    participant PGV as pgvector<br/>384-dim Vectors

    Note over Redis,PGV: PHASE 3 — Async embedding pipeline

    Redis-->>Worker: DEQUEUE task:<br/>index_block_embeddings([block_1, block_2])

    Worker->>PG: SELECT id, content, content_hash, page_id<br/>FROM block WHERE id IN (block_1, block_2)
    PG-->>Worker: [block_1, block_2] with content

    Worker->>PG: SELECT content_hash FROM embedding_index<br/>WHERE entity_id IN (block_1, block_2)
    PG-->>Worker: [] (no existing embeddings)

    Note over Worker: Hash comparison: both blocks are NEW<br/>→ must embed both

    loop For each new/changed block
        Worker->>PG: SELECT exclude_from_ai FROM page<br/>WHERE id = block.page_id
        PG-->>Worker: exclude_from_ai = false

        Note over Worker: Page is NOT excluded from AI → proceed

        Worker->>Worker: Generate embedding vector<br/>model: all-MiniLM-L6-v2<br/>input: block.content plaintext<br/>output: float[384]

        Worker->>PGV: UPSERT INTO embedding_index<br/>entity_id=block_1, entity_type='block'<br/>embedding=vector(384), content_hash='a3f2...'<br/>model_version='all-MiniLM-L6-v2'
    end

    Worker->>Redis: ACK task complete
```

### A4: Synix RAG Query (User Asks a Question)

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI
    participant API as FastAPI
    participant Guard as Guardrails<br/>Pre-Filter
    participant LG as LangGraph<br/>Stateful Workflow
    participant PGV as pgvector
    participant PG as PostgreSQL
    participant Cache as Redis DB2<br/>Semantic Cache
    participant LLM as LiteLLM → Frontier LLM
    participant Inst as Instructor<br/>Schema Validator

    Note over U,Inst: PHASE 4 — User asks Synix a question about their thesis notes

    U->>UI: "What does Smith argue about neural plasticity?"
    UI->>API: POST /api/v1/synix/chat<br/>{ conversation_id: conv_1, message: "What does Smith argue..." }

    API->>PG: INSERT INTO synix_message<br/>role='user', content='What does Smith argue...'

    Note over API,Cache: Check semantic cache first

    API->>API: Generate query embedding locally<br/>(all-MiniLM-L6-v2, same model)
    API->>Cache: GET cache key = hash(query_embedding + user_doc_versions)
    Cache-->>API: MISS (no cached response)

    API->>Guard: Pre-filter: strip any data from<br/>pages where exclude_from_ai=true

    Guard->>PG: SELECT id FROM page<br/>WHERE vault_id IN (user's cloud vaults)<br/>AND exclude_from_ai = true
    PG-->>Guard: [excluded_page_ids]

    Guard->>Guard: Build exclusion filter for vector search

    Guard->>LG: Pass sanitized query + exclusion filter

    Note over LG: LangGraph RAG Workflow starts

    LG->>PGV: Vector similarity search<br/>SELECT entity_id, 1 - (embedding <=> query_vec) as score<br/>FROM embedding_index<br/>WHERE entity_type='block'<br/>AND entity_id NOT IN (blocks from excluded pages)<br/>ORDER BY score DESC LIMIT 10

    PGV-->>LG: Top 10 matching block IDs with scores

    LG->>PG: SELECT b.id, b.content, b.page_id, p.title<br/>FROM block b JOIN page p ON b.page_id = p.id<br/>WHERE b.id IN (top_10_block_ids)

    PG-->>LG: Block content + page titles

    Note over LG: Construct prompt with retrieved context

    LG->>LG: Build system prompt:<br/>"You are a research assistant.<br/>Prioritize deterministic retrieval.<br/>EVERY claim must cite [Source: Page Title, Block ID].<br/>Uncited claims are hallucinations."

    LG->>LLM: LiteLLM route to user's active model<br/>Messages: [system_prompt, user_query, retrieved_context]
    LLM-->>LG: "Smith et al. argue that neural plasticity...<br/>[Source: Literature Review, block_1]"

    LG->>Inst: Validate response schema<br/>{ answer: str, citations: [{page_id, block_id, snippet}] }
    Inst-->>LG: Schema valid ✅

    LG-->>API: { answer: "...", citations: [{page_id: page_1, block_id: block_1}] }

    API->>PG: INSERT INTO synix_message<br/>role='assistant', content='Smith et al...'<br/>citations=[{page_1, block_1, "Smith et al. argue..."}]<br/>token_count=347

    API->>Cache: SET cache key with TTL<br/>(invalidated when source blocks change)

    API-->>UI: { answer: "...", citations: [...] }
    UI->>U: Display answer with clickable<br/>"Literature Review → ¶1" citation link
```

### A5: Smart Trigger → Quest Creation → Mobile Push

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI
    participant SQLite as SQLite Cloud Cache
    participant Sync as Sync Engine
    participant API as FastAPI
    participant PG as PostgreSQL
    participant Notif as Notification Service<br/>P1-P4 Classification
    participant Redis as Redis DB1<br/>Pub-Sub
    participant Push as APNs / FCM
    participant Mobile as Mobile UI<br/>React Native

    Note over U,Mobile: PHASE 5 — User creates a Quest from inside a Cloud Vault page

    U->>UI: Types "/[]: Review Smith's methodology section"<br/>inside block_2 of "Literature Review" page

    UI->>UI: Parse smart trigger:<br/>title = "Review Smith's methodology section"<br/>origin_page_id = page_1<br/>origin_block_id = block_2

    UI->>UI: Show contextual modal:<br/>Set deadline? Collection? Priority?

    U->>UI: Sets deadline=April 10, priority=high,<br/>collection="Thesis Tasks"

    UI->>SQLite: INSERT INTO quest<br/>id=quest_1, title="Review Smith's methodology..."<br/>priority='high', due_date='2026-04-10'<br/>origin_page_id=page_1, origin_block_id=block_2<br/>collection_id=thesis_tasks_collection<br/>hlc="1711814401000:0001:desktop_a1"

    SQLite->>Sync: Outbox: quest_1 (INSERT)
    Sync->>API: POST /api/v1/sync/push<br/>{ changes: [quest_1] }
    API->>PG: INSERT quest_1

    Note over API,Notif: Quest with deadline triggers notification

    API->>Notif: Create reminder notification<br/>source=quests, entity=quest_1
    Notif->>PG: INSERT INTO notification<br/>priority='p2_actionable'<br/>title="New Quest: Review Smith's methodology..."<br/>source_module='quests'
    Notif->>PG: INSERT INTO quest_reminder<br/>quest_id=quest_1, remind_at='2026-04-10T09:00'

    Note over Notif,Mobile: Real-time push to mobile

    Notif->>Redis: PUBLISH user_channel:<br/>{ type: 'quest_created', quest_id: quest_1 }

    API->>Push: Send push notification<br/>title: "New Quest added"<br/>body: "Review Smith's methodology section"<br/>actions: ["Snooze", "Open"]
    Push->>Mobile: Deliver push notification

    par Mobile receives via WebSocket
        Redis-->>API: Fan-out to WebSocket connections
        API->>Mobile: WebSocket: { type: 'quest_created', quest: quest_1 }
        Mobile->>Mobile: Update Quests list in real-time
    end

    U->>UI: Clicks the Quest's "Link to Origin" icon
    UI->>UI: Navigate to "Literature Review" page<br/>→ scroll to block_2 (exact paragraph)
```

---

## Path B: Conflict Resolution (Offline Block-Level Merge)

```mermaid
sequenceDiagram
    autonumber
    participant Desktop as Desktop<br/>SQLite Cache
    participant Mobile as Mobile<br/>Thin Client
    participant API as FastAPI
    participant PG as PostgreSQL

    Note over Desktop,PG: SCENARIO: Desktop is offline.<br/>Both devices edit the SAME PAGE but DIFFERENT BLOCKS.

    rect rgb(230, 243, 255)
        Note over Desktop: Desktop edits block_1 (paragraph 1) OFFLINE
        Desktop->>Desktop: UPDATE block SET content='EDITED by desktop'<br/>WHERE id=block_1<br/>hlc="1711900000000:0001:desktop_a1"<br/>content_hash=SHA-256(new_content)
    end

    rect rgb(255, 243, 224)
        Note over Mobile: Mobile edits block_2 (paragraph 2) ONLINE
        Mobile->>API: PUT /api/v1/blocks/block_2<br/>content='EDITED by mobile'<br/>hlc="1711900001000:0001:mobile_b2"
        API->>PG: UPDATE block SET content='EDITED by mobile'<br/>WHERE id=block_2<br/>hlc comparison: incoming > existing → ACCEPT
    end

    Note over Desktop,PG: Desktop reconnects. Sync Engine runs.

    Desktop->>API: POST /api/v1/sync/push<br/>{ changes: [block_1 updated] }
    API->>PG: UPSERT block_1<br/>ON CONFLICT: incoming hlc > existing hlc → ACCEPT

    API->>API: Pull changes since desktop's last sync cursor
    API-->>Desktop: { changes: [block_2 updated by mobile] }

    Desktop->>Desktop: Apply block_2 update from cloud<br/>block_1 stays as desktop edited

    Note over Desktop,PG: RESULT: Both edits preserved perfectly.<br/>block_1 = desktop version, block_2 = mobile version.<br/>No data loss. No full-page overwrite.

    rect rgb(255, 230, 230)
        Note over Desktop,PG: EDGE CASE: Both devices edit the SAME block_1

        Desktop->>API: POST /api/v1/sync/push<br/>block_1 with hlc="...desktop..."
        
        API->>PG: Compare HLCs:<br/>desktop_hlc vs mobile_hlc

        alt Desktop HLC is newer
            API->>PG: Accept desktop version as current
            API->>PG: INSERT INTO page_version<br/>delta=diff(mobile_version, desktop_version)<br/>version_type='auto_snapshot'
            Note over PG: Mobile's overwritten version preserved in history
        else Mobile HLC is newer
            API-->>Desktop: Reject push, return mobile version
            Desktop->>Desktop: Accept cloud version for block_1
            Desktop->>Desktop: Save desktop version to local page_version
        end
    end
```

---

## Path C: Local Vault Air-Gap Enforcement

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI
    participant Lock as App Lock
    participant LocalDB as SQLite + SQLCipher<br/>LOCAL Vault
    participant Embed as Local Embedder<br/>ChromaDB
    participant Outbox as sync_outbox
    participant Synix as Synix Chat Panel
    participant MCP as MCP Server

    Note over U,MCP: SCENARIO: User opens a Local Vault.<br/>ALL cloud features must be disabled.

    U->>UI: Click "Personal Vault" (vault_type = 'local')
    UI->>Lock: Request DEK for local vault
    Lock-->>UI: DEK unlocked

    UI->>UI: Detect vault_type == 'local'
    
    rect rgb(255, 235, 238)
        Note over UI,MCP: PRIVACY ENFORCEMENT ACTIVATES
        UI->>Synix: DISABLE — Grey out chat panel<br/>Banner: "You are in a Local Vault.<br/>Synix AI and cloud integrations are disabled."
        UI->>UI: DISABLE Smart Trigger (/[])— greyed out
        UI->>UI: DISABLE Calendar linking
        UI->>MCP: SUSPEND — reject all external tool calls
    end

    U->>UI: Create page "Private Journal Entry"
    UI->>LocalDB: INSERT INTO page<br/>vault_id=local_vault (vault_type='local')<br/>No hlc_timestamp set (not synced)

    U->>UI: Write blocks in private page
    UI->>LocalDB: INSERT INTO block<br/>No hlc_timestamp, no sync metadata

    Note over UI,Embed: Local semantic search DOES work (user-triggered only)

    U->>UI: Click "Find Related Notes" (manual search)
    UI->>Embed: Query ChromaDB with local embedder
    Embed-->>UI: Return similar local vault pages

    Note over Outbox: sync_outbox is NEVER written to for<br/>any entity with vault_type='local'

    UI--xOutbox: BLOCKED — local vault data<br/>NEVER enters the sync outbox

    Note over U,MCP: RESULT: Zero data leakage.<br/>No sync, no AI, no MCP, no cloud contact.
```

---

## Path D: Mobile Thin Client Read

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant Mobile as Mobile UI<br/>React Native
    participant Keychain as OS Keychain
    participant API as FastAPI<br/>BFF Gateway
    participant PG as PostgreSQL + RLS

    Note over U,PG: SCENARIO: User opens Synapse on mobile.<br/>Mobile is a thin client — NO local database.

    U->>Mobile: Open app
    Mobile->>Keychain: Retrieve stored JWT
    Keychain-->>Mobile: JWT access token

    alt Token expired
        Mobile->>API: POST /api/v1/auth/refresh<br/>{ refresh_token: encrypted_from_keychain }
        API->>API: Validate refresh token, rotate
        API-->>Mobile: New access_token + refresh_token
        Mobile->>Keychain: Store new tokens
    end

    U->>Mobile: Navigate to "Thesis Research" Cloud Vault

    Mobile->>API: GET /api/v1/vaults?type=cloud<br/>Authorization: Bearer JWT
    API->>PG: SELECT * FROM vault<br/>WHERE user_id = jwt.user_id<br/>AND vault_type = 'cloud'<br/>AND is_deleted = false
    PG-->>API: [Thesis Research vault]
    API-->>Mobile: { vaults: [...] }

    U->>Mobile: Open "Literature Review" page

    Mobile->>API: GET /api/v1/pages/{page_1}/blocks<br/>?order_by=ordering_index
    API->>PG: SELECT * FROM block<br/>WHERE page_id = page_1<br/>AND is_deleted = false<br/>ORDER BY ordering_index ASC
    PG-->>API: [block_1, block_2]
    API-->>Mobile: { blocks: [...] }

    Mobile->>U: Render page with all blocks

    Note over Mobile: Mobile has READ access to Cloud Vaults.<br/>Mobile has FULL CRUD for Quests, Calendar, Capture.<br/>Mobile has ZERO access to Local Vaults.

    U->>Mobile: Navigate to Quests
    Mobile->>API: GET /api/v1/quests?is_in_my_day=true
    API-->>Mobile: [quest_1: "Review Smith's methodology..."]

    U->>Mobile: Tap quest_1's origin link
    Mobile->>API: GET /api/v1/pages/{page_1}/blocks/{block_2}
    API-->>Mobile: Block content
    Mobile->>U: Display page scrolled to block_2
```

---

## Validation Matrix

This matrix maps each Golden Path step to the HLD component and LLD 1 entity it exercises:

| Step | What Happens | HLD Component | LLD 1 Entity | Constraint Validated |
|---|---|---|---|---|
| A1.1 | User opens Cloud Vault | App Lock (DEK/KEK) | `VAULT` (cloud) | Argon2id unlock |
| A1.2 | Create Page | Desktop SQLite | `PAGE` | Offline-first write |
| A1.3 | Write Blocks | Desktop SQLite | `BLOCK` | LexoRank ordering, content_hash |
| A1.4 | Local embedding | Local Embedder → ChromaDB | `EMBEDDING_INDEX` (chromadb) | CPU-only, no network |
| A1.5 | Queue for sync | sync_outbox | `sync_outbox` (local-only) | Outbox pattern |
| A2.1 | Push to cloud | Sync Engine → FastAPI | `BLOCK` (via SyncMixin) | HLC comparison, TLS |
| A2.2 | Version snapshot | FastAPI → PostgreSQL | `PAGE_VERSION` | Delta-diff, 90-day retention |
| A2.3 | Trigger embedding | Redis → Celery | Task queue | Async processing |
| A3.1 | Embed blocks | Celery Worker | `EMBEDDING_INDEX` (pgvector) | content_hash skip check |
| A3.2 | Exclude-from-AI check | Celery Worker | `PAGE.exclude_from_ai` | Privacy boundary |
| A4.1 | Semantic cache check | Redis DB2 | Semantic cache | Cache hit/miss |
| A4.2 | Guardrails pre-filter | Guardrails middleware | `PAGE.exclude_from_ai` | Pre-filter BEFORE LangGraph |
| A4.3 | Vector search | LangGraph → pgvector | `EMBEDDING_INDEX` | Block-level retrieval |
| A4.4 | LLM generation | LiteLLM → Frontier API | — | Deterministic RAG prompt |
| A4.5 | Schema validation | Instructor | `SYNIX_MESSAGE.citations` | Mandatory citations |
| A4.6 | Cache response | Redis DB2 | Semantic cache | Invalidation on doc change |
| A5.1 | Smart Trigger /[] | Desktop UI | `QUEST.origin_block_id` | Block-level origin link |
| A5.2 | Quest sync | Sync Engine → FastAPI | `QUEST` (via SyncMixin) | Cloud-synced actionable data |
| A5.3 | Notification | Notification Service | `NOTIFICATION` (p2) | Priority classification |
| A5.4 | Mobile push | APNs/FCM | Push Gateway | Real-time delivery |
| B.1 | Different-block merge | Sync Engine | `BLOCK` (separate HLCs) | Block-level LWW ✅ |
| B.2 | Same-block conflict | Sync Engine | `PAGE_VERSION` | Overwritten version preserved |
| C.1 | Local Vault air-gap | Desktop UI | `VAULT` (local) | Zero sync, zero AI, zero MCP |
| C.2 | Local search | ChromaDB | `EMBEDDING_INDEX` (chromadb) | User-triggered only |
| D.1 | Mobile auth | Mobile Keychain | `USER_SESSION` | JWT from OS Keychain |
| D.2 | Mobile read vault | FastAPI → PostgreSQL | `PAGE`, `BLOCK` | RLS enforcement, read-only |
| D.3 | Mobile read quest | FastAPI → PostgreSQL | `QUEST` | Full CRUD for actionable data |

---

## Architecture Proof Points

The Golden Path validates these critical properties:

### ✅ Offline-First
- Steps A1.1–A1.5: User creates an entire page with blocks, embeddings, and sync queue while fully offline. Zero network calls.

### ✅ Block-Level Sync
- Path B proves that editing different blocks on different devices merges cleanly without data loss. Full-page LWW would have destroyed one edit.

### ✅ Privacy Boundary
- Step A3.2: Celery worker checks `exclude_from_ai` before embedding. If true, the block is never vectorized.
- Step A4.2: Guardrails pre-filter excludes locked pages before LangGraph ever sees the data.
- Path C: Local vault activates full air-gap — no sync, no AI, no MCP.

### ✅ AI-Data Contract
- Step A4.3: RAG retrieves individual blocks (not full pages), validating that the block-level schema enables precise context retrieval within LLM token limits.
- Step A4.5: Instructor validates mandatory citations on every response, preventing hallucinations.

### ✅ BFF Architecture
- Desktop (Path A): Writes to local SQLite, syncs via outbox pattern.
- Mobile (Path D): Reads/writes directly to cloud REST API. No local database.

### ✅ Cross-Module Integration
- Step A5: A block in a Vault page creates a Quest with `origin_block_id` linking back to the exact paragraph. The Quest syncs to mobile. The notification pushes in real-time. This crosses Vaults → Quests → Notifications → Mobile — four modules in one flow.

---

## What This Unlocks

With LLD 1 (Schema) and LLD 2 (Golden Path) validated, you can now confidently proceed to:

| Next LLD | What It Covers | Why It's Safe to Build Now |
|---|---|---|
| **LLD 3: App Lock & Cryptography** | DEK/KEK derivation, SQLCipher init, RAM purge state machine, PIN reset flow | You know exactly what the lock protects (the schema) and how unlock flows into the golden path |
| **LLD 4: Sync Engine Deep Dive** | HLC implementation, outbox pattern state machine, conflict resolution edge cases, delta compression | The golden path proved the happy path; now define every edge case |
| **LLD 5: AI Orchestration** | LangGraph state graph definition, tool schemas, LangGraph-Lite scope, tiered escalation router | The golden path proved the RAG contract; now define the full agent workflow |
