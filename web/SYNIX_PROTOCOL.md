# Synix source retrieval and execution receipts

The ordinary Web route establishes the browser session, owned Cloud Vault, Full Mode, source grants, selected revisions, and simulated provider consent before preparing a request. The connected evaluator sends that exact source selection through the official MCP Python SDK. A request-local server exposes one read tool for the admitted context. The client discovers and calls the tool with framed JSON-RPC over MCP Streamable HTTP 2026-07-28. The private ASGI transport opens no socket. The tool reads the same policy-controlled records using the same restricted database transaction.

```mermaid
flowchart LR
  A["Protected workspace request"] --> B["Validate Vault, session, grants and consent"]
  B --> C["Private MCP client and source server"]
  C --> D["Re-read the selected records and check revisions"]
  D --> E["Reserve operation and commit pending receipt"]
  E --> F["Simulated OpenAI Responses"]
  F --> G["Revalidate authority and publish cited answer"]
  G --> H["Review and approve each durable action"]
```

The tool accepts only the exact ordered IDs selected for the operation. Its client is built by the application inside a private in-memory channel. The client identity in protocol metadata is descriptive. The operation-bound authorization closure controls access. Model output has no influence on the client lifecycle or the authorized search boundary. MCP data is treated as source text inside the prompt. The tool cannot access files or network hosts, and it performs no user-data writes. The server package has no externally callable Web route.

The answer receipt reports the tool name, negotiated revision, authorized source count, and elapsed milliseconds. A fixture-backed answer is still labeled simulated. The client/server exchange itself is real. Browser display depends on the same current-evidence checks as citations. Prior answers can have an empty execution receipt.

The private server also exposes one internal JSON resource at `synapse://context/selected-sources`. Discovery returns the resource descriptor without record names or identifiers. Reading uses the same exact source selection and revision check as the tool. Both listing and reading are private with zero cache lifetime. The compatible-client protocol tests exercise resource discovery, authorized reads and revocation during a read. The browser evaluator continues to use its existing tool flow. [MCP cache semantics](https://py.sdk.modelcontextprotocol.io/client/caching/)

The MCP evaluator also supports a separate read-only Calendar tool. It accepts the exact snapshot revision from the user-reviewed preview. The existing Calendar grant, owned Cloud Vault, session, Full Mode, provider consent, exclusion rules and Calendar write fence govern the read. The tool returns only eligible titles and times needed for scheduling. It caps the compact ASCII JSON payload at 576,000 bytes before protocol framing and applies the existing occurrence limit. The separate provider input limit remains 96,000 UTF-8 bytes. The answer reports the number of eligible occurrences, including zero when appropriate. This count describes the admitted projection. It does not expose excluded-record counts or imply availability. Proposed time blocks go through the existing individual review and commit. The focused browser scenario exercises a real framed read, approval, original-operation recovery, and revocation.

The private exchange suppresses transport SDK log records in the request and its child tasks. Debug logs and validation exceptions can contain frames with protected source identifiers or content. Other tasks retain their logging. Re-run the protocol logging regression when changing the SDK or transport.

## Local qualification

Use the disposable setup and optional protocol dependencies in [Local setup](SETUP.md). The protected calendar case adds a separate ordinary synthetic session and exercises the real browser receipt, an individually approved write, receipt recovery and revocation. The selected-source and Calendar tools remain private to the evaluator, with no outbound provider traffic in the fixture.

Native desktop remains a separate MCP boundary. External Web MCP would require an independent identity, client grants and owner approval.
