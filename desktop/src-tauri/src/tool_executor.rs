use crate::sync_db::{DbState, Page};
use crate::tool_schemas::{
    get_tool_contract, is_allowed_tool_name, ToolCall, ToolContract, ToolResult, ToolReviewDraft,
    ToolSideEffect, TOOL_ADD_TAG, TOOL_CREATE_CALENDAR_EVENT, TOOL_CREATE_CAPTURE,
    TOOL_CREATE_KNOWLEDGE_GRAPH_LINK, TOOL_CREATE_QUEST, TOOL_CREATE_TIME_BLOCK,
    TOOL_SEARCH_CALENDAR, TOOL_SEARCH_CAPTURES, TOOL_SEARCH_KNOWLEDGE_GRAPH, TOOL_SEARCH_PAGES,
    TOOL_SEARCH_QUESTS,
};
use chrono::Utc;
use uuid::Uuid;

/// Attempts to parse a string as a ToolCall JSON.
/// Returns None if the string is not a valid tool call (i.e., it's a normal chat message).
pub fn try_parse_tool_call(content: &str) -> Option<ToolCall> {
    // Try direct parse first
    if let Ok(tc) = serde_json::from_str::<ToolCall>(content.trim()) {
        if is_allowed_tool_name(&tc.tool) {
            return Some(tc);
        }
    }

    // Try to extract JSON from the response if LLM added extra text.
    let trimmed = content.trim();
    if let Some(start) = trimmed.find('{') {
        if let Some(end) = trimmed.rfind('}') {
            let json_slice = &trimmed[start..=end];
            if let Ok(tc) = serde_json::from_str::<ToolCall>(json_slice) {
                if is_allowed_tool_name(&tc.tool) {
                    return Some(tc);
                }
            }
        }
    }

    None
}

/// Execute a parsed tool call against the database.
///
/// Durable writes are intentionally not committed here. S13 requires every
/// durable tool to become a review draft that the desktop UI must approve
/// before it calls the normal write commands.
pub async fn execute_tool(
    db: &DbState,
    tool_call: &ToolCall,
    vault_id: &str,
    _hlc: &str,
) -> ToolResult {
    if let Err(message) = assert_synix_vault_allowed(db, vault_id) {
        return tool_error(message);
    }

    let Some(contract) = get_tool_contract(&tool_call.tool) else {
        return tool_error(format!("Unknown or disallowed tool: {}", tool_call.tool));
    };

    if contract.requires_review && contract.side_effect == ToolSideEffect::DurableWrite {
        return create_review_draft_result(tool_call, vault_id, contract);
    }

    match tool_call.tool.as_str() {
        TOOL_SEARCH_PAGES => execute_search_pages(db, &tool_call.args, vault_id),
        TOOL_SEARCH_QUESTS => execute_search_quests(db, &tool_call.args, vault_id),
        TOOL_SEARCH_CAPTURES => execute_search_captures(db, &tool_call.args, vault_id),
        TOOL_SEARCH_CALENDAR => execute_search_calendar(db, &tool_call.args, vault_id),
        TOOL_SEARCH_KNOWLEDGE_GRAPH => {
            execute_search_knowledge_graph(db, &tool_call.args, vault_id)
        }
        _ => tool_error(format!("Tool requires review: {}", tool_call.tool)),
    }
}

/// Backward-compat alias for callers that previously used non-async execute_tool.
pub async fn execute_tool_async(
    db: &DbState,
    tool_call: &ToolCall,
    vault_id: &str,
    hlc: &str,
) -> ToolResult {
    execute_tool(db, tool_call, vault_id, hlc).await
}

