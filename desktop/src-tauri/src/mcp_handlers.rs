// ─── Phase 16A.5: MCP Handlers — JSON-RPC Tool Dispatch ────────────────────
//
// Defence-in-depth: Every tool handler independently checks vault.vault_type.
// A "local" vault MUST be rejected with a 403-equivalent JSON-RPC error.
// Adding a new tool without the local-vault check is a security violation.

use axum::{extract::State as AxumState, Json};

use crate::mcp_server::{JsonRpcRequest, JsonRpcResponse, McpAppState};
use crate::sync_db::{DbState, Page};
use crate::tool_schemas::{
    self, TOOL_ADD_TAG, TOOL_CREATE_CALENDAR_EVENT, TOOL_CREATE_CAPTURE,
    TOOL_CREATE_KNOWLEDGE_GRAPH_LINK, TOOL_CREATE_QUEST, TOOL_CREATE_TIME_BLOCK,
    TOOL_SEARCH_CALENDAR, TOOL_SEARCH_CAPTURES, TOOL_SEARCH_KNOWLEDGE_GRAPH, TOOL_SEARCH_PAGES,
    TOOL_SEARCH_QUESTS,
};

/// MCP error codes (JSON-RPC spec + MCP extensions)
const ERR_METHOD_NOT_FOUND: i32 = -32601;
const ERR_INVALID_PARAMS: i32 = -32602;
const ERR_FORBIDDEN: i32 = -32003;
const ERR_INTERNAL: i32 = -32603;

// ─── JSON-RPC dispatcher ───────────────────────────────────────────────────

pub async fn handle_jsonrpc(
    AxumState(state): AxumState<McpAppState>,
    Json(req): Json<JsonRpcRequest>,
) -> Json<JsonRpcResponse> {
    let result = match req.method.as_str() {
        "tools/list" => handle_tools_list(&req),
        "tools/call" => handle_tools_call(&state.db, &req),
        _ => JsonRpcResponse::error(
            req.id.clone(),
            ERR_METHOD_NOT_FOUND,
            format!("Unknown method: {}", req.method),
        ),
    };
    Json(result)
}

// ─── tools/list — Advertise available MCP tools ────────────────────────────

fn handle_tools_list(req: &JsonRpcRequest) -> JsonRpcResponse {
    let tools = serde_json::json!({
        "tools": tool_schemas::get_mcp_tools()
    });
    JsonRpcResponse::success(req.id.clone(), tools)
}

// ─── tools/call — Dispatch tool execution ──────────────────────────────────

fn handle_tools_call(db: &DbState, req: &JsonRpcRequest) -> JsonRpcResponse {
    let params = match &req.params {
        Some(p) => p,
        None => {
            return JsonRpcResponse::error(
                req.id.clone(),
                ERR_INVALID_PARAMS,
                "Missing params".to_string(),
            )
        }
    };

    let tool_name = match params.get("name").and_then(|v| v.as_str()) {
        Some(n) => n,
        None => {
            return JsonRpcResponse::error(
                req.id.clone(),
                ERR_INVALID_PARAMS,
                "Missing tool name in params.name".to_string(),
            )
        }
    };

    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or(serde_json::json!({}));

    match tool_name {
        TOOL_SEARCH_PAGES => exec_search_pages(db, &arguments, &req.id),
        TOOL_SEARCH_QUESTS => exec_search_quests(db, &arguments, &req.id),
        TOOL_SEARCH_CAPTURES => exec_search_captures(db, &arguments, &req.id),
        TOOL_SEARCH_CALENDAR => exec_search_calendar(db, &arguments, &req.id),
        TOOL_SEARCH_KNOWLEDGE_GRAPH => exec_search_knowledge_graph(db, &arguments, &req.id),
        TOOL_CREATE_QUEST => {
            reject_durable_write_without_review(db, &arguments, &req.id, TOOL_CREATE_QUEST)
        }
        TOOL_CREATE_TIME_BLOCK => {
            reject_durable_write_without_review(db, &arguments, &req.id, TOOL_CREATE_TIME_BLOCK)
        }
        TOOL_CREATE_CALENDAR_EVENT => {
            reject_durable_write_without_review(db, &arguments, &req.id, TOOL_CREATE_CALENDAR_EVENT)
        }
        TOOL_ADD_TAG => reject_durable_write_without_review(db, &arguments, &req.id, TOOL_ADD_TAG),
        TOOL_CREATE_CAPTURE => {
            reject_durable_write_without_review(db, &arguments, &req.id, TOOL_CREATE_CAPTURE)
        }
        TOOL_CREATE_KNOWLEDGE_GRAPH_LINK => reject_durable_write_without_review(
            db,
            &arguments,
            &req.id,
            TOOL_CREATE_KNOWLEDGE_GRAPH_LINK,
        ),
        _ => JsonRpcResponse::error(
            req.id.clone(),
            ERR_METHOD_NOT_FOUND,
            format!("Unknown tool: {tool_name}"),
        ),
    }
}

