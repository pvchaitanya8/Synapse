#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;

mod auth;
mod chroma_envelope;
mod crypto;
mod embedding;
mod error;
mod ghost_link_engine;
mod mcp_handlers;
mod mcp_server;
mod model_manager;
mod nlp_capture;
mod sectograph_pilot;
mod sync_db;
mod sync_worker;
mod synix_client;
mod tag_suggester;
mod tool_executor;
mod tool_schemas;
mod vector_store;
#[cfg(feature = "voice")]
mod voice_engine;

use tauri::{Emitter, Manager, State};

pub struct MinimalModeFlag(pub std::sync::atomic::AtomicBool);

/// Holds the live MCP server handle and the shared is_locked flag.
pub struct McpServerState {
    pub handle: tokio::sync::Mutex<Option<mcp_server::McpServerHandle>>,
    pub is_locked: Arc<std::sync::atomic::AtomicBool>,
}

pub struct LocalVaultManager {
    pub vaults: std::sync::Mutex<HashMap<String, sync_db::LocalVaultDb>>,
}

impl LocalVaultManager {
    pub fn new() -> Self {
        Self {
            vaults: std::sync::Mutex::new(HashMap::new()),
        }
    }
}

#[derive(Serialize)]
struct SyncDiagnostics {
    pending_outbox_count: usize,
    last_sync_cursor: Option<String>,
    conflict_count: Option<usize>,
}

#[derive(Serialize)]
struct StorageDiagnostics {
    app_data_bytes: u64,
    cloud_database_bytes: u64,
    vault_assets_bytes: u64,
    tmp_cache_bytes: u64,
}

fn path_size_bytes(path: &std::path::Path) -> Result<u64, String> {
    if !path.exists() {
        return Ok(0);
    }
    let metadata = std::fs::metadata(path).map_err(|err| err.to_string())?;
    if metadata.is_file() {
        return Ok(metadata.len());
    }

    let mut total = 0_u64;
    for entry in std::fs::read_dir(path).map_err(|err| err.to_string())? {
        let entry = entry.map_err(|err| err.to_string())?;
        total = total.saturating_add(path_size_bytes(&entry.path())?);
    }
    Ok(total)
}

fn is_safe_asset_component(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && !value.starts_with('.')
        && !value.ends_with('.')
        && !value.contains("..")
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
}

fn sanitize_filename(file_name: &str) -> String {
    let name = std::path::Path::new(file_name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("image");
    let sanitized = name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
                ch
            } else {
                '_'
            }
        })
        .collect::<String>();
    let mut collapsed = sanitized;
    while collapsed.contains("..") {
        collapsed = collapsed.replace("..", ".");
    }
    let trimmed = collapsed.trim_matches(['.', '_']);
    if trimmed.is_empty() {
        "image".to_string()
    } else {
        trimmed.to_string()
    }
}

fn image_content_type(file_name: &str) -> &'static str {
    match std::path::Path::new(file_name)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .as_deref()
    {
        Some("avif") => "image/avif",
        Some("gif") => "image/gif",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => "application/octet-stream",
    }
}

