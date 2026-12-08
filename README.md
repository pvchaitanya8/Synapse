<p align="center">
  <img src="web/desktop/public/favicon.svg" width="72" height="72" alt="Synapse logo">
</p>

<h1 align="center">Synapse</h1>

<p align="center"><strong>A workspace for research, planning, and reviewable AI.</strong></p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#product-preview">Screenshots</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="web/WORKSPACE_GUIDE.md">Workspace guide</a> ·
  <a href="CHANGELOG.md">Release notes</a>
</p>

![Synapse Web dashboard with a Quest rail, orbital navigation, and Vault-scoped productivity instruments](web/docs/images/dashboard.png)

> [!NOTE]
> **Web 0.1.1 Alpha** is available for local use with synthetic data. The desktop and mobile projects retain their earlier release and build paths.

## Why Synapse?

A bench observation can become a note, a linked Page, a follow-up Quest, and a date on your calendar. Synapse keeps those steps connected so you can return to the original record and see how it became a decision.

Capture first, organize in Databank, and explore links in Canvas or the Knowledge Graph. When you ask Synix about selected sources, you can inspect its citations and decide which proposed changes to save.

## Product preview

These screenshots show the running Web application with a synthetic research workspace. Select any image to view it at full size.

<table>
  <tr>
    <th scope="col" width="50%">File a Capture</th>
    <th scope="col" width="50%">Follow a connection</th>
  </tr>
  <tr>
    <td><a href="web/docs/images/databank-filing.png"><img src="web/docs/images/databank-filing.png" alt="Databank filing review with a record title, content, typed properties, and source archive choice"></a></td>
    <td><a href="web/docs/images/knowledge-graph.png"><img src="web/docs/images/knowledge-graph.png" alt="Knowledge Graph list view with a selected Page and its incoming Canvas reference"></a></td>
  </tr>
  <tr>
    <td>Review the record and its properties before filing it in a Collection.</td>
    <td>Open a linked Page and trace the Canvas reference back to it.</td>
  </tr>
  <tr>
    <th scope="col">Inspect a Synix citation</th>
    <th scope="col">Confirm a time block</th>
  </tr>
  <tr>
    <td><a href="web/docs/images/synix-sources.png"><img src="web/docs/images/synix-sources.png" alt="Synix in light mode showing source selection and a simulated answer with a citation"></a></td>
    <td><a href="web/docs/images/chrono-time-block.png"><img src="web/docs/images/chrono-time-block.png" alt="Chrono calendar showing a time-block confirmation with explicit start and end times"></a></td>
  </tr>
  <tr>
    <td>Choose the sources and inspect the cited answer. This example uses simulated model output.</td>
    <td>Check the exact schedule and time zone before saving.</td>
  </tr>
</table>

<details>
  <summary>See the dashboard on a narrow browser screen</summary>
  <br>
  <a href="web/docs/images/dashboard-narrow.png"><img src="web/docs/images/dashboard-narrow.png" width="300" alt="Narrow Synapse Web layout with the next-action list and Quick Capture orbit"></a>
</details>

## Alpha highlights

| Area | What you can do |
| --- | --- |
| **Capture and Databank** | File observations into Collections, edit typed properties, and revisit them in saved Table, Board, and Calendar views. |
| **Pages, Canvas, and Knowledge Graph** | Edit knowledge in Pages and follow links from Canvas references or graph relationships. |
| **Quests and Chrono** | Track next actions and deadlines, review time blocks, and see eligible Vault activity on the Dashboard. |
| **Synix** | Select eligible sources, inspect citations, and edit, approve, or reject individual suggestions. |
| **Workspace protection** | Use App Lock and supported browser draft recovery. The [security guide](web/SECURITY.md) covers prerequisites and recovery limits. |

## Quick start

The Web edition uses Git, Node.js 22 or 24, Python 3.11 or 3.12, and an isolated PostgreSQL 16 or 18 database.

```sh
git clone --branch web-0.1.1-alpha https://github.com/pvchaitanya8/Synapse.git
cd Synapse/web
```

1. Create the disposable database and separate migration and runtime logins.
2. Install dependencies, run migrations, and start FastAPI and Vite.
3. Use the local synthetic identity to open the workspace and follow the connected workflow.

[Setup commands and verification](web/SETUP.md) · [Workspace walkthrough](web/WORKSPACE_GUIDE.md)

Local verification exercises the browser, PostgreSQL, and genuine in-process MCP messages with deterministic model responses. Hosted sign-in, live inference, and native installers have separate qualification requirements. [Verification and limitations](web/README.md#verification-and-limitations)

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

## Repository layout

| Path | Contents |
| --- | --- |
| [web/desktop](web/desktop) | Web client, browser custody, and Playwright workflows |
| [web/backend](web/backend) | Web API, migrations, Synix, and integration tests |
| [desktop](desktop) | Native desktop client and Tauri runtime |
| [mobile](mobile) | Expo mobile companion |
| [backend](backend) | API and migrations for the earlier native line |
| [landing](landing) · [poc](poc) | Project site and early prototypes |

## Contributing

Include the source revision, platform, steps to reproduce, and expected behavior in bug reports. Use synthetic examples and run the focused checks for the area you change. Report security issues through the private channel described in the security policy. [Engineering guide](web/AGENTS.md) · [Security policy](SECURITY.md)

## License

Synapse is distributed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
