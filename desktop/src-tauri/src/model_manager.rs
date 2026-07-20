use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::Emitter;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub filename: String,
    pub size_bytes: u64,
    pub status: String,               // "missing" | "downloading" | "ready"
    pub progress_percent: Option<f64>,
    pub required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwareInfo {
    pub cpu_cores: u32,
    pub total_ram_mb: u64,
    pub gpu_name: String,
    pub vram_mb: u64,
}

pub struct ModelManagerState {
    pub cancel_flag: Arc<AtomicBool>,
    pub download_progress: Arc<Mutex<Option<DownloadProgress>>>,
}

#[derive(Debug, Clone)]
pub struct DownloadProgress {
    pub model_id: String,
    pub bytes_downloaded: u64,
    pub bytes_total: u64,
}

impl ModelManagerState {
    pub fn new() -> Self {
        Self {
            cancel_flag: Arc::new(AtomicBool::new(false)),
            download_progress: Arc::new(Mutex::new(None)),
        }
    }
}

/// Returns the model storage directory: ~/.synapse/models/
pub fn get_models_dir() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".synapse").join("models")
}

/// Check the status of all known models.
pub fn check_model_status(progress: &Option<DownloadProgress>) -> Vec<ModelInfo> {
    let models_dir = get_models_dir();

    let gemma_path = models_dir.join("gemma-4-e4b-it-Q4_K_M.gguf");
    let gemma_status = if gemma_path.exists() {
        "ready"
    } else if progress.as_ref().map_or(false, |p| p.model_id == "gemma-4") {
        "downloading"
    } else {
        "missing"
    };

    let gemma_progress = if gemma_status == "downloading" {
        progress.as_ref().map(|p| {
            if p.bytes_total > 0 {
                (p.bytes_downloaded as f64 / p.bytes_total as f64) * 100.0
            } else {
                0.0
            }
        })
    } else {
        None
    };

    vec![
        ModelInfo {
            id: "gemma-4".to_string(),
            name: "Gemma 4 E4B IT (Q4_K_M)".to_string(),
            filename: "gemma-4-e4b-it-Q4_K_M.gguf".to_string(),
            size_bytes: 4_800_000_000, // ~4.5 GB
            status: gemma_status.to_string(),
            progress_percent: gemma_progress,
            required: true,
        },
        ModelInfo {
            id: "whisper-tiny".to_string(),
            name: "Whisper Tiny EN (STT)".to_string(),
            filename: "whisper-tiny.en".to_string(),
            size_bytes: 40_000_000, // ~40 MB
            status: "auto".to_string(), // Auto-downloads via hf-hub
            progress_percent: None,
            required: false,
        },
        ModelInfo {
            id: "minilm".to_string(),
            name: "MiniLM-L6-v2 (Embeddings)".to_string(),
            filename: "all-MiniLM-L6-v2".to_string(),
            size_bytes: 90_000_000, // ~90 MB
            status: "auto".to_string(), // Auto-downloads via hf-hub
            progress_percent: None,
            required: false,
        },
    ]
}

/// Get basic hardware info. GPU detection is best-effort.
pub fn get_hardware_info() -> HardwareInfo {
    let cpu_cores = std::thread::available_parallelism()
        .map(|p| p.get() as u32)
        .unwrap_or(1);

    // Total RAM via sysinfo (already a transitive dep of Tauri)
    // Use a simple fallback approach
    let total_ram_mb = {
        #[cfg(target_os = "windows")]
        {
            // Use winapi-style approach or fallback
            // For now, use a safe default
            let info = sys_info_simple();
            info.0
        }
        #[cfg(not(target_os = "windows"))]
        {
            8192 // Safe default
        }
    };

    HardwareInfo {
        cpu_cores,
        total_ram_mb,
        gpu_name: detect_gpu_name(),
        vram_mb: 0, // VRAM detection is complex — show "Unknown" in UI
    }
}

#[cfg(target_os = "windows")]
fn sys_info_simple() -> (u64, ) {
    // Use std::process::Command to query systeminfo or wmic
    // Fallback to 8192 MB if detection fails
    let output = std::process::Command::new("wmic")
        .args(["computersystem", "get", "TotalPhysicalMemory"])
        .output();
    
    match output {
        Ok(out) => {
            let text = String::from_utf8_lossy(&out.stdout);
            let bytes: u64 = text.lines()
                .find_map(|line| line.trim().parse::<u64>().ok())
                .unwrap_or(8_589_934_592);
            (bytes / (1024 * 1024),)
        }
        Err(_) => (8192,)
    }
}

