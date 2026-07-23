# Synapse 💠

<div align="center">
  <img
    src="https://res.cloudinary.com/dwco7vfgp/image/upload/v1784475765/1_ax3mbm.gif"
    alt="Synapse — Version 0.1.0 Alpha"
    width="100%"
  />
</div>

> From scattered information to a connected workspace. Synapse is a local-first research workspace that connects knowledge, tasks, time, visual thinking, and review-gated AI within one cohesive system.

<p align="center">
  <img src="https://img.shields.io/badge/version-0.1.0%20Alpha-4f7cff" alt="Version 0.1.0 Alpha">
  <img src="https://img.shields.io/badge/status-active%20development-f59e0b" alt="Active development">
  <img src="https://img.shields.io/badge/desktop-Tauri%202-24c8db" alt="Tauri 2 desktop">
  <img src="https://img.shields.io/badge/mobile-Expo-111827" alt="Expo mobile">
  <img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-7c4dff" alt="PolyForm Noncommercial license">
</p>

---

**Version 0.1.0 Alpha is an early preview under active development.** Use test data and avoid relying on this build for critical information or production deployments.

<p align="center">
  <a href="https://synapse-landing-page-theta.vercel.app/">
    <img src="https://img.shields.io/badge/Explore_Synapse-2563EB?style=for-the-badge&logo=vercel&logoColor=white" alt="Explore Synapse">
  </a>
  <a href="https://youtu.be/i0I9nQWFYDE">
    <img src="https://img.shields.io/badge/Watch_Trailer-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="Watch Trailer">
  </a>
  <a href="https://chaitanya-p-v-portfolio.vercel.app/">
    <img
    src="https://img.shields.io/badge/View_Portfolio-FFFFFF?style=for-the-badge&logo=circle&logoColor=111827"
    alt="View Portfolio"
  />
  </a>
</p>

---

## 🌌 Why Synapse?

Collecting information is easy. Maintaining context across notes, tasks, schedules, sources, and unfinished thoughts is harder.

Synapse is designed to reduce that fragmentation by bringing together:

- 📚 long-form knowledge and quick capture;
- ✅ tasks, habits, and personal planning;
- 🕸️ spatial canvases and knowledge graphs;
- 💻 local-first storage with optional cloud services;
- ✨ AI assistance with explicit human approval.

The desktop application is the primary creation environment. The mobile companion focuses on capture, review, and lightweight access while away from the desk.

---
## 🖼️ Product Preview

### Desktop Workspace

<img
  src="https://res.cloudinary.com/dwco7vfgp/image/upload/v1784478576/2_bcmz3x.png"
  alt="Placeholder for the Synapse desktop workspace"
  width="100%"
/>

### Knowledge and AI Workflows

<img
  src="https://res.cloudinary.com/dwco7vfgp/image/upload/v1784478576/3_wudoex.png"
  alt="Placeholder for Synapse knowledge and AI workflows"
  width="100%"
/>


### Mobile Companion

<img
  src="https://res.cloudinary.com/dwco7vfgp/image/upload/v1784477701/Screenshot_1784468615_pvszh7.png"
  alt="Placeholder for the Synapse mobile companion"
  width="100%"
/>


---
## ✨ Alpha Highlights

| Area | What it provides |
|---|---|
| **📂 Databank and Vaults** | Organize long-term knowledge using Pages, folders, tags, backlinks, and privacy-aware Vault boundaries. |
| **⚡ Q Cards** | Capture fleeting text, checklists, reminders, and ideas before organizing them into durable knowledge or tasks. |
| **🎨 Canvas** | Explore ideas spatially using notes, shapes, connectors, sections, drawings, and linked content. |
| **🕸️ Knowledge Graph** | Navigate explicit and inferred relationships across connected knowledge. |
| **✅ Quests and Habits** | Plan work using tasks, subtasks, reminders, recurrence, My Day, and reviewable AI suggestions. |
| **⌛ Chrono View** | Coordinate calendar events, personal time blocks, reminders, and the radial Sectograph day view. |
| **✨ Synix AI** | Retrieve information with citations, propose actions, and require approval before durable changes. |
| **💻 Local-first desktop** | Keep the desktop usable through a local SQLite cache with an atomic synchronization outbox. |
| **📱 Mobile companion** | Capture, review, and access selected cloud-backed workflows on the go. |
| **🔒 Privacy controls** | Combine application locking, local Vault boundaries, per-entity AI exclusion, and user-scoped backend access. |

