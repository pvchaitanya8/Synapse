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

```mermaid
flowchart TD
    Browser["Browser workspace<br/>React · TypeScript · Vite"]
    API["FastAPI<br/>session, App Lock and Vault authorization"]
    DB[("PostgreSQL<br/>workspace records, RLS and operation receipts")]
    Synix["Synix orchestration<br/>grants, source revisions and citations"]
    MCP["Private MCP retrieval<br/>request-local, read-only"]
    Provider["OpenAI Responses adapter<br/>deterministic transport for local verification"]
    Review["Editable proposal<br/>individual user approval"]

    Browser -->|"Workspace requests"| API
    API -->|"Scoped transactions"| DB
    API -->|"Authorized AI request"| Synix
    Synix -->|"Selected context"| MCP
    MCP -->|"Restricted source reads"| DB
    Synix -->|"Bounded model input"| Provider
    Synix -->|"Cited answer and proposal"| API
    API -->|"Workspace data and proposals"| Browser
    Browser -->|"Review"| Review
    Review -->|"Revalidate and commit"| API
```

- **Shared records.** A Collection record can link to a canonical Page. Canvas and Graph follow the reference, while Quests, Chrono, and the Dashboard read eligible persisted records.
- **Layered authorization.** The API checks browser session, App Lock, and Vault authority. PostgreSQL uses scoped transactions and row-level security with restricted runtime credentials. Migration credentials are separate.
- **AI execution.** Retrieval uses the granted source selection. Synix checks source revisions and citations, and the server revalidates authority before committing each approved action. Operation receipts let the client check an uncertain outcome before retrying.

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
