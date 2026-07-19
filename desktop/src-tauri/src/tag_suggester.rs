use std::sync::Arc;
use crate::sync_db::DbState;
use crate::embedding::EmbeddingEngine;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagSuggestion {
    pub tag_id: String,
    pub tag_name: String,
    pub confidence: f64,
    pub color: Option<String>,
    pub icon_emoji: Option<String>,
}

/// Suggests tags for a given page based on embedding similarity.
///
/// Algorithm:
/// 1. Fetch all non-deleted blocks for the page → concatenate text content
/// 2. Fetch all non-deleted tags for the vault
/// 3. Fetch existing entity_tags for this page → exclude already-applied tags
/// 4. Embed the page content (single text)
/// 5. Embed all remaining tag names (batch)
/// 6. Compute cosine similarity between page embedding and each tag embedding
/// 7. Return top-5 tags with confidence > 0.3, sorted descending
pub async fn suggest_tags_for_page(
    db: &DbState,
    embedding: &Arc<EmbeddingEngine>,
    page_id: &str,
    vault_id: &str,
) -> Result<Vec<TagSuggestion>, String> {
    // 1. Get blocks for this page
    let blocks = db.get_blocks_by_page_id(page_id)
        .map_err(|e| format!("Failed to get blocks: {}", e))?;
    
    if blocks.is_empty() {
        return Ok(vec![]);
    }

    // Concatenate all block text content
    let page_text: String = blocks.iter()
        .map(|b| extract_plain_text(&b.content))
        .collect::<Vec<_>>()
        .join(" ");

    if page_text.trim().len() < 20 {
        // Too short to meaningfully embed
        return Ok(vec![]);
    }

    // 2. Get all tags for the vault
    let all_tags = db.get_tags_by_vault(vault_id)
        .map_err(|e| format!("Failed to get tags: {}", e))?;
    
    if all_tags.is_empty() {
        return Ok(vec![]);
    }

    // 3. Get existing entity_tags for this page → exclude already applied
    let existing = db.get_entity_tags("page", page_id)
        .map_err(|e| format!("Failed to get entity tags: {}", e))?;
    let applied_tag_ids: Vec<&str> = existing.iter()
        .filter(|et| !et.is_deleted)
        .map(|et| et.tag_id.as_str())
        .collect();
    
    let candidate_tags: Vec<_> = all_tags.iter()
        .filter(|t| !applied_tag_ids.contains(&t.id.as_str()))
        .collect();
    
    if candidate_tags.is_empty() {
        return Ok(vec![]);
    }

    // 4. Embed page content
    let page_embeddings = embedding.embed_batch(vec![page_text])
        .await
        .map_err(|e| format!("Failed to embed page: {}", e))?;
    
    let page_vec = match page_embeddings.first() {
        Some(v) => v,
        None => return Ok(vec![]),
    };

    // 5. Embed tag names
    let tag_texts: Vec<String> = candidate_tags.iter()
        .map(|t| t.name.clone())
        .collect();
    
    let tag_embeddings = embedding.embed_batch(tag_texts)
        .await
        .map_err(|e| format!("Failed to embed tags: {}", e))?;

    // 6. Compute cosine similarity
    let mut suggestions: Vec<TagSuggestion> = candidate_tags.iter()
        .zip(tag_embeddings.iter())
        .map(|(tag, tag_vec)| {
            let sim = cosine_similarity(page_vec, tag_vec);
            TagSuggestion {
                tag_id: tag.id.clone(),
                tag_name: tag.name.clone(),
                confidence: sim,
                color: tag.color.clone(),
                icon_emoji: tag.icon_emoji.clone(),
            }
        })
        .filter(|s| s.confidence > 0.3)
        .collect();

    // 7. Sort by confidence descending, take top 5
    suggestions.sort_by(|a, b| b.confidence.partial_cmp(&a.confidence).unwrap_or(std::cmp::Ordering::Equal));
    suggestions.truncate(5);

    Ok(suggestions)
}

/// Cosine similarity between two vectors.
fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    let dot: f32 = a.iter().zip(b.iter()).map(|(x, y)| x * y).sum();
    let mag_a: f32 = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let mag_b: f32 = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    if mag_a == 0.0 || mag_b == 0.0 {
        return 0.0;
    }
    (dot / (mag_a * mag_b)) as f64
}

/// Extract plain text from TipTap JSON content.
/// Strips JSON structure and returns just the text nodes.
fn extract_plain_text(content: &str) -> String {
    // Try parsing as JSON (TipTap format)
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(content) {
        let mut texts = Vec::new();
        extract_text_recursive(&parsed, &mut texts);
        return texts.join(" ");
    }
    // Fallback: treat as plain text
    content.to_string()
}

fn extract_text_recursive(value: &serde_json::Value, out: &mut Vec<String>) {
    match value {
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
        }
        serde_json::Value::Array(arr) => {
            for item in arr {
                extract_text_recursive(item, out);
            }
        }
        serde_json::Value::Object(obj) => {
            // TipTap stores text in "text" fields
            if let Some(text) = obj.get("text") {
                extract_text_recursive(text, out);
            }
            // Recurse into "content" arrays
            if let Some(content) = obj.get("content") {
                extract_text_recursive(content, out);
            }
        }
        _ => {}
    }
}
