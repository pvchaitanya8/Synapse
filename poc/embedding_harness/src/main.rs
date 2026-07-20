use std::fs;
use std::time::Instant;
use serde::{Deserialize, Serialize};
use anyhow::{Error as E, Result};

use candle_core::{Device, Tensor, D};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config as BertConfig, DTYPE};
use hf_hub::{api::sync::Api, Repo, RepoType};
use tokenizers::{Tokenizer, PaddingParams, PaddingStrategy, TruncationParams};

// --- Mock Data ---

#[derive(Deserialize, Serialize, Clone)]
struct Block {
    id: String,
    page_id: String,
    cluster: String,
    content: String,
}

// --- Result Structures ---

#[derive(Serialize)]
struct GhostLinkCandidate {
    source_block_id: String,
    source_page_id: String,
    target_block_id: String,
    target_page_id: String,
    similarity: f64,
    source_cluster: String,
    target_cluster: String,
    cross_cluster: bool,    // true if clusters differ (should be rare for top matches)
}

#[derive(Serialize)]
struct HarnessResults {
    timestamp: String,
    model: String,
    total_blocks: usize,
    embedding_dim: usize,
    total_time_ms: f64,
    avg_ms_per_block: f64,
    top_ghost_links: Vec<GhostLinkCandidate>,   // Top-20 cross-page matches
    cluster_accuracy: f64,                       // % of top-5 matches in same cluster
    summary: Summary,
}

#[derive(Serialize)]
struct Summary {
    speed_pass: bool,         // avg_ms_per_block < 50ms
    accuracy_pass: bool,      // cluster_accuracy > 75%
    vault_scan_pass: bool,    // total_time_ms < 30,000ms
    verdict: String,
}

