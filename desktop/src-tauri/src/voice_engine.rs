#![cfg(feature = "voice")]

use std::sync::{Arc, Mutex};
use anyhow::Result;
use candle_core::{Device, IndexOp, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::whisper::{self as m, audio, Config};
use hf_hub::{api::sync::Api, Repo, RepoType};
use tokenizers::Tokenizer;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

// ═══════════════════════════════════════════════════════════════════════
// STRUCTS
// ═══════════════════════════════════════════════════════════════════════

/// Lazy-loaded Whisper model (same caching pattern as EmbeddingEngine)
struct WhisperModel {
    model: m::model::Whisper,
    tokenizer: Tokenizer,
    config: Config,
    mel_filters: Vec<f32>,
}

pub struct VoiceEngine {
    whisper: Mutex<Option<WhisperModel>>,
    recording_buffer: Arc<Mutex<Vec<f32>>>,
    is_recording: Mutex<bool>,
}

// ═══════════════════════════════════════════════════════════════════════
// VOICE ENGINE IMPL
// ═══════════════════════════════════════════════════════════════════════

impl VoiceEngine {
    pub fn new() -> Self {
        Self {
            whisper: Mutex::new(None),
            recording_buffer: Arc::new(Mutex::new(Vec::new())),
            is_recording: Mutex::new(false),
        }
    }

    /// Lazy-load Whisper-Tiny.en from HuggingFace Hub.
    /// Downloads ~40MB on first run, cached thereafter.
    fn ensure_whisper_loaded(&self) -> Result<()> {
        let mut guard = self.whisper.lock().map_err(|_| anyhow::anyhow!("whisper mutex"))?;
        if guard.is_some() {
            return Ok(());
        }

        eprintln!("[VoiceEngine] Loading Whisper-Tiny.en...");
        let device = Device::Cpu;

        let (model_id, revision) = ("openai/whisper-tiny.en", "refs/pr/15");
        let api = Api::new()?;
        let repo = api.repo(Repo::with_revision(
            model_id.to_string(),
            RepoType::Model,
            revision.to_string(),
        ));

        let config_path = repo.get("config.json")?;
        let tokenizer_path = repo.get("tokenizer.json")?;
        let weights_path = repo.get("model.safetensors")?;

        let config: Config = serde_json::from_str(
            &std::fs::read_to_string(&config_path)?
        )?;
        let tokenizer = Tokenizer::from_file(&tokenizer_path)
            .map_err(|e| anyhow::anyhow!("{}", e))?;

        // Mel filter banks (80-bin, compiled into binary)
        let mel_bytes = include_bytes!("melfilters.bytes").as_slice();
        let mut mel_filters = vec![0f32; mel_bytes.len() / 4];
        <byteorder::LittleEndian as byteorder::ByteOrder>::read_f32_into(
            mel_bytes, &mut mel_filters,
        );

        let vb = unsafe {
            VarBuilder::from_mmaped_safetensors(&[weights_path], m::DTYPE, &device)?
        };
        let model = m::model::Whisper::load(&vb, config.clone())?;

        eprintln!("[VoiceEngine] Whisper-Tiny.en loaded.");
        *guard = Some(WhisperModel { model, tokenizer, config, mel_filters });
        Ok(())
    }

    /// Start capturing audio from the default microphone via cpal.
    /// Captures 16kHz mono f32 PCM into the shared buffer.
    pub fn start_recording(&self) -> Result<()> {
        let mut is_rec = self.is_recording.lock().map_err(|_| anyhow::anyhow!("rec mutex"))?;
        if *is_rec {
            return Ok(()); // Already recording
        }

        // Clear buffer
        {
            let mut buf = self.recording_buffer.lock().map_err(|_| anyhow::anyhow!("buf mutex"))?;
            buf.clear();
        }

        let buffer = Arc::clone(&self.recording_buffer);
        let host = cpal::default_host();
        let device = host.default_input_device()
            .ok_or_else(|| anyhow::anyhow!("No microphone found"))?;

        let config = cpal::StreamConfig {
            channels: 1,
            sample_rate: cpal::SampleRate(16000), // Whisper expects 16kHz mono
            buffer_size: cpal::BufferSize::Default,
        };

        let stream = device.build_input_stream(
            &config,
            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                if let Ok(mut buf) = buffer.lock() {
                    buf.extend_from_slice(data);
                }
            },
            |err| {
                eprintln!("[VoiceEngine] Audio capture error: {}", err);
            },
            None,
        )?;

        stream.play()?;

        // NOTE: std::mem::forget keeps the stream alive for the duration
        // of the push-to-talk session. For production, store in
        // Arc<Mutex<Option<Stream>>> and drop in stop_and_transcribe.
        std::mem::forget(stream);

        *is_rec = true;
        eprintln!("[VoiceEngine] Recording started (16kHz mono)");
        Ok(())
    }

    /// Stop recording, process the captured audio through Whisper,
    /// and return the transcript string.
    /// Emits `voice-transcription-partial` events per 30s segment
    /// and `voice-transcription-final` when complete.
    pub async fn stop_and_transcribe(&self, app_handle: Option<&tauri::AppHandle>) -> Result<String> {
        // 1. Mark recording as stopped
        {
            let mut is_rec = self.is_recording.lock()
                .map_err(|_| anyhow::anyhow!("rec mutex"))?;
            *is_rec = false;
        }

        // 2. Copy buffer and clear
        let audio_f32: Vec<f32> = {
            let mut buf = self.recording_buffer.lock()
                .map_err(|_| anyhow::anyhow!("buf mutex"))?;
            let data = buf.clone();
            buf.clear();
            data
        };

        if audio_f32.is_empty() {
            return Ok(String::new());
        }

        eprintln!("[VoiceEngine] Processing {} samples ({:.1}s audio)...",
            audio_f32.len(), audio_f32.len() as f64 / 16000.0);

        // 3. Ensure model loaded
        self.ensure_whisper_loaded()?;

        // 4. Run STT (candle types are not Send — run inline)
        let mut whisper_guard = self.whisper.lock()
            .map_err(|_| anyhow::anyhow!("whisper mutex"))?;
        let whisper = whisper_guard.as_mut()
            .ok_or_else(|| anyhow::anyhow!("Whisper not loaded"))?;

        let device = Device::Cpu;

        // PCM → Mel spectrogram
        let mel = audio::pcm_to_mel(&whisper.config, &audio_f32, &whisper.mel_filters);
        let mel_len = mel.len();
        let mel = Tensor::from_vec(
            mel,
            (1, whisper.config.num_mel_bins, mel_len / whisper.config.num_mel_bins),
            &device,
        )?;

        // Decode with streaming partial events
        let transcript = decode_whisper_streaming(
            &mut whisper.model,
            &whisper.tokenizer,
            &mel,
            &device,
            app_handle,
        )?;

        // Emit final transcription event
        if let Some(handle) = app_handle {
            let _ = handle.emit("voice-transcription-final", VoiceTranscriptionEvent {
                text: transcript.clone(),
            });
        }

        eprintln!("[VoiceEngine] Transcript: \"{}\"", transcript);
        Ok(transcript)
    }
}

