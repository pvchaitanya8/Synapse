# Synapse · 0.1.1 Alpha

Synapse is a research workspace that turns a captured observation into a cited, reviewable next action. You can file a note, follow its connections, ask Synix about selected sources, and decide which proposed changes to save. Quests, Calendar and the Dashboard read the resulting records.

![Synapse Dashboard displaying the synthetic Spectroscopy lab workspace, its Quest rail and productivity instruments](web/docs/images/dashboard.png)

## Review the project in five minutes

| Time | Open | What to look for |
| --- | --- | --- |
| 1 minute | [Interview walkthrough](web/INTERVIEW_GUIDE.md) | Follow a bench observation from Capture into a Collection, Canvas and the Knowledge Graph. |
| 2 minutes | [Synix protocol](web/SYNIX_PROTOCOL.md) | Trace a granted source through a real MCP exchange. Inspect how the app checks a citation and offers an editable proposal. |
| 1 minute | [Calendar approval journey](web/desktop/e2e/synixCalendarJourney.ts) | See how the user approves one time block, recovers the original receipt, and revokes access. |
| 1 minute | [AI evaluation](web/AI_EVALUATION.md) | Inspect the synthetic cases for invalid citations, denied access and individual write approval. |

The Web evaluator uses a deterministic model and synthetic sign-in. The browser, FastAPI service, PostgreSQL transactions and request-local MCP exchange are exercised locally. The alpha has no hosted demo or live-model qualification in this release package.

## Architecture

```mermaid
flowchart LR
    Browser[React workspace] --> API[FastAPI session and Vault checks]
    API --> Data[(PostgreSQL with row-level security)]
    API --> Synix[Synix orchestration]
    Synix --> MCP[Request-local MCP client and server]
    Synix --> Model[Responses adapter with fixture transport]
    Browser --> Review[Individual proposal approval]
    Review --> API
```

**Try it locally.** Start in [the Web edition](web/README.md). Its setup guide covers local sign-in fixtures, restricted database roles and the browser evaluator. The public repository also retains the earlier desktop, mobile, landing-page and proof-of-concept source in their original top-level directories. The Web edition builds from its own lockfile and migration chain.

[Release notes](CHANGELOG.md) · [Local setup](web/SETUP.md) · [Security and reporting](SECURITY.md) · [PolyForm Noncommercial 1.0.0 license](LICENSE)
