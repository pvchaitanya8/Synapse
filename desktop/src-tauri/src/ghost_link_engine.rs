use std::sync::Arc;
use std::collections::HashMap;
use chrono::Utc;
use uuid::Uuid;
use tauri::AppHandle;
use tauri::Emitter;

use crate::sync_db::{DbState, GhostLink};
use crate::embedding::EmbeddingEngine;
use crate::vector_store::VectorStore;

pub fn start_link_engine_loop(
    db: Arc<DbState>,
    embedding: Arc<EmbeddingEngine>,
    vector_store: Arc<VectorStore>,
    app_handle: AppHandle,
) {
    tauri::async_runtime::spawn(async move {
        // Run less frequently than the pilot — every 2 hours
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(2 * 60 * 60));
        // Skip the immediate first tick
        interval.tick().await;

        loop {
            interval.tick().await;
            if let Err(e) = run_link_cycle(&db, &embedding, &vector_store, &app_handle).await {
                eprintln!("[GhostLinkEngine] cycle error: {}", e);
            }
        }
    });
}

pub async fn run_link_cycle(
    db: &DbState,
    embedding: &EmbeddingEngine,
    vector_store: &VectorStore,
    app_handle: &AppHandle,
) -> Result<(), String> {
    // Step 1: Cleanup dismissed/accepted links
    let cleaned = db.cleanup_ghost_links().unwrap_or(0);
    if cleaned > 0 {
        eprintln!("[GhostLinkEngine] cleaned {} old ghost links", cleaned);
    }

    // Step 2: Get all non-deleted blocks
    let blocks = db.get_blocks().map_err(|e| e.to_string())?;
    if blocks.is_empty() {
        eprintln!("[GhostLinkEngine] no blocks found, skipping");
        return Ok(());
    }

    // Step 3: Filter out blocks from exclude_from_ai pages
    // Get all pages and build a set of excluded page_ids
    let pages = db.get_pages().map_err(|e| e.to_string())?;
    let excluded_pages: std::collections::HashSet<String> = pages.iter()
        .filter(|p| p.exclude_from_ai)
        .map(|p| p.id.clone())
        .collect();

    let filtered_blocks: Vec<_> = blocks.into_iter()
        .filter(|b| !b.is_deleted && !excluded_pages.contains(&b.page_id))
        .collect();

    if filtered_blocks.is_empty() {
        return Ok(());
    }

    eprintln!("[GhostLinkEngine] embedding {} blocks...", filtered_blocks.len());

    // Step 4: Embed all blocks
    let texts: Vec<String> = filtered_blocks.iter()
        .map(|b| b.content.clone())
        .collect();

    let embeddings = embedding.embed_batch(texts)
        .await
        .map_err(|e| e.to_string())?;

    // Step 5: Store in LanceDB
    let block_ids: Vec<String> = filtered_blocks.iter().map(|b| b.id.clone()).collect();
    let page_ids: Vec<String> = filtered_blocks.iter().map(|b| b.page_id.clone()).collect();

    vector_store.upsert_embeddings(block_ids.clone(), page_ids.clone(), embeddings.clone())
        .await
        .map_err(|e| e.to_string())?;

    eprintln!("[GhostLinkEngine] stored {} embeddings in LanceDB", filtered_blocks.len());

    // Step 6: For each unique page, find similar blocks on OTHER pages
    // Build page → average embedding map
    let mut page_embeddings: HashMap<String, Vec<Vec<f32>>> = HashMap::new();
    for (i, block) in filtered_blocks.iter().enumerate() {
        page_embeddings.entry(block.page_id.clone())
            .or_default()
            .push(embeddings[i].clone());
    }

    // Compute average embedding per page
    let mut page_avg: HashMap<String, Vec<f32>> = HashMap::new();
    for (page_id, vecs) in &page_embeddings {
        let dim = vecs[0].len();
        let mut avg = vec![0.0f32; dim];
        for v in vecs {
            for (i, &val) in v.iter().enumerate() {
                avg[i] += val;
            }
        }
        let count = vecs.len() as f32;
        for val in avg.iter_mut() {
            *val /= count;
        }
        // L2 normalize
        let norm: f32 = avg.iter().map(|x| x * x).sum::<f32>().sqrt();
        if norm > 0.0 {
            for val in avg.iter_mut() {
                *val /= norm;
            }
        }
        page_avg.insert(page_id.clone(), avg);
    }

    // Step 7: Query for cross-page similarities
    let mut new_links = Vec::new();
    let page_ids_unique: Vec<String> = page_avg.keys().cloned().collect();

    for source_page_id in &page_ids_unique {
        let avg_vec = match page_avg.get(source_page_id) {
            Some(v) => v.clone(),
            None => continue, // skip pages with no embedding
        };

        // Search for similar blocks (get more results to filter cross-page)
        let results = vector_store.search_similar(avg_vec, 20)
            .await
            .map_err(|e| e.to_string())?;

        // Collect unique target pages (not the source page)
        let mut seen_targets: std::collections::HashSet<String> = std::collections::HashSet::new();
        for (_, result_page_id, distance) in &results {
            if result_page_id == source_page_id || seen_targets.contains(result_page_id) {
                continue;
            }
            seen_targets.insert(result_page_id.clone());

            // Convert distance to similarity (LanceDB returns L2 distance by default)
            let similarity = 1.0 / (1.0 + distance);

            // Only suggest links with reasonable similarity
            if similarity > 0.3 {
                new_links.push(GhostLink {
                    id: Uuid::new_v4().to_string(),
                    source_page_id: source_page_id.clone(),
                    target_page_id: result_page_id.clone(),
                    similarity_score: similarity as f64,
                    status: "suggested".to_string(),
                    created_at: Utc::now().to_rfc3339(),
                });
            }

            // Max 3 ghost links per source page
            if seen_targets.len() >= 3 {
                break;
            }
        }
    }

    // Step 8: Write ghost links
    for link in &new_links {
        db.upsert_ghost_link(link.clone()).map_err(|e| e.to_string())?;
    }

    // Step 9: Emit event
    let _ = app_handle.emit("synix://ghost-links-updated", new_links.len());

    eprintln!("[GhostLinkEngine] generated {} ghost links across {} pages",
        new_links.len(), page_ids_unique.len());
    Ok(())
}