fn create_review_draft_result(
    tool_call: &ToolCall,
    vault_id: &str,
    contract: &ToolContract,
) -> ToolResult {
    if let Err(message) = validate_review_args(&tool_call.tool, &tool_call.args) {
        return tool_error(message);
    }

    ToolResult {
        success: true,
        message: format!("Review required before Synix can run {}.", tool_call.tool),
        created_entity_id: None,
        review_draft: Some(ToolReviewDraft {
            request_id: Uuid::new_v4().to_string(),
            tool_name: tool_call.tool.clone(),
            source: "synix".to_string(),
            vault_id: vault_id.to_string(),
            arguments: tool_call.args.clone(),
            requires_review: contract.requires_review,
            side_effect: contract.side_effect,
            lld8_category: contract.lld8_category.to_string(),
            created_at: Utc::now().to_rfc3339(),
        }),
    }
}

fn validate_review_args(tool_name: &str, args: &serde_json::Value) -> Result<(), String> {
    match tool_name {
        TOOL_CREATE_QUEST => {
            required_non_empty_string(args, "title")?;
        }
        TOOL_CREATE_TIME_BLOCK | TOOL_CREATE_CALENDAR_EVENT => {
            required_non_empty_string(args, "title")?;
            required_non_empty_string(args, "start_time")?;
            required_non_empty_string(args, "end_time")?;
        }
        TOOL_CREATE_CAPTURE => {
            required_non_empty_string(args, "title")?;
        }
        TOOL_CREATE_KNOWLEDGE_GRAPH_LINK => {
            let source_type = required_non_empty_string(args, "source_entity_type")?;
            required_non_empty_string(args, "source_entity_id")?;
            let target_type = required_non_empty_string(args, "target_entity_type")?;
            required_non_empty_string(args, "target_entity_id")?;
            for entity_type in [source_type, target_type] {
                if !matches!(
                    entity_type.as_str(),
                    "page" | "canvas" | "quest" | "calendar_event" | "q_card"
                ) {
                    return Err(
                        "entity type must be page | canvas | quest | calendar_event | q_card"
                            .to_string(),
                    );
                }
            }
        }
        TOOL_ADD_TAG => {
            required_non_empty_string(args, "entity_id")?;
            required_non_empty_string(args, "tag_name")?;
            let entity_type = required_non_empty_string(args, "entity_type")?;
            if !matches!(entity_type.as_str(), "page" | "q_card") {
                return Err("entity_type must be page | q_card".to_string());
            }
        }
        _ => return Err(format!("Unknown or disallowed tool: {}", tool_name)),
    }

    Ok(())
}

fn required_non_empty_string(args: &serde_json::Value, field_name: &str) -> Result<String, String> {
    let value = args
        .get(field_name)
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("Missing required parameter: {}", field_name))?;

    Ok(value.to_string())
}

fn assert_synix_vault_allowed(db: &DbState, vault_id: &str) -> Result<(), String> {
    let vault = db
        .get_vault_by_id_including_deleted(vault_id)
        .map_err(|error| format!("Failed to verify vault privacy: {}", error))?
        .ok_or_else(|| format!("Vault not found: {}", vault_id))?;

    if vault.vault_type == "local" {
        return Err("Local vault access denied for Synix.".to_string());
    }
    if vault.is_deleted {
        return Err("Deleted vault access denied for Synix.".to_string());
    }

    Ok(())
}

fn execute_search_pages(db: &DbState, args: &serde_json::Value, vault_id: &str) -> ToolResult {
    let query = match args.get("query").and_then(|value| value.as_str()) {
        Some(query) if !query.trim().is_empty() => query.trim(),
        _ => return tool_error("Missing required parameter: query"),
    };

    match db.get_pages_by_vault(vault_id) {
        Ok(pages) => {
            let pages = filter_searchable_pages(pages, query, 10);
            if pages.is_empty() {
                ToolResult {
                    success: true,
                    message: format!("No pages found matching \"{}\"", query),
                    created_entity_id: None,
                    review_draft: None,
                }
            } else {
                let list: Vec<String> = pages
                    .iter()
                    .take(10)
                    .map(|page| format!("- {} ({})", page.title, page.id))
                    .collect();
                ToolResult {
                    success: true,
                    message: format!("Found {} pages:\n{}", pages.len(), list.join("\n")),
                    created_entity_id: None,
                    review_draft: None,
                }
            }
        }
        Err(error) => tool_error(format!("Search failed: {}", error)),
    }
}