fn has_supported_image_signature(file_name: &str, bytes: &[u8]) -> bool {
    match std::path::Path::new(file_name)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .as_deref()
    {
        Some("avif") => {
            bytes.len() >= 16
                && &bytes[4..8] == b"ftyp"
                && bytes[8..bytes.len().min(32)]
                    .windows(4)
                    .any(|brand| brand == b"avif" || brand == b"avis")
        }
        Some("gif") => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        Some("jpg") | Some("jpeg") => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        Some("png") => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        Some("webp") => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

fn validate_vault_image_upload(file_name: &str, bytes: &[u8]) -> Result<(), String> {
    if image_content_type(file_name) == "application/octet-stream" {
        return Err("Unsupported image type. Use PNG, JPG, GIF, WebP, or AVIF.".to_string());
    }
    if !has_supported_image_signature(file_name, bytes) {
        return Err("Image contents do not match the file type.".to_string());
    }
    Ok(())
}

fn vault_image_response(
    status: tauri::http::StatusCode,
    content_type: &'static str,
    body: Vec<u8>,
) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header(tauri::http::header::CONTENT_TYPE, content_type)
        .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body)
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

fn serve_vault_image<R: tauri::Runtime>(
    context: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let path = request.uri().path().trim_start_matches('/');
    let Some((vault_id, file_name)) = path.split_once('/') else {
        return vault_image_response(
            tauri::http::StatusCode::BAD_REQUEST,
            "text/plain",
            b"invalid vault image path".to_vec(),
        );
    };

    if !is_safe_asset_component(vault_id) || !is_safe_asset_component(file_name) {
        return vault_image_response(
            tauri::http::StatusCode::BAD_REQUEST,
            "text/plain",
            b"unsafe vault image path".to_vec(),
        );
    }

    let Ok(app_data_dir) = context.app_handle().path().app_data_dir() else {
        return vault_image_response(
            tauri::http::StatusCode::INTERNAL_SERVER_ERROR,
            "text/plain",
            b"failed to resolve app data directory".to_vec(),
        );
    };

    let image_path = app_data_dir
        .join("data")
        .join("vault_assets")
        .join(vault_id)
        .join("images")
        .join(file_name);

    match std::fs::read(&image_path) {
        Ok(bytes) => vault_image_response(
            tauri::http::StatusCode::OK,
            image_content_type(file_name),
            bytes,
        ),
        Err(_) => vault_image_response(
            tauri::http::StatusCode::NOT_FOUND,
            "text/plain",
            b"vault image not found".to_vec(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_component_rejects_path_traversal_segments() {
        assert!(is_safe_asset_component("vault-123_image.png"));
        assert!(!is_safe_asset_component(".."));
        assert!(!is_safe_asset_component(".hidden"));
        assert!(!is_safe_asset_component("folder..image.png"));
        assert!(!is_safe_asset_component("image.png."));
        assert!(!is_safe_asset_component("folder/image.png"));
    }

    #[test]
    fn sanitize_filename_collapses_unsafe_dot_runs() {
        assert_eq!(sanitize_filename("..cover..photo.png."), "cover.photo.png");
        assert_eq!(sanitize_filename("../../../"), "image");
    }

    #[test]
    fn vault_image_upload_requires_supported_extension_and_signature() {
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
        assert!(validate_vault_image_upload("cover.png", &png).is_ok());

        let jpeg = [0xff, 0xd8, 0xff, 0xe0, 0x00];
        assert!(validate_vault_image_upload("photo.jpg", &jpeg).is_ok());

        assert!(validate_vault_image_upload("cover.svg", b"<svg></svg>").is_err());
        assert!(validate_vault_image_upload("cover.png", b"not a png").is_err());
    }
}

use crate::{
    crypto::CryptoState,
    error::AppResult,
    sync_db::{
        Block, CalendarEvent, CalendarEventReminder, Canvas, CanvasEdge, CanvasNode, CaptureItem,
        DbState, EntityTag, Folder, GhostArc, GhostLink, Habit, HabitCompletion,
        KnowledgeGraphEdge, Page, PageVersion, Quest, QuestAttachment, QuestCollection,
        QuestReminder, QuestSubtask, SynixConversation, SynixMessage, Tag, TimeBlock, Vault,
    },
};

#[tauri::command]
fn init_crypto(
    state: State<'_, Arc<CryptoState>>,
    pin: String,
    vault_id: String,
) -> Result<(), String> {
    state.init_crypto(pin, vault_id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn unlock_app(
    crypto_state: State<'_, Arc<CryptoState>>,
    db_state: State<'_, DbState>,
    mcp_state: State<'_, McpServerState>,
    pin: String,
) -> Result<(), String> {
    let crypto = crypto_state.inner().clone();
    let db = db_state.inner().clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        crypto.unlock_app(pin).map_err(|e| e.to_string())?;
        if let Err(e) = crypto.with_cloud_dek(|dek| db.encrypt_cloud_cache(dek)) {
            eprintln!("[warn] cloud cache encryption skipped: {e}");
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    // Clear the MCP lock flag so the server can be started
    mcp_state
        .is_locked
        .store(false, std::sync::atomic::Ordering::SeqCst);

    Ok(())
}

#[tauri::command]
fn reset_local_app_state(
    app: tauri::AppHandle,
    crypto_state: State<'_, Arc<CryptoState>>,
    auth_state: State<'_, Arc<crate::auth::AuthState>>,
) -> Result<(), String> {
    let app_data_dir = crypto::resolve_app_data_dir(&app).map_err(|e| e.to_string())?;
    let data_dir = app_data_dir.join("data");
    let tmp_dir = app_data_dir.join("tmp");
    // Explicitly delete meta files first so that even if SQLite locks prevent
    // dir deletion on Windows, the crypto state correctly resets to uninitialized.
    let _ = std::fs::remove_file(data_dir.join("local_vault.meta"));
    let _ = std::fs::remove_file(data_dir.join("cloud_cache.meta"));

    // Wipe data and tmp directories entirely
    let _ = std::fs::remove_dir_all(&data_dir);
    let _ = std::fs::remove_dir_all(&tmp_dir);

    // Ensure Layout is recreated
    let _ = crypto_state.inner().lock_app(); // zeroize keys in memory

    // Logout the user to clear session tokens
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(auth_state.inner().clear_tokens());

    Ok(())
}

#[tauri::command]
async fn lock_app(
    state: State<'_, Arc<CryptoState>>,
    mcp_state: State<'_, McpServerState>,
) -> Result<(), String> {
    // Explicit DEK zeroization happens inside `CryptoState::lock_app`.
    state.lock_app().map_err(|e| e.to_string())?;

    // Auto-suspend MCP server on app lock (Ideation §Open Cortex.5)
    mcp_state
        .is_locked
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let mut handle = mcp_state.handle.lock().await;
    if let Some(h) = handle.take() {
        h.stop();
    }

    Ok(())
}

#[tauri::command]
async fn change_pin(
    state: State<'_, Arc<CryptoState>>,
    old_pin: String,
    new_pin: String,
) -> Result<(), String> {
    let state_clone = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state_clone.change_pin(old_pin, new_pin))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn is_crypto_initialized(state: State<'_, Arc<CryptoState>>) -> Result<bool, String> {
    Ok(state.is_initialized())
}

#[tauri::command]
async fn get_sync_diagnostics(db_state: State<'_, DbState>) -> Result<SyncDiagnostics, String> {
    let db = db_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<SyncDiagnostics, String> {
        Ok(SyncDiagnostics {
            pending_outbox_count: db.count_pending_outbox()?,
            last_sync_cursor: db.get_sync_cursor("global")?,
            conflict_count: None,
        })
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
fn get_storage_diagnostics(app: tauri::AppHandle) -> Result<StorageDiagnostics, String> {
    let app_data_dir = app.path().app_data_dir().map_err(|err| err.to_string())?;
    let data_dir = app_data_dir.join("data");
    let tmp_dir = app_data_dir.join("tmp");
    let cloud_db = data_dir.join("cloud_cache.db");
    let cloud_db_wal = data_dir.join("cloud_cache.db-wal");
    let cloud_db_shm = data_dir.join("cloud_cache.db-shm");
    let cloud_database_bytes = path_size_bytes(&cloud_db)?
        .saturating_add(path_size_bytes(&cloud_db_wal)?)
        .saturating_add(path_size_bytes(&cloud_db_shm)?);

    Ok(StorageDiagnostics {
        app_data_bytes: path_size_bytes(&app_data_dir)?,
        cloud_database_bytes,
        vault_assets_bytes: path_size_bytes(&data_dir.join("vault_assets"))?,
        tmp_cache_bytes: path_size_bytes(&tmp_dir)?,
    })
}

#[tauri::command]
fn open_local_vault(
    app: tauri::AppHandle,
    crypto_state: State<'_, Arc<CryptoState>>,
    vault_mgr: State<LocalVaultManager>,
    vault_id: String,
) -> Result<(), String> {
    let app_data_dir = crypto::resolve_app_data_dir(&app).map_err(|e| e.to_string())?;
    crypto_state
        .with_local_dek(|dek| {
            let local_db = sync_db::LocalVaultDb::open(&vault_id, dek, &app_data_dir)?;
            let mut vaults = vault_mgr
                .vaults
                .lock()
                .map_err(|_| crate::error::AppError::CryptoFailure)?;
            vaults.insert(vault_id.clone(), local_db);
            Ok(())
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn close_local_vault(
    app: tauri::AppHandle,
    crypto_state: State<'_, Arc<CryptoState>>,
    vault_mgr: State<LocalVaultManager>,
    vault_id: String,
) -> Result<(), String> {
    // Close the local DB connection
    {
        let mut vaults = vault_mgr.vaults.lock().map_err(|e| e.to_string())?;
        vaults.remove(&vault_id);
    }

    // Re-encrypt the Chroma data
    let app_data_dir = crypto::resolve_app_data_dir(&app).map_err(|e| e.to_string())?;
    crypto_state
        .with_local_dek(|dek| chroma_envelope::lock_chroma(&app_data_dir, &vault_id, dek))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn unlock_chroma(
    app: tauri::AppHandle,
    state: State<'_, Arc<CryptoState>>,
    vault_id: String,
) -> Result<String, String> {
    let app_data_dir = crypto::resolve_app_data_dir(&app).map_err(|e| e.to_string())?;
    state
        .with_local_dek(|dek| chroma_envelope::unlock_chroma(&app_data_dir, &vault_id, dek))
        .map(|path| path.to_string_lossy().to_string())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn lock_chroma(
    app: tauri::AppHandle,
    state: State<'_, Arc<CryptoState>>,
    vault_id: String,
) -> Result<(), String> {
    let app_data_dir = crypto::resolve_app_data_dir(&app).map_err(|e| e.to_string())?;
    state
        .with_local_dek(|dek| chroma_envelope::lock_chroma(&app_data_dir, &vault_id, dek))
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_image_to_vault(
    app: tauri::AppHandle,
    vault_id: String,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    if !is_safe_asset_component(&vault_id) {
        return Err("Invalid vault id".to_string());
    }
    if bytes.is_empty() {
        return Err("Image is empty".to_string());
    }
    if bytes.len() > 25 * 1024 * 1024 {
        return Err("Image exceeds the 25 MB limit".to_string());
    }
    validate_vault_image_upload(&file_name, &bytes)?;

    let app_data_dir = crypto::resolve_app_data_dir(&app).map_err(|e| e.to_string())?;
    let images_dir = app_data_dir
        .join("data")
        .join("vault_assets")
        .join(&vault_id)
        .join("images");
    std::fs::create_dir_all(&images_dir).map_err(|e| e.to_string())?;

    let safe_name = sanitize_filename(&file_name);
    let stored_name = format!(
        "{}-{}-{}",
        chrono::Utc::now().format("%Y%m%d%H%M%S%3f"),
        uuid::Uuid::new_v4(),
        safe_name,
    );
    let temp_name = format!("{stored_name}.tmp");
    let temp_path = images_dir.join(temp_name);
    let dest = images_dir.join(&stored_name);

    std::fs::write(&temp_path, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&temp_path, &dest).map_err(|e| {
        let _ = std::fs::remove_file(&temp_path);
        e.to_string()
    })?;

    Ok(format!("vault-image://localhost/{vault_id}/{stored_name}"))
}

#[tauri::command]
fn get_pages(state: State<DbState>) -> Result<Vec<Page>, String> {
    state.get_pages()
}

#[tauri::command]
fn get_vaults(state: State<DbState>) -> Result<Vec<Vault>, String> {
    state.get_vaults()
}

#[tauri::command]
fn create_vault(state: State<DbState>, vault: Vault) -> Result<(), String> {
    state.upsert_vault(vault)
}

#[tauri::command]
fn get_folders(state: State<DbState>, vault_id: String) -> Result<Vec<Folder>, String> {
    state.get_folders_by_vault(&vault_id)
}

#[tauri::command]
fn get_deleted_folders(state: State<DbState>, vault_id: String) -> Result<Vec<Folder>, String> {
    state.get_deleted_folders_by_vault(&vault_id)
}

#[tauri::command]
fn create_folder(state: State<DbState>, folder: Folder) -> Result<(), String> {
    state.upsert_folder(folder)
}

#[tauri::command]
fn move_folder(state: State<DbState>, folder: Folder) -> Result<(), String> {
    state.move_folder(folder)
}

#[tauri::command]
fn get_pages_for_vault(state: State<DbState>, vault_id: String) -> Result<Vec<Page>, String> {
    state.get_pages_by_vault(&vault_id)
}

#[tauri::command]
fn get_deleted_pages_for_vault(
    state: State<DbState>,
    vault_id: String,
) -> Result<Vec<Page>, String> {
    state.get_deleted_pages_by_vault(&vault_id)
}

#[tauri::command]
fn get_canvases(state: State<DbState>, vault_id: String) -> Result<Vec<Canvas>, String> {
    state.get_canvases_by_vault(&vault_id)
}

#[tauri::command]
fn get_deleted_canvases(state: State<DbState>, vault_id: String) -> Result<Vec<Canvas>, String> {
    state.get_deleted_canvases_by_vault(&vault_id)
}

#[tauri::command]
fn create_page(state: State<DbState>, page: Page) -> Result<(), String> {
    state.upsert_page(page)
}

#[tauri::command]
fn update_page(state: State<DbState>, page: Page) -> Result<(), String> {
    state.upsert_page(page)
}

#[tauri::command]
fn move_page(state: State<DbState>, page: Page) -> Result<(), String> {
    state.move_page(page)
}

#[tauri::command]
fn delete_page(state: State<DbState>, page_id: String, hlc: String) -> Result<(), String> {
    state.delete_page(&page_id, &hlc)
}

#[tauri::command]
fn permanently_delete_page(state: State<DbState>, page_id: String) -> Result<(), String> {
    state.permanently_delete_page(&page_id)
}

#[tauri::command]
fn delete_vault(state: State<DbState>, vault_id: String, hlc: String) -> Result<(), String> {
    state.delete_vault(&vault_id, &hlc)
}

#[tauri::command]
fn delete_folder(state: State<DbState>, folder_id: String, hlc: String) -> Result<(), String> {
    state.delete_folder(&folder_id, &hlc)
}

#[tauri::command]
fn permanently_delete_folder(state: State<DbState>, folder_id: String) -> Result<(), String> {
    state.permanently_delete_folder(&folder_id)
}

#[tauri::command]
fn get_blocks(state: State<DbState>) -> Result<Vec<Block>, String> {
    state.get_blocks()
}

#[tauri::command]
fn get_canvas_nodes(state: State<DbState>) -> Result<Vec<CanvasNode>, String> {
    state.get_canvas_nodes()
}

#[tauri::command]
fn get_canvas_edges(state: State<DbState>) -> Result<Vec<CanvasEdge>, String> {
    state.get_canvas_edges()
}

#[tauri::command]
fn create_canvas(state: State<DbState>, canvas: Canvas) -> Result<(), String> {
    state.upsert_canvas(canvas)
}

#[tauri::command]
fn update_canvas(state: State<DbState>, canvas: Canvas) -> Result<(), String> {
    state.upsert_canvas(canvas)
}

#[tauri::command]
fn move_canvas(state: State<DbState>, canvas: Canvas) -> Result<(), String> {
    state.move_canvas(canvas)
}

#[tauri::command]
fn delete_canvas(state: State<DbState>, canvas_id: String, hlc: String) -> Result<(), String> {
    state.delete_canvas(&canvas_id, &hlc)
}

#[tauri::command]
fn permanently_delete_canvas(state: State<DbState>, canvas_id: String) -> Result<(), String> {
    state.permanently_delete_canvas(&canvas_id)
}

#[tauri::command]
fn get_canvas_nodes_for_canvas(
    state: State<DbState>,
    canvas_id: String,
) -> Result<Vec<CanvasNode>, String> {
    state.get_canvas_nodes_by_canvas(&canvas_id)
}

#[tauri::command]
fn get_canvas_edges_for_canvas(
    state: State<DbState>,
    canvas_id: String,
) -> Result<Vec<CanvasEdge>, String> {
    state.get_canvas_edges_by_canvas(&canvas_id)
}

#[tauri::command]
fn upsert_block(state: State<DbState>, payload: Block) -> Result<(), String> {
    state.upsert_block(payload)
}

#[tauri::command]
fn upsert_canvas_node(state: State<DbState>, payload: CanvasNode) -> Result<(), String> {
    state.upsert_canvas_node(payload)
}

#[tauri::command]
fn upsert_canvas_edge(state: State<DbState>, payload: CanvasEdge) -> Result<(), String> {
    state.upsert_canvas_edge(payload)
}

#[tauri::command]
fn get_quest_collections(
    state: State<DbState>,
    vault_id: String,
) -> Result<Vec<QuestCollection>, String> {
    state.get_quest_collections_by_vault(&vault_id)
}

#[tauri::command]
fn get_deleted_quest_collections(
    state: State<DbState>,
    vault_id: String,
) -> Result<Vec<QuestCollection>, String> {
    state.get_deleted_quest_collections_by_vault(&vault_id)
}

#[tauri::command]
fn create_quest_collection(
    state: State<DbState>,
    collection: QuestCollection,
) -> Result<(), String> {
    state.upsert_quest_collection(collection)
}

#[tauri::command]
fn update_quest_collection(
    state: State<DbState>,
    collection: QuestCollection,
) -> Result<(), String> {
    state.upsert_quest_collection(collection)
}

#[tauri::command]
fn delete_quest_collection(
    state: State<DbState>,
    collection_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_quest_collection(&collection_id, &hlc)
}

#[tauri::command]
fn get_quests(state: State<DbState>, vault_id: String) -> Result<Vec<Quest>, String> {
    state.get_quests_by_vault(&vault_id)
}

#[tauri::command]
fn get_deleted_quests(state: State<DbState>, vault_id: String) -> Result<Vec<Quest>, String> {
    state.get_deleted_quests_by_vault(&vault_id)
}

#[tauri::command]
fn create_quest(state: State<DbState>, quest: Quest) -> Result<(), String> {
    state.upsert_quest(quest)
}

#[tauri::command]
fn update_quest(state: State<DbState>, quest: Quest) -> Result<(), String> {
    state.upsert_quest(quest)
}

#[tauri::command]
fn delete_quest(state: State<DbState>, quest_id: String, hlc: String) -> Result<(), String> {
    state.delete_quest(&quest_id, &hlc)
}

#[tauri::command]
fn get_quest_subtasks(
    state: State<DbState>,
    quest_id: String,
) -> Result<Vec<QuestSubtask>, String> {
    state.get_subtasks_by_quest(&quest_id)
}

#[tauri::command]
fn get_quest_reminders(
    state: State<DbState>,
    quest_id: String,
) -> Result<Vec<QuestReminder>, String> {
    state.get_quest_reminders_by_quest(&quest_id)
}

#[tauri::command]
fn get_quest_attachments(
    state: State<DbState>,
    quest_id: String,
) -> Result<Vec<QuestAttachment>, String> {
    state.get_quest_attachments_by_quest(&quest_id)
}

#[tauri::command]
fn upsert_quest_subtask(state: State<DbState>, subtask: QuestSubtask) -> Result<(), String> {
    state.upsert_quest_subtask(subtask)
}

#[tauri::command]
fn delete_quest_subtask(
    state: State<DbState>,
    subtask_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_quest_subtask(&subtask_id, &hlc)
}

#[tauri::command]
fn upsert_quest_reminder(state: State<DbState>, reminder: QuestReminder) -> Result<(), String> {
    state.upsert_quest_reminder(reminder)
}

#[tauri::command]
fn upsert_quest_attachment(
    state: State<DbState>,
    attachment: QuestAttachment,
) -> Result<(), String> {
    state.upsert_quest_attachment(attachment)
}

#[tauri::command]
fn delete_quest_reminder(
    state: State<DbState>,
    reminder_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_quest_reminder(&reminder_id, &hlc)
}

#[tauri::command]
fn delete_quest_attachment(
    state: State<DbState>,
    attachment_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_quest_attachment(&attachment_id, &hlc)
}

#[tauri::command]
fn get_habits(state: State<DbState>, vault_id: String) -> Result<Vec<Habit>, String> {
    state.get_habits_by_vault(&vault_id)
}

#[tauri::command]
fn create_habit(state: State<DbState>, habit: Habit) -> Result<(), String> {
    state.upsert_habit(habit)
}

#[tauri::command]
fn update_habit(state: State<DbState>, habit: Habit) -> Result<(), String> {
    state.upsert_habit(habit)
}

#[tauri::command]
fn delete_habit(state: State<DbState>, habit_id: String, hlc: String) -> Result<(), String> {
    state.delete_habit(&habit_id, &hlc)
}

#[tauri::command]
fn get_habit_completions(
    state: State<DbState>,
    habit_id: String,
) -> Result<Vec<HabitCompletion>, String> {
    state.get_habit_completions_by_habit(&habit_id)
}

#[tauri::command]
fn upsert_habit_completion(
    state: State<DbState>,
    completion: HabitCompletion,
) -> Result<(), String> {
    state.upsert_habit_completion(completion)
}

#[tauri::command]
fn complete_habit(
    state: State<DbState>,
    habit: Habit,
    completion: HabitCompletion,
) -> Result<(), String> {
    state.complete_habit(habit, completion)
}

#[tauri::command]
fn get_calendar_events(
    state: State<DbState>,
    vault_id: String,
) -> Result<Vec<CalendarEvent>, String> {
    state.get_calendar_events_by_vault(&vault_id)
}

#[tauri::command]
fn get_calendar_events_by_range(
    state: State<DbState>,
    vault_id: String,
    start: String,
    end: String,
) -> Result<Vec<CalendarEvent>, String> {
    state.get_calendar_events_by_date_range(&vault_id, &start, &end)
}

#[tauri::command]
fn create_calendar_event(state: State<DbState>, event: CalendarEvent) -> Result<(), String> {
    state.upsert_calendar_event(event)
}

#[tauri::command]
fn update_calendar_event(state: State<DbState>, event: CalendarEvent) -> Result<(), String> {
    state.upsert_calendar_event(event)
}

#[tauri::command]
fn delete_calendar_event(
    state: State<DbState>,
    event_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_calendar_event(&event_id, &hlc)
}

#[tauri::command]
fn get_event_reminders(
    state: State<DbState>,
    event_id: String,
) -> Result<Vec<CalendarEventReminder>, String> {
    state.get_event_reminders(&event_id)
}

#[tauri::command]
fn upsert_event_reminder(
    state: State<DbState>,
    reminder: CalendarEventReminder,
) -> Result<(), String> {
    state.upsert_event_reminder(reminder)
}

#[tauri::command]
fn delete_event_reminder(
    state: State<DbState>,
    reminder_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_event_reminder(&reminder_id, &hlc)
}

#[tauri::command]
fn get_time_blocks(state: State<DbState>, vault_id: String) -> Result<Vec<TimeBlock>, String> {
    state.get_time_blocks_by_vault(&vault_id)
}

#[tauri::command]
fn get_time_blocks_by_range(
    state: State<DbState>,
    vault_id: String,
    start: String,
    end: String,
) -> Result<Vec<TimeBlock>, String> {
    state.get_time_blocks_by_date_range(&vault_id, &start, &end)
}

#[tauri::command]
fn create_time_block(state: State<DbState>, block: TimeBlock) -> Result<(), String> {
    state.upsert_time_block(block)
}

#[tauri::command]
fn update_time_block(state: State<DbState>, block: TimeBlock) -> Result<(), String> {
    state.upsert_time_block(block)
}

#[tauri::command]
fn delete_time_block(state: State<DbState>, block_id: String, hlc: String) -> Result<(), String> {
    state.delete_time_block(&block_id, &hlc)
}

#[tauri::command]
fn get_tags(state: State<DbState>, vault_id: String) -> Result<Vec<Tag>, String> {
    state.get_tags_by_vault(&vault_id)
}

#[tauri::command]
fn create_tag(state: State<DbState>, tag: Tag) -> Result<(), String> {
    state.upsert_tag(tag)
}

#[tauri::command]
fn update_tag(state: State<DbState>, tag: Tag) -> Result<(), String> {
    state.upsert_tag(tag)
}

#[tauri::command]
fn delete_tag(state: State<DbState>, tag_id: String, hlc: String) -> Result<(), String> {
    state.delete_tag(&tag_id, &hlc)
}

#[tauri::command]
fn get_entity_tags(
    state: State<DbState>,
    entity_type: String,
    entity_id: String,
) -> Result<Vec<EntityTag>, String> {
    state.get_entity_tags(&entity_type, &entity_id)
}

#[tauri::command]
fn get_entities_by_tag(state: State<DbState>, tag_id: String) -> Result<Vec<EntityTag>, String> {
    state.get_entities_by_tag(&tag_id)
}

#[tauri::command]
fn create_entity_tag(state: State<DbState>, entity_tag: EntityTag) -> Result<(), String> {
    state.upsert_entity_tag(entity_tag)
}

#[tauri::command]
fn delete_entity_tag(
    state: State<DbState>,
    entity_tag_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_entity_tag(&entity_tag_id, &hlc)
}

#[tauri::command]
fn get_edges_by_entity(
    state: State<DbState>,
    entity_type: String,
    entity_id: String,
) -> Result<Vec<KnowledgeGraphEdge>, String> {
    state.get_edges_by_entity(&entity_type, &entity_id)
}

#[tauri::command]
fn get_edges_by_vault(
    state: State<DbState>,
    vault_id: String,
) -> Result<Vec<KnowledgeGraphEdge>, String> {
    state.get_edges_by_vault(&vault_id)
}

#[tauri::command]
fn create_edge(state: State<DbState>, edge: KnowledgeGraphEdge) -> Result<(), String> {
    state.upsert_edge(edge)
}

#[tauri::command]
fn update_edge(state: State<DbState>, edge: KnowledgeGraphEdge) -> Result<(), String> {
    state.upsert_edge(edge)
}

#[tauri::command]
fn delete_edge(state: State<DbState>, edge_id: String, hlc: String) -> Result<(), String> {
    state.delete_edge(&edge_id, &hlc)
}

#[tauri::command]
fn get_page_versions(state: State<DbState>, page_id: String) -> Result<Vec<PageVersion>, String> {
    state.get_page_versions(&page_id)
}

#[tauri::command]
fn create_page_version(state: State<DbState>, version: PageVersion) -> Result<(), String> {
    state.upsert_page_version(version)
}

#[tauri::command]
fn delete_page_version(
    state: State<DbState>,
    version_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_page_version(&version_id, &hlc)
}

// --- CaptureItem commands ---
#[tauri::command]
fn get_capture_items(state: State<DbState>) -> Result<Vec<CaptureItem>, String> {
    state.get_capture_items()
}

#[tauri::command]
fn get_untriaged_captures(state: State<DbState>) -> Result<Vec<CaptureItem>, String> {
    state.get_untriaged_capture_items()
}

#[tauri::command]
fn create_capture_item(state: State<DbState>, item: CaptureItem) -> Result<(), String> {
    state.upsert_capture_item(item)
}

#[tauri::command]
fn update_capture_item(state: State<DbState>, item: CaptureItem) -> Result<(), String> {
    state.upsert_capture_item(item)
}

#[tauri::command]
fn delete_capture_item(state: State<DbState>, item_id: String, hlc: String) -> Result<(), String> {
    state.delete_capture_item(&item_id, &hlc)
}

// --- Phase 9: Synix Conversations ---

#[tauri::command]
fn get_synix_conversations(
    state: State<DbState>,
    user_id: String,
) -> Result<Vec<SynixConversation>, String> {
    state.get_conversations_by_user(&user_id)
}

#[tauri::command]
fn get_conversations(state: State<DbState>) -> Result<Vec<SynixConversation>, String> {
    state.get_all_conversations()
}

#[tauri::command]
fn create_synix_conversation(
    state: State<DbState>,
    conversation: SynixConversation,
) -> Result<(), String> {
    state.upsert_conversation(conversation)
}

#[tauri::command]
fn delete_synix_conversation(
    state: State<DbState>,
    conversation_id: String,
    hlc: String,
) -> Result<(), String> {
    state.delete_conversation(&conversation_id, &hlc)
}

#[tauri::command]
fn get_synix_messages(
    state: State<DbState>,
    conversation_id: String,
) -> Result<Vec<SynixMessage>, String> {
    state.get_messages_by_conversation(&conversation_id)
}

#[tauri::command]
fn send_synix_message(state: State<DbState>, message: SynixMessage) -> Result<(), String> {
    state.insert_message(message)
}

// --- Phase 9: Sectograph Pilot ---

#[tauri::command]
async fn trigger_ghost_arc_generation(
    db_state: State<'_, DbState>,
    synix_state: State<'_, synix_client::SynixSidecarState>,
    app_handle: tauri::AppHandle,
) -> Result<u32, String> {
    sectograph_pilot::run_pilot_cycle(&db_state, &synix_state, &app_handle)
        .await
        .map_err(|e| e.to_string())?;
    // Return count of active ghost arcs
    let arcs = db_state.get_ghost_arcs_active().unwrap_or_default();
    Ok(arcs.len() as u32)
}

#[tauri::command]
fn cleanup_ghost_arcs(state: State<DbState>) -> Result<u64, String> {
    state.cleanup_expired_ghost_arcs()
}

// --- Phase 9: Ghost Link Engine ---

#[tauri::command]
async fn trigger_ghost_link_scan(
    db_state: State<'_, DbState>,
    embedding: State<'_, Arc<embedding::EmbeddingEngine>>,
    vector_store: State<'_, Arc<vector_store::VectorStore>>,
    app_handle: tauri::AppHandle,
) -> Result<u32, String> {
    ghost_link_engine::run_link_cycle(&db_state, &embedding, &vector_store, &app_handle).await?;
    let links = db_state.get_ghost_links_suggested().unwrap_or_default();
    Ok(links.len() as u32)
}

// --- Phase 9: Ghost Arcs ---

#[tauri::command]
fn get_ghost_arcs(state: State<DbState>) -> Result<Vec<GhostArc>, String> {
    state.get_ghost_arcs_active()
}

#[tauri::command]
fn update_ghost_arc(state: State<DbState>, arc_id: String, status: String) -> Result<(), String> {
    state.update_ghost_arc_status(&arc_id, &status)
}

#[tauri::command]
fn accept_ghost_arc(state: State<DbState>, arc_id: String) -> Result<(), String> {
    state.update_ghost_arc_status(&arc_id, "accepted")
}

#[tauri::command]
fn dismiss_ghost_arc(state: State<DbState>, arc_id: String) -> Result<(), String> {
    state.update_ghost_arc_status(&arc_id, "dismissed")
}

// --- Phase 9: Ghost Links ---

#[tauri::command]
fn get_ghost_links(state: State<DbState>, page_id: String) -> Result<Vec<GhostLink>, String> {
    state.get_ghost_links_by_page(&page_id)
}

#[tauri::command]
fn get_all_ghost_links(state: State<DbState>) -> Result<Vec<GhostLink>, String> {
    state.get_ghost_links_suggested()
}

#[tauri::command]
fn update_ghost_link(state: State<DbState>, link_id: String, status: String) -> Result<(), String> {
    state.update_ghost_link_status(&link_id, &status)
}

#[tauri::command]
fn accept_ghost_link(state: State<DbState>, link_id: String) -> Result<(), String> {
    state.update_ghost_link_status(&link_id, "accepted")
}

#[tauri::command]
fn dismiss_ghost_link(state: State<DbState>, link_id: String) -> Result<(), String> {
    state.update_ghost_link_status(&link_id, "dismissed")
}

#[tauri::command]
async fn synix_chat(
    state: State<'_, synix_client::SynixSidecarState>,
    messages: Vec<synix_client::ChatMessage>,
    temperature: Option<f32>,
    max_tokens: Option<u32>,
) -> Result<synix_client::ChatResponse, String> {
    state
        .chat_completion(
            messages,
            temperature.unwrap_or(0.7),
            max_tokens.unwrap_or(1024),
        )
        .await
        .map_err(|e| e.to_string())
}

#[derive(Clone, serde::Serialize)]
struct SynixTokenEvent {
    conversation_id: String,
    delta: String,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct PageRef {
    pub page_id: String,
    pub page_title: String,
    pub block_id: Option<String>,
    pub excerpt: String,
}

#[derive(Clone, serde::Serialize)]
struct SynixDoneEvent {
    conversation_id: String,
    text: String,
    sources: Vec<PageRef>,
    tool_result: Option<serde_json::Value>,
}

#[derive(Clone, serde::Serialize)]
struct SynixErrorEvent {
    conversation_id: String,
    error: String,
}

#[tauri::command]
async fn synix_chat_with_tools(
    app_handle: tauri::AppHandle,
    db_state: State<'_, DbState>,
    synix_state: State<'_, synix_client::SynixSidecarState>,
    conversation_id: uuid::Uuid,
    message: String,
    vault_id: uuid::Uuid,
    hlc: String,
) -> Result<(), String> {
    let conversation_id = conversation_id.to_string();
    let vault_id = vault_id.to_string();

    // 1. Persist user message to DB
    let now = chrono::Utc::now().to_rfc3339();
    let user_msg_id = uuid::Uuid::new_v4().to_string();
    let user_msg = SynixMessage {
        id: user_msg_id,
        conversation_id: conversation_id.clone(),
        role: "user".to_string(),
        content: message,
        token_count: None,
        latency_ms: None,
        created_at: now,
    };
    db_state
        .insert_message(user_msg)
        .map_err(|e| e.to_string())?;

    // 2. Load full conversation history from DB
    let stored_messages = db_state
        .get_messages_by_conversation(&conversation_id)
        .map_err(|e| e.to_string())?;

    let chat_messages: Vec<synix_client::ChatMessage> = stored_messages
        .iter()
        .map(|m| synix_client::ChatMessage {
            role: m.role.clone(),
            content: m.content.clone(),
        })
        .collect();

    // 3. Get tools
    let tools = tool_schemas::get_all_tools();

    // 4. Extract cloneable state before spawning
    let synix = synix_state.inner().clone();
    let db = db_state.inner().clone();
    let app = app_handle.clone();
    let conv_id = conversation_id.clone();
    let vault_id_clone = vault_id.clone();
    let hlc_clone = hlc.clone();

    // 5. Spawn streaming task and return immediately
    tauri::async_runtime::spawn(async move {
        use futures_util::StreamExt;

        // Get the stream
        let mut stream = match synix
            .chat_with_tools_stream(chat_messages, &tools, 0.3, 1024)
            .await
        {
            Ok(s) => s,
            Err(e) => {
                let _ = app.emit(
                    "synix-error",
                    SynixErrorEvent {
                        conversation_id: conv_id,
                        error: e.to_string(),
                    },
                );
                return;
            }
        };

        // Accumulate deltas
        let mut full_text = String::new();

        // Drain the stream
        while let Some(result) = stream.next().await {
            match result {
                Ok(delta) => {
                    full_text.push_str(&delta.delta);
                    let _ = app.emit(
                        "synix-token",
                        SynixTokenEvent {
                            conversation_id: conv_id.clone(),
                            delta: delta.delta,
                        },
                    );
                    if delta.finish_reason.as_deref() == Some("stop") {
                        break;
                    }
                }
                Err(e) => {
                    let _ = app.emit(
                        "synix-error",
                        SynixErrorEvent {
                            conversation_id: conv_id.clone(),
                            error: e,
                        },
                    );
                    return;
                }
            }
        }

        // Parse for tool calls
        let tool_result_json = if let Some(tc) = tool_executor::try_parse_tool_call(&full_text) {
            let result =
                tool_executor::execute_tool_async(&db, &tc, &vault_id_clone, &hlc_clone).await;
            serde_json::to_value(&result).ok()
        } else {
            None
        };

        // Persist assistant message to DB
        let assistant_msg = SynixMessage {
            id: uuid::Uuid::new_v4().to_string(),
            conversation_id: conv_id.clone(),
            role: "assistant".to_string(),
            content: full_text.clone(),
            token_count: None,
            latency_ms: None,
            created_at: chrono::Utc::now().to_rfc3339(),
        };
        if let Err(e) = db.insert_message(assistant_msg) {
            eprintln!("[Synix] Failed to persist assistant message: {}", e);
        }

        // Emit done
        let _ = app.emit(
            "synix-done",
            SynixDoneEvent {
                conversation_id: conv_id,
                text: full_text,
                sources: vec![],
                tool_result: tool_result_json,
            },
        );
    });

    Ok(())
}

// --- Phase 10 Block 2: AI-Suggested Tags ---

#[tauri::command]
async fn suggest_tags_for_page(
    db_state: State<'_, DbState>,
    embedding: State<'_, Arc<embedding::EmbeddingEngine>>,
    page_id: String,
    vault_id: String,
) -> Result<Vec<tag_suggester::TagSuggestion>, String> {
    tag_suggester::suggest_tags_for_page(&db_state, &embedding, &page_id, &vault_id).await
}

#[tauri::command]
fn apply_suggested_tag(
    state: State<DbState>,
    page_id: String,
    tag_id: String,
    hlc: String,
) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    let entity_tag = crate::sync_db::EntityTag {
        id: uuid::Uuid::new_v4().to_string(),
        tag_id,
        entity_type: "page".to_string(),
        entity_id: page_id,
        hlc_timestamp: hlc,
        is_deleted: false,
        created_at: now.clone(),
        updated_at: now,
    };
    state.upsert_entity_tag(entity_tag)
}

// --- Phase 10 Block 3: Auto-Linking Knowledge Graph ---

#[tauri::command]
fn promote_ghost_link(
    state: State<DbState>,
    link_id: String,
    vault_id: String,
    hlc: String,
) -> Result<String, String> {
    state.promote_ghost_link_to_edge(&link_id, &vault_id, &hlc)
}

// --- Phase 10 Block 4: NLP Quest Capture ---

#[tauri::command]
fn nlp_parse_quest(text: String) -> nlp_capture::ParsedQuest {
    nlp_capture::parse_quest_tier0(&text)
}

// --- Phase 10 Block 5: Model Management ---

#[tauri::command]
async fn check_model_status(
    state: State<'_, model_manager::ModelManagerState>,
) -> Result<Vec<model_manager::ModelInfo>, String> {
    let progress = state.download_progress.lock().await;
    Ok(model_manager::check_model_status(&progress))
}

#[tauri::command]
async fn start_model_download(
    state: State<'_, model_manager::ModelManagerState>,
    app_handle: tauri::AppHandle,
    model_id: String,
) -> Result<(), String> {
    let state_clone = Arc::new(model_manager::ModelManagerState {
        cancel_flag: state.cancel_flag.clone(),
        download_progress: state.download_progress.clone(),
    });
    let handle = app_handle.clone();

    // Spawn background task — returns immediately
    tokio::spawn(async move {
        if let Err(e) = model_manager::download_model(model_id, state_clone, handle).await {
            eprintln!("[ModelManager] Download error: {}", e);
        }
    });

    Ok(())
}

#[tauri::command]
fn cancel_model_download(state: State<'_, model_manager::ModelManagerState>) -> Result<(), String> {
    state
        .cancel_flag
        .store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn delete_model(model_id: String) -> Result<(), String> {
    model_manager::delete_model(&model_id)
}

#[tauri::command]
fn get_hardware_info() -> model_manager::HardwareInfo {
    model_manager::get_hardware_info()
}

#[tauri::command]
async fn synix_health_check(
    state: State<'_, synix_client::SynixSidecarState>,
) -> Result<serde_json::Value, String> {
    state.health_check().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn synix_get_models(
    state: State<'_, synix_client::SynixSidecarState>,
) -> Result<serde_json::Value, String> {
    state.get_models().await.map_err(|e| e.to_string())
}

// --- Phase 10 Block 6: Settings & Minimal Mode ---

#[tauri::command]
fn set_minimal_mode(state: State<MinimalModeFlag>, enabled: bool) -> Result<(), String> {
    state.0.store(enabled, std::sync::atomic::Ordering::SeqCst);
    if enabled {
        eprintln!("[Synapse] Minimal Mode ENABLED — AI features disabled");
    } else {
        eprintln!("[Synapse] Minimal Mode DISABLED — AI features enabled");
    }
    Ok(())
}

#[tauri::command]
async fn get_ai_engine_status(
    synix_state: State<'_, synix_client::SynixSidecarState>,
    model_state: State<'_, model_manager::ModelManagerState>,
    minimal_flag: State<'_, MinimalModeFlag>,
) -> Result<serde_json::Value, String> {
    let is_minimal = minimal_flag.0.load(std::sync::atomic::Ordering::SeqCst);

    if is_minimal {
        return Ok(serde_json::json!({"status": "disabled"}));
    }

    let progress = model_state.download_progress.lock().await;
    let models = model_manager::check_model_status(&progress);
    let gemma = models.iter().find(|m| m.id == "gemma-4");

    let sidecar_healthy = match synix_state.health_check().await {
        Ok(_) => true,
        Err(_) => false,
    };

    let status = if sidecar_healthy {
        "ready"
    } else if gemma.map_or(false, |g| g.status == "ready") {
        "error"
    } else {
        "loading"
    };

    Ok(serde_json::json!({
        "status": status,
        "models": models,
    }))
}

// --- Phase 9 Block 3: Voice Pipeline (push-to-talk) ---

#[cfg(feature = "voice")]
#[tauri::command]
fn start_voice_capture(voice: State<'_, Arc<voice_engine::VoiceEngine>>) -> Result<(), String> {
    voice.start_recording().map_err(|e| e.to_string())
}

#[cfg(feature = "voice")]
#[tauri::command]
async fn stop_voice_capture(
    voice: State<'_, Arc<voice_engine::VoiceEngine>>,
    app_handle: tauri::AppHandle,
) -> Result<String, String> {
    voice
        .stop_and_transcribe(Some(&app_handle))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(not(feature = "voice"))]
#[tauri::command]
fn start_voice_capture() -> Result<(), String> {
    Err("Voice feature not enabled. Build with --features voice".to_string())
}

#[cfg(not(feature = "voice"))]
#[tauri::command]
async fn stop_voice_capture() -> Result<String, String> {
    Err("Voice feature not enabled. Build with --features voice".to_string())
}

// --- Phase 17.0: Real synix_benchmark_prompt (BUG-P3-01) ---

#[tauri::command]
async fn synix_benchmark_prompt(
    state: State<'_, synix_client::SynixSidecarState>,
    prompt: String,
) -> Result<serde_json::Value, String> {
    let messages = vec![synix_client::ChatMessage {
        role: "user".to_string(),
        content: prompt,
    }];
    let start = std::time::Instant::now();
    let result = state.chat_completion(messages, 0.3, 256).await;
    let elapsed_ms = start.elapsed().as_millis() as u64;

    match result {
        Ok(resp) => {
            let tokens = resp.usage.map(|u| u.completion_tokens).unwrap_or(0);
            let elapsed_secs = elapsed_ms as f64 / 1000.0;
            let tokens_per_sec = if elapsed_secs > 0.0 && tokens > 0 {
                (tokens as f64 / elapsed_secs).round() as u64
            } else {
                0
            };
            Ok(serde_json::json!({
                "ms": elapsed_ms,
                "tokensPerSec": tokens_per_sec,
                "status": "ok",
            }))
        }
        Err(e) => Ok(serde_json::json!({
            "ms": elapsed_ms,
            "tokensPerSec": 0,
            "status": "error",
            "error": e.to_string(),
        })),
    }
}

// --- Phase 17.0: Real export_user_data (BUG-P2-05) ---

fn tiptap_json_to_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Object(map) => {
            if let Some(serde_json::Value::String(text)) = map.get("text") {
                return text.clone();
            }
            let mut result = String::new();
            if let Some(children) = map.get("content") {
                result.push_str(&tiptap_json_to_text(children));
            }
            result
        }
        serde_json::Value::Array(arr) => arr
            .iter()
            .map(tiptap_json_to_text)
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

fn block_to_markdown(block_type: &str, content: &str) -> String {
    let text = serde_json::from_str::<serde_json::Value>(content)
        .map(|v| tiptap_json_to_text(&v))
        .unwrap_or_else(|_| content.to_string());

    match block_type {
        "heading1" | "h1" => format!("# {text}"),
        "heading2" | "h2" => format!("## {text}"),
        "heading3" | "h3" => format!("### {text}"),
        "code" | "code_block" => format!("```\n{text}\n```"),
        "list_item" | "bullet_list" => format!("- {text}"),
        "ordered_list" => format!("1. {text}"),
        "divider" | "horizontal_rule" => "---".to_string(),
        "callout" => format!("> {text}"),
        _ => text,
    }
}

fn events_to_ical(events: &[sync_db::CalendarEvent]) -> String {
    let mut ical =
        String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Synapse//Synapse Export//EN\r\n");
    for ev in events {
        ical.push_str("BEGIN:VEVENT\r\n");
        ical.push_str(&format!("UID:{}\r\n", ev.id));
        ical.push_str(&format!("SUMMARY:{}\r\n", ev.title.replace('\n', " ")));
        ical.push_str(&format!(
            "DTSTART:{}\r\n",
            ev.start_time
                .replace([':', '-'], "")
                .chars()
                .take(15)
                .collect::<String>()
        ));
        ical.push_str(&format!(
            "DTEND:{}\r\n",
            ev.end_time
                .replace([':', '-'], "")
                .chars()
                .take(15)
                .collect::<String>()
        ));
        if let Some(desc) = &ev.description {
            ical.push_str(&format!("DESCRIPTION:{}\r\n", desc.replace('\n', "\\n")));
        }
        if let Some(loc) = &ev.location {
            ical.push_str(&format!("LOCATION:{}\r\n", loc.replace('\n', " ")));
        }
        ical.push_str("END:VEVENT\r\n");
    }
    ical.push_str("END:VCALENDAR\r\n");
    ical
}

#[tauri::command]
async fn export_user_data(db_state: State<'_, DbState>) -> Result<serde_json::Value, String> {
    use std::io::Write;

    let vaults = db_state.get_vaults().map_err(|e| e.to_string())?;

    // Write to user's home dir / Documents if available
    let export_dir = dirs::document_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| std::path::PathBuf::from("."));

    let timestamp = chrono::Utc::now().format("%Y%m%d_%H%M%S").to_string();
    let zip_path = export_dir.join(format!("synapse_export_{timestamp}.zip"));

    let zip_file = std::fs::File::create(&zip_path)
        .map_err(|e| format!("Failed to create export file: {e}"))?;
    let mut zip = zip::ZipWriter::new(zip_file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    let mut vault_summaries = Vec::new();

    for vault in &vaults {
        let pages = db_state.get_pages_by_vault(&vault.id).unwrap_or_default();
        let events = db_state
            .get_calendar_events_by_vault(&vault.id)
            .unwrap_or_default();
        let quests = db_state.get_quests_by_vault(&vault.id).unwrap_or_default();

        let vault_dir = format!("{}/", vault.name.replace(['/', '\\', ':'], "_"));

        // Pages → Markdown
        for page in &pages {
            let blocks = db_state.get_blocks_by_page_id(&page.id).unwrap_or_default();
            let mut md = format!("# {}\n\n", page.title);
            for block in &blocks {
                let line = block_to_markdown(&block.block_type, &block.content);
                if !line.is_empty() {
                    md.push_str(&line);
                    md.push_str("\n\n");
                }
            }
            let safe_title = page.title.replace(['/', '\\', ':'], "_");
            let file_name = format!("{vault_dir}pages/{safe_title}.md");
            zip.start_file(&file_name, options)
                .map_err(|e| e.to_string())?;
            zip.write_all(md.as_bytes()).map_err(|e| e.to_string())?;
        }

        // Calendar events → iCal
        if !events.is_empty() {
            let ical = events_to_ical(&events);
            let file_name = format!("{vault_dir}calendar.ics");
            zip.start_file(&file_name, options)
                .map_err(|e| e.to_string())?;
            zip.write_all(ical.as_bytes()).map_err(|e| e.to_string())?;
        }

        // Quests → JSON
        if !quests.is_empty() {
            let quests_json =
                serde_json::to_string_pretty(&quests).unwrap_or_else(|_| "[]".to_string());
            let file_name = format!("{vault_dir}quests.json");
            zip.start_file(&file_name, options)
                .map_err(|e| e.to_string())?;
            zip.write_all(quests_json.as_bytes())
                .map_err(|e| e.to_string())?;
        }

        // Capture items → JSON
        let captures = db_state
            .get_capture_items_by_vault(&vault.id)
            .unwrap_or_default();
        if !captures.is_empty() {
            let json = serde_json::to_string_pretty(&captures).unwrap_or_else(|_| "[]".to_string());
            let file_name = format!("{vault_dir}captures.json");
            zip.start_file(&file_name, options)
                .map_err(|e| e.to_string())?;
            zip.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        }

        // Habits → JSON
        let habits = db_state.get_habits_by_vault(&vault.id).unwrap_or_default();
        if !habits.is_empty() {
            let json = serde_json::to_string_pretty(&habits).unwrap_or_else(|_| "[]".to_string());
            let file_name = format!("{vault_dir}habits.json");
            zip.start_file(&file_name, options)
                .map_err(|e| e.to_string())?;
            zip.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        }

        vault_summaries.push(serde_json::json!({
            "id": vault.id,
            "name": vault.name,
            "type": vault.vault_type,
            "pages": pages.len(),
            "captures": captures.len(),
            "habits": habits.len(),
        }));
    }

    // Manifest
    let manifest = serde_json::json!({
        "exported_at": chrono::Utc::now().to_rfc3339(),
        "synapse_version": "0.1.0",
        "vaults": vault_summaries,
    });
    zip.start_file("export_manifest.json", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(manifest.to_string().as_bytes())
        .map_err(|e| e.to_string())?;

    zip.finish()
        .map_err(|e| format!("Failed to finalize export: {e}"))?;

    let path_str = zip_path.to_string_lossy().to_string();
    Ok(serde_json::json!({ "path": path_str, "status": "ok" }))
}

fn setup_app(
    app: &mut tauri::App,
    app_data_dir: PathBuf,
    auth_state: std::sync::Arc<crate::auth::AuthState>,
    synix_state: synix_client::SynixSidecarState,
) -> AppResult<()> {
    let temp_root = app_data_dir.join("tmp");

    // Crash recovery must run before user sees the PIN prompt.
    chroma_envelope::cleanup_stale_chroma_dirs(&temp_root)?;

    let state = Arc::new(CryptoState::new(app_data_dir.clone())?);
    app.manage(state.clone());
    let db_state = DbState::new(&app_data_dir)?;
    let sync_db_state = Arc::new(db_state.clone());
    app.manage(db_state.clone());

    let model_mgr = model_manager::ModelManagerState::new();
    app.manage(model_mgr);

    app.manage(synix_state.clone());
    app.manage(MinimalModeFlag(std::sync::atomic::AtomicBool::new(false)));
    app.manage(LocalVaultManager::new());

    // Phase 16A.5: MCP Server state — is_locked starts true (app starts locked)
    let mcp_is_locked = Arc::new(std::sync::atomic::AtomicBool::new(true));
    app.manage(McpServerState {
        handle: tokio::sync::Mutex::new(None),
        is_locked: mcp_is_locked,
    });

    sync_worker::start_sync_loop(
        sync_db_state,
        auth_state.clone(),
        state.clone(),
        app.handle().clone(),
    );

    // Start the Ghost Arc pilot (runs every 30 min)
    let pilot_db = Arc::new(db_state.clone());
    let pilot_synix = synix_state;
    let pilot_handle = app.handle().clone();
    sectograph_pilot::start_pilot_loop(pilot_db, pilot_synix, pilot_handle);

    // Start the Ghost Link engine (runs every 2 hours)
    let link_db = Arc::new(db_state.clone());
    let link_embedding = Arc::new(embedding::EmbeddingEngine::new());
    let link_vector_store = Arc::new(vector_store::default_vector_store());
    let link_handle = app.handle().clone();
    ghost_link_engine::start_link_engine_loop(
        link_db,
        link_embedding.clone(),
        link_vector_store.clone(),
        link_handle,
    );

    // Manage embedding and vector store for IPC access
    app.manage(link_embedding);
    app.manage(link_vector_store);

    // Phase 9 Block 3: Voice engine (feature-gated)
    #[cfg(feature = "voice")]
    {
        let voice_engine = Arc::new(voice_engine::VoiceEngine::new());
        app.manage(voice_engine);
    }

    Ok(())
}

#[tauri::command]
fn is_onboarding_complete(state: State<DbState>) -> Result<bool, String> {
    let val = state.get_app_setting("onboarding_completed")?;
    Ok(val.as_deref() == Some("true"))
}

#[tauri::command]
fn mark_onboarding_complete(state: State<DbState>) -> Result<(), String> {
    state.set_app_setting("onboarding_completed", "true")
}

// ─── Phase 16A.5: MCP Server Commands ──────────────────────────────────────

#[tauri::command]
async fn start_mcp_server(
    db_state: State<'_, DbState>,
    mcp_state: State<'_, McpServerState>,
    port: u16,
    api_key: String,
) -> Result<(), String> {
    // Refuse to start if app is locked
    if mcp_state
        .is_locked
        .load(std::sync::atomic::Ordering::SeqCst)
    {
        return Err("Cannot start MCP server while app is locked".to_string());
    }

    // Stop any existing server first
    {
        let mut handle = mcp_state.handle.lock().await;
        if let Some(h) = handle.take() {
            h.stop();
        }
    }

    let db = db_state.inner().clone();
    let is_locked = mcp_state.is_locked.clone();
    let server_handle = mcp_server::start_server(port, api_key, db, is_locked).await?;

    let mut handle = mcp_state.handle.lock().await;
    *handle = Some(server_handle);

    Ok(())
}

#[tauri::command]
async fn stop_mcp_server(mcp_state: State<'_, McpServerState>) -> Result<(), String> {
    let mut handle = mcp_state.handle.lock().await;
    if let Some(h) = handle.take() {
        h.stop();
    }
    Ok(())
}

#[tauri::command]
async fn get_mcp_server_status(mcp_state: State<'_, McpServerState>) -> Result<String, String> {
    let handle = mcp_state.handle.lock().await;
    if handle.is_some() {
        Ok("running".to_string())
    } else {
        Ok("stopped".to_string())
    }
}

fn main() {
    // Sentry guard must be the first binding and last to drop — no-op when SENTRY_DSN is unset.
    let _sentry_guard = std::env::var("SENTRY_DSN")
        .ok()
        .filter(|dsn| !dsn.is_empty())
        .map(|dsn| {
            sentry::init((
                dsn,
                sentry::ClientOptions {
                    release: sentry::release_name!(),
                    environment: Some(
                        std::env::var("SENTRY_ENVIRONMENT")
                            .unwrap_or_else(|_| "production".to_string())
                            .into(),
                    ),
                    ..Default::default()
                },
            ))
        });

    let default_panic = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        sentry::integrations::panic::panic_handler(info);
        default_panic(info);
    }));

    // Create synix state before builder so we can capture a clone for
    // the .run() shutdown handler (Tauri v2 canonical pattern).
    let synix_state = synix_client::SynixSidecarState::new();
    let synix_for_shutdown = synix_state.clone();

    tauri::Builder::default()
        .register_uri_scheme_protocol("vault-image", serve_vault_image)
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let data_dir = app.path().app_data_dir().unwrap_or_else(|_| {
                std::env::current_dir()
                    .unwrap_or_else(|_| PathBuf::from("."))
                    .join(".synapse_data")
            });

            let auth_state = std::sync::Arc::new(crate::auth::AuthState::new(data_dir.clone()));
            app.manage(auth_state.clone());

            setup_app(app, data_dir, auth_state, synix_state).map_err(|e| {
                Box::new(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    e.to_string(),
                )) as Box<dyn std::error::Error>
            })
        })
        .invoke_handler(tauri::generate_handler![
            init_crypto,
            unlock_app,
            lock_app,
            reset_local_app_state,
            change_pin,
            is_crypto_initialized,
            get_sync_diagnostics,
            get_storage_diagnostics,
            open_local_vault,
            close_local_vault,
            unlock_chroma,
            lock_chroma,
            save_image_to_vault,
            crate::auth::start_google_oauth,
            crate::auth::poll_google_oauth,
            crate::auth::get_auth_state,
            crate::auth::validate_auth_session,
            crate::auth::get_access_token,
            crate::auth::logout,
            crate::auth::delete_account_route,
            crate::auth::flush_analytics_events,
            crate::auth::search_vault_remote,
            get_pages,
            get_vaults,
            create_vault,
            get_folders,
            get_deleted_folders,
            create_folder,
            move_folder,
            get_pages_for_vault,
            get_deleted_pages_for_vault,
            get_canvases,
            get_deleted_canvases,
            create_page,
            update_page,
            move_page,
            delete_page,
            permanently_delete_page,
            delete_vault,
            delete_folder,
            permanently_delete_folder,
            get_blocks,
            get_canvas_nodes,
            get_canvas_edges,
            create_canvas,
            update_canvas,
            move_canvas,
            delete_canvas,
            permanently_delete_canvas,
            get_canvas_nodes_for_canvas,
            get_canvas_edges_for_canvas,
            upsert_block,
            upsert_canvas_node,
            upsert_canvas_edge,
            get_quest_collections,
            get_deleted_quest_collections,
            create_quest_collection,
            update_quest_collection,
            delete_quest_collection,
            get_quests,
            get_deleted_quests,
            create_quest,
            update_quest,
            delete_quest,
            get_quest_subtasks,
            get_quest_reminders,
            get_quest_attachments,
            upsert_quest_subtask,
            delete_quest_subtask,
            upsert_quest_reminder,
            delete_quest_reminder,
            upsert_quest_attachment,
            delete_quest_attachment,
            get_habits,
            create_habit,
            update_habit,
            delete_habit,
            get_habit_completions,
            upsert_habit_completion,
            complete_habit,
            get_calendar_events,
            get_calendar_events_by_range,
            create_calendar_event,
            update_calendar_event,
            delete_calendar_event,
            get_event_reminders,
            upsert_event_reminder,
            delete_event_reminder,
            get_time_blocks,
            get_time_blocks_by_range,
            create_time_block,
            update_time_block,
            delete_time_block,
            get_tags,
            create_tag,
            update_tag,
            delete_tag,
            get_entity_tags,
            get_entities_by_tag,
            create_entity_tag,
            delete_entity_tag,
            get_edges_by_entity,
            get_edges_by_vault,
            create_edge,
            update_edge,
            delete_edge,
            get_page_versions,
            create_page_version,
            delete_page_version,
            // --- Phase 8: Domain F ---
            get_capture_items,
            get_untriaged_captures,
            create_capture_item,
            update_capture_item,
            delete_capture_item,
            // --- Phase 9: Synix Conversations ---
            get_synix_conversations,
            create_synix_conversation,
            delete_synix_conversation,
            get_synix_messages,
            send_synix_message,
            // --- Phase 9: Sectograph Pilot ---
            trigger_ghost_arc_generation,
            cleanup_ghost_arcs,
            // --- Phase 9: Ghost Link Engine ---
            trigger_ghost_link_scan,
            // --- Phase 9: Ghost Entities (LOCAL ONLY) ---
            get_ghost_arcs,
            update_ghost_arc,
            get_ghost_links,
            get_all_ghost_links,
            update_ghost_link,
            // --- Phase 9: IPC Hardening (Block 8) ---
            get_conversations,
            accept_ghost_arc,
            dismiss_ghost_arc,
            accept_ghost_link,
            dismiss_ghost_link,
            // --- Phase 9: Domain G (Synix AI) ---
            synix_chat,
            synix_health_check,
            synix_get_models,
            // --- Phase 10: Smart Features ---
            synix_chat_with_tools,
            suggest_tags_for_page,
            apply_suggested_tag,
            promote_ghost_link,
            nlp_parse_quest,
            check_model_status,
            start_model_download,
            cancel_model_download,
            delete_model,
            get_hardware_info,
            set_minimal_mode,
            get_ai_engine_status,
            // --- Phase 9 Block 3: Voice Pipeline ---
            start_voice_capture,
            stop_voice_capture,
            // --- Phase 15: Onboarding ---
            is_onboarding_complete,
            mark_onboarding_complete,
            // --- Phase 16A.5: MCP Server ---
            start_mcp_server,
            stop_mcp_server,
            get_mcp_server_status,
            crate::auth::complete_onboarding_remote,
            crate::auth::submit_exit_survey_remote,
            // --- Phase 17.0: Tech debt closure ---
            synix_benchmark_prompt,
            export_user_data,
            // --- Phase 17.1: Feedback Infrastructure ---
            crate::auth::submit_feedback,
            crate::auth::get_app_version,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Synapse desktop backend")
        .run(move |_handle, event| {
            if let tauri::RunEvent::Exit = event {
                // Gracefully terminate the sidecar to free GPU VRAM.
                let _ = synix_for_shutdown.shutdown_sidecar_sync();
            }
        });
}
