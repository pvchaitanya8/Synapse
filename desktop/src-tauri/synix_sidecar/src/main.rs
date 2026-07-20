use std::{
    net::SocketAddr,
    sync::Arc,
    time::Instant,
};
use anyhow::{Context, Result};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response, sse::{Event, Sse}},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use llama_cpp_2::{
    context::params::LlamaContextParams,
    llama_backend::LlamaBackend,
    llama_batch::LlamaBatch,
    model::{params::LlamaModelParams, LlamaModel},
    token::data_array::LlamaTokenDataArray,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, Mutex};
use tokio_stream::wrappers::ReceiverStream;
use tower_http::cors::CorsLayer;
use uuid::Uuid;

// ─── CLI Args ─────────────────────────────────────────────────────────────────

#[derive(Debug)]
struct CliArgs {
    model_path: String,
    port: u16,
    gpu_layers: u32,
    ctx_size: u32,
}

fn parse_args() -> Result<CliArgs> {
    let mut args = std::env::args().skip(1);
    let mut cli = CliArgs {
        model_path: String::new(),
        port: 3721,
        gpu_layers: 99,
        ctx_size: 4096,
    };

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--model-path"  => cli.model_path  = args.next().context("Missing value for --model-path")?,
            "--port"        => cli.port        = args.next().context("Missing value for --port")?.parse()?,
            "--gpu-layers"  => cli.gpu_layers  = args.next().context("Missing value for --gpu-layers")?.parse()?,
            "--ctx-size"    => cli.ctx_size    = args.next().context("Missing value for --ctx-size")?.parse()?,
            other           => anyhow::bail!("Unknown argument: {}", other),
        }
    }

    if cli.model_path.is_empty() {
        anyhow::bail!("--model-path is required");
    }
    Ok(cli)
}

// ─── App State ────────────────────────────────────────────────────────────────

struct AppState {
    model:          LlamaModel,
    backend:        Arc<LlamaBackend>,
    model_path:     String,
    start_time:     Instant,
    ctx_params:     LlamaContextParams,
    /// Serialises inference: one request at a time to avoid VRAM pressure.
    inference_lock: Mutex<()>,
}

// ─── Main ─────────────────────────────────────────────────────────────────────

#[tokio::main]
async fn main() -> Result<()> {
    let args = parse_args()?;

    let backend      = Arc::new(LlamaBackend::init()?);
    let model_params = LlamaModelParams::default().with_n_gpu_layers(args.gpu_layers);
    let model        = LlamaModel::load_from_file(&backend, &args.model_path, &model_params)
        .with_context(|| format!("Failed to load model from {}", args.model_path))?;

    let ctx_size = std::num::NonZeroU32::new(args.ctx_size)
        .ok_or_else(|| anyhow::anyhow!("ctx_size must be > 0"))?;
    let ctx_params = LlamaContextParams::default()
        .with_n_ctx(Some(ctx_size));

    let state = Arc::new(AppState {
        model,
        backend,
        model_path: args.model_path.clone(),
        start_time: Instant::now(),
        ctx_params,
        inference_lock: Mutex::new(()),
    });

    let app = Router::new()
        .route("/v1/health",            get(health_handler))
        .route("/v1/models",            get(models_handler))
        .route("/v1/chat/completions",  post(chat_completions_handler))
        .layer(CorsLayer::permissive())
        .with_state(state);

    let addr     = SocketAddr::from(([127, 0, 0, 1], args.port));
    let listener = tokio::net::TcpListener::bind(addr).await?;

    // Parent process watches for this exact line on stdout.
    println!("SYNIX_READY port={}", args.port);

    let shutdown = async {
        tokio::signal::ctrl_c().await.expect("failed to install Ctrl+C handler");
        println!("Received exit signal — shutting down.");
    };

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown)
        .await?;

    Ok(())
}

// ─── Endpoint: GET /v1/health ─────────────────────────────────────────────────

#[derive(Serialize)]
struct HealthResponse {
    status:         &'static str,
    model:          String,
    uptime_seconds: u64,
}

