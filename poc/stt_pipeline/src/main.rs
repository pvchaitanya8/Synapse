use std::fs;
use std::path::Path;
use std::time::Instant;
use serde::{Deserialize, Serialize};
use anyhow::{Error as E, Result};

// --- Candle (Pure-Rust Whisper) ---
use candle_core::{Device, IndexOp, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::whisper::{self as m, audio, Config};
use hf_hub::{api::sync::Api, Repo, RepoType};
use tokenizers::Tokenizer;

// --- Gemma 4 (llama.cpp) ---
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::model::LlamaModel;
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::context::params::LlamaContextParams;
use llama_cpp_2::token::data_array::LlamaTokenDataArray;

// ═══════════════════════════════════════════════════════════════════════
// DATA STRUCTURES (unchanged from POC 2)
// ═══════════════════════════════════════════════════════════════════════

#[derive(Deserialize)]
#[allow(dead_code)]
struct GroundTruth {
    id: String,
    filename: String,
    utterance: String,
    expected_tool: String,
    duration_seconds: f64,
}

#[derive(Serialize)]
struct PipelineResult {
    id: String,
    filename: String,
    ground_truth_transcript: String,
    whisper_transcript: String,
    wer: f64,
    stt_latency_ms: f64,
    llm_ttft_ms: f64,
    total_pipeline_ms: f64,
    tool_correct: bool,
    file_missing: bool,
    status: String,
}

#[derive(Serialize)]
struct HarnessResults {
    timestamp: String,
    whisper_model: String,
    llm_model: String,
    results: Vec<PipelineResult>,
    summary: Summary,
}

#[derive(Serialize)]
struct Summary {
    total_tests: u32,
    tests_run: u32,
    avg_stt_latency_ms: f64,
    avg_pipeline_ms: f64,
    avg_wer: f64,
    tool_correct_count: u32,
    stt_pass: bool,
    pipeline_pass: bool,
    wer_pass: bool,
    verdict: String,
}

// ═══════════════════════════════════════════════════════════════════════
// WHISPER DECODER (adapted from candle-examples, greedy-only for POC)
// ═══════════════════════════════════════════════════════════════════════

fn token_id(tokenizer: &Tokenizer, token: &str) -> candle_core::Result<u32> {
    match tokenizer.token_to_id(token) {
        None => candle_core::bail!("no token-id for {token}"),
        Some(id) => Ok(id),
    }
}

struct WhisperDecoder {
    model: m::model::Whisper,
    tokenizer: Tokenizer,
    suppress_tokens: Tensor,
    sot_token: u32,
    transcribe_token: u32,
    eot_token: u32,
    no_timestamps_token: u32,
}

impl WhisperDecoder {
    fn new(
        model: m::model::Whisper,
        tokenizer: Tokenizer,
        device: &Device,
    ) -> Result<Self> {
        let no_timestamps_token = token_id(&tokenizer, m::NO_TIMESTAMPS_TOKEN)?;
        let suppress_tokens: Vec<f32> = (0..model.config.vocab_size as u32)
            .map(|i| {
                if model.config.suppress_tokens.contains(&i) || i == no_timestamps_token {
                    f32::NEG_INFINITY
                } else {
                    0f32
                }
            })
            .collect();
        let suppress_tokens = Tensor::new(suppress_tokens.as_slice(), device)?;
        let sot_token = token_id(&tokenizer, m::SOT_TOKEN)?;
        let transcribe_token = token_id(&tokenizer, m::TRANSCRIBE_TOKEN)?;
        let eot_token = token_id(&tokenizer, m::EOT_TOKEN)?;

        Ok(Self {
            model,
            tokenizer,
            suppress_tokens,
            sot_token,
            transcribe_token,
            eot_token,
            no_timestamps_token,
        })
    }

    fn decode(&mut self, mel: &Tensor) -> Result<String> {
        let audio_features = self.model.encoder.forward(mel, true)?;
        let sample_len = self.model.config.max_target_positions / 2;

        // Token sequence: [SOT, TRANSCRIBE, NO_TIMESTAMPS]
        let mut tokens = vec![
            self.sot_token,
            self.transcribe_token,
            self.no_timestamps_token,
        ];

        for i in 0..sample_len {
            let tokens_t = Tensor::new(tokens.as_slice(), mel.device())?;
            let tokens_t = tokens_t.unsqueeze(0)?;
            let ys = self.model.decoder.forward(&tokens_t, &audio_features, i == 0)?;

            let (_, seq_len, _) = ys.dims3()?;
            let logits = self.model.decoder.final_linear(
                &ys.i((..1, seq_len - 1..))?
            )?.i(0)?.i(0)?;

            let logits = logits.broadcast_add(&self.suppress_tokens)?;

            // Greedy argmax (deterministic — no temperature sampling)
            let logits_v: Vec<f32> = logits.to_vec1()?;
            let next_token = logits_v
                .iter()
                .enumerate()
                .max_by(|(_, u), (_, v)| u.total_cmp(v))
                .map(|(i, _)| i as u32)
                .unwrap();

            if next_token == self.eot_token
                || tokens.len() > self.model.config.max_target_positions
            {
                break;
            }
            tokens.push(next_token);
        }

        let text = self.tokenizer.decode(&tokens, true).map_err(E::msg)?;
        Ok(text.trim().to_string())
    }

    fn run(&mut self, mel: &Tensor) -> Result<String> {
        let (_, _, content_frames) = mel.dims3()?;
        let mut all_text = String::new();
        let mut seek = 0;

        while seek < content_frames {
            let segment_size = usize::min(content_frames - seek, m::N_FRAMES);
            let mel_segment = mel.narrow(2, seek, segment_size)?;
            let text = self.decode(&mel_segment)?;
            all_text.push_str(&text);
            all_text.push(' ');
            seek += segment_size;
        }

        Ok(all_text.trim().to_string())
    }
}

// ═══════════════════════════════════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════════════════════════════════

fn main() -> Result<()> {
    println!("═══════════════════════════════════════════════════");
    println!("  SYNAPSE POC 2.1: STT Pipeline (candle · pure Rust)");
    println!("═══════════════════════════════════════════════════\n");

    let device = Device::Cpu;
    let llm_model_path = "../inference_harness/models/gemma-4-E4B-it-Q4_K_M.gguf";

    // --- Check LLM model ---
    if !Path::new(llm_model_path).exists() {
        eprintln!("ERROR: Gemma 4 GGUF not found at {}", llm_model_path);
        eprintln!("This file was downloaded in POC 1. Expected at:");
        eprintln!("  ../inference_harness/models/gemma-4-E4B-it-Q4_K_M.gguf");
        std::process::exit(1);
    }

    // --- Load Whisper Tiny.en via HuggingFace Hub (auto-download) ---
    println!("[1/5] Loading Whisper Tiny.en (candle, pure Rust, CPU)...");
    let whisper_load_start = Instant::now();

    let (model_id, revision) = ("openai/whisper-tiny.en", "refs/pr/15");
    let api = Api::new()?;
    let repo = api.repo(Repo::with_revision(
        model_id.to_string(),
        RepoType::Model,
        revision.to_string(),
    ));

    println!("      Fetching model files from HuggingFace...");
    let config_path = repo.get("config.json")?;
    let tokenizer_path = repo.get("tokenizer.json")?;
    let weights_path = repo.get("model.safetensors")?;

    let config: Config = serde_json::from_str(&fs::read_to_string(&config_path)?)?;
    let tokenizer = Tokenizer::from_file(&tokenizer_path).map_err(E::msg)?;

    // Load mel filter banks (80-bin, compiled into binary)
    let mel_bytes = include_bytes!("melfilters.bytes").as_slice();
    let mut mel_filters = vec![0f32; mel_bytes.len() / 4];
    <byteorder::LittleEndian as byteorder::ByteOrder>::read_f32_into(mel_bytes, &mut mel_filters);

    // Load model weights
    let vb = unsafe {
        VarBuilder::from_mmaped_safetensors(&[weights_path], m::DTYPE, &device)?
    };
    let whisper_model = m::model::Whisper::load(&vb, config.clone())?;
    let mut whisper_decoder = WhisperDecoder::new(whisper_model, tokenizer, &device)?;

    println!("      Loaded in {:.1}s\n", whisper_load_start.elapsed().as_secs_f64());

    // --- Load Gemma 4 ---
    println!("[2/5] Loading Gemma 4 E4B (reusing POC 1 model)...");
    let llm_load_start = Instant::now();
    let backend = LlamaBackend::init()?;
    let model_params = LlamaModelParams::default().with_n_gpu_layers(99);
    let llm_model = match LlamaModel::load_from_file(&backend, llm_model_path, &model_params) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("ERROR: Failed to load Gemma 4: {}", e);
            std::process::exit(1);
        }
    };
    println!("      Loaded in {:.1}s\n", llm_load_start.elapsed().as_secs_f64());

    // Precompute EOT token for Gemma 4
    let eot_token = llm_model
        .str_to_token("<end_of_turn>", llama_cpp_2::model::AddBos::Always)
        .unwrap_or_default()
        .first()
        .copied()
        .unwrap_or(llm_model.token_eos());

    // --- Load ground truth ---
    println!("[3/5] Loading ground truth transcripts...");
    let gt_json = fs::read_to_string("./ground_truth/transcripts.json")?;
    let ground_truths: Vec<GroundTruth> = serde_json::from_str(&gt_json)?;
    println!("      Loaded {} test cases\n", ground_truths.len());

    // --- Run tests ---
    println!("[4/5] Running STT → LLM pipeline tests...");
    println!("───────────────────────────────────────────────────");

    let mut results: Vec<PipelineResult> = Vec::new();

    let ctx_params = LlamaContextParams::default()
        .with_n_ctx(Some(std::num::NonZeroU32::new(4096).unwrap()));
    let mut llm_decoder = encoding_rs::UTF_8.new_decoder();

    for gt in &ground_truths {
        print!("  {} ({})... ", gt.id, gt.filename);
        use std::io::Write;
        std::io::stdout().flush().unwrap();

        let wav_path = format!("./test_audio/{}", gt.filename);

        // If WAV is missing, skip gracefully
        if !Path::new(&wav_path).exists() {
            println!("SKIP (wav not found)");
            results.push(PipelineResult {
                id: gt.id.clone(),
                filename: gt.filename.clone(),
                ground_truth_transcript: gt.utterance.clone(),
                whisper_transcript: String::new(),
                wer: 0.0,
                stt_latency_ms: 0.0,
                llm_ttft_ms: 0.0,
                total_pipeline_ms: 0.0,
                tool_correct: false,
                file_missing: true,
                status: "SKIP (no wav)".to_string(),
            });
            continue;
        }

        // --- Stage 1: Load & Convert WAV ---
        let audio_f32 = load_wav_as_f32(&wav_path)?;

        // --- Stage 2: Whisper STT (candle, pure Rust, CPU) ---
        let stt_start = Instant::now();

        // Convert PCM → Mel Spectrogram using candle's built-in DSP
        let mel = audio::pcm_to_mel(&config, &audio_f32, &mel_filters);
        let mel_len = mel.len();
        let mel = Tensor::from_vec(
            mel,
            (1, config.num_mel_bins, mel_len / config.num_mel_bins),
            &device,
        )?;

        // Run decoder
        let transcript = whisper_decoder.run(&mel)?;
        let stt_latency_ms = stt_start.elapsed().as_secs_f64() * 1000.0;

        // Calculate WER
        let wer = calculate_wer(&gt.utterance, &transcript);

        // --- Stage 3: Gemma 4 LLM ---
        let synix_system_prompt = "You are Synix, the AI assistant for a productivity app called Synapse.\n\nYou have access to the following tools:\n\n- create_quest: Creates a new task. Parameters: {\"title\": string, \"priority\": \"none\"|\"low\"|\"medium\"|\"high\"|\"urgent\", \"due_date\": string|null, \"notes\": string|null}\n- read_calendar: Reads calendar events. Parameters: {\"start_date\": string, \"end_date\": string}\n- create_time_block: Creates a Sectograph time block. Parameters: {\"title\": string, \"start_time\": string, \"end_time\": string, \"block_category\": \"deep_work\"|\"break\"|\"exercise\"|\"custom\"}\n\nWhen the user asks you to do something, respond with ONLY a JSON object:\n{\"tool\": \"<tool_name>\", \"args\": {<arguments>}}\n\nToday's date is 2026-04-11. Do NOT include any other text. Output ONLY the JSON.";

        let prompt = format!(
            "<start_of_turn>system\n{}<end_of_turn>\n<start_of_turn>user\n{}<end_of_turn>\n<start_of_turn>model\n",
            synix_system_prompt,
            transcript
        );

        let mut ctx = llm_model.new_context(&backend, ctx_params.clone())?;
        let prompt_tokens = llm_model
            .str_to_token(&prompt, llama_cpp_2::model::AddBos::Always)
            .unwrap_or_default();

        let mut batch = LlamaBatch::new(4096, 1);
        let last_idx = prompt_tokens.len().saturating_sub(1) as i32;
        for (i, &tok) in prompt_tokens.iter().enumerate() {
            batch.add(tok, i as i32, &[0], i as i32 == last_idx)?;
        }

        let llm_start = Instant::now();
        ctx.decode(&mut batch)?;
        let mut llm_ttft_ms = 0.0_f64;
        let mut first_token_recorded = false;
        let mut llm_output = String::new();
        let mut n_cur = prompt_tokens.len() as i32;

        for _ in 0..512 {
            let candidates = ctx.candidates_ith(batch.n_tokens() - 1);
            let mut sample_data = LlamaTokenDataArray::from_iter(candidates, false);
            sample_data.data.sort_by(|a, b| b.logit().partial_cmp(&a.logit()).unwrap());
            let selected = sample_data.data[0].id();

            if !first_token_recorded {
                llm_ttft_ms = llm_start.elapsed().as_secs_f64() * 1000.0;
                first_token_recorded = true;
            }

            if selected == llm_model.token_eos() || selected == eot_token {
                break;
            }

            let piece = llm_model.token_to_piece(selected, &mut llm_decoder, false, None)
                .unwrap_or_default();
            llm_output.push_str(&piece);

            batch.clear();
            batch.add(selected, n_cur, &[0], true)?;
            ctx.decode(&mut batch)?;
            n_cur += 1;
        }

        let total_pipeline_ms = stt_latency_ms + llm_ttft_ms;

        // Validate tool call
        let tool_correct = check_tool_correct(&llm_output, &gt.expected_tool);

        let status = if tool_correct {
            if stt_latency_ms < 1500.0 && total_pipeline_ms < 5000.0 {
                "PASS".to_string()
            } else {
                format!("FAIL (latency: stt={:.0}ms, total={:.0}ms)", stt_latency_ms, total_pipeline_ms)
            }
        } else {
            "FAIL (wrong tool / bad output)".to_string()
        };

        println!("{} | STT={:.0}ms | Pipeline={:.0}ms | WER={:.1}% | Tool={}",
            if status.starts_with("PASS") { "PASS" } else { "FAIL" },
            stt_latency_ms,
            total_pipeline_ms,
            wer * 100.0,
            if tool_correct { "✓" } else { "✗" }
        );

        results.push(PipelineResult {
            id: gt.id.clone(),
            filename: gt.filename.clone(),
            ground_truth_transcript: gt.utterance.clone(),
            whisper_transcript: transcript,
            wer,
            stt_latency_ms,
            llm_ttft_ms,
            total_pipeline_ms,
            tool_correct,
            file_missing: false,
            status,
        });
    }

    // ═══════════════════════════════════════════════════════════════
    // SUMMARY (unchanged from POC 2)
    // ═══════════════════════════════════════════════════════════════
    println!("\n[5/5] Computing summary...");
    println!("═══════════════════════════════════════════════════");

    let run_results: Vec<&PipelineResult> = results.iter().filter(|r| !r.file_missing).collect();
    let tests_run = run_results.len() as u32;
    let total_tests = results.len() as u32;

    let avg_stt = if tests_run > 0 {
        run_results.iter().map(|r| r.stt_latency_ms).sum::<f64>() / tests_run as f64
    } else { 0.0 };

    let avg_pipeline = if tests_run > 0 {
        run_results.iter().map(|r| r.total_pipeline_ms).sum::<f64>() / tests_run as f64
    } else { 0.0 };

    let avg_wer = if tests_run > 0 {
        run_results.iter().map(|r| r.wer).sum::<f64>() / tests_run as f64
    } else { 0.0 };

    let tool_correct_count = run_results.iter().filter(|r| r.tool_correct).count() as u32;

    let stt_pass = avg_stt < 500.0;
    let pipeline_pass = avg_pipeline < 2000.0;
    let wer_pass = avg_wer < 0.08;
    let verdict = if tests_run == 0 {
        "NO DATA — record WAV files and re-run".to_string()
    } else if stt_pass && pipeline_pass && wer_pass {
        "PASS".to_string()
    } else {
        "FAIL".to_string()
    };

    println!("  Total Tests:          {}", total_tests);
    println!("  Tests Run:            {} (skipped={})", tests_run, total_tests - tests_run);
    println!("  Avg STT Latency:      {:.0}ms  (target: <500ms)", avg_stt);
    println!("  Avg Pipeline:         {:.0}ms  (target: <2000ms)", avg_pipeline);
    println!("  Avg WER:              {:.1}%  (target: <8%)", avg_wer * 100.0);
    println!("  Tool Correct:         {}/{}", tool_correct_count, tests_run);
    println!();

    if verdict == "PASS" {
        println!("  ✅ VERDICT: PASS — STT pipeline is production-viable");
    } else if verdict.starts_with("NO DATA") {
        println!("  ⚠️  VERDICT: {}", verdict);
    } else {
        println!("  ❌ VERDICT: FAIL");
        if !stt_pass { println!("     ⚠ Avg STT latency too high: {:.0}ms (fail: >1500ms)", avg_stt); }
        if !pipeline_pass { println!("     ⚠ Avg pipeline too high: {:.0}ms (fail: >5000ms)", avg_pipeline); }
        if !wer_pass { println!("     ⚠ Avg WER too high: {:.1}% (fail: >15%)", avg_wer * 100.0); }
    }
    println!("═══════════════════════════════════════════════════");

    let summary = Summary {
        total_tests,
        tests_run,
        avg_stt_latency_ms: avg_stt,
        avg_pipeline_ms: avg_pipeline,
        avg_wer,
        tool_correct_count,
        stt_pass,
        pipeline_pass,
        wer_pass,
        verdict: verdict.clone(),
    };

    fs::create_dir_all("./results")?;
    let output = HarnessResults {
        timestamp: chrono::Utc::now().to_rfc3339(),
        whisper_model: model_id.to_string(),
        llm_model: llm_model_path.to_string(),
        results,
        summary,
    };
    fs::write("./results/poc2_results.json", serde_json::to_string_pretty(&output)?)?;
    println!("\nResults written to ./results/poc2_results.json");

    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS (unchanged from POC 2)