fn detect_gpu_name() -> String {
    #[cfg(target_os = "windows")]
    {
        let output = std::process::Command::new("wmic")
            .args(["path", "win32_videocontroller", "get", "Name"])
            .output();
        
        match output {
            Ok(out) => {
                let text = String::from_utf8_lossy(&out.stdout);
                text.lines()
                    .skip(1) // Skip header
                    .find(|line| !line.trim().is_empty())
                    .map(|s| s.trim().to_string())
                    .unwrap_or_else(|| "Unknown GPU".to_string())
            }
            Err(_) => "Unknown GPU".to_string(),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        "Unknown GPU".to_string()
    }
}

/// Starts a background download of the Gemma 4 GGUF model.
/// Emits `synix://model-download-progress` events.
/// Respects the cancel_flag for cooperative cancellation.
pub async fn download_model(
    model_id: String,
    state: Arc<ModelManagerState>,
    app_handle: tauri::AppHandle,
) -> Result<(), String> {
    // Reset cancel flag
    state.cancel_flag.store(false, Ordering::SeqCst);

    let models_dir = get_models_dir();
    std::fs::create_dir_all(&models_dir).map_err(|e| format!("Failed to create models dir: {}", e))?;

    let target_path = models_dir.join("gemma-4-e4b-it-Q4_K_M.gguf");
    let temp_path = models_dir.join("gemma-4-e4b-it-Q4_K_M.gguf.part");

    // Placeholder URL — to be replaced with actual HuggingFace/mirror URL
    let download_url = "https://huggingface.co/google/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_K_M.gguf";

    let client = reqwest::Client::new();
    let response = client.get(download_url)
        .send()
        .await
        .map_err(|e| format!("Download request failed: {}", e))?;

    let total_size = response.content_length().unwrap_or(0);
    let mut downloaded: u64 = 0;

    // Update progress state
    {
        let mut progress = state.download_progress.lock().await;
        *progress = Some(DownloadProgress {
            model_id: model_id.clone(),
            bytes_downloaded: 0,
            bytes_total: total_size,
        });
    }

    let mut file = tokio::fs::File::create(&temp_path)
        .await
        .map_err(|e| format!("Failed to create temp file: {}", e))?;

    let mut stream = response.bytes_stream();
    use futures_util::StreamExt;
    use tokio::io::AsyncWriteExt;

    let mut last_emit = std::time::Instant::now();

    while let Some(chunk) = stream.next().await {
        // Check cancellation
        if state.cancel_flag.load(Ordering::SeqCst) {
            // Clean up temp file
            drop(file);
            let _ = tokio::fs::remove_file(&temp_path).await;
            {
                let mut progress = state.download_progress.lock().await;
                *progress = None;
            }
            let _ = app_handle.emit("synix://model-download-progress", serde_json::json!({
                "model_id": model_id,
                "status": "cancelled",
            }));
            return Err("Download cancelled".to_string());
        }

        let chunk = chunk.map_err(|e| format!("Download stream error: {}", e))?;
        file.write_all(&chunk).await.map_err(|e| format!("Write error: {}", e))?;
        downloaded += chunk.len() as u64;

        // Update progress state
        {
            let mut progress = state.download_progress.lock().await;
            if let Some(ref mut p) = *progress {
                p.bytes_downloaded = downloaded;
            }
        }

        // Emit progress event (throttled to max 2Hz)
        if last_emit.elapsed() > std::time::Duration::from_millis(500) {
            let percent = if total_size > 0 {
                (downloaded as f64 / total_size as f64) * 100.0
            } else {
                0.0
            };
            let _ = app_handle.emit("synix://model-download-progress", serde_json::json!({
                "model_id": model_id,
                "bytes_downloaded": downloaded,
                "bytes_total": total_size,
                "percent": percent,
                "status": "downloading",
            }));
            last_emit = std::time::Instant::now();
        }
    }

    file.flush().await.map_err(|e| format!("Flush error: {}", e))?;
    drop(file);

    // Rename temp → final
    tokio::fs::rename(&temp_path, &target_path)
        .await
        .map_err(|e| format!("Failed to rename model file: {}", e))?;

    // Clear progress
    {
        let mut progress = state.download_progress.lock().await;
        *progress = None;
    }

    // Emit completion
    let _ = app_handle.emit("synix://model-download-progress", serde_json::json!({
        "model_id": model_id,
        "status": "complete",
        "percent": 100.0,
    }));

    Ok(())
}

/// Delete a model from disk.
pub fn delete_model(model_id: &str) -> Result<(), String> {
    let models_dir = get_models_dir();
    let filename = match model_id {
        "gemma-4" => "gemma-4-e4b-it-Q4_K_M.gguf",
        _ => return Err(format!("Unknown model: {}", model_id)),
    };
    let path = models_dir.join(filename);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("Failed to delete: {}", e))?;
    }
    Ok(())
}
