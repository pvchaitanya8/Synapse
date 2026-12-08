# Synapse 💠

<div align="center">
  <img
    src="https://res.cloudinary.com/dwco7vfgp/image/upload/v1784475765/1_ax3mbm.gif"
    alt="Synapse animated product introduction"
    width="100%"
  />
</div>

> Synapse is an AI-powered knowledge and productivity workspace that connects notes, planning, visual thinking, and reviewable AI actions.
>
> **Capture what you learn. Connect what you know. Act on what matters.**

<p align="center">
  <a href="CHANGELOG.md">
    <img src="https://img.shields.io/badge/Web-0.1.1_Alpha-4F7CFF?style=flat" alt="Web Alpha">
  </a>
  <img src="https://img.shields.io/badge/Status-Active_Development-0284C7?style=flat" alt="Active Development">
  <img src="https://img.shields.io/badge/Desktop-Tauri_2-0891B2?style=flat" alt="Tauri 2">
  <img src="https://img.shields.io/badge/Mobile-Expo-1E40AF?style=flat" alt="Expo">
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-PolyForm_Noncommercial-6366F1?style=flat" alt="License">
  </a>
</p>

<p align="center">
  <a href="https://synapse-landing-page-theta.vercel.app/">
    <img src="https://img.shields.io/badge/Explore_Synapse-2563EB?style=for-the-badge&logo=vercel&logoColor=white" alt="Explore Synapse">
  </a>
  <a href="https://youtu.be/i0I9nQWFYDE">
    <img src="https://img.shields.io/badge/Watch_Trailer-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="Watch Trailer">
  </a>
  <a href="https://chaitanya-p-v-portfolio.vercel.app/">
    <img
    src="https://img.shields.io/badge/View__Portfolio-FFFFFF?style=for-the-badge&logo=circle&logoColor=111827"
    alt="View Dev Portfolio"
  />
  </a>
</p>

<p align="center">
  <a href="#quick-start">🚀 Quick Start</a> ·
  <a href="#product-preview">🖼️ Screenshots</a> ·
  <a href="#technology-stack">⚙️ Tech Stack</a> ·
  <a href="#architecture">🌐 Architecture</a> ·
  <a href="web/WORKSPACE_GUIDE.md">📘 Workspace Guide</a>
</p>

> [!IMPORTANT]
> **Web 0.1.1 Alpha** is an early preview designed for local evaluation using synthetic data. Desktop and Mobile maintain independent release and build paths.

---

<a name="why-synapse"></a>

## 💠 Why Synapse?

An observation can become a note, a linked Page, a follow-up Quest, and a date on your calendar. Synapse keeps the original record within reach as your work moves forward.

- 📘 **Capture and organize** — Record observations and organize them into Pages and Collections.
- 🌐 **Connect knowledge** — Follow references across Canvas and the Knowledge Graph.
- 🧭 **Plan and act** — Track Quests and habits, and plan time in Chrono.
- 🛡️ **Manage your data** — Keep on-device Vaults in the native Desktop app and sync eligible Cloud Vault records.
- ✨ **Work with AI** — Ask Synix about selected sources, inspect citations, and approve each change you want to save.

The Web alpha brings these research and planning workflows to the browser. The native Mobile app offers selected cloud-backed workflows for capture and review on the go.

<a name="product-preview"></a>

## 🖼️ Product Preview

These screenshots show the running Web application with a synthetic research workspace. Select any image to view it at full size.

<table>
  <tr>
    <th colspan="2">🏠 Home — Dashboard</th>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <a href="web/docs/images/dashboard.png">
        <img src="web/docs/images/dashboard.png" alt="Synapse Web 0.1.1 Alpha dashboard with a Quest rail, orbital navigation, and productivity instruments" width="100%">
      </a>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">Review next actions, access workspace modules, and keep track of your work from the Dashboard.</td>
  </tr>
  <tr>
    <th scope="col" width="50%">📘 Databank — Knowledge Capture</th>
    <th scope="col" width="50%">🌐 Knowledge Graph — Connected Knowledge</th>
  </tr>
  <tr>
    <td><a href="web/docs/images/databank-filing.png"><img src="web/docs/images/databank-filing.png" alt="Databank filing review with a record title, content, typed properties, and source archive choice" width="100%"></a></td>
    <td><a href="web/docs/images/knowledge-graph.png"><img src="web/docs/images/knowledge-graph.png" alt="Knowledge Graph list view with a selected Page and its incoming Canvas reference" width="100%"></a></td>
  </tr>
  <tr>
    <td>Review the record and its properties before filing it in a Collection.</td>
    <td>Open a linked Page and trace the Canvas reference back to it.</td>
  </tr>
  <tr>
    <th scope="col">❄️ Synix — Source-Grounded AI</th>
    <th scope="col">🕒 Chrono — Time &amp; Planning</th>
  </tr>
  <tr>
    <td><a href="web/docs/images/synix-sources.png"><img src="web/docs/images/synix-sources.png" alt="Synix in light mode showing source selection and a simulated answer with a citation" width="100%"></a></td>
    <td><a href="web/docs/images/chrono-time-block.png"><img src="web/docs/images/chrono-time-block.png" alt="Chrono calendar showing a time-block confirmation with explicit start and end times" width="100%"></a></td>
  </tr>
  <tr>
    <td>Choose the sources and inspect the cited answer. This example uses simulated model output.</td>
    <td>Check the exact schedule and time zone before saving.</td>
  </tr>