---
## 🧭 Product Principles

### 💻 Local-first where it matters

The desktop application remains usable through a local cache. Cloud synchronization and provider-backed AI are enabled only for workflows that require them.

### 🤝 AI proposes; the user decides

Synix can retrieve, reason, and prepare actions, but durable changes remain visible and reviewable.

### 🔒 Privacy is enforced as behavior

Local Vault content and AI-excluded entities are prevented from entering cloud-AI workflows.

### 🧩 One workspace, specialized tools

Pages, Q Cards, Quests, calendars, canvases, and graph views share a common knowledge model instead of becoming isolated applications.

---

## 🏗️ Architecture

```mermaid
flowchart TB
    User(["User"])

    subgraph DesktopClient["Desktop client - offline-first"]
        DesktopUI["React + TypeScript UI"]
        Tauri["Tauri 2 / Rust command layer"]
        AppLock["App lock + key lifecycle"]
        LocalVault["Local Vault storage"]
        CloudCache["SQLite cloud cache"]
        Outbox["Atomic sync outbox + HLC clock"]
        LocalIndex["Local semantic index"]

        DesktopUI <--> Tauri
        Tauri --> AppLock
        Tauri <--> LocalVault
        Tauri <--> CloudCache
        CloudCache --> Outbox
        Tauri <--> LocalIndex
    end

    subgraph MobileClient["Mobile client - cloud companion"]
        MobileUI["Expo + React Native UI"]
        SecureStore["OS secure token storage"]
        MobileCache["MMKV response cache"]

        MobileUI <--> SecureStore
        MobileUI <--> MobileCache
    end

    subgraph CloudBoundary["Cloud service boundary"]
        API["FastAPI REST API"]
        Auth["Google OAuth + JWT sessions"]
        Sync["Push / pull sync protocol"]
        Synix["Synix retrieval + review actions"]
        Postgres[("PostgreSQL + row-level security")]
        Redis[("Redis - optional")]
        Storage[("R2 object storage - optional")]

        API <--> Auth
        API <--> Sync
        API <--> Synix
        API <--> Postgres
        API -.-> Redis
        API -.-> Storage
    end

    Gemini["Gemini API - optional live provider"]
    AirGap["Local Vault air gap - no cloud route"]

    User --> DesktopUI
    User --> MobileUI
    Outbox <-->|"HTTPS batches + tombstones"| Sync
    MobileUI <-->|"Authenticated REST"| API
    Synix -.->|"Eligible cloud context only"| Gemini
    LocalVault --- AirGap
```

Synapse deliberately uses two client models. The desktop application is a thick,
offline-first client whose local mutations are committed before synchronization.
The mobile application is a thinner cloud companion that reads and writes through
the authenticated API while retaining a lightweight response cache.

### Client Responsibilities

| Boundary | Responsibilities | Data authority |
|---|---|---|
| **Desktop client** | Full workspace editing, local Vaults, app lock, native file access, local search/indexing, and background synchronization. | SQLite is the immediate authority for desktop cloud-cache writes; local Vault data remains device-only. |
| **Mobile client** | Capture, review, notifications, and focused CRUD for supported cloud workflows. | The cloud API is authoritative; MMKV stores lightweight cached responses, not a second sync database. |
| **FastAPI service** | Authentication, validation, user-scoped APIs, sync reconciliation, attachments, notifications, and Synix orchestration. | PostgreSQL is authoritative for cloud Vault entities. |
| **Optional services** | Redis-backed rate limiting, R2 attachments, Gemini inference, Sentry diagnostics, and LangSmith traces. | Enabled only when their server-side configuration is present. |

### Critical Data Paths

| Flow | Path | Guarantee |
|---|---|---|
| **Desktop cloud write** | React -> Tauri -> SQLite entity write + outbox row -> sync push -> FastAPI -> PostgreSQL | The entity mutation and outbox record commit atomically, so a successful local write cannot be omitted from sync. |
| **Cloud pull** | PostgreSQL -> FastAPI sync pull -> HLC comparison -> SQLite cache | Hybrid logical clocks order competing updates; tombstones propagate deletions without unsafe hard deletes. |
| **Mobile write** | React Native -> authenticated REST API -> PostgreSQL | Validation and row-level user context are applied before persistence. |
| **Synix request** | Eligible cloud Vault context -> retrieval -> Gemini or deterministic mock -> citations and review actions | Local Vaults and AI-excluded entities are filtered out; durable actions are not applied until the user approves them. |
| **Attachment** | Client -> presigned R2 transfer -> metadata API | Object storage is optional and attachment metadata remains user-scoped. |

