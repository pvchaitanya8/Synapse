// ─── Phase 16A.5: MCP Air-Gap Test Reference ──────────────────────────────
//
// The air-gap tests live as #[cfg(test)] unit tests inside
// `src/mcp_server.rs` (11 tests). Run them with:
//
//   cargo test --features default -- mcp_server::tests
//
// Tests implemented:
//
//  1. test_search_pages_returns_403_for_local_vault
//  2. test_create_quest_returns_403_for_local_vault
//  3. test_get_knowledge_graph_returns_403_for_local_vault
//  4. test_create_calendar_event_returns_403_for_local_vault
//  5. test_search_captures_returns_403_for_local_vault
//  6. test_create_capture_returns_403_for_local_vault
//  7. test_server_binds_only_to_localhost
//  8. test_server_stops_on_app_lock
//  9. test_invalid_api_key_returns_401
// 10. test_cloud_vault_search_pages_succeeds
// 11. test_locked_server_rejects_requests
//
// Each test:
// - Spins up a real Axum server on a random localhost port
// - Creates an in-memory SQLite DB with test vaults
// - Exercises the full HTTP request path (auth → dispatch → air-gap check)
// - Asserts the correct HTTP status / JSON-RPC error code
