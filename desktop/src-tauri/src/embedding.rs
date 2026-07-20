use std::sync::Arc;
use anyhow::{Error as E, Result};
use candle_core::{Device, Tensor, D};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config as BertConfig, DTYPE};
use hf_hub::{api::sync::Api, Repo, RepoType};
use tokenizers::{Tokenizer, PaddingParams, PaddingStrategy, TruncationParams};
use tokio::sync::Mutex;

pub struct EmbeddingModel {
    model: BertModel,
    tokenizer: Tokenizer,
    device: Device,
}

pub struct EmbeddingEngine {
    inner: Arc<Mutex<Option<EmbeddingModel>>>,
}

impl EmbeddingEngine {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(None)),
        }
    }

    /// Lazy-load the model on first call.
    /// Downloads from HuggingFace if not cached.
    /// Returns error if download fails (offline mode).
    pub async fn ensure_loaded(&self) -> Result<()> {
        let mut guard = self.inner.lock().await;
        if guard.is_some() {
            return Ok(());
        }

        // Load model in a blocking task (file I/O + model init)
        let model = tokio::task::spawn_blocking(|| {
            load_bert_model()
        }).await??;

        *guard = Some(model);
        Ok(())
    }

    /// Embed a batch of text strings into 384-dim normalized vectors.
    /// Uses spawn_blocking to avoid blocking the async runtime.
    pub async fn embed_batch(&self, texts: Vec<String>) -> Result<Vec<Vec<f32>>> {
        self.ensure_loaded().await?;

        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.blocking_lock();
            let model = guard.as_ref()
                .ok_or_else(|| anyhow::anyhow!("Embedding model not loaded"))?;
            embed_texts(model, &texts)
        }).await?
    }
}

fn load_bert_model() -> Result<EmbeddingModel> {
    let device = Device::Cpu;
    let model_id = "sentence-transformers/all-MiniLM-L6-v2";
    let api = Api::new()?;
    let repo = api.repo(Repo::new(model_id.to_string(), RepoType::Model));

    let config_path = repo.get("config.json")?;
    let tokenizer_path = repo.get("tokenizer.json")?;
    let weights_path = repo.get("model.safetensors")?;

    let config: BertConfig = serde_json::from_str(
        &std::fs::read_to_string(&config_path)?
    )?;

    let mut tokenizer = Tokenizer::from_file(&tokenizer_path).map_err(E::msg)?;
    tokenizer.with_padding(Some(PaddingParams {
        strategy: PaddingStrategy::BatchLongest,
        ..Default::default()
    }));
    tokenizer.with_truncation(Some(TruncationParams {
        max_length: 128,
        ..Default::default()
    })).map_err(E::msg)?;

    let vb = unsafe {
        VarBuilder::from_mmaped_safetensors(&[weights_path], DTYPE, &device)?
    };
    let model = BertModel::load(vb, &config)?;

    Ok(EmbeddingModel { model, tokenizer, device })
}

fn embed_texts(engine: &EmbeddingModel, texts: &[String]) -> Result<Vec<Vec<f32>>> {
    let batch_size = 32;
    let mut all_embeddings: Vec<Vec<f32>> = Vec::with_capacity(texts.len());

    for chunk in texts.chunks(batch_size) {
        let refs: Vec<&str> = chunk.iter().map(|s| s.as_str()).collect();
        let encodings = engine.tokenizer.encode_batch(refs, true).map_err(E::msg)?;

        let token_ids: Vec<Vec<u32>> = encodings.iter()
            .map(|e| e.get_ids().to_vec()).collect();
        let attention_masks: Vec<Vec<u32>> = encodings.iter()
            .map(|e| e.get_attention_mask().to_vec()).collect();
        let type_ids: Vec<Vec<u32>> = encodings.iter()
            .map(|e| e.get_type_ids().to_vec()).collect();

        let seq_len = token_ids[0].len();
        let batch_len = chunk.len();

        let token_ids_t = Tensor::from_vec(
            token_ids.into_iter().flatten().collect(),
            (batch_len, seq_len), &engine.device,
        )?;
        let attention_mask_t = Tensor::from_vec(
            attention_masks.into_iter().flatten().collect(),
            (batch_len, seq_len), &engine.device,
        )?;
        let type_ids_t = Tensor::from_vec(
            type_ids.into_iter().flatten().collect(),
            (batch_len, seq_len), &engine.device,
        )?;

        // Forward pass
        let embeddings = engine.model.forward(&token_ids_t, &type_ids_t, Some(&attention_mask_t))?;

        // Mean pooling
        let mask_f = attention_mask_t.to_dtype(candle_core::DType::F32)?;
        let mask_expanded = mask_f.unsqueeze(2)?.broadcast_as(embeddings.shape())?;
        let masked = (embeddings * mask_expanded)?;
        let summed = masked.sum(1)?;
        let counts = mask_f.sum(1)?.unsqueeze(1)?;
        let mean_pooled = summed.broadcast_div(&counts)?;

        // L2 normalize
        let norms = mean_pooled.sqr()?.sum(D::Minus1)?.sqrt()?.unsqueeze(1)?;
        let normalized = mean_pooled.broadcast_div(&norms)?;

        for i in 0..batch_len {
            all_embeddings.push(normalized.get(i)?.to_vec1()?);
        }
    }

    Ok(all_embeddings)
}
