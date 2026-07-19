use std::{collections::HashSet, sync::Arc, time::Duration};

use reqwest::{Client, StatusCode, Url};
use serde::{Deserialize, Serialize};

use crate::sync_db::{DbState, PullResponse, SyncOutboxItem};

const DEFAULT_API_BASE_URL: &str = "https://backend-production-44ae.up.railway.app";
const SYNC_INTERVAL_SECONDS: u64 = 5;
const SYNC_ERROR_INTERVAL_SECONDS: u64 = 30;
const OUTBOX_BATCH_LIMIT: usize = 50;

fn api_base_url() -> String {
    std::env::var("SYNAPSE_API_BASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_API_BASE_URL.to_string())
        .trim_end_matches('/')
        .to_string()
}

fn api_url(path: &str) -> String {
    format!("{}{}", api_base_url(), path)
}

#[derive(Debug, Serialize)]
struct PushRequest {
    items: Vec<SyncOutboxItem>,
}

#[derive(Debug, Deserialize)]
struct PushRejection {
    outbox_id: String,
    reason: String,
}

#[derive(Debug, Deserialize)]
struct PushResponse {
    #[serde(default)]
    rejected: Vec<PushRejection>,
}

pub fn start_sync_loop(
    db_state: Arc<DbState>,
    auth_state: std::sync::Arc<crate::auth::AuthState>,
    crypto_state: std::sync::Arc<crate::crypto::CryptoState>,
    app_handle: tauri::AppHandle,
) {
    tauri::async_runtime::spawn(async move {
        let client = Client::new();
        let mut is_first_sync = true;

        loop {
            let token = match auth_state.get_access_token().await {
                Some(token) => token,
                None => {
                    tokio::time::sleep(Duration::from_secs(SYNC_INTERVAL_SECONDS)).await;
                    continue;
                }
            };

            // STRICT SUSPENSION: Do not trigger SQLite if the PRAGMA key (cloud_dek) is unavailable.
            // Also ensure the thread connection receives the PRAGMA key before querying.
            let is_unlocked = crypto_state
                .with_cloud_dek(|dek| {
                    let _ = db_state.encrypt_cloud_cache(dek);
                    Ok(())
                })
                .is_ok();

            if !is_unlocked {
                tokio::time::sleep(Duration::from_secs(SYNC_INTERVAL_SECONDS)).await;
                continue;
            }

            // Invariant: every sync cycle executes Push before Pull.
            let push_failed = push_pending_changes(&client, db_state.clone(), &token).await;
            pull_latest_changes(
                &client,
                db_state.clone(),
                &token,
                &app_handle,
                is_first_sync,
            )
            .await;
            is_first_sync = false;
            let next_interval = if push_failed {
                SYNC_ERROR_INTERVAL_SECONDS
            } else {
                SYNC_INTERVAL_SECONDS
            };
            tokio::time::sleep(Duration::from_secs(next_interval)).await;
        }
    });
}

async fn push_pending_changes(client: &Client, db_state: Arc<DbState>, token: &str) -> bool {
    let pending_items = match db_state.get_pending_outbox_batch(OUTBOX_BATCH_LIMIT) {
        Ok(items) => items,
        Err(err) => {
            eprintln!("[sync_worker] failed to query pending outbox records: {err}");
            return true;
        }
    };

    if pending_items.is_empty() {
        return false;
    }

    let outbox_ids: Vec<String> = pending_items.iter().map(|item| item.id.clone()).collect();
    let request_body = PushRequest {
        items: pending_items,
    };

    match client
        .post(api_url("/api/v1/sync/push"))
        .bearer_auth(token)
        .json(&request_body)
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => {
            let push_response = match response.json::<PushResponse>().await {
                Ok(payload) => payload,
                Err(err) => {
                    let reason = format!("push response decode error: {err}");
                    let _ = db_state.increment_outbox_retry(&outbox_ids, &reason);
                    eprintln!("[sync_worker] {reason}");
                    return true;
                }
            };

            let pending_id_set: HashSet<&str> = outbox_ids.iter().map(String::as_str).collect();
            let rejected: Vec<(String, String)> = push_response
                .rejected
                .into_iter()
                .filter(|item| pending_id_set.contains(item.outbox_id.as_str()))
                .map(|item| (item.outbox_id, item.reason))
                .collect();
            let rejected_id_set: HashSet<&str> =
                rejected.iter().map(|(id, _)| id.as_str()).collect();
            let accepted_ids: Vec<String> = outbox_ids
                .iter()
                .filter(|id| !rejected_id_set.contains(id.as_str()))
                .cloned()
                .collect();

            if let Err(err) = db_state.mark_outbox_synced(&accepted_ids) {
                eprintln!("[sync_worker] push succeeded but failed to mark outbox synced: {err}");
                return true;
            }
            if let Err(err) = db_state.mark_outbox_rejected(&rejected) {
                eprintln!("[sync_worker] push succeeded but failed to quarantine rejected records: {err}");
                return true;
            }
            if !accepted_ids.is_empty() {
                println!("[sync_worker] push: synced {} outbox record(s)", accepted_ids.len());
            }
            for (id, reason) in &rejected {
                eprintln!("[sync_worker] quarantined outbox record {id}: {reason}");
            }
            false
        }
        Ok(response) if response.status() == StatusCode::UNAUTHORIZED => {
            eprintln!("[sync_worker] Sync rejected: 401 Unauthorized");
            true
        }
        Ok(response) => {
            let status = response.status();
            let body = response
                .text()
                .await
                .unwrap_or_else(|_| "<response body unavailable>".to_string());
            let reason = format!("push failed with status {status}: {body}");
            if let Err(err) = db_state.increment_outbox_retry(&outbox_ids, &reason) {
                eprintln!("[sync_worker] push failed and retry update failed: {err}");
                return true;
            }
            eprintln!("[sync_worker] {reason}");
            true
        }
        Err(err) => {
            let reason = format!("push request error: {err}");
            if let Err(db_err) = db_state.increment_outbox_retry(&outbox_ids, &reason) {
                eprintln!("[sync_worker] push request failed and retry update failed: {db_err}");
                return true;
            }
            eprintln!("[sync_worker] {reason}");
            true
        }
    }
}

