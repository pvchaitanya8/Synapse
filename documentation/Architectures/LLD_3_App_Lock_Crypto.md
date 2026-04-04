# LLD 3: App Lock & Local Cryptography

> DEK/KEK architecture, SQLCipher lifecycle, RAM purge state machine, and every security flow from onboarding to account deletion.

---

## Table of Contents

1. [Cryptographic Architecture Overview](#cryptographic-architecture-overview)
2. [Key Hierarchy](#key-hierarchy)
3. [Sequence Diagrams](#sequence-diagrams)
   - [Flow 1: First-Time Setup (Onboarding)](#flow-1-first-time-setup-onboarding)
   - [Flow 2: Normal Unlock](#flow-2-normal-unlock)
   - [Flow 3: App Lock Trigger & RAM Purge](#flow-3-app-lock-trigger--ram-purge)
   - [Flow 4: PIN Reset (Re-wrap DEK)](#flow-4-pin-reset-re-wrap-dek)
   - [Flow 5: Failed Unlock Attempts](#flow-5-failed-unlock-attempts)
   - [Flow 6: Account Deletion (Offboarding)](#flow-6-account-deletion-offboarding)
4. [State Machine: App Lock Lifecycle](#state-machine-app-lock-lifecycle)
5. [vault.meta File Specification](#vaultmeta-file-specification)
6. [File Attachment Encryption](#file-attachment-encryption)
7. [Security Invariants](#security-invariants)

---

## Cryptographic Architecture Overview

```mermaid
flowchart TD
    subgraph UserInput [User Input]
        PIN[Master Passphrase<br/>8+ chars, alphanumeric]
    end

    subgraph KeyDerivation [Key Derivation Layer]
        Argon2[Argon2id KDF<br/>salt + params from vault.meta]
        KEK[KEK - Key Encryption Key<br/>256-bit derived key<br/>NEVER stored - derived on demand]
    end

    subgraph KeyStorage [vault.meta File on Disk]
        Meta["vault.meta JSON<br/>{<br/>  argon2_salt: base64,<br/>  argon2_params: {m, t, p},<br/>  wrapped_dek: AES-256-GCM(DEK, KEK),<br/>  dek_nonce: base64,<br/>  dek_auth_tag: base64,<br/>  created_at: ISO8601<br/>}"]
    end

    subgraph RuntimeKeys [RAM - Runtime Only]
        DEK[DEK - Data Encryption Key<br/>Random 256-bit<br/>SQLCipher passphrase<br/>Lives in RAM ONLY when unlocked]
    end

    subgraph EncryptedStorage [Encrypted At-Rest Storage]
        SQLCipher[(SQLite + SQLCipher<br/>AES-256-CBC<br/>Encrypted with DEK)]
        ChromaDB[(ChromaDB<br/>Encrypted with DEK<br/>via filesystem encryption)]
        LocalFS[(Local FS<br/>AES-256-GCM per file<br/>File KEK derived from DEK)]
    end

    PIN --> Argon2
    Argon2 --> KEK
    KEK -->|Unwraps| Meta
    Meta -->|Decrypts wrapped_dek| DEK
    DEK -->|Passphrase| SQLCipher
    DEK -->|Derived subkey| ChromaDB
    DEK -->|Derived file KEK| LocalFS

    style PIN fill:#fff3e0,stroke:#e65100
    style KEK fill:#ffebee,stroke:#c62828
    style DEK fill:#ffebee,stroke:#c62828
    style Meta fill:#e3f2fd,stroke:#1565c0
    style SQLCipher fill:#c8e6c9,stroke:#2e7d32
    style ChromaDB fill:#c8e6c9,stroke:#2e7d32
    style LocalFS fill:#c8e6c9,stroke:#2e7d32
```

### Why Two Keys?

| Problem | Single-Key Approach | DEK/KEK Approach |
|---|---|---|
| **PIN Change** | Must re-encrypt the ENTIRE database with new key. On a 500MB vault, this takes minutes and risks corruption on interruption. | Only re-wrap the 32-byte DEK with the new KEK. Instant, atomic, zero risk. |
| **PIN Compromise** | Attacker has direct database access. No remediation path except full re-encryption. | Change PIN → new KEK → re-wrap DEK. Old KEK is immediately useless. Database untouched. |
| **Multiple Vaults** | Each vault needs a separate PIN or shares the same key (security weakness). | Each vault has its own DEK. One KEK (from one PIN) wraps all DEKs. |

---

## Key Hierarchy

```mermaid
flowchart TD
    MasterPIN["Master PIN (User Input)"]
    
    MasterPIN -->|Argon2id<br/>salt + params| KEK["KEK (256-bit)<br/>Ephemeral - never stored"]
    
    KEK -->|AES-256-GCM Unwrap| DEK_Local["DEK: Local Vault<br/>Random 256-bit<br/>Generated once at vault creation"]
    KEK -->|AES-256-GCM Unwrap| DEK_Cloud["DEK: Cloud Cache DB<br/>Random 256-bit<br/>Protects local offline queue"]
    
    DEK_Local -->|SQLCipher passphrase| DB_Local["local_vault.db<br/>(SQLCipher)"]
    DEK_Local -->|HKDF subkey| ChromaDB_Local["ChromaDB<br/>Local Vault Index<br/>(encrypt-on-lock / decrypt-on-unlock)"]
    DEK_Local -->|HKDF per-file subkey| FS_Local["Attachments/<br/>*.enc files"]
    
    DEK_Cloud -->|SQLCipher passphrase| DB_Cloud["cloud_cache.db<br/>(SQLCipher)"]

    style MasterPIN fill:#fff9c4,stroke:#f9a825
    style KEK fill:#ffcdd2,stroke:#c62828
    style DEK_Local fill:#ffcdd2,stroke:#c62828
    style DEK_Cloud fill:#ffcdd2,stroke:#c62828
    style DB_Local fill:#c8e6c9,stroke:#2e7d32
    style DB_Cloud fill:#c8e6c9,stroke:#2e7d32
    style ChromaDB_Local fill:#c8e6c9,stroke:#2e7d32
    style FS_Local fill:#c8e6c9,stroke:#2e7d32
```

### ChromaDB Encryption Wrapper

> [!CAUTION]
> **ChromaDB stores data as plaintext Parquet/Arrow files on disk.**
> Unlike SQLCipher, ChromaDB has no built-in encryption. The `HKDF subkey` arrow
> in the key hierarchy diagram represents a **custom encryption wrapper**, not a
> native ChromaDB feature. Without this wrapper, a Local Vault's semantic index
> is plaintext on disk, defeating the zero-access encryption promise.

**Approach: Encrypt-on-Lock / Decrypt-on-Unlock**

```mermaid
sequenceDiagram
    autonumber
    participant User as User
    participant Tauri as Tauri Rust Backend
    participant FS as Filesystem
    participant Chroma as ChromaDB

    Note over User,Chroma: === CRASH RECOVERY (every app launch, BEFORE PIN prompt) ===

    Tauri->>FS: Scan {app_data}/tmp/ for stale<br/>chroma_* directories
    
    alt Stale temp directories found
        Note over Tauri,FS: App crashed or was force-killed<br/>while unlocked. Decrypted data is exposed.
        loop For each stale chroma_* directory
            Tauri->>FS: Secure overwrite: write zeros<br/>over all files in directory
            Tauri->>FS: Delete directory recursively
        end
        Note over Tauri: Leaked plaintext cleaned up<br/>before user interaction begins.
    else No stale directories
        Note over Tauri: Clean state ✔️
    end

    Note over User,Chroma: === On UNLOCK ===

    Tauri->>Tauri: chroma_key = HKDF-SHA256(<br/>  ikm: DEK_local,<br/>  salt: "chromadb_enc",<br/>  info: "synapse_chroma_v1",<br/>  output_len: 32<br/>)

    Tauri->>FS: Read encrypted ChromaDB archive:<br/>chroma_data/{vault_id}.enc
    Tauri->>Tauri: Decrypt archive with AES-256-GCM(chroma_key)
    Tauri->>FS: Extract to temp directory:<br/>{app_data}/tmp/chroma_{vault_id}/

    Tauri->>Chroma: Initialize ChromaDB(<br/>  persist_directory="tmp/chroma_{vault_id}/"<br/>)

    Note over Chroma: ChromaDB operates on decrypted<br/>temp directory while app is unlocked.

    Note over User,Chroma: === On LOCK ===

    Tauri->>Chroma: Flush and close ChromaDB client
    Tauri->>Tauri: Re-encrypt temp directory → archive<br/>AES-256-GCM(chroma_key)
    Tauri->>FS: Write chroma_data/{vault_id}.enc
    Tauri->>FS: Secure-delete temp directory:<br/>overwrite + unlink tmp/chroma_{vault_id}/
    Tauri->>Tauri: explicit_bzero(chroma_key)
```

**Key design decisions:**

| Decision | Rationale |
|---|---|
| Archive-level encryption (not per-vector) | ChromaDB uses multiple internal files (Parquet, metadata). Archive-level ensures nothing leaks. |
| Temp directory, not RAM disk | ChromaDB indexes can be large (100MB+). RAM disks are platform-specific. Temp dir + secure-delete is portable. |
| `HKDF(DEK, "chromadb_enc")` as key | Separate subkey means ChromaDB encryption is independent of SQLCipher key. Compromise of one doesn't affect the other. |
| Secure-delete on lock | Overwrite temp files with zeros before unlinking. Prevents recovery from disk after lock. |
| **Crash recovery on startup** | Before PIN prompt, scan for stale `chroma_*` temp dirs. Secure-overwrite + delete. Prevents plaintext leaking after app crash, power loss, or OS force-kill. |

### Key Details

| Key | Generation | Storage | Lifetime |
|---|---|---|---|
| **Master PIN** | User-chosen, 8+ alphanumeric chars (strength meter enforced) | Never stored anywhere. Entered on each unlock. | Session-scoped (input discarded after KDF) |
| **KEK** | `Argon2id(PIN, salt, m=64MB, t=3, p=4)` | Never stored. Derived transiently, used to unwrap DEK, then discarded from RAM. | Microseconds — exists only during unwrap operation |
| **DEK (per vault)** | `crypto.getRandomValues(32)` — true CSPRNG | Wrapped: `AES-256-GCM(DEK, KEK)` stored in `vault.meta` file. Plaintext: held in RAM only while app is unlocked. | Permanent — generated once, never regenerated |
| **File Subkey** | `HKDF-SHA256(DEK, salt=file_uuid, info="file_enc")` | Never stored — deterministically derived from DEK + file UUID | Derived on demand for each file read/write |

---

## Sequence Diagrams

### Flow 1: First-Time Setup (Onboarding)

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI<br/>Tauri + React
    participant Tauri as Tauri Rust Backend<br/>Crypto Module
    participant FS as Local Filesystem
    participant DB as SQLite + SQLCipher

    Note over U,DB: Step 5 of Onboarding: Local Cryptographic Setup

    U->>UI: Enters new Master PIN (e.g. "Th3sis2026!")
    U->>UI: Confirms Master PIN (re-entry)
    UI->>UI: Validate: PIN match ✅, length ≥ 8 ✅,<br/>strength meter ≥ GOOD ✅

    Note over UI: Strength Meter Levels:<br/>WEAK: digits only or < 8 chars → BLOCKED<br/>FAIR: 8+ chars, single class → WARNING<br/>GOOD: 8+ chars, 2+ classes → ACCEPTED<br/>STRONG: 12+ chars, 3+ classes → RECOMMENDED

    UI->>Tauri: init_crypto(pin: "Th3sis2026!")

    Note over Tauri: === Generate Argon2id Parameters ===

    Tauri->>Tauri: Generate argon2_salt = random(16 bytes)
    Tauri->>Tauri: Set argon2_params = {<br/>  m_cost: 65536 (64MB),<br/>  t_cost: 3 (iterations),<br/>  p_cost: 4 (parallelism)<br/>}

    Note over Tauri: === Derive KEK from PIN ===

    Tauri->>Tauri: KEK = Argon2id(<br/>  password: "Th3sis2026!",<br/>  salt: argon2_salt,<br/>  params: argon2_params,<br/>  output_len: 32 bytes<br/>)

    Note over Tauri: === Generate DEK (one per vault) ===

    Tauri->>Tauri: DEK_local = CSPRNG(32 bytes)
    Tauri->>Tauri: DEK_cloud_cache = CSPRNG(32 bytes)

    Note over Tauri: === Wrap DEKs with KEK ===

    Tauri->>Tauri: nonce_local = random(12 bytes)
    Tauri->>Tauri: wrapped_dek_local = AES-256-GCM-Encrypt(<br/>  key: KEK,<br/>  nonce: nonce_local,<br/>  plaintext: DEK_local<br/>) → (ciphertext, auth_tag)

    Tauri->>Tauri: nonce_cloud = random(12 bytes)
    Tauri->>Tauri: wrapped_dek_cloud = AES-256-GCM-Encrypt(<br/>  key: KEK,<br/>  nonce: nonce_cloud,<br/>  plaintext: DEK_cloud_cache<br/>) → (ciphertext, auth_tag)

    Note over Tauri: === CRITICAL: Purge KEK + PIN from RAM ===

    Tauri->>Tauri: explicit_bzero(KEK)
    Tauri->>Tauri: explicit_bzero(pin_buffer)

    Note over Tauri: === Write vault.meta files ===

    Tauri->>FS: Write local_vault.meta:<br/>{<br/>  argon2_salt: base64(salt),<br/>  argon2_params: {m:65536, t:3, p:4},<br/>  wrapped_dek: base64(ciphertext),<br/>  dek_nonce: base64(nonce_local),<br/>  dek_auth_tag: base64(auth_tag),<br/>  vault_id: uuid,<br/>  created_at: ISO8601<br/>}

    Tauri->>FS: Write cloud_cache.meta (same structure)

    Note over Tauri: === Initialize Encrypted Databases ===

    Tauri->>DB: sqlite3_open("local_vault.db")
    Tauri->>DB: PRAGMA key = hex(DEK_local)
    Tauri->>DB: PRAGMA cipher_page_size = 4096
    Tauri->>DB: PRAGMA journal_mode = WAL
    Tauri->>DB: PRAGMA busy_timeout = 5000
    Tauri->>DB: CREATE TABLE page (...)
    Tauri->>DB: CREATE TABLE block (...)
    Tauri->>DB: CREATE TABLE page_version (...)
    Tauri->>DB: ... (all LLD 1 local tables)

    Tauri->>DB: sqlite3_open("cloud_cache.db")
    Tauri->>DB: PRAGMA key = hex(DEK_cloud_cache)
    Tauri->>DB: PRAGMA journal_mode = WAL
    Tauri->>DB: PRAGMA busy_timeout = 5000
    Tauri->>DB: CREATE TABLE sync_outbox (...)
    Tauri->>DB: CREATE TABLE sync_cursor (...)
    Tauri->>DB: ... (all cloud-synced entity tables)

    Note over Tauri: DEKs remain in RAM → app is now UNLOCKED

    Tauri-->>UI: { status: "initialized", vaults: ["local", "cloud_cache"] }
    UI->>U: "Your workspace is secured. 🔒"
```

### Flow 2: Normal Unlock

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI<br/>Lock Screen
    participant Tauri as Tauri Rust Backend
    participant FS as Local Filesystem
    participant DB as SQLCipher DBs
    participant MCP as MCP Server
    participant Edge as Bundled Edge<br/>Whisper, DocTR, spaCy

    Note over U,Edge: App is LOCKED. DEKs are NOT in RAM.<br/>Databases are cryptographically sealed.

    U->>UI: Enters Master PIN
    UI->>Tauri: unlock(pin: "Th3sis2026!")

    Tauri->>FS: Read local_vault.meta
    FS-->>Tauri: { argon2_salt, argon2_params, wrapped_dek, nonce, auth_tag }

    Tauri->>Tauri: KEK = Argon2id(pin, salt, params)

    Tauri->>Tauri: DEK = AES-256-GCM-Decrypt(<br/>  key: KEK,<br/>  nonce: nonce,<br/>  ciphertext: wrapped_dek,<br/>  auth_tag: auth_tag<br/>)

    alt Decryption FAILS (wrong PIN)
        Tauri-->>UI: { error: "invalid_pin", attempts_remaining: N }
        UI->>U: "Incorrect PIN. N attempts remaining."
    else Decryption SUCCEEDS
        Note over Tauri: === Purge KEK immediately ===
        Tauri->>Tauri: explicit_bzero(KEK)
        Tauri->>Tauri: explicit_bzero(pin_buffer)

        Note over Tauri: === Open encrypted databases ===
        Tauri->>DB: sqlite3_open("local_vault.db")
        Tauri->>DB: PRAGMA key = hex(DEK_local)
        Tauri->>DB: SELECT count(*) FROM page (verify key works)

        Tauri->>FS: Read cloud_cache.meta → derive DEK_cloud
        Tauri->>DB: sqlite3_open("cloud_cache.db")
        Tauri->>DB: PRAGMA key = hex(DEK_cloud_cache)

        Note over Tauri: DEKs held in Rust-managed memory (not JS heap)

        Tauri-->>UI: { status: "unlocked" }

        Note over UI,Edge: === Resume suspended services ===
        UI->>MCP: Resume MCP Server (accept connections)
        UI->>Edge: Resume Bundled Edge utilities
        UI->>UI: Start auto-lock timer<br/>(per USER_SETTINGS.app_lock_timeout_seconds)
        UI->>U: Transition from Lock Screen → Dashboard
    end
```

### Flow 3: App Lock Trigger & RAM Purge

```mermaid
sequenceDiagram
    autonumber
    participant Trigger as Lock Trigger<br/>Timer / Close / Manual
    participant UI as Desktop UI
    participant Tauri as Tauri Rust Backend
    participant DB as SQLCipher DBs
    participant MCP as MCP Server
    participant Edge as Bundled Edge
    participant Sync as Sync Engine

    Note over Trigger,Sync: One of the auto-lock triggers fires

    alt App Closed (Window Close)
        Trigger->>UI: Window close event
    else Auto-Lock Timeout
        Trigger->>UI: Timer expired<br/>(app_lock_timeout_seconds reached while minimized)
    else Manual Lock
        Trigger->>UI: User clicks Lock icon in toolbar
    else OS Screen Lock
        Trigger->>UI: OS screen lock / sleep detected
    end

    UI->>Sync: Flush sync_outbox (best-effort)
    Sync-->>UI: Flush complete (or timeout after 2s)

    Note over UI,Sync: === BEGIN LOCKDOWN ===

    par Suspend External Services
        UI->>MCP: SUSPEND — drop all active connections<br/>Reject new connections
        UI->>Edge: SUSPEND — kill running inference tasks
    end

    UI->>Tauri: lock()

    Note over Tauri: === RAM PURGE SEQUENCE ===

    Tauri->>DB: sqlite3_close(local_vault.db)
    Tauri->>DB: sqlite3_close(cloud_cache.db)

    Tauri->>Tauri: explicit_bzero(DEK_local)<br/>Overwrite all 32 bytes with zeros
    Tauri->>Tauri: explicit_bzero(DEK_cloud_cache)

    Note over Tauri: DEKs are now GONE from memory.<br/>Databases are cryptographically sealed.<br/>File system data is indecipherable.

    Tauri-->>UI: { status: "locked" }

    UI->>UI: Clear all React component state<br/>(page content, vault data, cached queries)
    UI->>UI: Render Lock Screen

    Note over Trigger,Sync: System is now in "At-Rest" state.<br/>Physical theft of the device yields nothing.
```

### Flow 4: PIN Reset (Re-wrap DEK)

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Settings → Security
    participant Tauri as Tauri Rust Backend
    participant FS as Local Filesystem

    Note over U,FS: User changes their Master PIN.<br/>Databases are NOT re-encrypted — only the DEK wrapper changes.

    U->>UI: Navigate to Settings → Account & Security
    U->>UI: Click "Change Master PIN"

    UI->>U: Prompt: "Enter current PIN"
    U->>UI: Enters current PIN: "Th3sis2026!"

    UI->>Tauri: verify_pin(old_pin: "Th3sis2026!")

    Tauri->>FS: Read local_vault.meta
    Tauri->>Tauri: old_KEK = Argon2id(old_pin, salt, params)
    Tauri->>Tauri: DEK = AES-256-GCM-Decrypt(old_KEK, wrapped_dek)

    alt Decryption fails
        Tauri-->>UI: { error: "invalid_pin" }
        UI->>U: "Current PIN is incorrect"
    else Decryption succeeds
        Tauri->>Tauri: explicit_bzero(old_KEK)
        Tauri-->>UI: { status: "verified" }

        UI->>U: Prompt: "Enter new PIN"
        U->>UI: Enters new PIN: "539182"
        U->>UI: Confirms new PIN: "539182"

        UI->>Tauri: reset_pin(new_pin: "539182")

        Note over Tauri: === Generate NEW wrapping parameters ===

        Tauri->>Tauri: new_salt = random(16 bytes)
        Tauri->>Tauri: new_KEK = Argon2id(new_pin, new_salt, params)

        Note over Tauri: === Re-wrap DEK with new KEK ===

        Tauri->>Tauri: new_nonce = random(12 bytes)
        Tauri->>Tauri: new_wrapped_dek = AES-256-GCM-Encrypt(<br/>  key: new_KEK,<br/>  nonce: new_nonce,<br/>  plaintext: DEK<br/>)

        Note over Tauri: === Atomic file update (write-then-rename) ===

        Tauri->>FS: Write local_vault.meta.tmp:<br/>{<br/>  argon2_salt: base64(new_salt),<br/>  argon2_params: {m:65536, t:3, p:4},<br/>  wrapped_dek: base64(new_wrapped_dek),<br/>  dek_nonce: base64(new_nonce),<br/>  dek_auth_tag: base64(new_auth_tag),<br/>  ...<br/>}
        Tauri->>FS: rename(local_vault.meta.tmp → local_vault.meta)

        Note over Tauri: Repeat for cloud_cache.meta

        Note over Tauri: === Purge sensitive material ===
        Tauri->>Tauri: explicit_bzero(new_KEK)
        Tauri->>Tauri: explicit_bzero(pin_buffer)

        Note over Tauri: DEK is still in RAM → app stays unlocked.<br/>Database files are completely untouched.<br/>Only the 32-byte wrapper changed.

        Tauri-->>UI: { status: "pin_reset_complete" }
        UI->>U: "Master PIN updated successfully. ✅"
    end
```

### Flow 5: Failed Unlock Attempts

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Lock Screen
    participant Tauri as Tauri Rust Backend
    participant FS as Local Filesystem

    Note over U,FS: Brute-force protection via Argon2id cost + attempt limits

    U->>UI: Enter PIN: "wrongpass" (wrong)
    UI->>Tauri: unlock(pin: "wrongpass")
    Tauri->>Tauri: KEK = Argon2id("wrongpass", salt, params)<br/>⏱ Takes ~1 second (64MB memory-hard)
    Tauri->>Tauri: AES-256-GCM-Decrypt → auth_tag mismatch → FAIL
    Tauri-->>UI: { error: "invalid_pin", attempt: 1, max: 10 }
    UI->>U: "Incorrect PIN (1/10)"

    U->>UI: Enter PIN: "badguess1" (wrong)
    UI->>Tauri: unlock(pin: "badguess1")
    Tauri->>Tauri: Argon2id → Decrypt → FAIL
    Tauri-->>UI: { error: "invalid_pin", attempt: 2, max: 10 }
    UI->>U: "Incorrect PIN (2/10)"

    Note over UI: After 5 failed attempts → escalating cooldown

    U->>UI: Enter PIN (attempt 6)
    Tauri-->>UI: { error: "invalid_pin", attempt: 6, cooldown_seconds: 30 }
    UI->>U: "Too many attempts. Try again in 30s."

    Note over UI: Cooldown schedule:<br/>Attempt 6-7: 30s<br/>Attempt 8-9: 120s<br/>Attempt 10: 600s (10min)

    U->>UI: Enter PIN (attempt 10)
    Tauri-->>UI: { error: "max_attempts_reached", cooldown_seconds: 600 }
    UI->>U: "Maximum attempts reached.<br/>Wait 10 minutes or restart the app."

    Note over U,FS: IMPORTANT: Data is NEVER destroyed on failed attempts.<br/>Argon2id's memory-hard cost (64MB, ~1s per attempt)<br/>makes brute-force economically infeasible.<br/><br/>Brute-force analysis (dedicated GPU, 24GB VRAM):<br/>GPU can run ~375 parallel Argon2id (64MB each) = ~125 candidates/sec.<br/><br/>8-char alphanumeric PIN: 62^8 = 218 trillion combinations<br/>→ ~55,000 YEARS at 125/sec on dedicated hardware.<br/><br/>Even a weak 8-digit numeric PIN: 10^8 = 100M combinations<br/>→ ~9.2 DAYS on dedicated hardware (vs 2.2 hours for 6-digit).<br/><br/>The strength meter enforces a minimum of 8 chars with<br/>mixed character classes, making brute-force infeasible.
```

### Flow 6: Account Deletion (Offboarding)

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Settings → Danger Zone
    participant Tauri as Tauri Rust Backend
    participant API as FastAPI
    participant PG as PostgreSQL
    participant R2 as S3 / R2
    participant FS as Local Filesystem

    Note over U,FS: "Right to be Forgotten" — Account deletion flow

    U->>UI: Navigate to Settings → Danger Zone
    UI->>U: Prompt: "Export your data first?"
    U->>UI: Click "Export" or "Skip"

    alt User exports
        UI->>Tauri: Export all vaults to Markdown bundle
        Tauri->>FS: Write export.zip to user-chosen location
    end

    UI->>U: Display terms: "This will permanently delete<br/>all cloud data. This cannot be undone."
    U->>UI: Accepts terms ✅

    UI->>U: "Enter your Master PIN to confirm"
    U->>UI: Enters Master PIN
    UI->>Tauri: verify_pin(pin)
    Tauri-->>UI: Verified ✅

    UI->>U: Exit survey (optional)
    U->>UI: Selects "Graduated / Finished Thesis"

    UI->>U: Final confirmation: "DELETE MY ACCOUNT"
    U->>UI: Clicks confirm

    UI->>API: DELETE /api/v1/account<br/>Authorization: Bearer JWT<br/>Body: { pin_verified: true, survey: "graduated" }

    Note over API,R2: === Phase 0: Third-Party Data Cleanup ===

    API->>API: Call LangSmith API:<br/>DELETE /api/v1/runs?filter=user_id:{X}<br/>Remove all AI trace data for this user

    API->>API: Call Redis:<br/>SCAN + DEL user:{X}:* pattern<br/>Clear semantic cache, session data, rate limit counters

    Note over API: Third-party LLM data retention:<br/>OpenAI API: zero-retention by default on API tier<br/>Anthropic API: 30-day retention, auto-purged<br/>Google AI: configurable retention policy<br/>Document these in privacy policy.

    Note over UI,R2: === Phase 1: Cloud Wipe ===

    API->>PG: BEGIN TRANSACTION
    API->>PG: DELETE FROM synix_message WHERE user_id = X
    API->>PG: DELETE FROM synix_conversation WHERE user_id = X
    API->>PG: DELETE FROM notification WHERE user_id = X
    API->>PG: DELETE FROM quest_reminder WHERE quest_id IN (user quests)
    API->>PG: DELETE FROM quest_subtask WHERE quest_id IN (user quests)
    API->>PG: DELETE FROM quest WHERE user_id = X
    API->>PG: DELETE FROM quest_collection WHERE user_id = X
    API->>PG: DELETE FROM calendar_event_reminder WHERE event_id IN (user events)
    API->>PG: DELETE FROM calendar_event WHERE user_id = X
    API->>PG: DELETE FROM capture_item WHERE user_id = X
    API->>PG: DELETE FROM embedding_index WHERE entity_id IN (user blocks)
    API->>PG: DELETE FROM page_version WHERE page_id IN (user pages)
    API->>PG: DELETE FROM block WHERE page_id IN (user pages)
    API->>PG: DELETE FROM page WHERE vault_id IN (user vaults)
    API->>PG: DELETE FROM vault WHERE user_id = X
    API->>PG: DELETE FROM user_settings WHERE user_id = X
    API->>PG: DELETE FROM ai_engine_config WHERE user_id = X
    API->>PG: DELETE FROM user_session WHERE user_id = X
    API->>PG: DELETE FROM "user" WHERE id = X
    API->>PG: COMMIT

    API->>R2: Delete all objects with prefix users/X/

    API-->>UI: { status: "cloud_wipe_complete" }

    Note over UI,FS: === Phase 2: Local Cleanup + Warning ===

    UI->>Tauri: Wipe cloud_cache.db
    Tauri->>FS: Delete cloud_cache.db
    Tauri->>FS: Delete cloud_cache.meta

    UI->>Tauri: Clear app preferences, JWT tokens
    Tauri->>FS: Delete app config

    rect rgb(255, 235, 238)
        Note over UI,FS: === CRITICAL LOCAL DATA WARNING ===
        UI->>U: ⚠️ "Your encrypted Local Vaults still exist<br/>on your hard drive at:<br/>[C:\Users\...\Synapse\vaults\local\]<br/><br/>The cloud cannot delete these files.<br/>You must manually delete this folder<br/>to complete data removal."
    end

    UI->>UI: Log out → Redirect to Login screen
```

---

## State Machine: App Lock Lifecycle

```mermaid
stateDiagram-v2
    [*] --> FirstRun: App installed, no vault.meta exists

    FirstRun --> Onboarding: User starts onboarding
    Onboarding --> Unlocked: PIN set, DEKs generated,<br/>databases initialized

    Locked --> PINEntry: User enters PIN
    PINEntry --> Unlocked: PIN valid<br/>DEKs loaded to RAM
    PINEntry --> Cooldown: Failed attempt ≥ 6
    Cooldown --> PINEntry: Cooldown elapsed
    PINEntry --> Locked: User cancels

    Unlocked --> Locked: Lock Trigger fires

    state Unlocked {
        [*] --> Active
        Active --> AutoLockArmed: App minimized<br/>Start timeout timer
        AutoLockArmed --> Active: App restored<br/>Cancel timer
        AutoLockArmed --> LockPending: Timer expires
    }

    state Locked {
        [*] --> Sealed
        note right of Sealed
            DEKs purged from RAM
            SQLCipher DBs closed
            MCP Server suspended
            Bundled Edge suspended
            React state cleared
        end note
    }

    state "Lock Triggers" as LockTriggers {
        AppClose: Window closed
        Timeout: Auto-lock timer expired
        ManualLock: User clicks lock icon
        OSLock: OS screen lock detected
        PINReset: After PIN change<br/>(optional auto-relock)
    }
```

### Lock Trigger Priority

| Trigger | When | Behavior |
|---|---|---|
| **App Close** | Window close event | Immediate lock. Flush outbox (2s timeout). |
| **Auto-Lock Timer** | `app_lock_timeout_seconds` elapsed while minimized | Configurable: 0 (disabled), 60, 300, 900 seconds. |
| **Manual Lock** | User clicks 🔒 icon in toolbar | Immediate lock. |
| **OS Screen Lock** | OS sleep, screen lock, or user switch | Tauri detects OS event via platform API. |

### Downstream Effects on Lock

| Component | On Lock | On Unlock |
|---|---|---|
| **SQLCipher DBs** | `sqlite3_close()` — files sealed | `sqlite3_open()` + `PRAGMA key` |
| **ChromaDB** | Flush → re-encrypt archive → secure-delete temp dir | Decrypt archive → extract to temp dir → init client |
| **DEKs in RAM** | `explicit_bzero()` — zeroed out | Re-derived from PIN → KEK → unwrap |
| **MCP Server** | Suspend — drop all connections, reject new | Resume — accept connections |
| **Bundled Edge** | Suspend — kill running inferences | Resume — ready for new tasks |
| **Sync Engine** | Pause — stop polling (after flush) | Resume — check for pending outbox items |
| **React State** | Clear all component state (vault data, pages) | Reload from database after unlock |
| **Desktop Notifications** | Continue displaying (redacted content) | Show full content |

---

## vault.meta File Specification

```json
{
  "version": 1,
  "vault_id": "550e8400-e29b-41d4-a716-446655440000",
  "vault_type": "local",
  
  "argon2_salt": "base64_encoded_16_byte_salt",
  "argon2_params": {
    "variant": "argon2id",
    "version": 19,
    "m_cost": 65536,
    "t_cost": 3,
    "p_cost": 4,
    "output_len": 32
  },
  
  "wrapped_dek": "base64_encoded_ciphertext_32_bytes",
  "dek_nonce": "base64_encoded_12_byte_nonce",
  "dek_auth_tag": "base64_encoded_16_byte_tag",
  
  "created_at": "2026-04-04T12:00:00Z",
  "last_pin_change_at": "2026-04-04T12:00:00Z"
}
```

### File Location

```
Synapse/
├── data/
│   ├── local_vault.meta          ← KEK-wrapped DEK for Local Vault
│   ├── local_vault.db            ← SQLCipher encrypted database
│   ├── cloud_cache.meta          ← KEK-wrapped DEK for Cloud Cache
│   ├── cloud_cache.db            ← SQLCipher encrypted database
│   ├── chromadb/                 ← ChromaDB index (encrypted via FS)
│   └── attachments/
│       ├── local/
│       │   └── {file_uuid}.enc   ← AES-256-GCM encrypted files
│       └── cloud_cache/
│           └── {file_uuid}.enc
```

### Argon2id Parameter Justification

| Parameter | Value | Rationale |
|---|---|---|
| `variant` | `argon2id` | Hybrid: resistant to both side-channel (argon2i) and GPU (argon2d) attacks |
| `m_cost` | 65536 (64 MB) | OWASP minimum recommendation for password hashing. Makes GPU attacks require 64MB per candidate. |
| `t_cost` | 3 | 3 iterations. Balances security with UX (~1 second on modern hardware). |
| `p_cost` | 4 | 4 parallel lanes. Matches typical desktop CPU core count. |
| `output_len` | 32 bytes | 256-bit KEK — matches AES-256 key size exactly. |

---

## File Attachment Encryption

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant UI as Desktop UI
    participant Tauri as Tauri Crypto Module
    participant FS as Local Filesystem

    Note over U,FS: User attaches a file to a block in a Local Vault

    U->>UI: Drag file "thesis_draft.pdf" (3.2 MB) onto block

    UI->>Tauri: encrypt_attachment(<br/>  file_path: "thesis_draft.pdf",<br/>  file_uuid: "a1b2c3...",<br/>  vault_dek: DEK_local<br/>)

    Note over Tauri: === Derive per-file encryption key ===

    Tauri->>Tauri: file_key = HKDF-SHA256(<br/>  ikm: DEK_local,<br/>  salt: file_uuid bytes,<br/>  info: "synapse_file_enc_v1",<br/>  output_len: 32<br/>)

    Note over Tauri: === Encrypt file in streaming chunks ===

    Tauri->>Tauri: nonce = random(12 bytes)
    Tauri->>Tauri: Stream-encrypt file:<br/>  Read 64KB chunks<br/>  AES-256-GCM encrypt each chunk<br/>  Append to output

    Tauri->>FS: Write attachments/local/{file_uuid}.enc<br/>Format: [nonce (12B)] [chunk_1] [chunk_2] ... [auth_tag (16B)]

    Tauri-->>UI: { encrypted_path: "attachments/local/a1b2c3.enc",<br/>  size_bytes: 3211264 }

    UI->>UI: INSERT INTO file_attachment<br/>entity_type='block', storage_location='local_encrypted'<br/>local_encrypted_path='attachments/local/a1b2c3.enc'

    Note over U,FS: File is now encrypted at rest.<br/>Original plaintext is NOT kept — deleted after encryption.<br/>Decryption requires DEK in RAM (app must be unlocked).
```

---

## Security Invariants

These invariants must hold true at ALL times. Any violation is a critical security bug.

| # | Invariant | Enforcement |
|---|---|---|
| 1 | **DEK is never written to disk in plaintext** | DEK exists in RAM only. On disk, it's always wrapped by KEK via AES-256-GCM. |
| 2 | **KEK is never stored anywhere** | Derived from PIN via Argon2id, used to unwrap DEK, then immediately `explicit_bzero()`'d. |
| 3 | **PIN is never stored anywhere** | Entered by user, passed to Argon2id, then immediately `explicit_bzero()`'d. GCM auth_tag serves as implicit verification. |
| 4 | **On lock, DEKs are zeroed in RAM** | `explicit_bzero()` in Rust — not garbage-collected, not swapped. Compiler cannot optimize it away. |
| 5 | **SQLCipher DBs are closed on lock** | `sqlite3_close()` before RAM purge. Prevents dangling file handles leaking key material. |
| 6 | **MCP Server suspends on lock** | All active connections dropped. New connections rejected until unlock. |
| 7 | **Bundled Edge suspends on lock** | Running inferences killed. No processing occurs while locked. |
| 8 | **React state cleared on lock** | All cached vault content, page data, and query results purged from JS heap. |
| 9 | **File attachments encrypted with per-file subkeys** | HKDF(DEK, file_uuid) — compromise of one file's ciphertext doesn't help decrypt others if DEK is unknown. |
| 10 | **PIN reset never touches database files** | Only the 32-byte wrapped DEK in vault.meta changes. No re-encryption risk. |
| 11 | **vault.meta update is atomic** | Write-then-rename prevents corruption on crash during PIN reset. |
| 12 | **Argon2id cost makes brute-force infeasible** | 64MB memory-hard, ~1s per attempt. 8-char alphanumeric = ~55,000 years on dedicated GPU. |
| 13 | **SQLite WAL mode is always enabled** | `PRAGMA journal_mode=WAL` set on every `sqlite3_open`. Allows concurrent readers + writer without UI freezes. |
| 14 | **ChromaDB data is encrypted at rest** | HKDF-derived subkey encrypts the ChromaDB persistence archive. Decrypted to temp dir on unlock, re-encrypted + secure-deleted on lock. Plaintext never persists on disk while app is locked. |
| 15 | **Account deletion purges all third-party traces** | LangSmith traces deleted via API, Redis keys scanned + deleted, R2 objects deleted by prefix. GDPR right-to-deletion is honored across all data stores. |
| 16 | **Stale ChromaDB temp dirs are cleaned on startup** | Before PIN prompt, Tauri scans for `chroma_*` temp directories left by crashes. Secure-overwrite + delete. Prevents plaintext data persisting after unclean shutdown. |