</table>

<details>
  <summary>📱 See the dashboard on a narrow browser screen</summary>
  <br>
  <a href="web/docs/images/dashboard-narrow.png"><img src="web/docs/images/dashboard-narrow.png" width="300" alt="Narrow Synapse Web layout with the next-action list and Quick Capture orbit"></a>
</details>

<a name="alpha-highlights"></a>

## ✨ Alpha Highlights

| Area | What you can do |
| --- | --- |
| **Capture and Databank** | File observations into Collections, edit typed properties, and revisit them in saved Table, Board, and Calendar views. |
| **Pages, Canvas, and Knowledge Graph** | Edit knowledge in Pages and follow links from Canvas references or graph relationships. |
| **Quests and Chrono** | Track next actions and deadlines, review time blocks, and see eligible Vault activity on the Dashboard. |
| **Synix** | Select eligible sources, inspect citations, and edit, approve, or reject individual suggestions. |
| **Workspace protection** | Use App Lock and supported browser draft recovery. The [security guide](web/SECURITY.md) covers prerequisites and recovery limits. |

<a name="quick-start"></a>

## 🚀 Quick Start

### Prerequisites

| Dependency | Supported version |
| --- | --- |
| Git | Required |
| Node.js | 22 or 24 |
| Python | 3.11 or 3.12 |
| PostgreSQL | 16 or 18 (isolated local database) |

### Run the Web Alpha locally

Clone the release branch:

```sh
git clone --branch web-0.1.1-alpha https://github.com/pvchaitanya8/Synapse.git
cd Synapse/web
```

1. Create a disposable PostgreSQL database with separate migration and runtime logins.
2. Install dependencies, run migrations, and start the FastAPI backend and Vite frontend.
3. Use the local synthetic identity to open the workspace and follow the connected workflow.

**[Complete setup commands and verification →](web/SETUP.md)** · [Workspace walkthrough](web/WORKSPACE_GUIDE.md)

> [!NOTE]
> Local verification exercises the browser, PostgreSQL, and genuine in-process MCP messages with deterministic model responses. Hosted sign-in, live inference, and native installers have separate qualification requirements. See [verification and limitations](web/README.md#verification-and-limitations) for details.

<a name="technology-stack"></a>

## ⚙️ Technology Stack

| Layer | Technologies |
| --- | --- |
| **Web** | React, Vite |
| **Desktop** | React, Tauri 2, Rust |
| **Mobile** | Expo, React Native |
| **Backend** | Python, FastAPI |
| **Databases** | PostgreSQL, SQLite, SQLCipher |
| **Local storage** | IndexedDB, SecureStore, MMKV |
| **AI and integration** | OpenAI adapter, Model Context Protocol (MCP) |
| **Testing** | Playwright, integration tests, deterministic model fixtures |
| **Landing page** | Astro |

<a name="architecture"></a>

## 🌐 Architecture

Synapse has three clients. The Web alpha has its own API entry point and migration tree. Desktop and Mobile use the native API contract. Each service has its own PostgreSQL migration path in this repository.

### Web Application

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

### Data Flow and System Boundaries

- **Web data flow.** Collection records can link to canonical Pages. Canvas and Graph follow those references. Quests, Chrono, and the Dashboard read eligible persisted records. User-approved AI actions return through the Web API, which revalidates authority and records the outcome.
- **Device storage.** Browser draft recovery uses a user-held key. Native Desktop maintains its own Vault records and outbox. Mobile stores credentials in SecureStore and uses a separate MMKV cache.
- **MCP boundaries.** The Web evaluator uses a request-local MCP exchange. Desktop MCP is a separate loopback server. Its handlers deny Local Vault access, and it rejects requests while the app is locked.
- **Project site.** The Astro landing site presents the project and download links independently of the application request paths.

[Web API and migrations](web/backend) · [Desktop native code](desktop/src-tauri/src) · [Mobile client](mobile/src) · [Native API and migrations](backend) · [Project site](landing)

[AI and MCP protocol](web/SYNIX_PROTOCOL.md) · [Architecture decisions](web/AI_EXECUTION_DECISIONS.md) · [Security model and reporting](web/SECURITY.md)

<a name="repository-layout"></a>

## 📁 Repository Layout

| Path | Contents |
| --- | --- |
| [web/desktop](web/desktop) | Web client, browser custody, and Playwright workflows |
| [web/backend](web/backend) | Web API, migrations, Synix, and integration tests |
| [desktop](desktop) | Native Desktop client and Tauri runtime |
| [mobile](mobile) | Expo Mobile companion |
| [backend](backend) | Native API and database migrations |
| [landing](landing) · [poc](poc) | Project site and early prototypes |

<a name="contributing"></a>

## 🤝 Contributing

Include the source revision, platform, steps to reproduce, and expected behavior in bug reports. Use synthetic examples and run the focused checks for the area you change. Report security issues through the private channel described in the security policy.

[Engineering guide](web/AGENTS.md) · [Security policy](SECURITY.md)

<a name="license"></a>

## 📘 License

Synapse is distributed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