async fn health_handler(State(state): State<Arc<AppState>>) -> Json<HealthResponse> {
    let model = model_filename(&state.model_path);
    Json(HealthResponse {
        status:         "ok",
        model,
        uptime_seconds: state.start_time.elapsed().as_secs(),
    })
}

// ─── Endpoint: GET /v1/models ─────────────────────────────────────────────────

#[derive(Serialize)]
struct ModelsResponse { data: Vec<ModelData> }

#[derive(Serialize)]
struct ModelData { id: String, object: &'static str }

async fn models_handler(State(state): State<Arc<AppState>>) -> Json<ModelsResponse> {
    Json(ModelsResponse {
        data: vec![ModelData { id: model_filename(&state.model_path), object: "model" }],
    })
}

// ─── Endpoint: POST /v1/chat/completions ─────────────────────────────────────

#[derive(Deserialize, Debug)]
struct ChatMessage { role: String, content: String }

#[derive(Deserialize, Debug)]
struct ChatRequest {
    messages:    Vec<ChatMessage>,
    #[serde(default = "default_temperature")] temperature: f32,
    #[serde(default = "default_max_tokens")]  max_tokens:  u32,
    #[serde(default)]                         stream:      bool,
}

fn default_temperature() -> f32 { 0.7 }
fn default_max_tokens()  -> u32 { 1024 }

#[derive(Serialize)]
struct ChatResponse {
    id:      String,
    object:  &'static str,
    created: i64,
    model:   String,
    choices: Vec<ChatChoice>,
    usage:   ChatUsage,
}

#[derive(Serialize)]
struct ChatChoice {
    index:         u32,
    message:       OutputMessage,
    finish_reason: &'static str,
}

#[derive(Serialize)]
struct OutputMessage { role: &'static str, content: String }

#[derive(Serialize)]
struct ChatUsage {
    prompt_tokens:     u32,
    completion_tokens: u32,
    total_tokens:      u32,
}

// SSE streaming types
#[derive(Serialize)]
struct StreamChunk    { id: String, choices: Vec<StreamChoice> }
#[derive(Serialize)]
struct StreamChoice   { delta: StreamDelta, index: u32 }
#[derive(Serialize)]
struct StreamDelta    { content: String }

async fn chat_completions_handler(
    State(state): State<Arc<AppState>>,
    Json(req):    Json<ChatRequest>,
) -> Response {
    // Serialise: only one inference at a time.
    let _lock = state.inference_lock.lock().await;

    // Build Gemma 4 chat prompt
    let mut formatted = String::new();
    for msg in &req.messages {
        formatted.push_str(&format!(
            "<start_of_turn>{}\n{}<end_of_turn>\n",
            msg.role, msg.content
        ));
    }
    formatted.push_str("<start_of_turn>model\n");

    let prompt_tokens = match state.model.str_to_token(
        &formatted,
        llama_cpp_2::model::AddBos::Always,
    ) {
        Ok(t)  => t,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "Tokenisation failed").into_response(),
    };

    let temperature = req.temperature;