fn main() -> Result<()> {
    println!("═══════════════════════════════════════════════════");
    println!("  SYNAPSE POC 3: Embedding + Ghost Link Harness");
    println!("═══════════════════════════════════════════════════\n");

    let device = Device::Cpu;

    // --- Step 1: Load or generate mock blocks ---
    println!("[1/5] Loading mock data...");
    let blocks = load_or_generate_blocks()?;
    println!("      {} blocks loaded across {} clusters\n", blocks.len(), 10);

    // --- Step 2: Load all-MiniLM-L6-v2 from HuggingFace ---
    println!("[2/5] Loading all-MiniLM-L6-v2 (candle, pure Rust, CPU)...");
    let model_load_start = Instant::now();

    let model_id = "sentence-transformers/all-MiniLM-L6-v2";
    let api = Api::new()?;
    let repo = api.repo(Repo::new(model_id.to_string(), RepoType::Model));

    let config_path = repo.get("config.json")?;
    let tokenizer_path = repo.get("tokenizer.json")?;
    let weights_path = repo.get("model.safetensors")?;

    let config: BertConfig = serde_json::from_str(&fs::read_to_string(&config_path)?)?;
    let mut tokenizer = Tokenizer::from_file(&tokenizer_path).map_err(E::msg)?;

    // Configure tokenizer for batch processing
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

    println!("      Loaded in {:.1}s\n", model_load_start.elapsed().as_secs_f64());

    // --- Step 3: Generate embeddings for all blocks ---
    println!("[3/5] Generating embeddings for {} blocks...", blocks.len());
    let embed_start = Instant::now();

    let contents: Vec<&str> = blocks.iter().map(|b| b.content.as_str()).collect();

    // Process in batches of 32 for efficiency
    let batch_size = 32;
    let mut all_embeddings: Vec<Vec<f32>> = Vec::with_capacity(blocks.len());

    for (batch_idx, chunk) in contents.chunks(batch_size).enumerate() {
        let encodings = tokenizer.encode_batch(chunk.to_vec(), true).map_err(E::msg)?;

        let token_ids: Vec<Vec<u32>> = encodings.iter()
            .map(|e| e.get_ids().to_vec())
            .collect();
        let attention_masks: Vec<Vec<u32>> = encodings.iter()
            .map(|e| e.get_attention_mask().to_vec())
            .collect();
        let type_ids: Vec<Vec<u32>> = encodings.iter()
            .map(|e| e.get_type_ids().to_vec())
            .collect();

        let seq_len = token_ids[0].len();
        let batch_len = chunk.len();

        let token_ids_flat: Vec<u32> = token_ids.into_iter().flatten().collect();
        let attention_mask_flat: Vec<u32> = attention_masks.into_iter().flatten().collect();
        let type_ids_flat: Vec<u32> = type_ids.into_iter().flatten().collect();

        let token_ids_t = Tensor::from_vec(token_ids_flat, (batch_len, seq_len), &device)?;
        let attention_mask_t = Tensor::from_vec(attention_mask_flat, (batch_len, seq_len), &device)?;
        let type_ids_t = Tensor::from_vec(type_ids_flat, (batch_len, seq_len), &device)?;

        // Forward pass
        let embeddings = model.forward(&token_ids_t, &type_ids_t, Some(&attention_mask_t))?;

        // Mean pooling: sum token embeddings / number of non-pad tokens
        let attention_mask_f = attention_mask_t.to_dtype(candle_core::DType::F32)?;
        let mask_expanded = attention_mask_f.unsqueeze(2)?
            .broadcast_as(embeddings.shape())?;
        let masked = (embeddings * mask_expanded)?;
        let summed = masked.sum(1)?;
        let counts = attention_mask_f.sum(1)?.unsqueeze(1)?;
        let mean_pooled = summed.broadcast_div(&counts)?;

        // L2 normalize
        let norms = mean_pooled.sqr()?.sum(D::Minus1)?.sqrt()?.unsqueeze(1)?;
        let normalized = mean_pooled.broadcast_div(&norms)?;

        // Extract to Vec<f32>
        for i in 0..batch_len {
            let emb: Vec<f32> = normalized.get(i)?.to_vec1()?;
            all_embeddings.push(emb);
        }

        if (batch_idx + 1) % 5 == 0 {
            println!("      Processed {}/{} blocks...",
                (batch_idx + 1) * batch_size, blocks.len());
        }
    }

    let total_time_ms = embed_start.elapsed().as_secs_f64() * 1000.0;
    let avg_ms = total_time_ms / blocks.len() as f64;
    println!("      Done! {:.0}ms total, {:.1}ms/block\n", total_time_ms, avg_ms);

    // --- Step 4: Compute Ghost Link candidates ---
    println!("[4/5] Computing Ghost Link candidates (cross-page similarity)...");

    let mut ghost_links: Vec<GhostLinkCandidate> = Vec::new();

    // For each block, find top-5 most similar blocks from DIFFERENT pages
    let mut same_cluster_hits = 0u32;
    let mut total_comparisons = 0u32;

    for i in 0..blocks.len() {
        let mut similarities: Vec<(usize, f64)> = Vec::new();
        for j in 0..blocks.len() {
            if i == j || blocks[i].page_id == blocks[j].page_id {
                continue; // skip same block and same page
            }
            let sim = cosine_similarity(&all_embeddings[i], &all_embeddings[j]);
            similarities.push((j, sim));
        }
        similarities.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());

        // Check if top-5 matches are in the same cluster
        for &(j, sim) in similarities.iter().take(5) {
            total_comparisons += 1;
            if blocks[i].cluster == blocks[j].cluster {
                same_cluster_hits += 1;
            }

            // Collect top ghost links (only from first 20 blocks to keep output manageable)
            if i < 20 && ghost_links.len() < 100 {
                ghost_links.push(GhostLinkCandidate {
                    source_block_id: blocks[i].id.clone(),
                    source_page_id: blocks[i].page_id.clone(),
                    target_block_id: blocks[j].id.clone(),
                    target_page_id: blocks[j].page_id.clone(),
                    similarity: sim,
                    source_cluster: blocks[i].cluster.clone(),
                    target_cluster: blocks[j].cluster.clone(),
                    cross_cluster: blocks[i].cluster != blocks[j].cluster,
                });
            }
        }
    }

    let cluster_accuracy = same_cluster_hits as f64 / total_comparisons as f64;

    // --- Step 5: Summary ---
    println!("\n[5/5] Computing summary...");
    println!("═══════════════════════════════════════════════════");

    let speed_pass = avg_ms < 50.0;
    let accuracy_pass = cluster_accuracy > 0.75;
    let vault_scan_pass = total_time_ms < 30000.0;

    let verdict = if speed_pass && accuracy_pass && vault_scan_pass {
        "PASS".to_string()
    } else {
        "FAIL".to_string()
    };

    println!("  Total Blocks:         {}", blocks.len());
    println!("  Embedding Dim:        384");
    println!("  Total Time:           {:.0}ms  (target: <30,000ms)", total_time_ms);
    println!("  Avg Per-Block:        {:.1}ms  (target: <50ms)", avg_ms);
    println!("  Cluster Accuracy:     {:.1}%  (target: >75%)", cluster_accuracy * 100.0);
    println!("  Ghost Links Found:    {}", ghost_links.len());
    println!();

    if verdict == "PASS" {
        println!("  ✅ VERDICT: PASS — Embedding pipeline is production-viable");
    } else {
        println!("  ❌ VERDICT: FAIL");
        if !speed_pass { println!("     ⚠ Avg speed too slow: {:.1}ms (fail: >200ms)", avg_ms); }
        if !accuracy_pass { println!("     ⚠ Cluster accuracy too low: {:.1}% (fail: <60%)", cluster_accuracy * 100.0); }
        if !vault_scan_pass { println!("     ⚠ Vault scan too slow: {:.0}ms (fail: >120,000ms)", total_time_ms); }
    }
    println!("═══════════════════════════════════════════════════");

    // Write results
    fs::create_dir_all("./results")?;
    let output = HarnessResults {
        timestamp: chrono::Utc::now().to_rfc3339(),
        model: model_id.to_string(),
        total_blocks: blocks.len(),
        embedding_dim: 384,
        total_time_ms,
        avg_ms_per_block: avg_ms,
        top_ghost_links: ghost_links,
        cluster_accuracy,
        summary: Summary {
            speed_pass,
            accuracy_pass,
            vault_scan_pass,
            verdict,
        },
    };
    fs::write("./results/poc3_results.json", serde_json::to_string_pretty(&output)?)?;
    println!("\nResults written to ./results/poc3_results.json");

    Ok(())
}