// ═══════════════════════════════════════════════════════════════════════

/// Load WAV → mono f32 @ 16kHz
fn load_wav_as_f32(path: &str) -> Result<Vec<f32>> {
    let mut reader = hound::WavReader::open(path)?;
    let spec = reader.spec();

    let samples: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => {
            reader.samples::<f32>().map(|s| s.unwrap()).collect()
        }
        hound::SampleFormat::Int => {
            let bit_scale = (1_i32 << (spec.bits_per_sample - 1)) as f32;
            reader.samples::<i32>()
                .map(|s| s.unwrap() as f32 / bit_scale)
                .collect()
        }
    };

    let mono: Vec<f32> = if spec.channels == 2 {
        samples.chunks(2)
            .map(|chunk| (chunk[0] + chunk[1]) / 2.0)
            .collect()
    } else {
        samples
    };

    let target_rate = 16000u32;
    let resampled = if spec.sample_rate != target_rate {
        let ratio = target_rate as f64 / spec.sample_rate as f64;
        let new_len = (mono.len() as f64 * ratio) as usize;
        (0..new_len)
            .map(|i| {
                let src_idx = i as f64 / ratio;
                let src_floor = src_idx.floor() as usize;
                let src_ceil = (src_floor + 1).min(mono.len() - 1);
                let frac = src_idx - src_floor as f64;
                mono[src_floor] * (1.0 - frac as f32) + mono[src_ceil] * frac as f32
            })
            .collect()
    } else {
        mono
    };

    Ok(resampled)
}

