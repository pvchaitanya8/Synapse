# Synix evaluation

The synthetic Spectroscopy lab workflow separates three questions. Did Synapse select the authorized context, did the provider answer conform to the declared contract, and did an approved action persist once? Each case uses synthetic input and has its own acceptance check.

| Case | Pass condition | Reproduction |
| --- | --- | --- |
| Scoped research retrieval | The answer cites the selected Page or Collection record and the expected current revision. Unselected records and excluded derivatives stay out of the provider request. | `test_synix_scope.py` and the connected browser evaluator |
| Typed output | The adapter rejects invalid payloads, oversized responses, invalid statuses, and duplicate fields. It requests the strict structured-output schema and avoids redirects and retries. | `test_openai_responses_protocol.py` |
| MCP wire and denial | A compatible client exchanges JSON-RPC discovery, tool list and invocation over private Streamable HTTP. Nonselected IDs, invalid arguments, revoked access and invalidated results yield no source content. | `test_synix_mcp_protocol.py` |
| Operation admission | A denied retrieval sends no provider request and leaves the original operation unrecorded. An explicitly retried operation can complete after source access verifies. | `test_synix_scope.py::test_framed_mcp_denial_leaves_the_exact_operation_unrecorded` |
| Individual review | The accepted edited Quest persists and opens from Chrono. A sibling dismissal does not create another Quest. The Dashboard counts the reviewed write. | `test_synix_connected_quest.py` and the connected browser evaluator |
| Receipt and replay | A time block with a lost acknowledgment is reconciled through the original operation. Review never creates a duplicate. | `test_synix_connected_schedule.py` and the Calendar browser diagnostic |
| Retired dispatch | Mode change, expired access, sign-out, or revoked consent prevents a delayed answer from returning protected context to a retired view. | `test_synix_scope.py` and the connected Synix browser checks |

The fixture provider returns known structured outputs so these cases can test the application's correctness. The invalid-output and unauthorized-action cases exercise server controls. They do not measure a live model's semantic accuracy, tool-choice quality, prompt-injection resistance, or actual token usage.

The separate synthetic evaluation ledger also tests exact input quotes, duplicate admission, uncertain charges, and revoked approval using deterministic transport. [Evaluation limits](AI_EXECUTION_DECISIONS.md)

The [versioned synthetic corpus](backend/tests/fixtures/synix_evaluation_cases.json) exercises seven application scenarios, including withheld and unselected context, invalid citations, untrusted retrieved instructions, and individual action review. Run python -B -m pytest -q backend/tests/test_synix_evaluation_matrix.py --junitxml=synthetic-evaluation.xml in the disposable runtime described below. Report the observed case outcomes and transport durations from the generated report. The adapter suite separately exercises bounded streamed Responses parsing and cancellation. Model answers and usage in these lanes are fixture inputs.

## Reproduce and report

1. Use a clean revision, a disposable Python environment, and the optional SDK pins for MCP checks.
2. Run the selected evaluator and focused browser lanes following the [local PostgreSQL 18 setup](SETUP.md). Include the migration and restricted-role receipts. Record skipped cases separately.
3. Report status by case with source revision, runner/receipt identifier, SDK and model mode, setup stage, actual test counts, and the observed outcome. Preserve generated browser evidence after synthetic safeguards have been checked.
4. Report transport time independently from model inference. The receipt records the time for one discovery/list/read exchange. A single sample shows where timing comes from. A useful distribution requires repeated trials on the same source and environment.

The local evaluator records actual transport time and pass counts for its source revision. Keep single-exchange observations separate from reliable latency distributions.

Any independently authorized live-model evaluation should include held-out evidence and explicit insufficient-context and untrusted-instruction cases. Record per-case citation correctness, groundedness review, typed proposal correctness, refusal versus denial, repeated side effects, latency, and actual provider usage. Keep generated text, source data and credentials outside shared receipts. [Provider consent and budget](AI_EXECUTION_DECISIONS.md)