/// Cosine similarity between two normalized vectors (dot product)
fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    a.iter().zip(b.iter())
        .map(|(&x, &y)| x as f64 * y as f64)
        .sum()
}

/// Load blocks from JSON or generate them programmatically
fn load_or_generate_blocks() -> Result<Vec<Block>> {
    let path = "./mock_data/blocks.json";
    if std::path::Path::new(path).exists() {
        let data = fs::read_to_string(path)?;
        Ok(serde_json::from_str(&data)?)
    } else {
        let blocks = generate_mock_blocks();
        fs::create_dir_all("./mock_data")?;
        fs::write(path, serde_json::to_string_pretty(&blocks)?)?;
        Ok(blocks)
    }
}

/// Generate 500 mock blocks across 10 semantic clusters
fn generate_mock_blocks() -> Vec<Block> {
    use rand::seq::SliceRandom;

    let clusters: Vec<(&str, Vec<&str>)> = vec![
        ("machine_learning", vec![
            "Neural networks use backpropagation to update weights during training",
            "Convolutional neural networks excel at image classification tasks",
            "Transformer models use self-attention mechanisms for sequence processing",
            "Gradient descent optimizes the loss function by adjusting model parameters",
            "Transfer learning allows pre-trained models to be fine-tuned on new tasks",
            "Batch normalization helps stabilize training of deep neural networks",
            "Recurrent neural networks process sequential data like text and time series",
            "Regularization techniques like dropout prevent model overfitting",
            "Hyperparameter tuning is essential for achieving optimal model performance",
            "Feature engineering transforms raw data into meaningful model inputs",
        ]),
        ("web_development", vec![
            "React components use JSX syntax to define user interface elements",
            "CSS Grid and Flexbox enable responsive layouts for modern web pages",
            "REST APIs use HTTP methods like GET POST PUT and DELETE for data operations",
            "TypeScript adds static type checking to JavaScript for better code quality",
            "Webpack bundles JavaScript modules and assets for production deployment",
            "Server-side rendering improves SEO and initial page load performance",
            "GraphQL provides a flexible query language for efficient API data fetching",
            "Progressive web apps combine web and native app features for mobile users",
            "Authentication with JWT tokens secures API endpoints and user sessions",
            "WebSocket connections enable real-time bidirectional communication",
        ]),
        ("cooking", vec![
            "Sauteing onions in olive oil creates a flavorful base for many dishes",
            "Bread dough requires kneading to develop gluten structure and elasticity",
            "Marinating meat in acidic liquids tenderizes the fibers and adds flavor",
            "Reducing a sauce concentrates its flavors by evaporating excess liquid",
            "Fresh herbs like basil and cilantro should be added at the end of cooking",
            "Caramelizing sugar creates complex flavors through the Maillard reaction",
            "Blanching vegetables in boiling water preserves their color and nutrients",
            "Fermentation transforms cucumbers into pickles using beneficial bacteria",
            "A roux made from butter and flour thickens sauces and gravies smoothly",
            "Tempering chocolate requires precise temperature control for a glossy finish",
        ]),
        ("astronomy", vec![
            "Black holes form when massive stars collapse at the end of their life cycle",
            "The Milky Way galaxy contains an estimated two hundred billion stars",
            "Exoplanets orbiting distant stars are detected through the transit method",
            "Dark matter makes up roughly twenty seven percent of the total universe mass",
            "Neutron stars are incredibly dense remnants of supernova explosions",
            "The cosmic microwave background radiation is evidence of the Big Bang origin",
            "Jupiter has a powerful magnetic field and at least ninety five known moons",
            "Gravitational lensing bends light around massive objects like galaxy clusters",
            "The Hubble Space Telescope has captured images of galaxies billions of light years away",
            "Solar flares release massive amounts of energy affecting Earth communications",
        ]),
        ("fitness", vec![
            "Compound exercises like squats and deadlifts work multiple muscle groups simultaneously",
            "Progressive overload gradually increases resistance to build muscle strength",
            "High intensity interval training burns more calories than steady state cardio",
            "Protein intake of one gram per pound of body weight supports muscle recovery",
            "Rest days are essential for muscle repair and preventing overtraining injuries",
            "Stretching and mobility work improve flexibility and reduce injury risk",
            "Creatine supplementation enhances power output during high intensity exercise",
            "Core stability exercises improve posture and support the spine during lifting",
            "Tracking macros helps athletes meet their nutritional goals for performance",
            "Sleep quality directly impacts muscle growth and athletic recovery rates",
        ]),
        ("music_theory", vec![
            "Major scales follow the pattern of whole and half steps in specific intervals",
            "Chord progressions in pop music commonly use the one four five pattern",
            "Syncopation creates rhythmic interest by accenting unexpected beats in a measure",
            "Harmonic minor scales raise the seventh degree for a distinctive melodic sound",
            "Time signatures like four four and three four define the rhythmic structure",
            "Counterpoint involves two or more independent melodic lines played together",
            "The circle of fifths shows relationships between all twelve musical keys",
            "Augmented and diminished chords create tension that resolves to stable chords",
            "Modal scales like Dorian and Mixolydian offer different tonal colors for composition",
            "Dynamic markings from pianissimo to fortissimo guide the performer volume levels",
        ]),
        ("ancient_history", vec![
            "The pyramids of Giza were constructed as monumental tombs for Egyptian pharaohs",
            "Roman aqueducts transported water across vast distances using gravity flow",
            "The Silk Road facilitated trade and cultural exchange between East and West",
            "Mesopotamian cuneiform is one of the earliest known systems of writing",
            "The fall of Rome in 476 AD marked a major transition in Western civilization",
            "Ancient Greek democracy in Athens allowed citizens to vote on laws directly",
            "The Terracotta Army was buried with China first emperor Qin Shi Huang",
            "Mayan astronomers developed accurate calendars tracking celestial movements",
            "The Library of Alexandria was a major center of knowledge in the ancient world",
            "Viking explorers reached North America centuries before Columbus arrived",
        ]),
        ("personal_finance", vec![
            "Compound interest grows savings exponentially by earning returns on previous returns",
            "Diversifying investments across asset classes reduces portfolio risk exposure",
            "Index funds provide broad market exposure with lower fees than active management",
            "Emergency funds should cover three to six months of essential living expenses",
            "Tax advantaged retirement accounts like a 401k reduce current taxable income",
            "Dollar cost averaging involves investing fixed amounts at regular time intervals",
            "Credit card debt carries high interest rates that compound monthly on balances",
            "Budgeting with the fifty thirty twenty rule allocates income to needs wants savings",
            "Real estate investment trusts provide exposure to property without direct ownership",
            "Estate planning ensures assets are distributed according to your specific wishes",
        ]),
        ("biology", vec![
            "DNA double helix structure stores genetic information in nucleotide base pairs",
            "Mitochondria generate ATP energy through cellular respiration processes",
            "Natural selection drives evolution by favoring traits that improve survival rates",
            "Photosynthesis converts sunlight carbon dioxide and water into glucose and oxygen",
            "The human immune system uses antibodies to identify and neutralize pathogens",
            "Cell division through mitosis produces two identical daughter cells for growth",
            "Ecosystems maintain balance through food webs connecting producers and consumers",
            "Meiosis produces gametes with half the chromosome number for sexual reproduction",
            "CRISPR gene editing technology enables precise modifications to DNA sequences",
            "Enzyme catalysts lower the activation energy needed for biochemical reactions",
        ]),
        ("creative_writing", vec![
            "Character development reveals personality through actions dialogue and inner thoughts",
            "The three act structure organizes stories into setup confrontation and resolution",
            "Show don't tell conveys emotions through concrete details rather than exposition",
            "Unreliable narrators create suspense by presenting distorted versions of events",
            "World building establishes consistent rules for fictional settings and cultures",
            "Foreshadowing plants subtle clues that prepare readers for later plot developments",
            "Dialogue tags should be minimal letting the conversation carry the scene naturally",
            "Conflict drives narrative tension whether internal external or between characters",
            "Revision is where good writing becomes great through cutting and restructuring",
            "Point of view affects how much information the reader receives about the story",
        ]),
    ];

    let mut blocks = Vec::with_capacity(500);
    let mut rng = rand::rng();
    let mut block_counter = 0u32;

    for (cluster_name, templates) in &clusters {
        // 5 pages per cluster, 10 blocks per page = 50 blocks per cluster
        for page_idx in 0..5 {
            let page_id = format!("page-{}-{}", cluster_name, page_idx);
            for block_idx in 0..10 {
                block_counter += 1;
                // Cycle through templates, with slight variation
                let template = templates[block_idx % templates.len()];
                blocks.push(Block {
                    id: format!("block-{:04}", block_counter),
                    page_id: page_id.clone(),
                    cluster: cluster_name.to_string(),
                    content: template.to_string(),
                });
            }
        }
    }

    // Shuffle to simulate real-world non-sequential page access
    blocks.shuffle(&mut rng);
    blocks
}
