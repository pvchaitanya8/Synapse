# Synapse Web

This directory contains the browser workspace, its API, and the local development environment for Synapse Web. Use the [workspace guide](WORKSPACE_GUIDE.md) to explore the application and the [setup guide](SETUP.md) to run it locally.

## Where to start

| Path | Purpose |
| --- | --- |
| [desktop/src](desktop/src) | React and TypeScript workspace, browser custody, and the Midnight Sapphire interface |
| [backend/api/v1](backend/api/v1) | Authenticated endpoints, canonical records, and review-gated writes |
| [backend/ai](backend/ai) | Synix orchestration, provider contracts, and private MCP retrieval |
| [backend/alembic](backend/alembic) | Versioned PostgreSQL migrations |
| [backend/tests](backend/tests) · [desktop/e2e](desktop/e2e) | Authorization, persistence, and browser workflow coverage |

The client calls FastAPI through relative `/api` URLs. FastAPI checks current session and Vault authority before accessing scoped data. PostgreSQL persists canonical records, relationships, and operation receipts. The hosted app boundary and the native clients have separate configuration. [Architecture overview](../README.md#architecture)

## Verification and limitations

The local verification path uses synthetic identities and deterministic model responses. The MCP client and server exchange real protocol messages. PostgreSQL participates in persistence and scoped authorization, and durable AI proposals require individual approval. You can run this path without a paid model key. Hosted sign-in, live inference, and deployment require separate qualification. Cross-engine accessibility of recovery dialogs remains under evaluation.

![Synix Calendar showing eligible context, a scheduling request, and a simulated answer](docs/images/calendar-review.png)

[Local verification](SETUP.md) · [AI evaluation](AI_EVALUATION.md) · [Protocol](SYNIX_PROTOCOL.md) · [Architecture decisions](AI_EXECUTION_DECISIONS.md) · [Security model](SECURITY.md)