// ═══════════════════════════════════════════════════════════════════════
// EVENT PAYLOAD
// ═══════════════════════════════════════════════════════════════════════

#[derive(Clone, serde::Serialize)]
struct VoiceTranscriptionEvent {
    text: String,
}

// ═══════════════════════════════════════════════════════════════════════
// WHISPER DECODER (pure function, adapted from POC 2.1)
// ═══════════════════════════════════════════════════════════════════════

fn token_id(tokenizer: &Tokenizer, token: &str) -> candle_core::Result<u32> {
    match tokenizer.token_to_id(token) {
        None => candle_core::bail!("no token-id for {token}"),
        Some(id) => Ok(id),
    }
}

/// Streaming variant of the Whisper decoder.
/// Emits `voice-transcription-partial` after each 30-second segment.
fn decode_whisper_streaming(
    model: &mut m::model::Whisper,
    tokenizer: &Tokenizer,
    mel: &Tensor,
    device: &Device,
    app_handle: Option<&tauri::AppHandle>,
) -> Result<String> {
    let no_timestamps_token = token_id(tokenizer, m::NO_TIMESTAMPS_TOKEN)?;
    let sot_token = token_id(tokenizer, m::SOT_TOKEN)?;
    let transcribe_token = token_id(tokenizer, m::TRANSCRIBE_TOKEN)?;
    let eot_token = token_id(tokenizer, m::EOT_TOKEN)?;

    // Build suppression mask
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

    // Process in 30-second segments
    let (_, _, content_frames) = mel.dims3()?;
    let mut all_text = String::new();
    let mut seek = 0;

    while seek < content_frames {
        let segment_size = usize::min(content_frames - seek, m::N_FRAMES);
        let mel_segment = mel.narrow(2, seek, segment_size)?;

        let audio_features = model.encoder.forward(&mel_segment, true)?;
        let sample_len = model.config.max_target_positions / 2;

        let mut tokens = vec![sot_token, transcribe_token, no_timestamps_token];

        for i in 0..sample_len {
            let tokens_t = Tensor::new(tokens.as_slice(), device)?;
            let tokens_t = tokens_t.unsqueeze(0)?;
            let ys = model.decoder.forward(&tokens_t, &audio_features, i == 0)?;

            let (_, seq_len, _) = ys.dims3()?;
            let logits = model.decoder.final_linear(
                &ys.i((..1, seq_len - 1..))?
            )?.i(0)?.i(0)?;
            let logits = logits.broadcast_add(&suppress_tokens)?;

            let logits_v: Vec<f32> = logits.to_vec1()?;
            let next_token = logits_v
                .iter()
                .enumerate()
                .max_by(|(_, u), (_, v)| u.total_cmp(v))
                .map(|(i, _)| i as u32)
                .unwrap_or(eot_token);

            if next_token == eot_token || tokens.len() > model.config.max_target_positions {
                break;
            }
            tokens.push(next_token);
        }

        let text = tokenizer.decode(&tokens, true)
            .map_err(|e| anyhow::anyhow!("{}", e))?;
        all_text.push_str(text.trim());
        all_text.push(' ');

        // Emit partial transcription after each segment
        if let Some(handle) = app_handle {
            let _ = handle.emit("voice-transcription-partial", VoiceTranscriptionEvent {
                text: all_text.trim().to_string(),
            });
        }

        seek += segment_size;
    }

    Ok(all_text.trim().to_string())
}