### Security and Consistency Boundaries

- **Local Vault air gap:** local Vault content remains on the desktop and is not
  available to cloud sync, mobile, or provider-backed Synix flows.
- **Review before write:** AI output is treated as a proposal. Durable mutations
  require an explicit acceptance action through a typed tool contract.
- **User-scoped persistence:** authenticated backend transactions inject the user
  identifier into PostgreSQL row-level security context.
- **Offline-safe mutation:** desktop entity writes and outbox inserts share one
  SQLite transaction; retries are idempotent and HLC ordered.
- **Deletion propagation:** synced entities use soft-delete tombstones. Physical
  erasure is reserved for the account-deletion workflow.
- **Server-side secrets:** OAuth credentials, JWT signing material, Gemini keys,
  R2 credentials, and observability tokens never enter public client bundles.

### 🧰 Technology Stack

| Layer | Technologies |
|---|---|
| **Backend** | Python 3.12, FastAPI, Pydantic, SQLModel, SQLAlchemy, asyncpg, PostgreSQL, Alembic |
| **Desktop** | Tauri 2, Rust, React 19, TypeScript, Zustand, TipTap, React Flow |
| **Mobile** | Expo 56, React Native, React Navigation, MMKV, OS secure storage |
| **AI** | Gemini integration, retrieval citations, redaction, review-gated actions |
| **Data and sync** | SQLite, PostgreSQL RLS, hybrid logical clocks, atomic outbox synchronization, tombstones |
| **Optional infrastructure** | Redis rate limiting, Cloudflare R2 attachments, Google OAuth |
| **Observability** | Sentry and LangSmith when explicitly configured |

Deeper implementation contracts are documented in the
[data schema](docs/architecture/LLD_1_Data_Schema.md),
[golden path](docs/architecture/LLD_2_Golden_Path.md),
[app lock and crypto design](docs/architecture/LLD_3_App_Lock_Crypto.md),
[sync engine](docs/architecture/LLD_4_Sync_Engine.md), and
[Synix contracts](docs/architecture/LLD_8_Synix_Contracts.md).

---
## 📁 Repository Structure

```text
backend/        FastAPI service, data models, migrations, sync, and AI APIs
desktop/        Tauri/Rust desktop runtime and React application
mobile/         Expo/React Native companion application
landing/        Astro project website, privacy pages, and release information
poc/            Isolated proof-of-concept experiments
scripts/        Repository quality and architecture audits
```

---
## 🚀 Quick Start

<details>
<summary><strong>Prerequisites</strong></summary>

- Git
- Python 3.12
- Node.js 20 or newer with npm
- Rust stable toolchain
- PostgreSQL 16 or a compatible hosted PostgreSQL service
- Tauri build prerequisites for your operating system
- Android Studio for native Android development

Redis, object storage, Sentry, LangSmith, and a Gemini API key are optional. Features that depend on them remain unavailable until configured.

</details>

### 1. Clone the repository

```bash
git clone https://github.com/pvchaitanya8/Synapse.git
cd Synapse
```

Create the environment file:

```powershell
Copy-Item .env.example .env
```

On macOS or Linux:

```bash
cp .env.example .env
```

Never commit `.env`.

### 2. Configure the environment

| Variable | Required | Purpose |
|---|---:|---|
| `DATABASE_URL` | Yes | PostgreSQL application-role connection |
| `GOOGLE_CLIENT_ID` | Yes | Google OAuth client identifier |
| `GOOGLE_CLIENT_SECRET` | Yes | Google OAuth client secret |
| `JWT_SECRET_KEY` | Yes | JWT signing secret |
| `CORS_ORIGINS` | Yes | Allowed desktop and development origins |
| `MIGRATION_DATABASE_URL` | Recommended | Migration-owner connection for Alembic |
| `LLM_MOCK_ENABLED` | No | Enables deterministic local AI behavior |
| `GEMINI_API_KEY` | No | Enables live Synix responses |
| `GEMINI_MODEL` | No | Selects the configured Gemini model |

