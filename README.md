# Synapse

Synapse is a workspace for collecting information, connecting related ideas, and turning them into decisions you can follow through on. Capture a note, file it in a Collection, connect it to related Pages, and review Synix suggestions with citations before saving them as Quests or scheduled work.

**Web 0.1.1 Alpha** · [Set up locally](web/SETUP.md) · [Use the workspace](web/WORKSPACE_GUIDE.md) · [Release notes](CHANGELOG.md)

![Synapse Dashboard with the Quest rail, workspace navigation, and productivity instruments](web/docs/images/dashboard.png)

## What you can do

| Area | Workflow |
| --- | --- |
| Capture and Databank | File a Capture into a Collection. Open its linked Page and work with typed properties and saved Table, Board, and Calendar views. |
| Canvas and Knowledge Graph | Connect Pages to Canvas material, follow references, and reopen the underlying records. |
| Quests and Chrono | Track next actions and deadlines, schedule time blocks, and see eligible activity on the Dashboard. |
| Synix | Select eligible workspace sources, read cited answers, and edit, approve, or reject suggested actions individually. |
| Protected workspace | Use App Lock and supported browser draft recovery. Review the prerequisites and limitations before relying on recovery. |

## Architecture

Synapse has three clients. The Web alpha has its own API entry point and migration tree. Desktop and Mobile use the native-generation API contract. Each service has its own PostgreSQL migration path in this repository.

### Web application

```mermaid
flowchart TB
    Browser["Browser<br/>React + Vite"] -->|"Same-origin API"| WebAPI["FastAPI<br/>Session, App Lock, Vault"]
    Browser --> Drafts[("IndexedDB<br/>Encrypted drafts")]
    WebAPI --> WebDB[("PostgreSQL<br/>RLS and operation receipts")]
    WebAPI --> Synix["Synix<br/>Grants, citations, proposals"]
    Synix --> MCPWeb["Private MCP<br/>Scoped, read-only retrieval"]
    Synix --> Provider["OpenAI adapter<br/>Fixtures in local tests"]
    MCPWeb --> WebDB
```

### Desktop and Mobile

```mermaid
flowchart TB
    Desktop["Desktop<br/>React + Tauri"] -->|"Tauri IPC"| Rust["Rust commands<br/>and sync worker"]
    Rust <-->|"Cloud Vault sync"| NativeAPI["Native FastAPI"]
    Rust --> DesktopDB[("SQLite / SQLCipher<br/>Vaults and sync outbox")]
    NativeMCP["Desktop MCP<br/>Loopback server"] --> DesktopDB
    Mobile["Mobile<br/>Expo + React Native"] -->|"Authenticated REST"| NativeAPI
    Mobile --> MobileStore[("SecureStore and MMKV<br/>Credentials and cache")]
    NativeAPI --> NativeDB[("Native PostgreSQL<br/>Vault records")]
```

- **Web data flow.** Collection records can link to canonical Pages. Canvas and Graph follow those references. Quests, Chrono, and the Dashboard read eligible persisted records. User-approved AI actions return through the Web API, which revalidates authority and records the outcome.
- **Device storage.** Browser draft recovery uses a user-held key. Native desktop maintains its own Vault records and outbox. Mobile stores credentials in SecureStore and uses a separate MMKV cache.
- **MCP boundaries.** The Web evaluator uses a request-local MCP exchange. Desktop MCP is a separate loopback server. Its handlers deny Local Vault access, and it rejects requests while the app is locked.
- **Project site.** The Astro landing site presents the project and download links independently of the application request paths.

[Web API and migrations](web/backend) · [Desktop native code](desktop/src-tauri/src) · [Mobile client](mobile/src) · [Native API and migrations](backend) · [Project site](landing)

[AI and MCP protocol](web/SYNIX_PROTOCOL.md) · [Architecture decisions](web/AI_EXECUTION_DECISIONS.md) · [Security model and reporting](web/SECURITY.md)

## Run locally

Start in `web/` with Node.js 22 or 24, Python 3.11 or 3.12, and isolated PostgreSQL 16 or 18. The setup guide covers creating the two database roles, running migrations, starting FastAPI and Vite, and signing in with a synthetic identity. It also walks through a real-browser run with disposable records. [Local setup and verification](web/SETUP.md)

The alpha package is intended for local use with synthetic data. Its tests exercise browser workflows, database persistence, and genuine in-process MCP messages using deterministic model output. Hosted sign-in, live inference, and native installers have separate qualification requirements. [Verification and limitations](web/README.md#verification-and-limitations)

## Repository layout

| Path | Contents |
| --- | --- |
| [web/desktop](web/desktop) | Web client, browser custody, and Playwright workflows |
| [web/backend](web/backend) | FastAPI services, PostgreSQL migrations, Synix, and integration tests |
| [desktop](desktop) · [backend](backend) · [mobile](mobile) | Earlier native, service, and mobile projects with separate build paths |
| [landing](landing) · [poc](poc) | Project site and early prototypes |

## Contributing

For ordinary bugs, include the source revision, platform, steps to reproduce, and expected behavior. Use synthetic examples in reports and pull requests. Run the focused frontend, backend, or browser checks for the area you change. Report security issues through the private channel described in the policy. [Engineering guide](web/AGENTS.md) · [Security policy](SECURITY.md)

Distributed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