fn reject_durable_write_without_review(
    db: &DbState,
    args: &serde_json::Value,
    id: &serde_json::Value,
    tool_name: &str,
) -> JsonRpcResponse {
    let vault_id = match args.get("vault_id").and_then(|v| v.as_str()) {
        Some(v) => v,
        None => {
            return JsonRpcResponse::error(
                id.clone(),
                ERR_INVALID_PARAMS,
                "Missing required parameter: vault_id".to_string(),
            )
        }
    };

    // AIR-GAP CHECK
    if let Err(resp) = assert_not_local_vault(db, vault_id, id) {
        return resp;
    }

    JsonRpcResponse::error(
        id.clone(),
        ERR_FORBIDDEN,
        format!(
            "{tool_name} requires ToolReviewDraft approval before a durable write can run. Use the desktop Synix approval flow."
        ),
    )
}

// ─── Air-gap guard — per-tool vault type check ─────────────────────────────

/// Returns `Err(JsonRpcResponse)` if the vault is local-only.
/// This is the defence-in-depth check — called by EVERY tool handler.
fn assert_not_local_vault(
    db: &DbState,
    vault_id: &str,
    request_id: &serde_json::Value,
) -> Result<(), JsonRpcResponse> {
    let vault = db
        .get_vault_by_id_including_deleted(vault_id)
        .map_err(|e| {
            JsonRpcResponse::error(
                request_id.clone(),
                ERR_INTERNAL,
                format!("Failed to query vaults: {e}"),
            )
        })?;

    match vault {
        Some(ref v) if v.is_deleted => Err(JsonRpcResponse::error(
            request_id.clone(),
            ERR_FORBIDDEN,
            "Deleted vault access denied".to_string(),
        )),
        Some(ref v) if v.vault_type == "local" => Err(JsonRpcResponse::error(
            request_id.clone(),
            ERR_FORBIDDEN,
            "Local vault access denied".to_string(),
        )),
        Some(_) => Ok(()),
        None => Err(JsonRpcResponse::error(
            request_id.clone(),
            ERR_INVALID_PARAMS,
            format!("Vault not found: {vault_id}"),
        )),
    }
}

// ─── Tool implementations ──────────────────────────────────────────────────

fn exec_search_pages(
    db: &DbState,
    args: &serde_json::Value,
    id: &serde_json::Value,
) -> JsonRpcResponse {
    let vault_id = match args.get("vault_id").and_then(|v| v.as_str()) {
        Some(v) => v,
        None => {
            return JsonRpcResponse::error(
                id.clone(),
                ERR_INVALID_PARAMS,
                "Missing required parameter: vault_id".to_string(),
            )
        }
    };

    // AIR-GAP CHECK
    if let Err(resp) = assert_not_local_vault(db, vault_id, id) {
        return resp;
    }

    let query = match args.get("query").and_then(|v| v.as_str()) {
        Some(q) => q,
        None => {
            return JsonRpcResponse::error(
                id.clone(),
                ERR_INVALID_PARAMS,
                "Missing required parameter: query".to_string(),
            )
        }
    };

    match db.search_pages_by_title(vault_id, query, 20) {
        Ok(pages) => {
            let filtered: Vec<_> = filter_searchable_pages(pages, query, 20)
                .into_iter()
                .take(20)
                .map(|p| {
                    serde_json::json!({
                        "id": p.id,
                        "title": p.title,
                        "vault_id": p.vault_id,
                        "updated_at": p.updated_at,
                    })
                })
                .collect();
            JsonRpcResponse::success(
                id.clone(),
                serde_json::json!({
                    "content": [{
                        "type": "text",
                        "text": serde_json::to_string_pretty(&filtered).unwrap_or_default()
                    }]
                }),
            )
        }
        Err(e) => JsonRpcResponse::error(id.clone(), ERR_INTERNAL, format!("Search failed: {e}")),
    }
}