use tauri::Emitter;

async fn pull_latest_changes(
    client: &Client,
    db_state: Arc<DbState>,
    token: &str,
    app_handle: &tauri::AppHandle,
    is_first_sync: bool,
) {
    let mut has_more = true;
    let mut current_cursor = match db_state.get_sync_cursor("global") {
        Ok(Some(since_hlc)) if !since_hlc.is_empty() => Some(since_hlc),
        Ok(_) => None,
        Err(err) => {
            eprintln!("[sync_worker] failed to read global sync cursor; pulling full batch: {err}");
            None
        }
    };

    while has_more {
        let sync_pull_url = api_url("/api/v1/sync/pull");
        let mut pull_url = match Url::parse(&sync_pull_url) {
            Ok(url) => url,
            Err(err) => {
                eprintln!("[sync_worker] invalid pull URL configuration: {err}");
                return;
            }
        };

        {
            let mut pairs = pull_url.query_pairs_mut();
            if let Some(ref since_hlc) = current_cursor {
                pairs.append_pair("since_hlc", since_hlc);
            }
            pairs.append_pair("limit", "200");
        }

        match client.get(pull_url.clone()).bearer_auth(token).send().await {
            Ok(response) => {
                if response.status() == StatusCode::UNAUTHORIZED {
                    eprintln!("[sync_worker] Sync rejected: 401 Unauthorized");
                    return;
                }

                if !response.status().is_success() {
                    let status = response.status();
                    let body = response
                        .text()
                        .await
                        .unwrap_or_else(|_| "<response body unavailable>".to_string());
                    eprintln!("[sync_worker] pull failed with status {status}: {body}");
                    return;
                }

                let batch_res = match response.json::<serde_json::Value>().await {
                    Ok(payload) => payload,
                    Err(err) => {
                        eprintln!("[sync_worker] pull JSON parse error: {err}");
                        return;
                    }
                };

                let next_has_more = batch_res
                    .get("has_more")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let next_cursor_val = batch_res
                    .get("next_cursor")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());

                let batch: PullResponse = match serde_json::from_value(batch_res) {
                    Ok(payload) => payload,
                    Err(err) => {
                        eprintln!("[sync_worker] pull JSON decode error: {err}");
                        return;
                    }
                };

                // Defense-in-depth: strip any entities belonging to local vaults from pull
                let batch = filter_local_vault_entities(batch, &db_state);
                let batch_max_hlc = max_hlc_from_pull_response(&batch);

                match db_state.apply_pull_batch(batch.clone()) {
                    Ok(()) => {
                        if let Some(cursor) = next_cursor_val.clone() {
                            if let Err(err) = db_state.set_sync_cursor("global", &cursor) {
                                eprintln!("[sync_worker] pull applied but failed to persist global cursor: {err}");
                            }
                        } else if let Some(max_hlc) = batch_max_hlc.as_ref() {
                            if let Err(err) = db_state.set_sync_cursor("global", max_hlc) {
                                eprintln!("[sync_worker] pull applied but failed to persist global cursor fallback: {err}");
                            }
                        }
                        if batch_max_hlc.is_some() {
                            println!("[sync_worker] pull: applied remote batch to local SQLite");
                        }
                    }
                    Err(err) => {
                        eprintln!("[sync_worker] pull apply failed: {err}");
                        return;
                    }
                }

                if is_first_sync {
                    let _ = app_handle.emit("InitialSyncComplete", ());
                }

                has_more = next_has_more;
                if let Some(cursor) = next_cursor_val {
                    current_cursor = Some(cursor);
                }

                if !has_more {
                    let _ = app_handle.emit("BackgroundSyncComplete", ());
                }
            }
            Err(err) => {
                eprintln!("[sync_worker] pull request error: {err}");
                return;
            }
        }
    } // end while loop
}

