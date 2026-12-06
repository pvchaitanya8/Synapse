# Synapse Web

A field note, a graph edge, an approved Quest and a deadline can all refer back to the same research record. This Web edition includes the React client, FastAPI service, PostgreSQL migrations and local synthetic evaluator.

| Directory | Purpose |
| --- | --- |
| [desktop/src](desktop/src) | React and TypeScript workspace, browser custody and Midnight Sapphire interface |
| [backend/api/v1](backend/api/v1) | Authenticated application endpoints and review-gated writes |
| [backend/ai](backend/ai) | Provider contracts, MCP integration and evaluation logic |
| [backend/alembic](backend/alembic) | Versioned database migrations |
| [backend/tests](backend/tests) and [desktop/e2e](desktop/e2e) | Authorization, persistence and browser workflow coverage |

Start with the [interview walkthrough](INTERVIEW_GUIDE.md) or [local setup](SETUP.md). Run setup commands from this directory wherever the guide refers to the repository root.

## Verification and limitations

The evaluator uses synthetic identities and model output. The MCP client and server exchange protocol messages, PostgreSQL enforces scoped reads, and each AI-proposed durable change requires individual approval. These components can be inspected and exercised without a paid model key. Live model quality, hosted sign-in and deployment need separate qualification. Cross-engine accessibility of recovery dialogs remains under evaluation.

![Synix Calendar showing a permitted event, a scheduling request and its simulated answer](docs/images/calendar-review.png)

[Evaluation cases](AI_EVALUATION.md) · [Orchestration decisions](AI_EXECUTION_DECISIONS.md) · [Protocol](SYNIX_PROTOCOL.md) · [Security model](SECURITY.md)
