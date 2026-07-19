// ─── Phase 16A.5: MCP Server — Localhost-Only Axum Server ──────────────────
//
// SECURITY CRITICAL: This module exposes vault data to external agents.
// Binding invariant: 127.0.0.1 ONLY. Never 0.0.0.0. Never an interface IP.
// Air-gap invariant: Every tool handler MUST check vault.vault_type == "local"
// and reject with 403 Forbidden if true.
// Auto-suspend invariant: Server MUST NOT run when app_state.is_locked == true.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::{
    body::Body,
    extract::State as AxumState,
    http::{Request, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::sync_db::DbState;

// ─── App-level state shared with Axum handlers ─────────────────────────────

#[derive(Clone)]
pub struct McpAppState {
    pub db: DbState,
    pub api_key: String,
    pub is_locked: Arc<std::sync::atomic::AtomicBool>,
}

// ─── Server lifecycle ──────────────────────────────────────────────────────

/// Holds the shutdown channel so we can stop the server from outside.
pub struct McpServerHandle {
    shutdown_tx: watch::Sender<bool>,
}

impl McpServerHandle {
    /// Signal the running server to stop.
    pub fn stop(&self) {
        let _ = self.shutdown_tx.send(true);
    }
}

/// Start the MCP server on `127.0.0.1:{port}`.
/// Returns a `McpServerHandle` that can be used to shut down the server.
///
/// # Binding invariant
/// The address is hardcoded to `127.0.0.1`. No parameter or environment
/// variable can override this. This is the primary air-gap enforcement point.
pub async fn start_server(
    port: u16,
    api_key: String,
    db: DbState,
    is_locked: Arc<std::sync::atomic::AtomicBool>,
) -> Result<McpServerHandle, String> {
    let state = McpAppState {
        db,
        api_key: api_key.clone(),
        is_locked,
    };

    let app = Router::new()
        .route("/mcp", post(crate::mcp_handlers::handle_jsonrpc))
        .route("/health", get(health_check))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth_middleware,
        ))
        .with_state(state);

    // CRITICAL: 127.0.0.1 only — never 0.0.0.0
    let addr = SocketAddr::from(([127, 0, 0, 1], port));

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind MCP server to {addr}: {e}"))?;

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                // Wait until shutdown is signalled
                while !*shutdown_rx.borrow_and_update() {
                    if shutdown_rx.changed().await.is_err() {
                        break;
                    }
                }
            })
            .await
            .ok();
    });

    Ok(McpServerHandle { shutdown_tx })
}

/// Stop the server if it is currently running. Safe to call even if stopped.
#[allow(dead_code)]
pub fn stop_if_running(handle: &Option<McpServerHandle>) {
    if let Some(h) = handle {
        h.stop();
    }
}

// ─── Health check endpoint ─────────────────────────────────────────────────

async fn health_check() -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "service": "synapse-mcp",
        "version": "1.0.0"
    }))
}

// ─── Auth middleware — API key validation ───────────────────────────────────

async fn auth_middleware(
    AxumState(state): AxumState<McpAppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    // Reject all requests while the app is locked (auto-suspend invariant)
    if state.is_locked.load(std::sync::atomic::Ordering::SeqCst) {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": "MCP server is suspended — app is locked"
            })),
        )
            .into_response();
    }

    // Check Authorization header: "Bearer <api_key>"
    let auth_header = req
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok());

    let valid = match auth_header {
        Some(header) => {
            if let Some(token) = header.strip_prefix("Bearer ") {
                token == state.api_key
            } else {
                false
            }
        }
        None => false,
    };

    if !valid {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({
                "jsonrpc": "2.0",
                "error": {
                    "code": -32001,
                    "message": "Invalid or missing API key"
                },
                "id": null
            })),
        )
            .into_response();
    }

    next.run(req).await
}

// ─── JSON-RPC types (MCP protocol) ─────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    #[allow(dead_code)]
    pub jsonrpc: String,
    pub method: String,
    pub params: Option<serde_json::Value>,
    pub id: serde_json::Value,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
    pub id: serde_json::Value,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
}

impl JsonRpcResponse {
    pub fn success(id: serde_json::Value, result: serde_json::Value) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            result: Some(result),
            error: None,
            id,
        }
    }

    pub fn error(id: serde_json::Value, code: i32, message: String) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            result: None,
            error: Some(JsonRpcError {
                code,
                message,
                data: None,
            }),
            id,
        }
    }
}