fn max_hlc_from_pull_response(batch: &PullResponse) -> Option<String> {
    let mut max_hlc: Option<String> = None;
    let mut consider = |hlc: &str| {
        if max_hlc.as_deref().map_or(true, |current| hlc > current) {
            max_hlc = Some(hlc.to_string());
        }
    };

    if let Some(vaults) = batch.vaults.as_ref() {
        for vault in vaults {
            consider(&vault.hlc_timestamp);
        }
    }
    if let Some(folders) = batch.folders.as_ref() {
        for folder in folders {
            consider(&folder.hlc_timestamp);
        }
    }
    if let Some(pages) = batch.pages.as_ref() {
        for page in pages {
            consider(&page.hlc_timestamp);
        }
    }
    if let Some(blocks) = batch.blocks.as_ref() {
        for block in blocks {
            consider(&block.hlc_timestamp);
        }
    }
    if let Some(canvases) = batch.canvases.as_ref() {
        for canvas in canvases {
            consider(&canvas.hlc_timestamp);
        }
    }
    if let Some(canvas_nodes) = batch.canvas_nodes.as_ref() {
        for node in canvas_nodes {
            consider(&node.hlc_timestamp);
        }
    }
    if let Some(canvas_edges) = batch.canvas_edges.as_ref() {
        for edge in canvas_edges {
            consider(&edge.hlc_timestamp);
        }
    }
    if let Some(quest_collections) = batch.quest_collections.as_ref() {
        for collection in quest_collections {
            consider(&collection.hlc_timestamp);
        }
    }
    if let Some(quests) = batch.quests.as_ref() {
        for quest in quests {
            consider(&quest.hlc_timestamp);
        }
    }
    if let Some(quest_subtasks) = batch.quest_subtasks.as_ref() {
        for subtask in quest_subtasks {
            consider(&subtask.hlc_timestamp);
        }
    }
    if let Some(quest_reminders) = batch.quest_reminders.as_ref() {
        for reminder in quest_reminders {
            consider(&reminder.hlc_timestamp);
        }
    }
    if let Some(quest_attachments) = batch.quest_attachments.as_ref() {
        for attachment in quest_attachments {
            consider(&attachment.hlc_timestamp);
        }
    }
    if let Some(calendar_events) = batch.calendar_events.as_ref() {
        for event in calendar_events {
            consider(&event.hlc_timestamp);
        }
    }
    if let Some(calendar_event_reminders) = batch.calendar_event_reminders.as_ref() {
        for reminder in calendar_event_reminders {
            consider(&reminder.hlc_timestamp);
        }
    }
    if let Some(time_blocks) = batch.time_blocks.as_ref() {
        for block in time_blocks {
            consider(&block.hlc_timestamp);
        }
    }
    if let Some(tags) = batch.tags.as_ref() {
        for tag in tags {
            consider(&tag.hlc_timestamp);
        }
    }
    if let Some(entity_tags) = batch.entity_tags.as_ref() {
        for entity_tag in entity_tags {
            consider(&entity_tag.hlc_timestamp);
        }
    }
    if let Some(knowledge_graph_edges) = batch.knowledge_graph_edges.as_ref() {
        for edge in knowledge_graph_edges {
            consider(&edge.hlc_timestamp);
        }
    }
    if let Some(page_versions) = batch.page_versions.as_ref() {
        for page_version in page_versions {
            consider(&page_version.hlc_timestamp);
        }
    }
    if let Some(capture_items) = batch.capture_items.as_ref() {
        for item in capture_items {
            consider(&item.hlc_timestamp);
        }
    }
    if let Some(habits) = batch.habits.as_ref() {
        for habit in habits {
            consider(&habit.hlc_timestamp);
        }
    }
    if let Some(habit_completions) = batch.habit_completions.as_ref() {
        for completion in habit_completions {
            consider(&completion.hlc_timestamp);
        }
    }
    if let Some(synix_conversations) = batch.synix_conversations.as_ref() {
        for conversation in synix_conversations {
            consider(&conversation.hlc_timestamp);
        }
    }

    max_hlc
}