fn execute_search_quests(db: &DbState, args: &serde_json::Value, vault_id: &str) -> ToolResult {
    let query = match required_query(args) {
        Ok(query) => query,
        Err(message) => return tool_error(message),
    };
    let normalized = query.to_lowercase();

    match db.get_quests_by_vault(vault_id) {
        Ok(quests) => {
            let results: Vec<_> = quests
                .into_iter()
                .filter(|quest| !quest.exclude_from_ai)
                .filter(|quest| {
                    contains_query(&quest.title, &normalized)
                        || option_contains_query(&quest.description, &normalized)
                        || option_contains_query(&quest.category, &normalized)
                        || contains_query(&quest.status, &normalized)
                        || contains_query(&quest.priority, &normalized)
                })
                .take(10)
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
            read_results("quests", query, results)
        }
        Err(error) => tool_error(format!("Quest search failed: {}", error)),
    }
}

fn execute_search_captures(db: &DbState, args: &serde_json::Value, vault_id: &str) -> ToolResult {
    let query = match required_query(args) {
        Ok(query) => query,
        Err(message) => return tool_error(message),
    };
    let normalized = query.to_lowercase();

    match db.get_capture_items_by_vault(vault_id) {
        Ok(items) => {
            let results: Vec<_> = items
                .into_iter()
                .filter(|item| {
                    contains_query(&item.title, &normalized)
                        || contains_query(&item.body, &normalized)
                        || option_contains_query(&item.audio_transcription, &normalized)
                })
                .take(10)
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
            read_results("Q Cards", query, results)
        }
        Err(error) => tool_error(format!("Q Card search failed: {}", error)),
    }
}

fn execute_search_calendar(db: &DbState, args: &serde_json::Value, vault_id: &str) -> ToolResult {
    let query = match required_query(args) {
        Ok(query) => query,
        Err(message) => return tool_error(message),
    };
    let normalized = query.to_lowercase();

    match db.get_calendar_events_by_vault(vault_id) {
        Ok(events) => {
            let results: Vec<_> = events
                .into_iter()
                .filter(|event| !event.exclude_from_ai)
                .filter(|event| {
                    contains_query(&event.title, &normalized)
                        || option_contains_query(&event.description, &normalized)
                        || option_contains_query(&event.location, &normalized)
                })
                .take(10)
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
            read_results("calendar events", query, results)
        }
        Err(error) => tool_error(format!("Calendar search failed: {}", error)),
    }
}

fn execute_search_knowledge_graph(
    db: &DbState,
    args: &serde_json::Value,
    vault_id: &str,
) -> ToolResult {
    let query = match required_query(args) {
        Ok(query) => query,
        Err(message) => return tool_error(message),
    };
    let normalized = query.to_lowercase();

    match db.get_edges_by_vault(vault_id) {
        Ok(edges) => {
            let results: Vec<_> = edges
                .into_iter()
                .filter(|edge| {
                    contains_query(&edge.source_entity_type, &normalized)
                        || contains_query(&edge.source_entity_id, &normalized)
                        || contains_query(&edge.target_entity_type, &normalized)
                        || contains_query(&edge.target_entity_id, &normalized)
                        || contains_query(&edge.edge_type, &normalized)
                        || option_contains_query(&edge.notes, &normalized)
                })
                .take(10)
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
            read_results("graph links", query, results)
        }
        Err(error) => tool_error(format!("Knowledge Graph search failed: {}", error)),
    }
}

fn required_query(args: &serde_json::Value) -> Result<&str, String> {
    args.get("query")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "Missing required parameter: query".to_string())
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