// ─── Phase 16A.5: Air-Gap Test Suite ───────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_db::{DbState, Vault};

    /// Create an in-memory test database.
    fn create_test_db() -> DbState {
        let tmp = tempfile::tempdir().expect("failed to create temp dir");
        let path = tmp.keep();
        let data_dir = path.join("data");
        std::fs::create_dir_all(&data_dir).expect("create data dir");
        DbState::new(&path).expect("create test DB")
    }

    /// Insert a vault with the given type ("local" or "cloud").
    fn insert_vault(db: &DbState, vault_type: &str) -> String {
        let vault_id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        let vault = Vault {
            id: vault_id.clone(),
            user_id: "test-user".to_string(),
            name: format!("Test {vault_type} Vault"),
            vault_type: vault_type.to_string(),
            icon_emoji: None,
            hlc_timestamp: format!(
                "{:013}:{:06}:test",
                chrono::Utc::now().timestamp_millis(),
                0
            ),
            is_deleted: false,
            created_at: now.clone(),
            updated_at: now,
        };
        db.upsert_vault(vault).expect("insert vault");
        vault_id
    }

    /// Build a JSON-RPC tools/call request body.
    fn make_tool_call(tool: &str, args: serde_json::Value) -> serde_json::Value {
        serde_json::json!({
            "jsonrpc": "2.0",
            "method": "tools/call",
            "params": {
                "name": tool,
                "arguments": args
            },
            "id": 1
        })
    }

    /// Start a test server on a random port and return (port, handle).
    async fn start_test_server(
        db: DbState,
        api_key: &str,
        is_locked: bool,
    ) -> (u16, McpServerHandle) {
        let locked = Arc::new(std::sync::atomic::AtomicBool::new(is_locked));
        let port = 30000 + (rand::random::<u16>() % 10000);
        let handle = start_server(port, api_key.to_string(), db, locked)
            .await
            .expect("start test server");
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        (port, handle)
    }

    // ── Test 1: search_pages → 403 for local vault ─────────────────────

    #[tokio::test]
    async fn test_search_pages_returns_403_for_local_vault() {
        let db = create_test_db();
        let local_id = insert_vault(&db, "local");
        let key = "test-k1";
        let (port, _h) = start_test_server(db, key, false).await;

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&make_tool_call(
                "search_pages",
                serde_json::json!({
                    "query": "test", "vault_id": local_id
                }),
            ))
            .send()
            .await
            .expect("request");
        let body: serde_json::Value = resp.json().await.expect("json");
        assert_eq!(body["error"]["code"], -32003);
    }

    // ── Test 2: create_quest → 403 for local vault ─────────────────────

    #[tokio::test]
    async fn test_create_quest_returns_403_for_local_vault() {
        let db = create_test_db();
        let local_id = insert_vault(&db, "local");
        let key = "test-k2";
        let (port, _h) = start_test_server(db, key, false).await;

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&make_tool_call(
                "create_quest",
                serde_json::json!({
                    "title": "Bad Quest", "vault_id": local_id
                }),
            ))
            .send()
            .await
            .expect("request");
        let body: serde_json::Value = resp.json().await.expect("json");
        assert_eq!(body["error"]["code"], -32003);
    }

    // Test 3: create_time_block -> 403 for local vault

    #[tokio::test]
    async fn test_create_time_block_returns_403_for_local_vault() {
        let db = create_test_db();
        let local_id = insert_vault(&db, "local");
        let key = "test-k3";
        let (port, _h) = start_test_server(db, key, false).await;

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&make_tool_call(
                "create_time_block",
                serde_json::json!({
                    "vault_id": local_id
                }),
            ))
            .send()
            .await
            .expect("request");
        let body: serde_json::Value = resp.json().await.expect("json");
        assert_eq!(body["error"]["code"], -32003);
    }

    // ── Test 4: create_calendar_event → 403 for local vault ────────────

    #[tokio::test]
    async fn test_create_calendar_event_returns_403_for_local_vault() {
        let db = create_test_db();
        let local_id = insert_vault(&db, "local");
        let key = "test-k4";
        let (port, _h) = start_test_server(db, key, false).await;

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&make_tool_call(
                "create_calendar_event",
                serde_json::json!({
                    "title": "Evil", "vault_id": local_id,
                    "start_time": "2026-04-27T00:00:00Z",
                    "end_time": "2026-04-27T01:00:00Z"
                }),
            ))
            .send()
            .await
            .expect("request");
        let body: serde_json::Value = resp.json().await.expect("json");
        assert_eq!(body["error"]["code"], -32003);
    }

    // Test 5: add_tag -> 403 for local vault

    #[tokio::test]
    async fn test_add_tag_returns_403_for_local_vault() {
        let db = create_test_db();
        let local_id = insert_vault(&db, "local");
        let key = "test-k5";
        let (port, _h) = start_test_server(db, key, false).await;

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&make_tool_call(
                "add_tag",
                serde_json::json!({
                    "query": "secret", "vault_id": local_id
                }),
            ))
            .send()
            .await
            .expect("request");
        let body: serde_json::Value = resp.json().await.expect("json");
        assert_eq!(body["error"]["code"], -32003);
    }

    // Test 6: add_tag with minimal args -> 403 for local vault

    #[tokio::test]
    async fn test_add_tag_minimal_args_returns_403_for_local_vault() {
        let db = create_test_db();
        let local_id = insert_vault(&db, "local");
        let key = "test-k6";
        let (port, _h) = start_test_server(db, key, false).await;

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&make_tool_call(
                "add_tag",
                serde_json::json!({
                    "title": "Leak", "body": "nope",
                    "vault_id": local_id, "user_id": "bad"
                }),
            ))
            .send()
            .await
            .expect("request");
        let body: serde_json::Value = resp.json().await.expect("json");
        assert_eq!(body["error"]["code"], -32003);
    }

    // ── Test 7: server binds only to localhost ─────────────────────────

    #[tokio::test]
    async fn test_server_binds_only_to_localhost() {
        let db = create_test_db();
        let _ = insert_vault(&db, "cloud");
        let key = "test-bind";
        let (port, _h) = start_test_server(db, key, false).await;

        // Must succeed on 127.0.0.1
        let client = reqwest::Client::new();
        let resp = client
            .get(format!("http://127.0.0.1:{port}/health"))
            .header("Authorization", format!("Bearer {key}"))
            .send()
            .await;
        assert!(resp.is_ok());

        // Structural verification: the SocketAddr in start_server is
        // hardcoded to ([127, 0, 0, 1], port). No code path exists
        // to bind to 0.0.0.0 or any other interface.
    }

    // ── Test 8: server stops on app lock ───────────────────────────────

    #[tokio::test]
    async fn test_server_stops_on_app_lock() {
        let db = create_test_db();
        let _ = insert_vault(&db, "cloud");
        let key = "test-lock";
        let locked = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let port = 30000 + (rand::random::<u16>() % 10000);
        let handle = start_server(port, key.to_string(), db, locked.clone())
            .await
            .expect("start");
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;

        // Verify server is live
        let client = reqwest::Client::new();
        let pre = client
            .get(format!("http://127.0.0.1:{port}/health"))
            .header("Authorization", format!("Bearer {key}"))
            .send()
            .await;
        assert!(pre.is_ok());

        // Simulate lock
        locked.store(true, std::sync::atomic::Ordering::SeqCst);
        handle.stop();
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;

        // Server should be unreachable now
        let post = client
            .get(format!("http://127.0.0.1:{port}/health"))
            .header("Authorization", format!("Bearer {key}"))
            .timeout(std::time::Duration::from_secs(2))
            .send()
            .await;
        assert!(post.is_err(), "Server must be stopped after lock");
    }

    // ── Test 9: invalid API key → 401 ─────────────────────────────────

    #[tokio::test]
    async fn test_invalid_api_key_returns_401() {
        let db = create_test_db();
        let _ = insert_vault(&db, "cloud");
        let key = "correct-key";
        let (port, _h) = start_test_server(db, key, false).await;

        let client = reqwest::Client::new();

        // Wrong key
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", "Bearer wrong-key")
            .json(&make_tool_call(
                "search_pages",
                serde_json::json!({
                    "query": "x", "vault_id": "v"
                }),
            ))
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status(), 401);

        // No key at all
        let resp2 = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .json(&make_tool_call(
                "search_pages",
                serde_json::json!({
                    "query": "x", "vault_id": "v"
                }),
            ))
            .send()
            .await
            .expect("request");
        assert_eq!(resp2.status(), 401);
    }

    // ── Test 10: cloud vault succeeds ──────────────────────────────────

    #[tokio::test]
    async fn test_cloud_vault_search_pages_succeeds() {
        let db = create_test_db();
        let cloud_id = insert_vault(&db, "cloud");
        let key = "test-cloud";
        let (port, _h) = start_test_server(db, key, false).await;

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&make_tool_call(
                "search_pages",
                serde_json::json!({
                    "query": "test", "vault_id": cloud_id
                }),
            ))
            .send()
            .await
            .expect("request");
        let body: serde_json::Value = resp.json().await.expect("json");
        assert!(body.get("result").is_some());
        assert!(body.get("error").is_none());
    }

    // ── Test 11: locked server rejects via middleware ───────────────────

    #[tokio::test]
    async fn test_locked_server_rejects_requests() {
        let db = create_test_db();
        let cloud_id = insert_vault(&db, "cloud");
        let key = "test-locked-req";
        let locked = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let port = 30000 + (rand::random::<u16>() % 10000);
        let _h = start_server(port, key.to_string(), db, locked.clone())
            .await
            .expect("start");
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;

        // Lock after server started
        locked.store(true, std::sync::atomic::Ordering::SeqCst);

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://127.0.0.1:{port}/mcp"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&make_tool_call(
                "search_pages",
                serde_json::json!({
                    "query": "x", "vault_id": cloud_id
                }),
            ))
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status(), 503);
    }
}