/// WER = (S + D + I) / N via word-level Levenshtein
fn calculate_wer(reference: &str, hypothesis: &str) -> f64 {
    let ref_words: Vec<&str> = reference.split_whitespace().collect();
    let hyp_lower = hypothesis.to_lowercase();
    let hyp_words: Vec<&str> = hyp_lower.split_whitespace().collect();
    let ref_words_lower: Vec<String> = ref_words.iter().map(|w| w.to_lowercase()).collect();

    let n = ref_words_lower.len();
    let m = hyp_words.len();

    if n == 0 { return if m == 0 { 0.0 } else { 1.0 }; }

    let mut dp = vec![vec![0usize; m + 1]; n + 1];
    for i in 0..=n { dp[i][0] = i; }
    for j in 0..=m { dp[0][j] = j; }

    for i in 1..=n {
        for j in 1..=m {
            if ref_words_lower[i - 1] == hyp_words[j - 1] {
                dp[i][j] = dp[i - 1][j - 1];
            } else {
                dp[i][j] = 1 + dp[i - 1][j - 1]
                    .min(dp[i - 1][j])
                    .min(dp[i][j - 1]);
            }
        }
    }

    dp[n][m] as f64 / n as f64
}

/// Check if Gemma 4 called the correct tool
fn check_tool_correct(output: &str, expected_tool: &str) -> bool {
    let cleaned = if let Some(idx) = output.find("</think>") {
        &output[idx + "</think>".len()..]
    } else {
        output
    }.trim();

    if let (Some(start), Some(end)) = (cleaned.find('{'), cleaned.rfind('}')) {
        let json_str = &cleaned[start..=end];
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(json_str) {
            if let Some(tool) = v.get("tool").and_then(|t| t.as_str()) {
                return tool == expected_tool;
            }
        }
    }
    false
}