fn exec_search_quests(
    db: &DbState,
    args: &serde_json::Value,
    id: &serde_json::Value,
) -> JsonRpcResponse {
    let Some((vault_id, query)) = read_search_args(args, id) else {
        return JsonRpcResponse::error(
            id.clone(),
            ERR_INVALID_PARAMS,
            "Missing required parameter: vault_id or query".to_string(),
        );
    };
    if let Err(resp) = assert_not_local_vault(db, vault_id, id) {
        return resp;
    }

    match db.get_quests_by_vault(vault_id) {
        Ok(quests) => {
            let normalized = query.to_lowercase();
            let filtered: Vec<_> = quests
                .into_iter()
                .filter(|quest| !quest.exclude_from_ai)
                .filter(|quest| {
                    contains_query(&quest.title, &normalized)
                        || option_contains_query(&quest.description, &normalized)
                        || option_contains_query(&quest.category, &normalized)
                        || contains_query(&quest.status, &normalized)
                        || contains_query(&quest.priority, &normalized)
                })
                .take(20)
                .map(|quest| {
                    serde_json::json!({
                        "id": quest.id,
                        "title": quest.title,
                        "status": quest.status,
                        "priority": quest.priority,
                        "due_date": quest.due_date,
                        "category": quest.category,
                        "updated_at": quest.updated_at,
                    })
                })
                .collect();
            JsonRpcResponse::success(id.clone(), text_result(filtered))
        }
        Err(e) => JsonRpcResponse::error(id.clone(), ERR_INTERNAL, format!("Search failed: {e}")),
    }
}

fn exec_search_captures(
    db: &DbState,
    args: &serde_json::Value,
    id: &serde_json::Value,
) -> JsonRpcResponse {
    let Some((vault_id, query)) = read_search_args(args, id) else {
        return JsonRpcResponse::error(
            id.clone(),
            ERR_INVALID_PARAMS,
            "Missing required parameter: vault_id or query".to_string(),
        );
    };
    if let Err(resp) = assert_not_local_vault(db, vault_id, id) {
        return resp;
    }

    match db.get_capture_items_by_vault(vault_id) {
        Ok(items) => {
            let normalized = query.to_lowercase();
            let filtered: Vec<_> = items
                .into_iter()
                .filter(|item| {
                    contains_query(&item.title, &normalized)
                        || contains_query(&item.body, &normalized)
                        || option_contains_query(&item.audio_transcription, &normalized)
                })
                .take(20)
                .map(|item| {
                    serde_json::json!({
                        "id": item.id,
                        "title": item.title,
                        "body": item.body,
                        "source": item.source,
                        "is_triaged": item.is_triaged,
                        "updated_at": item.updated_at,
                    })
                })
                .collect();
            JsonRpcResponse::success(id.clone(), text_result(filtered))
        }
        Err(e) => JsonRpcResponse::error(id.clone(), ERR_INTERNAL, format!("Search failed: {e}")),
    }
}

fn exec_search_calendar(
    db: &DbState,
    args: &serde_json::Value,
    id: &serde_json::Value,
) -> JsonRpcResponse {
    let Some((vault_id, query)) = read_search_args(args, id) else {
        return JsonRpcResponse::error(
            id.clone(),
            ERR_INVALID_PARAMS,
            "Missing required parameter: vault_id or query".to_string(),
        );
    };
    if let Err(resp) = assert_not_local_vault(db, vault_id, id) {
        return resp;
    }

    match db.get_calendar_events_by_vault(vault_id) {
        Ok(events) => {
            let normalized = query.to_lowercase();
            let filtered: Vec<_> = events
                .into_iter()
                .filter(|event| !event.exclude_from_ai)
                .filter(|event| {
                    contains_query(&event.title, &normalized)
                        || option_contains_query(&event.description, &normalized)
                        || option_contains_query(&event.location, &normalized)
                })
                .take(20)
                .map(|event| {
                    serde_json::json!({
                        "id": event.id,
                        "title": event.title,
                        "start_time": event.start_time,
                        "end_time": event.end_time,
                        "location": event.location,
                        "updated_at": event.updated_at,
                    })
                })
                .collect();
            JsonRpcResponse::success(id.clone(), text_result(filtered))
        }
        Err(e) => JsonRpcResponse::error(id.clone(), ERR_INTERNAL, format!("Search failed: {e}")),
    }
}

fn exec_search_knowledge_graph(
    db: &DbState,
    args: &serde_json::Value,
    id: &serde_json::Value,
) -> JsonRpcResponse {
    let Some((vault_id, query)) = read_search_args(args, id) else {
        return JsonRpcResponse::error(
            id.clone(),
            ERR_INVALID_PARAMS,
            "Missing required parameter: vault_id or query".to_string(),
        );
    };
    if let Err(resp) = assert_not_local_vault(db, vault_id, id) {
        return resp;
    }

    match db.get_edges_by_vault(vault_id) {
        Ok(edges) => {
            let normalized = query.to_lowercase();
            let filtered: Vec<_> = edges
                .into_iter()
                .filter(|edge| {
                    contains_query(&edge.source_entity_type, &normalized)
                        || contains_query(&edge.source_entity_id, &normalized)
                        || contains_query(&edge.target_entity_type, &normalized)
                        || contains_query(&edge.target_entity_id, &normalized)
                        || contains_query(&edge.edge_type, &normalized)
                        || option_contains_query(&edge.notes, &normalized)
                })
                .take(20)
                .map(|edge| {
                    serde_json::json!({
                        "id": edge.id,
                        "source_entity_type": edge.source_entity_type,
                        "source_entity_id": edge.source_entity_id,
                        "target_entity_type": edge.target_entity_type,
                        "target_entity_id": edge.target_entity_id,
                        "edge_type": edge.edge_type,
                        "notes": edge.notes,
                        "updated_at": edge.updated_at,
                    })
                })
                .collect();
            JsonRpcResponse::success(id.clone(), text_result(filtered))
        }
        Err(e) => JsonRpcResponse::error(id.clone(), ERR_INTERNAL, format!("Search failed: {e}")),
    }
}