    if req.stream {
        // ── STREAMING PATH ────────────────────────────────────────────────────
        //
        // LlamaContext / LlamaBatch are NOT Send (raw C pointers). They must
        // never cross an await point. Solution:
        //   1. spawn_blocking  — runs inference on a dedicated thread pool.
        //   2. mpsc channel    — bridges the blocking thread to async land.
        //   3. ReceiverStream  — wraps the channel receiver as a Stream.
        //   4. Sse::new        — turns the stream into an SSE response.
        //
        // No non-Send type ever crosses an await boundary. ✓
        // ─────────────────────────────────────────────────────────────────────

        let (tx, rx)   = mpsc::channel::<String>(256);
        let state2     = state.clone();
        let tokens     = prompt_tokens;
        let max_tokens = req.max_tokens;
        let req_id     = format!("chatcmpl-{}", Uuid::new_v4());

        tokio::task::spawn_blocking(move || {
            stream_inference(state2, tokens, max_tokens, temperature, req_id, tx);
        });

        let sse_stream = tokio_stream::StreamExt::map(
            ReceiverStream::new(rx),
            |data| Ok::<Event, std::convert::Infallible>(Event::default().data(data)),
        );

        Sse::new(sse_stream).into_response()

    } else {
        // ── NON-STREAMING PATH ────────────────────────────────────────────────
        // Also runs in spawn_blocking for the same non-Send reason.

        let state2     = state.clone();
        let tokens     = prompt_tokens;
        let max_tokens = req.max_tokens;

        let result = tokio::task::spawn_blocking(move || {
            blocking_inference(state2, tokens, max_tokens, temperature)
        }).await;

        match result {
            Ok(Ok(resp))  => Json(resp).into_response(),
            Ok(Err(e))    => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
            Err(e)        => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        }
    }
}

// ─── Blocking helpers (no async, no Send constraints) ────────────────────────

/// Streaming inference: runs entirely on a blocking thread, emits token JSON
/// strings into `tx`, then sends "[DONE]".
fn stream_inference(
    state:         Arc<AppState>,
    prompt_tokens: Vec<llama_cpp_2::token::LlamaToken>,
    max_tokens:    u32,
    temperature:   f32,
    req_id:        String,
    tx:            mpsc::Sender<String>,
) {
    let mut ctx = match state.model.new_context(&state.backend, state.ctx_params.clone()) {
        Ok(c)  => c,
        Err(e) => { eprintln!("stream: new_context failed: {}", e); return; }
    };

    let ctx_len = state.ctx_params.n_ctx().map(|n| n.get() as usize).unwrap_or(4096);
    let mut batch = LlamaBatch::new(ctx_len, 1);
    let last_idx  = (prompt_tokens.len() - 1) as i32;

    for (i, &tok) in prompt_tokens.iter().enumerate() {
        if batch.add(tok, i as i32, &[0], i as i32 == last_idx).is_err() { return; }
    }
    if ctx.decode(&mut batch).is_err() { return; }

    let eot = eot_token(&state);
    let mut dec  = encoding_rs::UTF_8.new_decoder();
    let mut n    = prompt_tokens.len() as i32;
    let mut gen  = 0_u32;

    while gen < max_tokens {
        let selected = sample_with_temperature(&ctx, &batch, temperature);
        if selected == state.model.token_eos() || selected == eot { break; }

        let text = state.model.token_to_piece(selected, &mut dec, false, None).unwrap_or_default();
        let chunk = StreamChunk {
            id: req_id.clone(),
            choices: vec![StreamChoice { delta: StreamDelta { content: text }, index: 0 }],
        };

        // If receiver dropped (client disconnect), stop early.
        if tx.blocking_send(serde_json::to_string(&chunk).unwrap_or_default()).is_err() { return; }

        gen += 1;
        batch.clear();
        if batch.add(selected, n, &[0], true).is_err() { break; }
        if ctx.decode(&mut batch).is_err()              { break; }
        n += 1;
    }

    let _ = tx.blocking_send("[DONE]".to_string());
}

/// Non-streaming inference: runs entirely on a blocking thread, returns a
/// complete ChatResponse.
fn blocking_inference(
    state:         Arc<AppState>,
    prompt_tokens: Vec<llama_cpp_2::token::LlamaToken>,
    max_tokens:    u32,
    temperature:   f32,
) -> anyhow::Result<ChatResponse> {
    let mut ctx = state.model.new_context(&state.backend, state.ctx_params.clone())?;

    let ctx_len   = state.ctx_params.n_ctx().map(|n| n.get() as usize).unwrap_or(4096);
    let mut batch = LlamaBatch::new(ctx_len, 1);
    let last_idx  = (prompt_tokens.len() - 1) as i32;

    for (i, &tok) in prompt_tokens.iter().enumerate() {
        batch.add(tok, i as i32, &[0], i as i32 == last_idx)?;
    }
    ctx.decode(&mut batch)?;

    let eot  = eot_token(&state);
    let mut dec   = encoding_rs::UTF_8.new_decoder();
    let mut n     = prompt_tokens.len() as i32;
    let mut gen   = 0_u32;
    let mut text  = String::new();

    while gen < max_tokens {
        let selected = sample_with_temperature(&ctx, &batch, temperature);
        if selected == state.model.token_eos() || selected == eot { break; }

        text.push_str(&state.model.token_to_piece(selected, &mut dec, false, None).unwrap_or_default());
        gen += 1;

        batch.clear();
        if batch.add(selected, n, &[0], true).is_err() { break; }
        if ctx.decode(&mut batch).is_err()              { break; }
        n += 1;
    }

    Ok(ChatResponse {
        id:      format!("chatcmpl-{}", Uuid::new_v4()),
        object:  "chat.completion",
        created: Utc::now().timestamp(),
        model:   model_filename(&state.model_path),
        choices: vec![ChatChoice {
            index:         0,
            message:       OutputMessage { role: "assistant", content: text },
            finish_reason: "stop",
        }],
        usage: ChatUsage {
            prompt_tokens:     prompt_tokens.len() as u32,
            completion_tokens: gen,
            total_tokens:      prompt_tokens.len() as u32 + gen,
        },
    })
}

// ─── Shared helpers ───────────────────────────────────────────────────────────

fn model_filename(path: &str) -> String {
    std::path::Path::new(path)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string()
}

fn eot_token(state: &AppState) -> llama_cpp_2::token::LlamaToken {
    state.model
        .str_to_token("<end_of_turn>", llama_cpp_2::model::AddBos::Always)
        .unwrap_or_default()
        .first()
        .copied()
        .unwrap_or(state.model.token_eos())
}

/// Temperature-aware token sampling.
///
/// - `temperature <= 0.0` → **greedy** (deterministic, always picks highest logit)
/// - `temperature > 0.0`  → **softmax sampling** (logits scaled by 1/T, then
///   a weighted random draw over the resulting probability distribution).
///
/// This makes the self-healing retry loop in `synix_client.rs` meaningful:
/// decreasing temperature progressively reduces entropy and biases toward
/// the model's most confident outputs.
fn sample_with_temperature(
    ctx:         &llama_cpp_2::context::LlamaContext<'_>,
    batch:       &LlamaBatch<'_>,
    temperature: f32,
) -> llama_cpp_2::token::LlamaToken {
    let candidates = ctx.candidates_ith(batch.n_tokens() - 1);
    let mut data = LlamaTokenDataArray::from_iter(candidates, false);

    if temperature <= 0.0 || data.data.is_empty() {
        // Greedy: pick the single highest-logit token.
        data.data.sort_by(|a, b| b.logit().partial_cmp(&a.logit()).unwrap_or(std::cmp::Ordering::Equal));
        return data.data[0].id();
    }

    // ── Temperature-scaled softmax sampling ──────────────────────────────
    // 1. Scale logits by 1/T.
    // 2. Subtract max logit for numerical stability (prevents exp overflow).
    // 3. Exponentiate and normalise → probability distribution.
    // 4. Weighted random draw.

    let inv_t = 1.0_f32 / temperature;

    // Scale logits in-place.
    let max_logit = data.data.iter()
        .map(|d| d.logit())
        .fold(f32::NEG_INFINITY, f32::max);

    let mut probs: Vec<f32> = data.data.iter()
        .map(|d| ((d.logit() * inv_t) - (max_logit * inv_t)).exp())
        .collect();

    let sum: f32 = probs.iter().sum();
    for p in probs.iter_mut() {
        *p /= sum;
    }

    // Weighted random sample from the distribution.
    let roll: f32 = rand::random();
    let mut cumulative = 0.0_f32;

    for (i, &prob) in probs.iter().enumerate() {
        cumulative += prob;
        if roll <= cumulative {
            return data.data[i].id();
        }
    }

    // Fallback (floating-point rounding edge case).
    data.data.last().map(|d| d.id()).unwrap_or(state.model.token_eos())
}
