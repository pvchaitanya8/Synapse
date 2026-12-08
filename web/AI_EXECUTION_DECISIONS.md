# Synix orchestration and provider qualification

## LangGraph and A2A

**Decision.** Keep the FastAPI and PostgreSQL workflow for Synapse Web. Keep tool and resource authority in Synapse and use the Model Context Protocol for interoperable tool access. The application has one orchestrator and no independently governed agent with a delegation contract.

The existing workflow admits an operation durably before inference, checks current authority before publishing, and binds each reviewed Quest, schedule or Smart Memo change to an exact operation receipt. An in-process provider task can be cancelled locally. Durable outcome recovery and session retirement rely on PostgreSQL. The next increment needs bounded dispatch, measured stages, typed tool selection and protected streaming. Those changes fit the existing operation states and separate reviewed writes.

LangGraph supplies state checkpoints, conditional edges and interrupts. It would introduce a second execution store or require an adapter to the existing operation ledger. Revisit it for a real workflow whose independent branches need durable resumption. Compare crash recovery and cancellation across the same synthetic scenarios, including crashes after dispatch and before a write receipt. Any pilot must store only scoped checkpoint data, revalidate authority on resumption and preserve one durable write per approved operation. [LangGraph persistence](https://docs.langchain.com/oss/python/langgraph/persistence)

A2A supplies agent capability discovery, delegation and remote task status. Revisit it when a separately governed agent has a named use case that benefits from protocol interoperability. Require scoped identity, resource limits, cancellation, purpose-limited data and a reviewed write boundary. The current MCP and first-party service calls cover the current connected workspace workflow. [A2A specification](https://a2a-protocol.org/latest/specification/)


## Provider accounting and reproducibility

The Responses adapter validates structured outputs and enforces bounded requests. For a live integration, the isolated evaluation ledger records an attempt before dispatch and retains an uncertain charge until reconciliation. Model output cannot authorize data retrieval or commit a proposal.

The optional accounting tests use a separate disposable PostgreSQL database with a distinct migration owner and restricted runtime identity. The accounting schema lives in [backend/sql](backend/sql), separately from workspace migrations. Use fixture transport for local evaluation. Keep provider credentials outside browser builds, test logs and shared source. [Evaluation methodology](AI_EVALUATION.md)
