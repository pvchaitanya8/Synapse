use anyhow::{Context, Result};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader},
    pin::Pin,
    process::{Child, Command, Stdio},
    sync::Arc,
    time::Duration,
};
use tokio::sync::Mutex;

#[derive(Clone, PartialEq, Debug)]
pub enum SynixStatus {
    NotStarted,
    Starting,
    Ready,
    Error(String),
}

struct SynixSidecarInner {
    port: u16,
    child: Option<Child>,
    status: SynixStatus,
}

#[derive(Clone)]
pub struct SynixSidecarState {
    inner: Arc<Mutex<SynixSidecarInner>>,
    client: Client,
    model_path: String,
}

impl SynixSidecarState {
    pub fn new() -> Self {
        let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
        let model_path = home
            .join(".synapse")
            .join("models")
            .join("gemma-4-e4b-it-Q4_K_M.gguf")
            .to_string_lossy()
            .to_string();

        Self {
            inner: Arc::new(Mutex::new(SynixSidecarInner {
                port: 3721,
                child: None,
                status: SynixStatus::NotStarted,
            })),
            client: Client::new(),
            model_path,
        }
    }

    pub async fn ensure_sidecar_running(&self) -> Result<()> {
        let mut inner = self.inner.lock().await;

        if inner.status == SynixStatus::Ready {
            return Ok(());
        }

        inner.status = SynixStatus::Starting;

        // Determine executable path
        let current_exe = std::env::current_exe()?;
        let current_dir = current_exe.parent().unwrap_or(std::path::Path::new("."));
        #[cfg(target_os = "windows")]
        let sidecar_binary_path = current_dir.join("synix-sidecar.exe");
        #[cfg(not(target_os = "windows"))]
        let sidecar_binary_path = current_dir.join("synix-sidecar");

        // If not running built app but running `cargo run` in dev, we could fallback:
        let sidecar_binary_path = if sidecar_binary_path.exists() {
            sidecar_binary_path
        } else {
            // fallback for dev mode
            #[cfg(target_os = "windows")]
            let p = std::path::PathBuf::from("synix_sidecar/target/release/synix-sidecar.exe");
            #[cfg(not(target_os = "windows"))]
            let p = std::path::PathBuf::from("synix_sidecar/target/release/synix-sidecar");

            p
        };

        let mut child = Command::new(&sidecar_binary_path)
            .arg("--model-path")
            .arg(&self.model_path)
            .arg("--port")
            .arg(inner.port.to_string())
            .arg("--gpu-layers")
            .arg("99")
            .stdout(Stdio::piped())
            .spawn()
            .context(format!(
                "Failed to spawn sidecar at {:?}",
                sidecar_binary_path
            ))?;

        let stdout = child
            .stdout
            .take()
            .context("Failed to grab sidecar stdout")?;
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();

        let (tx, rx) = std::sync::mpsc::channel();
        let port_str = format!("SYNIX_READY port={}", inner.port);

        // Read stdout until SYNIX_READY
        std::thread::spawn(move || {
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break, // EOF
                    Ok(_) => {
                        print!("sidecar: {}", line);
                        if line.contains(&port_str) {
                            let _ = tx.send(true);
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        // 60s timeout
        match rx.recv_timeout(Duration::from_secs(60)) {
            Ok(true) => {
                // Poll health endpoint
                let health_url = format!("http://127.0.0.1:{}/v1/health", inner.port);
                let mut health_ok = false;
                for _ in 0..5 {
                    if let Ok(resp) = self.client.get(&health_url).send().await {
                        if resp.status().is_success() {
                            health_ok = true;
                            break;
                        }
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }

                if health_ok {
                    inner.status = SynixStatus::Ready;
                    inner.child = Some(child);
                    Ok(())
                } else {
                    let _ = child.kill();
                    inner.status = SynixStatus::Error("Health check failed".into());
                    anyhow::bail!("Health check failed after sidecar spawn")
                }
            }
            _ => {
                let _ = child.kill();
                inner.status = SynixStatus::Error("Sidecar startup timeout".into());
                anyhow::bail!("Sidecar startup timeout")
            }
        }
    }

    pub async fn chat_completion(
        &self,
        messages: Vec<ChatMessage>,
        mut temperature: f32,
        max_tokens: u32,
    ) -> Result<ChatResponse> {
        // Retry loop for self-healing
        let mut attempt = 0;
        let max_attempts = 3;

        loop {
            attempt += 1;

            // Ensure running
            self.ensure_sidecar_running().await?;

            let port = { self.inner.lock().await.port };

            let url = format!("http://127.0.0.1:{}/v1/chat/completions", port);

            let req = ChatRequest {
                messages: messages.clone(),
                temperature,
                max_tokens,
                stream: false,
            };

            let response = self.client.post(&url).json(&req).send().await;

            match response {
                Ok(resp) => {
                    let text = resp.text().await.unwrap_or_default();
                    match serde_json::from_str::<ChatResponse>(&text) {
                        Ok(chat_response) => return Ok(chat_response),
                        Err(e) => {
                            eprintln!("Attempt {} failed schema validation: {}", attempt, e);
                            if attempt >= max_attempts {
                                anyhow::bail!(
                                    "Failed schema validation after {} attempts: {}",
                                    max_attempts,
                                    e
                                );
                            }
                            temperature = (temperature - 0.2).max(0.0);
                        }
                    }
                }
                Err(e) => {
                    eprintln!("Attempt {} failed request: {}", attempt, e);
                    if attempt >= max_attempts {
                        return Err(e.into());
                    }
                    // If connection failed, might want to kill sidecar and restart on next attempt
                    let mut inner = self.inner.lock().await;
                    if let Some(mut child) = inner.child.take() {
                        let _ = child.kill();
                    }
                    inner.status = SynixStatus::Error("Connection failed".into());
                }
            }
        }
    }

    /// Streaming variant of chat_with_tools. Sends a stream:true request to the
    /// sidecar and returns a Stream that yields ChatDelta chunks.
    pub async fn chat_with_tools_stream(
        &self,
        mut messages: Vec<ChatMessage>,
        tools: &[crate::tool_schemas::ToolDef],
        temperature: f32,
        max_tokens: u32,
    ) -> Result<Pin<Box<dyn futures_util::stream::Stream<Item = Result<ChatDelta, String>> + Send>>>
    {
        self.ensure_sidecar_running().await?;

        // Build and prepend tool-aware system prompt
        let tool_system = crate::tool_schemas::build_tool_system_prompt(tools);
        messages.insert(
            0,
            ChatMessage {
                role: "system".to_string(),
                content: tool_system,
            },
        );

        let port = { self.inner.lock().await.port };
        let url = format!("http://127.0.0.1:{}/v1/chat/completions", port);

        let req = ChatRequest {
            messages,
            temperature,
            max_tokens,
            stream: true,
        };

        let response = self
            .client
            .post(&url)
            .json(&req)
            .send()
            .await
            .context("Failed to initiate streaming request to sidecar")?;

        let (tx, rx) = tokio::sync::mpsc::channel::<Result<ChatDelta, String>>(256);

        tokio::task::spawn(async move {
            use futures_util::StreamExt;
            let mut byte_stream = response.bytes_stream();
            let mut buffer = String::new();

            'outer: while let Some(chunk_result) = byte_stream.next().await {
                let bytes = match chunk_result {
                    Ok(b) => b,
                    Err(e) => {
                        let _ = tx.send(Err(e.to_string())).await;
                        break;
                    }
                };
                buffer.push_str(&String::from_utf8_lossy(&bytes));

                loop {
                    match buffer.find('\n') {
                        None => break,
                        Some(pos) => {
                            let line = buffer[..pos].trim().to_string();
                            buffer.drain(..=pos);

                            if line.starts_with("data: ") {
                                let data = &line[6..];
                                if data == "[DONE]" {
                                    break 'outer;
                                }
                                if let Ok(v) = serde_json::from_str::<serde_json::Value>(data) {
                                    let delta_text = v["choices"][0]["delta"]["content"]
                                        .as_str()
                                        .unwrap_or("")
                                        .to_string();
                                    let finish = v["choices"][0]["finish_reason"]
                                        .as_str()
                                        .map(|s| s.to_string());
                                    let d = ChatDelta {
                                        delta: delta_text,
                                        finish_reason: finish.clone(),
                                    };
                                    if tx.send(Ok(d)).await.is_err() {
                                        break 'outer;
                                    }
                                    if finish.as_deref() == Some("stop") {
                                        break 'outer;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        let stream = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });
        Ok(Box::pin(stream))
    }

    pub async fn health_check(&self) -> Result<serde_json::Value> {
        self.ensure_sidecar_running().await?;
        let port = { self.inner.lock().await.port };
        let url = format!("http://127.0.0.1:{}/v1/health", port);
        let res: serde_json::Value = self.client.get(&url).send().await?.json().await?;
        Ok(res)
    }

    pub async fn get_models(&self) -> Result<serde_json::Value> {
        self.ensure_sidecar_running().await?;
        let port = { self.inner.lock().await.port };
        let url = format!("http://127.0.0.1:{}/v1/models", port);
        let res: serde_json::Value = self.client.get(&url).send().await?.json().await?;
        Ok(res)
    }

    pub async fn shutdown_sidecar(&self) -> Result<()> {
        let mut inner = self.inner.lock().await;
        if let Some(mut child) = inner.child.take() {
            let _ = child.kill();
        }
        inner.status = SynixStatus::NotStarted;
        Ok(())
    }

    pub fn shutdown_sidecar_sync(&self) -> Result<()> {
        let rt = tokio::runtime::Runtime::new()?;
        rt.block_on(self.shutdown_sidecar())
    }
}

// --- Types ---

#[derive(Debug, Clone)]
pub struct ChatDelta {
    pub delta: String,
    pub finish_reason: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct ChatRequest {
    pub messages: Vec<ChatMessage>,
    #[serde(default = "default_temp")]
    pub temperature: f32,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
    #[serde(default)]
    pub stream: bool,
}

fn default_temp() -> f32 {
    0.7
}
fn default_max_tokens() -> u32 {
    1024
}

#[derive(Serialize, Deserialize, Debug)]
pub struct ChatResponse {
    pub id: String,
    pub choices: Vec<ChatChoice>,
    pub usage: Option<ChatUsage>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct ChatChoice {
    pub index: u32,
    pub message: ChatMessage,
    pub finish_reason: Option<String>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct ChatUsage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub total_tokens: u32,
}
