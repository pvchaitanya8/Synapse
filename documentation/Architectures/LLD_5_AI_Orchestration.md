# LLD 5: AI Orchestration — Synix Agent & Open Cortex

> The stateful workflow engine, tiered escalation, split orchestration, tool contracts, and every AI pipeline from Tier 0 regex to Tier 4 multi-agent chains.

---

## Table of Contents

1. [Architecture Overview: Split Orchestration](#architecture-overview-split-orchestration)
2. [Tiered Escalation Pipeline](#tiered-escalation-pipeline)
3. [LangGraph Cloud Workflow (State Graph)](#langgraph-cloud-workflow-state-graph)
4. [LangGraph-Lite Desktop Workflow](#langgraph-lite-desktop-workflow)
5. [Tool Definitions (Complete Catalog)](#tool-definitions-complete-catalog)
6. [Sequence Diagrams](#sequence-diagrams)
   - [Flow 1: Tiered Escalation Router](#flow-1-tiered-escalation-router)
   - [Flow 2: Conversational RAG with Citations](#flow-2-conversational-rag-with-citations)
   - [Flow 3: Multi-Step Agent Workflow](#flow-3-multi-step-agent-workflow)
   - [Flow 4: LangGraph-Lite Local Inference](#flow-4-langgraph-lite-local-inference)
   - [Flow 5: Proactive Intelligence (Event-Driven)](#flow-5-proactive-intelligence-event-driven)
   - [Flow 6: MCP Server Tool Exposure](#flow-6-mcp-server-tool-exposure)
   - [Flow 7: Semantic Cache Hit/Miss](#flow-7-semantic-cache-hitmiss)
   - [Flow 8: "Test My LLMs" Benchmark](#flow-8-test-my-llms-benchmark)
7. [Guardrails Pre-Filter Specification](#guardrails-pre-filter-specification)
8. [LangSmith Observability & Redaction](#langsmith-observability--redaction)
9. [Conversation Memory Management](#conversation-memory-management)
10. [Operating Modes & Kill Switch](#operating-modes--kill-switch)
11. [AI Invariants](#ai-invariants)

---

## Architecture Overview: Split Orchestration

```mermaid
flowchart TD
    subgraph UserInput ["User Input"]
        Chat[Synix Chat Panel<br/>Text or Voice]
        Event[Event Trigger<br/>Page save, Memo capture]
    end

    subgraph Tier0 ["Tier 0: Edge (Free, Instant)"]
        SpaCy[spaCy + Regex<br/>NER + Pattern Match]
    end

    subgraph RoutingDecision ["Routing Decision"]
        Router{Intent Router<br/>Cloud or Local?}
    end

    subgraph CloudPath ["Cloud Orchestration (Full Power)"]
        Guard[Guardrails Pre-Filter<br/>Exclude-from-AI Redaction]
        Cache[(Redis DB2<br/>Semantic Cache)]
        LG[LangGraph<br/>Stateful Multi-Step Workflow]
        LiteLLM[LiteLLM<br/>Dynamic Model Router]
        Instructor[Instructor<br/>JSON Schema Validator]
        PGV[(pgvector<br/>RAG Retrieval)]
        PG[(PostgreSQL<br/>Tool Read/Write)]
        LS[LangSmith<br/>Redacted Traces]
    end

    subgraph LocalPath ["Desktop Orchestration (Single-Tool)"]
        LGLite[LangGraph-Lite<br/>Single-Tool Router]
        LocalLLM[User LLM<br/>Ollama / LM Studio]
        InstLocal[Instructor<br/>Schema Validator]
    end

    Chat --> SpaCy
    Event --> SpaCy

    SpaCy -->|Resolved at Tier 0| DirectAction[Direct DB Write<br/>No LLM needed]
    SpaCy -->|Needs LLM| Router

    Router -->|Cloud API configured| Guard
    Router -->|Local inference configured| LGLite

    Guard --> Cache
    Cache -->|HIT| Response[Return Cached Response]
    Cache -->|MISS| LG
    LG <--> PGV
    LG <--> PG
    LG --> LiteLLM
    LiteLLM --> Instructor
    Instructor -->|Valid JSON| LG
    LG -.-> LS

    LGLite --> LocalLLM
    LocalLLM --> InstLocal
    InstLocal -->|Valid JSON| LGLite

    style Tier0 fill:#c8e6c9,stroke:#2e7d32
    style CloudPath fill:#f3e5f5,stroke:#7b1fa2
    style LocalPath fill:#e3f2fd,stroke:#1565c0
    style Cache fill:#fff9c4,stroke:#f9a825
```

---

## Tiered Escalation Pipeline

```mermaid
flowchart TD
    Input[User Natural Language Input]

    Input --> T0{Tier 0: spaCy + Regex}

    T0 -->|"Pattern match:<br>Remind me at 5pm<br>Delete task X"| T0Action[Direct Action<br>Zero tokens, instant<br>FREE]

    T0 -->|"No pattern match:<br>needs understanding"| T2{Tier 2: Function-Calling SLM<br>Gorilla / Hermes 3}

    T2 -->|"Clean tool call:<br>{tool:create_quest,...}"| T2Action[Execute Tool Call<br>~0.001 cents, <500ms]

    T2 -->|"Failed / ambiguous /<br>multi-step needed"| T4{Tier 4: Heavyweight LLM<br>GPT-4o / Claude Sonnet}

    T4 --> T4Action[Full Agent Workflow<br>LangGraph multi-step<br>~1-5 cents, 2-10s]

    style T0 fill:#c8e6c9,stroke:#2e7d32
    style T2 fill:#fff9c4,stroke:#f9a825
    style T4 fill:#ffcdd2,stroke:#c62828
    style T0Action fill:#e8f5e9
    style T2Action fill:#fffde7
    style T4Action fill:#ffebee
```

### Escalation Rules

| Tier  | Model Type              | When Used                                                        | Cost        | Latency | Example Inputs                                                                                                                        |
| ----- | ----------------------- | ---------------------------------------------------------------- | ----------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **0** | spaCy + Regex           | Deterministic patterns with clear structure                      | Free        | <10ms   | "Remind me at 5pm", "Mark task done", "Show my schedule"                                                                              |
| **2** | Function-Calling SLM    | Ambiguous NL that needs intent classification + single tool call | ~$0.001     | <500ms  | "Schedule a meeting with Dr. Smith next Tuesday", "Create a task to review chapter 3"                                                 |
| **4** | Heavyweight / Reasoning | Multi-step reasoning, RAG, complex chains, writing assistance    | ~$0.01-0.05 | 2-10s   | "What conflicts exist between my Theory A and Paper B notes?", "Summarize all my research on neural plasticity and create an outline" |

### Tier 0 Pattern Catalog

```python
TIER_0_PATTERNS = [
    # Quest shortcuts
    (r"^remind me (?:to )?(.*) (?:at|by) (\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$", "create_quest_reminder"),
    (r"^mark (?:task |quest )?['\"](.+)['\"] (?:as )?done$", "complete_quest"),
    (r"^delete (?:task |quest )?['\"](.+)['\"]$", "delete_quest"),

    # Calendar shortcuts
    (r"^(?:show|what'?s) (?:my )?(?:schedule|calendar) (?:for )?(today|tomorrow|this week)$", "read_calendar"),
    (r"^cancel (?:my )?(?:meeting|event) ['\"](.+)['\"]$", "delete_calendar_event"),

    # Navigation shortcuts
    (r"^(?:open|go to|show) (?:page |note )?['\"](.+)['\"]$", "navigate_to_page"),
    (r"^(?:search|find) ['\"](.+)['\"]$", "search_vaults"),
]
```

---

## LangGraph Cloud Workflow (State Graph)

```mermaid
stateDiagram-v2
    [*] --> ReceiveInput: User message arrives

    ReceiveInput --> GuardrailsFilter: Extract user context

    state GuardrailsFilter {
        [*] --> LoadExclusions
        LoadExclusions --> RedactContent: Strip exclude_from_ai pages
        RedactContent --> BuildSafeContext
    }

    GuardrailsFilter --> CheckCache: Sanitized context ready

    state CheckCache {
        [*] --> ComputeCacheKey
        ComputeCacheKey --> LookupRedis: hash(embedding + doc_versions)
        LookupRedis --> CacheHit: Found
        LookupRedis --> CacheMiss: Not found
    }

    CacheHit --> FormatResponse: Return cached answer

    CacheMiss --> PlanAction: Route to agent

    state PlanAction {
        [*] --> AnalyzeIntent
        AnalyzeIntent --> SingleTool: Simple command
        AnalyzeIntent --> MultiStep: Complex reasoning
        AnalyzeIntent --> RAGQuery: Knowledge question
    }

    state RAGQuery {
        [*] --> EmbedQuery: Generate query vector
        EmbedQuery --> VectorSearch: pgvector similarity search
        VectorSearch --> FetchBlocks: Retrieve source blocks
        FetchBlocks --> BuildPrompt: Construct RAG prompt
        BuildPrompt --> CallLLM: LiteLLM → User's model
        CallLLM --> ValidateSchema: Instructor validates
        ValidateSchema --> ExtractCitations: Parse source refs
    }

    state SingleTool {
        [*] --> IdentifyTool
        IdentifyTool --> CallLLMForArgs: LLM generates tool args
        CallLLMForArgs --> ValidateToolCall: Instructor validates
        ValidateToolCall --> ExecuteTool: Run tool against DB
        ExecuteTool --> ConfirmResult
    }

    state MultiStep {
        [*] --> DecomposeTask
        DecomposeTask --> StepLoop: Execute step N
        StepLoop --> StepLoop: More steps
        StepLoop --> AggregateResults: All steps complete
    }

    RAGQuery --> FormatResponse
    SingleTool --> FormatResponse
    MultiStep --> FormatResponse

    FormatResponse --> SaveMessage: Store in SYNIX_MESSAGE
    SaveMessage --> WriteCache: Cache response in Redis
    WriteCache --> SendTrace: LangSmith (redacted)
    SendTrace --> [*]: Return to user
```

### LangGraph State Schema

```python
from typing import TypedDict, Annotated
from langgraph.graph import add_messages

class SynixState(TypedDict):
    # Conversation
    messages: Annotated[list, add_messages]
    conversation_id: str
    user_id: str

    # Context
    active_vault_ids: list[str]       # User's cloud vault UUIDs
    excluded_page_ids: list[str]      # Pages with exclude_from_ai=true
    user_engine_config: dict          # Active AI_ENGINE_CONFIG

    # RAG Context (populated by retrieval node)
    retrieved_blocks: list[dict]      # [{block_id, page_id, page_title, content, score}]

    # Tool Execution
    pending_tool_calls: list[dict]    # Instructor-validated tool call schemas
    tool_results: list[dict]          # Results from executed tools

    # Output
    final_answer: str
    citations: list[dict]             # [{page_id, block_id, snippet}]
    write_severity: str               # 'passive' or 'active_destructive'

    # Routing
    current_tier: int                 # 0, 2, or 4
    requires_user_approval: bool      # True for destructive writes
```

---

## LangGraph-Lite Desktop Workflow

```mermaid
flowchart TD
    subgraph Desktop ["Desktop Client (Tauri)"]
        Input[User Input via Synix Chat]

        LGLite[LangGraph-Lite<br/>Single-Tool Router]

        subgraph ToolExec ["Local Tool Execution"]
            ReadPage[read_cloud_page<br/>From cloud_cache.db]
            CreateQuest[create_quest<br/>Write to cloud_cache.db]
            SearchNotes[search_notes<br/>Query ChromaDB]
        end

        LocalLLM[User LLM<br/>localhost:11434]
        Instructor[Instructor<br/>Schema Validator]

        Input --> LGLite
        LGLite -->|Single prompt| LocalLLM
        LocalLLM -->|Raw response| Instructor
        Instructor -->|Valid tool call| ToolExec
        ToolExec -->|Result| LGLite
        LGLite -->|Final output| Response[Display to User]

        ToolExec -->|Writes| Outbox[sync_outbox<br/>Queue for cloud sync]
    end

    style Desktop fill:#e3f2fd,stroke:#1565c0
    style ToolExec fill:#c8e6c9,stroke:#2e7d32
```

### LangGraph-Lite Capability Boundary

| Capability             | Cloud LangGraph  | LangGraph-Lite            | Why                                                      |
| ---------------------- | ---------------- | ------------------------- | -------------------------------------------------------- |
| Single tool call       | ✅               | ✅                        | Core capability                                          |
| Multi-step chains      | ✅               | ❌                        | Requires stateful workflow engine too complex for edge   |
| RAG with pgvector      | ✅               | ❌                        | No pgvector locally. Uses ChromaDB for local search only |
| Multi-agent delegation | ✅               | ❌                        | Agent-to-agent handoff requires cloud orchestrator       |
| Conversational memory  | ✅ (PostgreSQL)  | ✅ (SQLite, last 10 msgs) | Limited local window                                     |
| Guardrails pre-filter  | ✅ (server-side) | N/A                       | Not needed — only Cloud Vault data accessed via cache    |
| Instructor validation  | ✅               | ✅                        | **Mandatory.** Zero-trust: validate before sync.         |

---

## Tool Definitions (Complete Catalog)

### Cloud LangGraph Tools

```python
# ═══════════════════════════════════════════
# VAULT TOOLS (Read from Cloud Vaults only)
# ═══════════════════════════════════════════

class ReadCloudPage(BaseModel):
    """Read the full content of a Cloud Vault page."""
    page_id: str = Field(description="UUID of the page to read")
    # Returns: { title, blocks: [{block_id, type, content}], tags, folder }

class SearchVaultContent(BaseModel):
    """Semantic search across all Cloud Vault content."""
    query: str = Field(description="Natural language search query")
    vault_ids: list[str] | None = Field(default=None, description="Optional: limit to specific vaults")
    top_k: int = Field(default=10, le=20)
    # Returns: [{ block_id, page_id, page_title, content_snippet, score }]

class GetRelatedNotes(BaseModel):
    """Find semantically related notes to a given page."""
    page_id: str
    top_k: int = Field(default=5, le=10)
    # Returns: [{ page_id, title, relevance_score }]

class GetKnowledgeGraphNeighbors(BaseModel):
    """Query the knowledge graph for connected pages."""
    page_id: str
    link_types: list[str] | None = Field(default=None, description="Filter: supports, refutes, etc.")
    depth: int = Field(default=1, le=3)
    # Returns: { nodes: [...], edges: [{source, target, link_type}] }

# ═══════════════════════════════════════════
# QUEST TOOLS
# ═══════════════════════════════════════════

class CreateQuest(BaseModel):
    """Create a new task in the Quest system."""
    title: str
    notes: str | None = None
    priority: Literal["none", "low", "medium", "high", "urgent"] = "none"
    due_date: datetime | None = None
    collection_id: str | None = None
    is_in_my_day: bool = False
    origin_page_id: str | None = None
    origin_block_id: str | None = None

class UpdateQuest(BaseModel):
    """Update an existing quest's properties."""
    quest_id: str
    title: str | None = None
    priority: Literal["none", "low", "medium", "high", "urgent"] | None = None
    due_date: datetime | None = None
    is_completed: bool | None = None
    is_in_my_day: bool | None = None

class ListQuests(BaseModel):
    """List quests with optional filters."""
    collection_id: str | None = None
    is_completed: bool | None = False
    is_in_my_day: bool | None = None
    priority: str | None = None
    due_before: datetime | None = None

class CompleteQuest(BaseModel):
    """Mark a quest as completed."""
    quest_id: str

# ═══════════════════════════════════════════
# CALENDAR TOOLS
# ═══════════════════════════════════════════

class CreateCalendarEvent(BaseModel):
    """Create a new calendar event."""
    title: str
    start_time: datetime
    end_time: datetime
    description: str | None = None
    is_all_day: bool = False
    linked_page_id: str | None = None

class UpdateCalendarEvent(BaseModel):
    """Update an existing calendar event."""
    event_id: str
    title: str | None = None
    start_time: datetime | None = None
    end_time: datetime | None = None

class ReadCalendar(BaseModel):
    """Read calendar events for a date range."""
    start_date: date
    end_date: date
    # Returns: [{ event_id, title, start_time, end_time, linked_page }]

class CreateTimeBlock(BaseModel):
    """Create a Sectograph time block."""
    title: str
    start_time: datetime
    end_time: datetime
    block_category: Literal["deep_work", "break", "exercise", "custom"]

# ═══════════════════════════════════════════
# WRITING TOOLS
# ═══════════════════════════════════════════

class RephraseText(BaseModel):
    """Rephrase selected text for clarity."""
    block_id: str
    original_text: str
    style: Literal["formal", "concise", "academic", "simple"] = "academic"
    # Returns: { rephrased_text, changes_summary }

class FactCheckText(BaseModel):
    """Verify a claim against vault content or web."""
    claim: str
    check_against: Literal["vault_notes", "web", "both"] = "vault_notes"
    # Returns: { verdict, supporting_evidence: [{source, snippet}] }

# ═══════════════════════════════════════════
# ORGANIZATION TOOLS
# ═══════════════════════════════════════════

class SuggestTags(BaseModel):
    """Suggest tags for a page based on its content."""
    page_id: str
    # Returns: { suggested_tags: [str], confidence: float }

class SuggestFolder(BaseModel):
    """Suggest a folder for a page based on content similarity."""
    page_id: str
    # Returns: { suggested_folder_id, folder_name, confidence }

class ExtractActionItems(BaseModel):
    """Scan a page for sentences that look like tasks."""
    page_id: str
    # Returns: [{ text, suggested_title, suggested_priority, source_block_id }]
```

### LangGraph-Lite Tools (Desktop Subset)

Only tools that can operate on the local `cloud_cache.db`:

| Tool                         | Available | Notes                                          |
| ---------------------------- | --------- | ---------------------------------------------- |
| `ReadCloudPage`              | ✅        | Reads from local SQLite cloud cache            |
| `SearchVaultContent`         | ✅        | Queries local ChromaDB (not pgvector)          |
| `CreateQuest`                | ✅        | Writes to local DB → outbox → sync             |
| `UpdateQuest`                | ✅        | Same                                           |
| `CompleteQuest`              | ✅        | Same                                           |
| `CreateCalendarEvent`        | ✅        | Same                                           |
| `ReadCalendar`               | ✅        | Reads from local cache                         |
| `ListQuests`                 | ✅        | Reads from local cache                         |
| `GetRelatedNotes`            | ✅        | Local ChromaDB search                          |
| `GetKnowledgeGraphNeighbors` | ❌        | Requires cloud graph query engine              |
| `RephraseText`               | ❌        | Needs high-quality LLM (Tier 3+)               |
| `FactCheckText`              | ❌        | Needs RAG + web access                         |
| `SuggestTags`                | ❌        | Needs embedding comparison against full corpus |
| `ExtractActionItems`         | ❌        | Needs structured LLM output                    |

---

## Sequence Diagrams

### Flow 1: Tiered Escalation Router

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI
    participant SpaCy as spaCy + Regex<br/>Tier 0
    participant API as FastAPI
    participant T2 as Tier 2 SLM<br/>via LiteLLM
    participant T4 as Tier 4 LLM<br/>via LiteLLM
    participant Inst as Instructor

    U->>UI: "Remind me to submit my draft by 5pm tomorrow"

    UI->>SpaCy: Parse intent locally (CPU)
    SpaCy->>SpaCy: Regex match: "Remind me to (.+) by (.+)"<br/>✅ Match found
    SpaCy->>SpaCy: NER: time="5pm tomorrow", task="submit my draft"
    SpaCy-->>UI: { tier: 0, action: "create_quest_reminder",<br/>  title: "Submit my draft", remind_at: "tomorrow 17:00" }

    UI->>UI: Execute directly — no LLM call
    UI->>UI: INSERT quest + reminder into local DB
    UI-->>U: "✅ Reminder set: Submit my draft — Tomorrow 5:00 PM"

    Note over U,Inst: === Same user, different input ===

    U->>UI: "Schedule a meeting with Dr. Smith about the<br/>neural plasticity chapter next Tuesday at 2pm"

    UI->>SpaCy: Parse intent
    SpaCy->>SpaCy: Partial match — has time but complex entity extraction
    SpaCy-->>UI: { tier: "escalate", confidence: 0.4 }

    Note over UI: Confidence < 0.7 → Escalate to Tier 2

    UI->>API: POST /synix/chat { message: "...", tier_hint: 2 }

    API->>T2: LiteLLM → Function-calling SLM<br/>System: "Output a single JSON tool call."<br/>Tools: [CreateCalendarEvent schema]

    T2-->>Inst: { "tool": "CreateCalendarEvent",<br/>"args": { "title": "Meeting with Dr. Smith...",<br/>"start_time": "2026-04-08T14:00", "end_time": "..." } }

    Inst->>Inst: Validate against CreateCalendarEvent schema ✅
    Inst-->>API: Valid tool call

    API->>API: Execute tool → INSERT calendar_event
    API-->>UI: "✅ Meeting scheduled: Dr. Smith — Tue Apr 8, 2:00 PM"

    Note over U,Inst: === Tier 4 escalation ===

    U->>UI: "What are the main contradictions between<br/>my Theory A notes and Paper B?"

    UI->>SpaCy: No pattern match
    UI->>API: POST /synix/chat { message: "...", tier_hint: null }
    API->>API: Intent analysis: multi-doc reasoning → Tier 4

    API->>T4: Full LangGraph RAG workflow
    Note over T4: See Flow 2 for full RAG sequence
```

### Flow 2: Conversational RAG with Citations

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant API as FastAPI
    participant Guard as Guardrails<br/>Pre-Filter
    participant Cache as Redis DB2
    participant LG as LangGraph
    participant PGV as pgvector
    participant PG as PostgreSQL
    participant LiteLLM as LiteLLM
    participant Inst as Instructor
    participant LS as LangSmith

    U->>API: "What does Smith argue about synaptic pruning?"

    API->>PG: INSERT INTO synix_message<br/>role='user', conversation_id=conv_1

    API->>Guard: Pre-filter query context

    Guard->>PG: SELECT id FROM page WHERE exclude_from_ai = true<br/>AND vault_id IN (user's cloud vaults)
    PG-->>Guard: excluded_page_ids = [page_7, page_12]
    Guard-->>API: exclusion_filter ready

    API->>API: Embed query: all-MiniLM-L6-v2 → float[384]

    API->>Cache: GET hash(query_embedding + doc_version_hash)
    Cache-->>API: MISS

    API->>LG: Start RAG workflow with SynixState

    LG->>PGV: SELECT entity_id,<br/>1 - (embedding <=> query_vec) AS score<br/>FROM embedding_index<br/>WHERE entity_type = 'block'<br/>AND entity_id NOT IN (<br/>  SELECT id FROM block WHERE page_id IN (excluded_page_ids)<br/>)<br/>ORDER BY score DESC LIMIT 10
    PGV-->>LG: top_10_block_ids with scores

    LG->>PG: SELECT b.id, b.content, b.page_id, p.title, p.folder_id<br/>FROM block b JOIN page p ON b.page_id = p.id<br/>WHERE b.id IN (top_10_block_ids)<br/>ORDER BY relevance
    PG-->>LG: Block content + page metadata

    LG->>LG: Construct prompt:<br/>SYSTEM: "You are Synix, a research assistant.<br/>Rules:<br/>1. Prioritize DETERMINISTIC RETRIEVAL over generation<br/>2. EVERY claim MUST cite [Source: PageTitle > ¶BlockID]<br/>3. Uncited claims are hallucinations — flag them<br/>4. If no relevant content found, say 'I couldn't find...'<br/>5. Never fabricate sources"<br/><br/>CONTEXT: [block_1_content, block_2_content, ...]<br/>USER: "What does Smith argue about synaptic pruning?"

    LG->>LiteLLM: Route to user's active Tier 4 model
    LiteLLM-->>LG: Raw LLM response

    LG->>Inst: Validate response against schema:<br/>{ answer: str, citations: [{page_id, block_id, snippet}] }

    alt Schema valid
        Inst-->>LG: Validated response ✅
    else Missing citations
        LG->>LG: Retry with stricter prompt:<br/>"Your response lacked citations. Re-answer with sources."
        LG->>LiteLLM: Retry call
        LiteLLM-->>LG: Corrected response
        LG->>Inst: Re-validate
    end

    LG-->>API: { answer, citations, token_count }

    API->>PG: INSERT INTO synix_message<br/>role='assistant', content=answer,<br/>citations=JSON, token_count=423

    API->>Cache: SET cache_key = response<br/>TTL: until any cited block's content_hash changes

    API->>LS: Send trace (REDACTED)<br/>Vault content replaced with "[REDACTED:block_id]"

    API-->>U: { answer: "Smith et al. argue that synaptic pruning...",<br/>  citations: [{ page: "Literature Review", block: "¶1" }] }
```

### Flow 3: Multi-Step Agent Workflow

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant LG as LangGraph<br/>Multi-Step Agent
    participant LLM as Tier 4 LLM
    participant Inst as Instructor
    participant PG as PostgreSQL
    participant PGV as pgvector
    participant UI as Desktop UI

    U->>LG: "Summarize all my research on neural plasticity,<br/>create an outline page, and add a quest to review it by Friday"

    Note over LG: LangGraph decomposes into 3 steps

    rect rgb(230, 243, 255)
        Note over LG: Step 1: RAG — Summarize research
        LG->>PGV: SearchVaultContent(query="neural plasticity")
        PGV-->>LG: [15 relevant blocks across 4 pages]
        LG->>LLM: "Summarize these sources about neural plasticity"
        LLM-->>LG: { summary, citations }
        LG->>Inst: Validate ✅
    end

    rect rgb(243, 229, 245)
        Note over LG: Step 2: Write — Create outline page
        LG->>LLM: "Create a structured outline from this summary"
        LLM-->>Inst: { tool: "create_page_with_blocks",<br/>  title: "Neural Plasticity Research Outline",<br/>  blocks: [...] }
        Inst-->>LG: Valid ✅

        Note over LG: DESTRUCTIVE WRITE detected → requires approval
        LG->>LG: write_severity = "active_destructive"
        LG->>UI: ⚠️ "Synix wants to create a new page:<br/>'Neural Plasticity Research Outline'<br/>[Approve] [Reject]"
        UI->>U: Show approval dialog
        U->>UI: [Approve] ✅
        UI->>LG: Approved

        LG->>PG: INSERT page + 8 blocks
    end

    rect rgb(255, 243, 224)
        Note over LG: Step 3: Create Quest
        LG->>Inst: { tool: "CreateQuest",<br/>  title: "Review Neural Plasticity Outline",<br/>  due_date: "2026-04-11", priority: "high",<br/>  origin_page_id: new_page_id }
        Inst-->>LG: Valid ✅

        Note over LG: Quest creation is passive write → auto-approve
        LG->>PG: INSERT quest
        LG->>UI: "✨ Quest created: Review Neural Plasticity Outline"
    end

    LG-->>U: "Done! I've created your outline in 'Neural Plasticity<br/>Research Outline' and added a high-priority quest<br/>to review it by Friday. [View Page] [View Quest]"
```

### Flow 4: LangGraph-Lite Local Inference

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI
    participant LGLite as LangGraph-Lite<br/>Tauri Sidecar
    participant Ollama as Ollama<br/>localhost:11434
    participant Inst as Instructor<br/>Local Validator
    participant DB as cloud_cache.db
    participant Outbox as sync_outbox

    Note over U,Outbox: User has configured Local Inference (Ollama).<br/>LangGraph-Lite handles single-tool workflows.

    U->>UI: "Create a task to review chapter 3"

    UI->>UI: spaCy Tier 0: partial match (no time entity)<br/>→ Escalate to LLM

    UI->>UI: Check AI_ENGINE_CONFIG: engine_type = 'local_inference'<br/>→ Route to LangGraph-Lite (NOT cloud)

    UI->>LGLite: { message: "Create a task to review chapter 3",<br/>  available_tools: [CreateQuest schema] }

    LGLite->>Ollama: POST http://localhost:11434/api/chat<br/>{<br/>  model: "llama3.1:8b",<br/>  messages: [{<br/>    role: "system",<br/>    content: "You are a tool-calling assistant.<br/>    Output ONLY JSON matching the tool schema."<br/>  }, {<br/>    role: "user",<br/>    content: "Create a task to review chapter 3"<br/>  }],<br/>  format: "json"<br/>}

    Ollama-->>LGLite: { "tool": "CreateQuest",<br/>  "args": { "title": "Review chapter 3",<br/>  "priority": "medium" } }

    Note over LGLite,Inst: === Zero-Trust Validation ===

    LGLite->>Inst: Validate against CreateQuest schema

    alt Schema valid (attempt 1)
        Inst-->>LGLite: Valid ✅
        LGLite->>DB: INSERT INTO quest<br/>title="Review chapter 3", priority="medium"<br/>hlc_timestamp = local HLC
        LGLite->>Outbox: INSERT INTO sync_outbox<br/>entity_type='quest', operation='INSERT'
        LGLite-->>UI: { success: true, quest: {...} }
        UI-->>U: "✅ Quest created: Review chapter 3"
    else Schema INVALID (attempt 1 of 3)
        Inst-->>LGLite: Invalid ❌<br/>Reason: "priority must be one of: none, low, medium, high, urgent"

        Note over LGLite: === Self-Healing Retry Loop ===<br/>max_retries = 3<br/>Reduce temperature on each retry

        loop Retry (up to 2 more attempts)
            LGLite->>Ollama: Retry with:<br/>temperature = max(0.1, 0.7 - attempt * 0.2)<br/>system_prompt += "Your previous output was invalid:<br/>{error}. Fix the JSON output."
            Ollama-->>LGLite: Corrected response
            LGLite->>Inst: Re-validate

            alt Valid on retry
                Inst-->>LGLite: Valid ✅
                LGLite->>DB: Execute tool call
                Note over LGLite: Success on attempt N
            else Still invalid after 3 attempts
                LGLite->>LGLite: DO NOT write to database
                LGLite-->>UI: { error: "LLM output failed validation" }
                UI-->>U: "⚠️ I couldn't process that—the local model<br/>returned an invalid response after 3 attempts.<br/>Try rephrasing or switching to a cloud model."
            end
        end
    end

    Note over U,Outbox: Data NEVER leaves the machine during this flow.<br/>Only the validated quest result syncs to cloud via outbox.
```

### Flow 5: Proactive Intelligence (Event-Driven)

```mermaid
sequenceDiagram
    autonumber
    participant Event as Event Trigger
    participant API as FastAPI
    participant LG as LangGraph
    participant PGV as pgvector
    participant PG as PostgreSQL
    participant Notif as Notification Service
    participant UI as Desktop UI

    Note over Event,UI: Synix proactive features are EVENT-DRIVEN,<br/>not continuously polling.

    rect rgb(230, 243, 255)
        Note over Event: EVENT: User saves a new Page
        Event->>API: Webhook: page_saved(page_id)

        API->>LG: Run SuggestTags tool
        LG->>PGV: Embed page content → find similar pages with tags
        PGV-->>LG: Similar pages and their tags
        LG-->>API: { suggested_tags: ["thesis", "neuroscience"],<br/>  suggested_folder: "Research Notes" }

        API->>Notif: Create P3 notification (contextual, passive)
        Notif->>UI: Silent toast: "✨ Synix suggests tags:<br/>#thesis #neuroscience [Apply] [Dismiss]"
    end

    rect rgb(243, 229, 245)
        Note over Event: EVENT: User finishes editing meeting notes
        Event->>API: Webhook: page_editing_complete(page_id)

        API->>LG: Run ExtractActionItems tool
        LG->>PG: Read all blocks from page
        LG->>LG: LLM scans for actionable sentences
        LG-->>API: [{ text: "Follow up with Dr. Smith",<br/>  source_block_id: block_5 }]

        API->>Notif: Create P3 notification
        Notif->>UI: "📋 Tasks detected (2):<br/>1. Follow up with Dr. Smith<br/>2. Send revised outline<br/>[Create All] [Review] [Dismiss]"

        Note over UI: User clicks [Create All]
        UI->>API: Batch create quests with origin_block_ids
    end

    rect rgb(255, 243, 224)
        Note over Event: EVENT: Voice memo saved
        Event->>API: Webhook: capture_saved(capture_id, type="voice_memo")

        API->>API: Whisper.cpp transcription (already done locally)
        API->>LG: Parse transcription for intents
        LG->>LG: LLM identifies: 1 task + 1 calendar event
        LG-->>API: { quests: [...], events: [...] }

        API->>Notif: P3: "🎙️ Smart Memo processed:<br/>Created 1 task + 1 event [Review]"
    end
```

### Flow 6: MCP Server Tool Exposure

```mermaid
sequenceDiagram
    autonumber
    participant Ext as External Agent<br/>Claude Desktop / Cursor
    participant MCP as MCP Server<br/>127.0.0.1:PORT
    participant Auth as MCP Auth Gate<br/>Per-Session Token
    participant API as FastAPI
    participant PG as PostgreSQL

    Note over Ext,PG: External AI agent requests Synapse data via MCP

    Ext->>MCP: MCP Initialize<br/>{ clientInfo: "cursor-ai" }
    MCP->>Auth: Validate per-session bearer token
    Auth-->>MCP: Token valid ✅ (rotation every 15 min)
    MCP-->>Ext: { tools: [list of exposed tools] }

    Note over MCP: Exposed tools = SAME tools Synix has access to.<br/>External agents cannot access anything Synix can't.

    Ext->>MCP: tools/call: read_cloud_page<br/>{ page_id: "page_1" }

    MCP->>MCP: Validate: page belongs to a CLOUD vault?

    alt Cloud Vault page
        MCP->>Auth: Proxy request with user context
        Auth->>API: GET /api/v1/pages/page_1/blocks
        API->>PG: SELECT (RLS enforced)
        PG-->>API: [blocks]
        API-->>Auth: Page content
        Auth-->>MCP: Content
        MCP-->>Ext: { content: [blocks] }
    else LOCAL Vault page
        MCP-->>Ext: { error: "ACCESS_DENIED",<br/>  message: "Local Vault content is air-gapped<br/>  and cannot be accessed via MCP." }
    end

    Note over Ext,PG: External agent creates a Quest

    Ext->>MCP: tools/call: create_quest<br/>{ title: "Review cursor suggestions", priority: "low" }
    MCP->>Auth: Validate + proxy
    Auth->>API: POST /api/v1/quests
    API->>PG: INSERT quest
    API-->>MCP: { quest_id: "new_uuid" }
    MCP-->>Ext: { result: "Quest created" }
```

### Flow 7: Semantic Cache Hit/Miss

```mermaid
sequenceDiagram
    autonumber
    participant API as FastAPI
    participant Embed as Embedder
    participant PG as PostgreSQL
    participant Cache as Redis DB2

    Note over API,Cache: Cache key = hash(query_embedding + source_doc_versions)

    API->>Embed: Embed query: "What does Smith argue?"
    Embed-->>API: query_vec = float[384]

    API->>PG: SELECT string_agg(content_hash, ',')<br/>FROM block WHERE page_id IN (user's cloud pages)<br/>AND is_deleted = false<br/>ORDER BY id
    PG-->>API: doc_version_hash = SHA-256(concatenated hashes)

    API->>API: cache_key = SHA-256(query_vec || doc_version_hash)

    API->>Cache: GET cache_key

    alt CACHE HIT ✅
        Cache-->>API: Cached response with citations
        API-->>API: Return immediately<br/>Zero LLM tokens consumed
        Note over API: Cost: $0.00, Latency: <50ms
    else CACHE MISS
        Note over API: Proceed to full LangGraph RAG workflow
        API->>API: ... (Flow 2)
        API->>Cache: SET cache_key = response<br/>(no explicit TTL — invalidated by doc change)
    end

    Note over API,Cache: === Cache Invalidation ===<br/>When ANY block's content_hash changes (via sync),<br/>doc_version_hash changes → all cached queries<br/>for those pages automatically miss.<br/>No explicit invalidation logic needed.
```

### Flow 8: "Test My LLMs" Benchmark

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Settings → Open Cortex
    participant API as FastAPI
    participant LiteLLM as LiteLLM Router
    participant Inst as Instructor
    participant PG as PostgreSQL

    U->>UI: Click "Test My LLMs" after configuring endpoints

    UI->>API: POST /api/v1/cortex/benchmark<br/>{ engine_configs: [config_1, config_2, ...] }

    loop For each configured engine
        Note over API: Test 1: Schema Adherence
        API->>LiteLLM: Route to engine N<br/>System: "Output ONLY valid JSON matching this schema"<br/>Schema: CreateQuest
        LiteLLM-->>API: Raw response
        API->>Inst: Validate against CreateQuest schema
        Inst-->>API: { valid: true/false, errors: [...] }
        API->>API: schema_score = valid ? 100 : 0

        Note over API: Test 2: Latency (TTFT)
        API->>LiteLLM: Simple prompt with timer
        LiteLLM-->>API: First token received
        API->>API: ttft_ms = elapsed

        Note over API: Test 3: Context Comprehension
        API->>LiteLLM: "Extract the author name and year from:<br/>'Smith et al. (2023) demonstrated that...'"
        LiteLLM-->>Inst: { author: "Smith et al.", year: 2023 }
        Inst-->>API: Validate extraction accuracy
        API->>API: comprehension_score = accuracy %
    end

    API->>API: Classify each engine into capability tier:<br/>schema_score=100 + ttft<2s + comprehension>80% → tier1_agentic<br/>schema_score<100 but comprehension>60% → tier2_conversational<br/>else → tier3_lightweight

    API->>PG: UPDATE ai_engine_config<br/>SET capability_tier = computed_tier,<br/>benchmark_results = { scores_json }

    API-->>UI: {<br/>  results: [{<br/>    config_name: "GPT-4o",<br/>    tier: "tier1_agentic",<br/>    schema_adherence: 100,<br/>    ttft_ms: 450,<br/>    comprehension: 95<br/>  }, {<br/>    config_name: "Ollama llama3.1:8b",<br/>    tier: "tier2_conversational",<br/>    schema_adherence: 72,<br/>    ttft_ms: 180,<br/>    comprehension: 68<br/>  }],<br/>  recommendation: "Use GPT-4o for agentic tasks,<br/>    Ollama for conversational queries"<br/>}

    UI->>U: Display visual scorecard<br/>with tier badges and recommendation
```

---

## Guardrails Pre-Filter Specification

```mermaid
flowchart TD
    Input[Incoming Request<br/>User query + context] --> LoadExclusions

    LoadExclusions[Load excluded page IDs<br/>SELECT id FROM page<br/>WHERE exclude_from_ai = true] --> LoadBlocks

    LoadBlocks[Load excluded block IDs<br/>SELECT id FROM block<br/>WHERE page_id IN excluded_pages] --> Filter

    Filter{Does the request reference<br/>any excluded content?}

    Filter -->|Yes: request mentions excluded page| Redact[Redact content<br/>Replace with placeholder:<br/>'This content is excluded from AI']
    Filter -->|No: clean request| PassThrough[Pass to LangGraph unchanged]

    Redact --> BuildFilter[Build exclusion filter<br/>for vector search:<br/>WHERE entity_id NOT IN excluded_block_ids]
    PassThrough --> BuildFilter

    BuildFilter --> LangGraph[LangGraph receives ONLY<br/>clean, filtered context]

    style Input fill:#fff9c4
    style Redact fill:#ffcdd2,stroke:#c62828
    style PassThrough fill:#c8e6c9
    style LangGraph fill:#f3e5f5
```

### What Gets Filtered

| Data Type                                      | Guardrails Action                                                          |
| ---------------------------------------------- | -------------------------------------------------------------------------- |
| Page with `exclude_from_ai = true`             | Blocks never retrieved by vector search. Content never enters LLM context. |
| Block content from excluded page               | Replaced with `"[REDACTED: excluded by user]"` if referenced               |
| User query mentioning excluded page title      | Query passes through (user can ask about it), but NO content is retrieved  |
| Tags on excluded pages                         | Tags themselves are visible (not content)                                  |
| Knowledge graph edges involving excluded pages | Edge metadata visible, but linked page content is redacted                 |

---

## LangSmith Observability & Redaction

```python
class SynapseRedactionHandler(BaseCallbackHandler):
    """Custom LangSmith callback that strips vault content from traces.
    
    Uses content-map replacement: during prompt construction, a map of
    {block_id: raw_content} is built. This handler replaces every raw
    content string with a redacted placeholder before the trace is sent
    to LangSmith. This guarantees redaction regardless of prompt format.
    """

    def __init__(self, block_content_map: dict[str, str]):
        # block_content_map = {block_id: raw_content_string}
        # Built during the RAG retrieval step when blocks are fetched
        self.block_content_map = block_content_map

    def on_llm_start(self, serialized, prompts, **kwargs):
        # Replace each raw block content with a redacted placeholder
        redacted_prompts = []
        for prompt in prompts:
            for block_id, content in self.block_content_map.items():
                if content in prompt:
                    prompt = prompt.replace(
                        content,
                        f"[REDACTED:block_{block_id[:8]}]"
                    )
            redacted_prompts.append(prompt)
        return redacted_prompts

    def on_llm_end(self, response, **kwargs):
        # CRITICAL: The LLM response often contains verbatim quotes of
        # vault content (due to RAG citation rules like "cite [block:id]").
        # Without redaction here, raw user content leaks to LangSmith
        # in the response payload even though the prompt was redacted.
        #
        # NOTE: LangChain 0.2+ uses Pydantic v2 where Generation/AIMessage
        # are frozen models. Direct attribute assignment silently fails.
        # We MUST use .copy(update={...}) to reconstruct the object.
        if not hasattr(response, 'generations'):
            return
        
        for gen_idx, generation_list in enumerate(response.generations):
            for item_idx, generation in enumerate(generation_list):
                # --- Redact generation.text ---
                text = generation.text if hasattr(generation, 'text') else ''
                redacted_text = text
                for block_id, content in self.block_content_map.items():
                    if content and content in redacted_text:
                        redacted_text = redacted_text.replace(
                            content,
                            f"[REDACTED_QUOTE:block_{block_id[:8]}]"
                        )
                
                # --- Redact generation.message.content ---
                redacted_message = None
                if hasattr(generation, 'message') and hasattr(generation.message, 'content'):
                    msg_text = generation.message.content
                    for block_id, content in self.block_content_map.items():
                        if content and content in msg_text:
                            msg_text = msg_text.replace(
                                content,
                                f"[REDACTED_QUOTE:block_{block_id[:8]}]"
                            )
                    # Reconstruct message (Pydantic v2 safe)
                    redacted_message = generation.message.copy(
                        update={"content": msg_text}
                    )
                
                # Reconstruct generation object (Pydantic v2 safe)
                update_dict = {"text": redacted_text}
                if redacted_message is not None:
                    update_dict["message"] = redacted_message
                response.generations[gen_idx][item_idx] = generation.copy(
                    update=update_dict
                )
```

> **Design Note (Post-Review Fix #1):** The original handler attempted to match
> `[block:{block_id}]` markers that were never inserted into the RAG prompt.
> This was a privacy bug — raw vault content would have leaked to LangSmith.
> The corrected handler uses a content-map built during retrieval, ensuring
> every byte of user content is replaced before the trace leaves the server.
>
> **Design Note (Post-Review Fix #2):** The `on_llm_end` method was originally
> `pass`, which meant the LLM's generated response — containing verbatim quotes
> from RAG citations — leaked raw vault content to LangSmith in the response
> payload. Both prompt AND response must be redacted for zero-leakage.
>
> **Design Note (Post-Review Fix #3):** LangChain's `Generation` and `AIMessage`
> are Pydantic v2 frozen models — direct attribute assignment (`generation.text = x`)
> silently no-ops. The handler uses `.copy(update={...})` to reconstruct objects.
> **Mandatory day-1 test:** Write a pytest that instantiates the handler with a
> known `block_content_map`, fires `on_llm_start` and `on_llm_end` with synthetic
> data containing that content, and asserts the output contains only
> `[REDACTED...]` / `[REDACTED_QUOTE:...]` placeholders.

### What Gets Sent to LangSmith

| Data                    | Sent? | Format                                               |
| ----------------------- | ----- | ---------------------------------------------------- |
| User query text         | ✅    | Full text (user chose to send this)                  |
| Retrieved block content | ❌    | Replaced with `[REDACTED:block_abc123]`              |
| LLM response            | ✅    | Full response (contains user's question + AI answer) |
| Citation metadata       | ✅    | `{page_id, block_id}` (IDs only, no content)         |
| Tool call schemas       | ✅    | Full JSON (contains no user content)                 |
| Token counts            | ✅    | Integer counts                                       |
| Error traces            | ✅    | Stack traces with content redacted                   |

---

## Conversation Memory Management

```mermaid
flowchart TD
    subgraph CloudMemory ["Cloud Conversation (PostgreSQL)"]
        Full[Full History<br/>SYNIX_CONVERSATION + SYNIX_MESSAGE<br/>All messages stored permanently]
    end

    subgraph ContextWindow ["LLM Context Window"]
        System[System Prompt<br/>~500 tokens fixed]
        Summary[Conversation Summary<br/>~300 tokens compressed<br/>Auto-generated from msgs 1-N]
        Recent[Last 10 Messages<br/>~2000 tokens sliding window]
        RAG[Retrieved Context<br/>~3000 tokens per query]
        Budget[Remaining Budget<br/>Model's max context - used]
    end

    subgraph LocalMemory ["LangGraph-Lite (SQLite)"]
        Local[Last 10 Messages<br/>Circular buffer<br/>Older messages dropped]
    end

    Full -->|Summarize old msgs,<br/>keep last 10| Summary
    Full -->|Trim to last 10 for LLM call| Recent
    Local -->|Same 10-message window| Recent

    style CloudMemory fill:#f3e5f5
    style ContextWindow fill:#fff9c4
    style LocalMemory fill:#e3f2fd
```

### Conversation Summarization (Deep Sessions)

When a conversation exceeds 10 messages, older messages are **compressed into a summary** rather than simply dropped:

```python
def summarize_old_messages(messages: list[dict], cutoff: int = 10) -> str:
    """Compress messages beyond the sliding window into a summary paragraph."""
    if len(messages) <= cutoff:
        return None  # No summarization needed
    
    old_messages = messages[:-cutoff]
    
    # Use Tier 2 SLM (cheap, fast) to generate summary
    summary = litellm.chat(
        model=user_config.tier2_model,
        messages=[{
            "role": "system",
            "content": "Compress this conversation into a single paragraph "
                       "preserving: key decisions, user preferences, and topic focus."
        }, {
            "role": "user",
            "content": format_messages(old_messages)
        }],
        max_tokens=200
    )
    
    # Store as special system_summary message
    save_synix_message(
        conversation_id=conv_id,
        role="system_summary",
        content=summary
    )
    return summary
```

**Context window with summarization:**
```
[System Prompt]           ~500 tokens
[Conversation Summary]    ~300 tokens  ← compressed history
[Last 10 Messages]        ~2,000 tokens
[RAG Retrieved Context]   ~3,000 tokens
[Response Budget]         remaining
```

This preserves the "thesis" of deep research sessions without exploding context.

### Context Budget Allocation

| Component                | Token Budget              | Strategy                                                                 |
| ------------------------ | ------------------------- | ------------------------------------------------------------------------ |
| **System Prompt**        | ~500 fixed                | RAG rules, citation requirements, tool definitions                       |
| **Conversation Summary** | ~300 (auto-compressed)    | Tier 2 SLM summarizes old messages when window slides. Preserves context. |
| **Conversation History** | ~2,000 (last 10 messages) | Sliding window. Oldest summarized, then trimmed.                         |
| **Retrieved Context**    | ~3,000 (top 10 blocks)    | Blocks sorted by relevance score. Lowest-scoring dropped if over budget. |
| **LLM Response**         | Remaining                 | Typically 500-2,000 tokens                                               |

---

## Operating Modes & Kill Switch

```mermaid
stateDiagram-v2
    [*] --> FullMode: Default

    state FullMode {
        [*] --> CloudAI: Cloud API configured
        [*] --> LocalAI: Local inference configured

        CloudAI: Cloud Orchestration
        note right of CloudAI
            LangGraph (cloud)
            LiteLLM routing
            pgvector RAG
            Full tiered escalation
        end note

        LocalAI: Local Orchestration
        note right of LocalAI
            LangGraph-Lite (desktop)
            Ollama / LM Studio
            ChromaDB search
            Single-tool only
        end note
    }

    FullMode --> MinimalMode: User toggles "Minimal Mode"<br/>in Settings

    state MinimalMode {
        [*] --> NoAI
        NoAI: All AI Disabled
        note right of NoAI
            Synix chat panel: hidden
            Proactive features: off
            Tiered escalation: off
            Smart triggers: still work<br/>(pure regex, no LLM)
            Embeddings: paused
            MCP server: suspended
        end note
    }

    MinimalMode --> FullMode: User re-enables AI
```

---

## AI Invariants

| #   | Invariant                                                   | Enforcement                                                                                  |
| --- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | **Synix NEVER accesses Local Vault content**                | Guardrails pre-filter + `vault_type='cloud'` filter on all queries                           |
| 2   | **Every Synix response MUST have citations**                | Instructor schema validation requires non-empty `citations` array for RAG responses          |
| 3   | **`exclude_from_ai` pages are NEVER embedded**              | Celery worker checks flag before vectorizing. Guardrails excludes from retrieval.            |
| 4   | **Destructive writes require user approval**                | `write_severity='active_destructive'` triggers approval dialog. Never auto-executed.         |
| 5   | **LangGraph-Lite outputs are schema-validated before sync** | Instructor validation runs LOCALLY before any write enters the outbox                        |
| 6   | **Tier 0 never calls an LLM**                               | Pure regex + spaCy NER. Zero tokens, zero cost, zero latency.                                |
| 7   | **Tier escalation only goes UP, never down**                | Once a request escalates to Tier 4, it stays at Tier 4. No mid-flight downgrade.             |
| 8   | **MCP exposes ONLY the same tools Synix has**               | Tool registry is shared. External agents cannot access Local Vaults or unapproved functions. |
| 9   | **LangSmith traces NEVER contain vault content**            | Content-map redaction handler replaces raw block text with `[REDACTED:block_id]` before trace transmission |
| 10  | **Semantic cache invalidates on content change**            | Cache key = hash(query_embedding + doc_version_hash). Any block update → auto-miss.          |
| 11  | **Minimal Mode disables ALL AI pathways**                   | Global kill switch. No embeddings, no LLM calls, no proactive features.                      |
| 12  | **Conversation memory is bounded**                          | 10-message sliding window for LLM context. Full history stored but not sent to LLM.          |