fn read_results(label: &str, query: &str, results: Vec<serde_json::Value>) -> ToolResult {
    let message = if results.is_empty() {
        format!("No {} found matching \"{}\"", label, query)
    } else {
        format!(
            "Found {} {}:\n{}",
            results.len(),
            label,
            serde_json::to_string_pretty(&results).unwrap_or_default()
        )
    };

    ToolResult {
        success: true,
        message,
        created_entity_id: None,
        review_draft: None,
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

fn tool_error(message: impl Into<String>) -> ToolResult {
    ToolResult {
        success: false,
        message: message.into(),
        created_entity_id: None,
        review_draft: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_db::{DbState, Vault};
    use serde_json::json;
    use tempfile::TempDir;

    fn make_test_db_with_vault(vault_type: &str, is_deleted: bool) -> (TempDir, DbState, String) {
        let dir = TempDir::new().expect("create tempdir");
        std::fs::create_dir_all(dir.path().join("data")).expect("create data dir");
        let db = DbState::new(dir.path()).expect("init DbState");
        let now = Utc::now().to_rfc3339();
        let vault_id = Uuid::new_v4().to_string();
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
    fn durable_tool_returns_review_draft_without_created_entity() {
        let tool_call = ToolCall {
            tool: TOOL_CREATE_QUEST.to_string(),
            args: json!({ "title": "Write release notes", "priority": "high" }),
        };
        let contract = get_tool_contract(&tool_call.tool).expect("contract");

        let result = create_review_draft_result(&tool_call, "vault-1", contract);

        assert!(result.success);
        assert!(result.created_entity_id.is_none());
        let draft = result.review_draft.expect("review draft");
        assert_eq!(draft.tool_name, TOOL_CREATE_QUEST);
        assert_eq!(draft.vault_id, "vault-1");
        assert_eq!(draft.arguments["title"], "Write release notes");
        assert!(draft.requires_review);
        assert_eq!(draft.side_effect, ToolSideEffect::DurableWrite);
    }

    #[test]
    fn durable_tool_rejects_missing_required_args_before_draft() {
        let tool_call = ToolCall {
            tool: TOOL_CREATE_CALENDAR_EVENT.to_string(),
            args: json!({ "title": "Planning" }),
        };
        let contract = get_tool_contract(&tool_call.tool).expect("contract");

        let result = create_review_draft_result(&tool_call, "vault-1", contract);

        assert!(!result.success);
        assert!(result.review_draft.is_none());
        assert_eq!(result.message, "Missing required parameter: start_time");
    }

    #[test]
    fn synix_vault_guard_rejects_soft_deleted_vaults() {
        let (_dir, db, vault_id) = make_test_db_with_vault("cloud", true);

        let error = assert_synix_vault_allowed(&db, &vault_id).expect_err("deleted vault denied");

        assert_eq!(error, "Deleted vault access denied for Synix.");
    }

    #[test]
    fn add_tag_review_rejects_unsupported_entity_type() {
        let result = validate_review_args(
            TOOL_ADD_TAG,
            &json!({
                "entity_id": "entity-1",
                "entity_type": "calendar_event",
                "tag_name": "Focus"
            }),
        );

        assert_eq!(
            result.expect_err("invalid entity type"),
            "entity_type must be page | q_card"
        );
    }

    #[test]
    fn search_filter_excludes_pages_marked_exclude_from_ai() {
        let allowed = Page {
            id: "page-1".to_string(),
            vault_id: "vault-1".to_string(),
            folder_id: None,
            title: "Project Alpha".to_string(),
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
        let excluded = Page {
            id: "page-2".to_string(),
            vault_id: "vault-1".to_string(),
            title: "Project Alpha Private".to_string(),
            exclude_from_ai: true,
            ..allowed.clone()
        };

        let results = filter_searchable_pages(vec![excluded, allowed], "alpha", 10);

        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, "page-1");
    }
}