fn filter_searchable_pages(pages: Vec<Page>, query: &str, limit: usize) -> Vec<Page> {
    let normalized_query = query.to_lowercase();
    pages
        .into_iter()
        .filter(|page| !page.exclude_from_ai)
        .filter(|page| page.title.to_lowercase().contains(&normalized_query))
        .take(limit)
        .collect()
}

fn read_search_args<'a>(
    args: &'a serde_json::Value,
    _id: &serde_json::Value,
) -> Option<(&'a str, &'a str)> {
    let vault_id = args.get("vault_id").and_then(|v| v.as_str())?;
    let query = args
        .get("query")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|query| !query.is_empty())?;
    Some((vault_id, query))
}

fn text_result(items: Vec<serde_json::Value>) -> serde_json::Value {
    serde_json::json!({
        "content": [{
            "type": "text",
            "text": serde_json::to_string_pretty(&items).unwrap_or_default()
        }]
    })
}

fn contains_query(value: &str, normalized_query: &str) -> bool {
    value.to_lowercase().contains(normalized_query)
}

fn option_contains_query(value: &Option<String>, normalized_query: &str) -> bool {
    value
        .as_deref()
        .map(|value| contains_query(value, normalized_query))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_db::Vault;
    use tempfile::TempDir;

    fn make_test_db_with_vault(vault_type: &str, is_deleted: bool) -> (TempDir, DbState, String) {
        let dir = TempDir::new().expect("create tempdir");
        std::fs::create_dir_all(dir.path().join("data")).expect("create data dir");
        let db = DbState::new(dir.path()).expect("init DbState");
        let now = chrono::Utc::now().to_rfc3339();
        let vault_id = uuid::Uuid::new_v4().to_string();
        db.upsert_vault(Vault {
            id: vault_id.clone(),
            user_id: "user-1".to_string(),
            name: "Test Vault".to_string(),
            vault_type: vault_type.to_string(),
            icon_emoji: None,
            hlc_timestamp: "0000000000000:000000:test".to_string(),
            is_deleted,
            created_at: now.clone(),
            updated_at: now,
        })
        .expect("upsert vault");
        (dir, db, vault_id)
    }

    #[test]
    fn search_filter_excludes_ai_private_pages() {
        let allowed = Page {
            id: "page-1".to_string(),
            vault_id: "vault-1".to_string(),
            folder_id: None,
            title: "Focus Plan".to_string(),
            icon_emoji: None,
            cover_image_url: None,
            exclude_from_ai: false,
            is_pinned: false,
            word_count: 0,
            hlc_timestamp: "0000000000000:000000:test".to_string(),
            is_deleted: false,
            created_at: "2026-05-19T00:00:00Z".to_string(),
            updated_at: "2026-05-19T00:00:00Z".to_string(),
        };
        let private = Page {
            id: "page-2".to_string(),
            title: "Focus Plan Private".to_string(),
            exclude_from_ai: true,
            ..allowed.clone()
        };

        let results = filter_searchable_pages(vec![private, allowed], "focus", 20);

        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, "page-1");
    }

    #[test]
    fn durable_mcp_writes_require_desktop_review() {
        let (_dir, db, vault_id) = make_test_db_with_vault("cloud", false);
        let response = reject_durable_write_without_review(
            &db,
            &serde_json::json!({ "vault_id": vault_id, "title": "Write release notes" }),
            &serde_json::json!(1),
            TOOL_CREATE_QUEST,
        );

        let error = response.error.expect("write must be denied");
        assert_eq!(error.code, ERR_FORBIDDEN);
        assert!(error.message.contains("ToolReviewDraft approval"));
    }

    #[test]
    fn mcp_guard_rejects_soft_deleted_vaults() {
        let (_dir, db, vault_id) = make_test_db_with_vault("cloud", true);

        let error = assert_not_local_vault(&db, &vault_id, &serde_json::json!(1))
            .expect_err("deleted vault denied")
            .error
            .expect("json-rpc error");

        assert_eq!(error.code, ERR_FORBIDDEN);
        assert_eq!(error.message, "Deleted vault access denied");
    }
}