Generate a signing secret:

```bash
python -c "import secrets; print(secrets.token_urlsafe(64))"
```

### 3. Run the backend

<details>
<summary><strong>Windows PowerShell</strong></summary>

```powershell
py -3.12 -m venv backend\venv
.\backend\venv\Scripts\python.exe -m pip install --upgrade pip
.\backend\venv\Scripts\python.exe -m pip install -r backend\requirements.txt

Push-Location backend
.\venv\Scripts\python.exe -m alembic upgrade head
Pop-Location

.\backend\venv\Scripts\python.exe -m uvicorn backend.main:app --reload --port 8000
```

</details>

<details>
<summary><strong>macOS or Linux</strong></summary>

```bash
python3.12 -m venv backend/venv
backend/venv/bin/python -m pip install --upgrade pip
backend/venv/bin/python -m pip install -r backend/requirements.txt

cd backend
venv/bin/python -m alembic upgrade head
cd ..

backend/venv/bin/python -m uvicorn backend.main:app --reload --port 8000
```

</details>

Verify the API at:

```text
http://127.0.0.1:8000/health
```

Expected response:

```json
{"status": "ok"}
```

### 4. Run the desktop application

Open a second terminal:

```powershell
cd desktop
npm ci
$env:VITE_API_BASE_URL="http://127.0.0.1:8000"
npm run tauri dev
```

Use `npm run dev` only for the browser-based Vite frontend. Native storage, cryptography, notifications, and synchronization require the Tauri runtime.

### 5. Run the mobile companion

```powershell
cd mobile
npm ci
$env:EXPO_PUBLIC_API_URL="http://10.0.2.2:8000"
npm start
```

For a native Android development build:

```powershell
npm run android
```

### 6. Run the landing site

```powershell
cd landing
npm ci
npm run dev
```

---
## ✅ Verification

Run the checks relevant to the code you changed.

<details>
<summary><strong>Backend, desktop, mobile, and landing checks</strong></summary>

```powershell
# Backend
.\backend\venv\Scripts\python.exe -c "import backend.main; print('backend import ok')"
.\backend\venv\Scripts\python.exe -m pytest backend\tests -q

# Desktop frontend
Push-Location desktop
npx tsc --noEmit
npm run lint
npm run test
npm run build
Pop-Location

# Tauri/Rust
Push-Location desktop\src-tauri
cargo check
cargo test
Pop-Location

# Mobile
Push-Location mobile
npx tsc --noEmit
npx expo-doctor
Pop-Location

# Landing site
Push-Location landing
npm run build
Pop-Location
```

</details>

> [!WARNING]
> Backend tests must use disposable databases through `TEST_DATABASE_URL` and `TEST_MIGRATION_DATABASE_URL`. Never run the test suite against a production database.

---
## 🧱 Engineering Invariants

1. Desktop styling uses shared design tokens instead of scattered hardcoded values.
2. Local SQLite mutations use an atomic entity-write and outbox transaction.
3. Synced deletion uses tombstones; physical deletion is reserved for account erasure.
4. Hybrid logical clock values follow `<13-digit-ms>:<6-digit-counter>:<node_id>`.
5. Backend data access establishes an authenticated PostgreSQL row-level security context.
6. Locked desktop sessions do not render Vault data.
7. Synix cannot send Local Vault or AI-excluded content to a cloud provider.

---
## 🧪 Alpha Status

Synapse is an early preview rather than a production-ready release.

Expect:

- evolving or incomplete workflows;
- breaking changes between Alpha builds;
- environment-dependent integrations;
- limited mobile coverage compared with desktop;
- additional testing before broader availability.

---

## 💖 Support

Consider supporting by:

<p align="center">
  <a href="https://patreon.com/Chaitanya888"><img src="https://img.shields.io/badge/Patreon-FF424D?style=for-the-badge&logo=patreon&logoColor=white" alt="Patreon" /></a>
  &nbsp;
  <a href="https://buymeacoffee.com/chaitanya888"><img src="https://img.shields.io/badge/Buy_Me_A_Coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee" /></a>
</p>

<br/>

---
## 📜 License

Synapse is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).

Personal, educational, hobby, nonprofit, and research use are permitted under the license terms. Commercial hosting, resale, paid integration, or internal for-profit operational use requires a separate commercial agreement.

---