/// Defense-in-depth: Filter out any entities belonging to local vaults
/// from a pull response. Local vault data must never be overwritten by
/// cloud data.
fn filter_local_vault_entities(mut batch: PullResponse, db_state: &Arc<DbState>) -> PullResponse {
    // Get the set of local vault IDs from the DB
    let local_vault_ids: std::collections::HashSet<String> = match db_state.get_vaults() {
        Ok(vaults) => vaults
            .into_iter()
            .filter(|v| v.vault_type == "local")
            .map(|v| v.id)
            .collect(),
        Err(_) => return batch, // Can't filter without vault data — pass through
    };

    if local_vault_ids.is_empty() {
        return batch;
    }

    // Filter out vaults with type "local"
    if let Some(ref mut vaults) = batch.vaults {
        vaults.retain(|v| v.vault_type != "local");
    }

    // Filter entities that belong to local vaults
    if let Some(ref mut folders) = batch.folders {
        folders.retain(|f| !local_vault_ids.contains(&f.vault_id));
    }
    if let Some(ref mut pages) = batch.pages {
        pages.retain(|p| !local_vault_ids.contains(&p.vault_id));
    }
    if let Some(ref mut canvases) = batch.canvases {
        canvases.retain(|c| !local_vault_ids.contains(&c.vault_id));
    }
    if let Some(ref mut tags) = batch.tags {
        tags.retain(|t| !local_vault_ids.contains(&t.vault_id));
    }
    if let Some(ref mut kg_edges) = batch.knowledge_graph_edges {
        kg_edges.retain(|e| !local_vault_ids.contains(&e.vault_id));
    }
    if let Some(ref mut quest_collections) = batch.quest_collections {
        quest_collections.retain(|c| !local_vault_ids.contains(&c.vault_id));
    }
    if let Some(ref mut habits) = batch.habits {
        habits.retain(|h| {
            h.vault_id
                .as_ref()
                .map_or(true, |vault_id| !local_vault_ids.contains(vault_id))
        });
    }

    // Note: blocks, canvas_nodes, canvas_edges don't have vault_id directly.
    // They inherit it from their parent page/canvas. For defense-in-depth,
    // filtering parent entities is sufficient — orphan blocks won't match
    // any local page_id.

    batch
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_db::{QuestAttachment, SynixConversation};

    fn empty_pull_response() -> PullResponse {
        PullResponse {
            vaults: None,
            folders: None,
            pages: None,
            blocks: None,
            canvases: None,
            canvas_nodes: None,
            canvas_edges: None,
            quest_collections: None,
            quests: None,
            quest_subtasks: None,
            quest_reminders: None,
            calendar_events: None,
            calendar_event_reminders: None,
            time_blocks: None,
            tags: None,
            entity_tags: None,
            knowledge_graph_edges: None,
            page_versions: None,
            capture_items: None,
            habits: None,
            habit_completions: None,
            quest_attachments: None,
            synix_conversations: None,
        }
    }

    #[test]
    fn max_hlc_includes_quest_attachments_and_synix_conversations() {
        let mut batch = empty_pull_response();
        batch.quest_attachments = Some(vec![QuestAttachment {
            id: "attachment-1".to_string(),
            quest_id: "quest-1".to_string(),
            user_id: "user-1".to_string(),
            filename: "launch-checklist.md".to_string(),
            mime_type: "text/markdown".to_string(),
            size_bytes: 128,
            storage_key: "r2://attachments/quest-1/launch-checklist.md".to_string(),
            upload_status: "cloud_r2".to_string(),
            hlc_timestamp: "0000000001000:000000:test".to_string(),
            is_deleted: false,
            created_at: "2026-05-22T00:00:00Z".to_string(),
            updated_at: "2026-05-22T00:00:00Z".to_string(),
        }]);
        batch.synix_conversations = Some(vec![SynixConversation {
            id: "conversation-1".to_string(),
            user_id: "user-1".to_string(),
            title: "S15-C Sync Chat".to_string(),
            model_id: "gemma-test".to_string(),
            system_prompt: Some("Use local context.".to_string()),
            hlc_timestamp: "0000000002000:000000:test".to_string(),
            is_deleted: false,
            created_at: "2026-05-22T00:00:00Z".to_string(),
            updated_at: "2026-05-22T00:00:00Z".to_string(),
        }]);

        assert_eq!(
            max_hlc_from_pull_response(&batch).as_deref(),
            Some("0000000002000:000000:test")
        );
    }
}
