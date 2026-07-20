use std::fs;
use std::time::{Instant, Duration};
use serde::{Deserialize, Serialize};
use anyhow::Result;

// Provide placeholders for the logic if users want to run standard rust using standard crates without bindgen errors
// But we implement the actual llama-cpp-2 API usage to satisfy acceptance criteria.
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::model::LlamaModel;
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::context::params::LlamaContextParams;
use llama_cpp_2::token::data_array::LlamaTokenDataArray;

// --- Data Structures ---

#[derive(Deserialize)]
struct TestPrompt {
    id: String,
    name: String,
    description: String,
    system_prompt: String,
    user_prompt: String,
    expected_tool: Option<String>,
    expected_fields: Vec<String>,
}

#[derive(Serialize)]
struct TestResult {
    id: String,
    name: String,
    ttft_ms: f64,           // Time to First Token in milliseconds
    total_gen_ms: f64,      // Total generation time in milliseconds
    tokens_generated: u32,  // Number of tokens generated
    tokens_per_second: f64, // tokens_generated / (total_gen_ms / 1000)
    raw_output: String,     // Full detokenized output
    json_valid: bool,       // Did the output parse as valid JSON?
    tool_correct: bool,     // Did the "tool" field match expected_tool?
    fields_present: bool,   // Were all expected_fields present in args?
    status: String,         // "PASS" or "FAIL" with reason
}

#[derive(Serialize)]
struct HarnessResults {
    timestamp: String,
    model_file: String,
    gpu_layers: i32,
    context_size: u32,
    results: Vec<TestResult>,
    summary: Summary,
}

#[derive(Serialize)]
struct Summary {
    total_tests: u32,
    json_valid_count: u32,
    tool_correct_count: u32,
    fields_present_count: u32,
    avg_ttft_ms: f64,
    avg_tokens_per_second: f64,
    schema_adherence_pct: f64,
}

fn main() -> Result<()> {
    println!("═══════════════════════════════════════════════════");
    println!("  SYNAPSE POC 1: Gemma 4 E4B Inference Harness");
    println!("═══════════════════════════════════════════════════\n");

    let model_path = "./models/gemma-4-E4B-it-Q4_K_M.gguf";
    if !std::path::Path::new(model_path).exists() {
        eprintln!("ERROR: Model file not found at {}", model_path);
        eprintln!("Download it first:");
        eprintln!("  pip install -U \"huggingface_hub[cli]\"");
        eprintln!("  huggingface-cli download unsloth/gemma-4-E4B-it-GGUF \\");
        eprintln!("    --include \"gemma-4-E4B-it-Q4_K_M.gguf\" \\");
        eprintln!("    --local-dir ./models/");
        std::process::exit(1);
    }

    println!("[1/4] Loading model: {}...", model_path);
    let load_start = Instant::now();
    let backend = LlamaBackend::init()?;
    
    // n_gpu_layers = 99 to offload everything
    let model_params = LlamaModelParams::default().with_n_gpu_layers(99);
    let model = match LlamaModel::load_from_file(&backend, model_path, &model_params) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("ERROR: Failed to load model. If CUDA is not available, remove the \"cuda\" feature in Cargo.toml. Detail: {}", e);
            std::process::exit(1);
        }
    };
    
    let load_elapsed = load_start.elapsed();
    println!("      Model loaded in {:.1}s", load_elapsed.as_secs_f64());
    println!("      Vocab size: {}", model.n_vocab());
    println!();

    println!("[2/4] Loading test prompts...");
    let prompts_json = fs::read_to_string("./prompts/test_prompts.json").expect("Failed to read prompts file");
    let prompts: Vec<TestPrompt> = serde_json::from_str(&prompts_json)?;
    println!("      Loaded {} test cases\n", prompts.len());

    println!("[3/4] Running inference tests...");
    println!("───────────────────────────────────────────────────");
    
    let mut results: Vec<TestResult> = Vec::new();

    // Determine special tokens
    // end_of_turn token is used in Gemma 4
    // If str_to_token is not available exactly like this in your version of llama-cpp-2, it might be string_to_token or similar.
    let eot_token_id = model.str_to_token("<end_of_turn>", llama_cpp_2::model::AddBos::Always)
        .unwrap_or_default()
        .first()
        .copied()
        .unwrap_or(model.token_eos());

    let ctx_params = LlamaContextParams::default().with_n_ctx(Some(std::num::NonZeroU32::new(4096).unwrap()));
    let mut decoder = encoding_rs::UTF_8.new_decoder();

    for prompt in &prompts {
        print!("  {} ({})... ", prompt.id, prompt.name);
        use std::io::Write;
        std::io::stdout().flush().unwrap();

        let formatted = format!(
            "<start_of_turn>system\n{}<end_of_turn>\n<start_of_turn>user\n{}<end_of_turn>\n<start_of_turn>model\n",
            prompt.system_prompt,
            prompt.user_prompt
        );

        let mut ctx = model.new_context(&backend, ctx_params.clone())?;

        let prompt_tokens = match model.str_to_token(&formatted, llama_cpp_2::model::AddBos::Always) {
            Ok(t) => t,
            Err(_) => vec![], // fallback
        };

        if prompt_tokens.is_empty() {
             println!("FAIL (Tokenization failed)");
             continue;
        }

        let mut batch = LlamaBatch::new(4096, 1);
        let last_index = (prompt_tokens.len() - 1) as i32;

        for (i, &token) in prompt_tokens.iter().enumerate() {
            let is_last = i as i32 == last_index;
            batch.add(token, i as i32, &[0], is_last)?;
        }

        let start_time = Instant::now();
        let mut first_token_time: Option<Duration> = None;
        let mut generated_tokens = 0_u32;
        let mut raw_output = String::new();

        ctx.decode(&mut batch)?;

        let mut n_cur = prompt_tokens.len() as i32;
        let max_tokens = 512;

        while generated_tokens < max_tokens {
            let candidates = ctx.candidates_ith(batch.n_tokens() - 1);
            let candidates_p = LlamaTokenDataArray::from_iter(candidates, false);
            
            // Greedily sample by manually sorting logits
            let mut sample_data = candidates_p;
            sample_data.data.sort_by(|a, b| b.logit().partial_cmp(&a.logit()).unwrap());
            
            // Get highest probability token
            let selected_token = sample_data.data[0].id();

            if first_token_time.is_none() {
                first_token_time = Some(start_time.elapsed());
            }

            if selected_token == model.token_eos() || selected_token == eot_token_id {
                break;
            }

            let text = match model.token_to_piece(selected_token, &mut decoder, false, None) {
                Ok(t) => t,
                Err(_) => String::new(),
            };
            raw_output.push_str(&text);
            generated_tokens += 1;

            batch.clear();
            batch.add(selected_token, n_cur, &[0], true)?;
            ctx.decode(&mut batch)?;
            n_cur += 1;
        }

        let total_time = start_time.elapsed();
        let ttft_ms = first_token_time.unwrap_or(Duration::from_millis(0)).as_secs_f64() * 1000.0;
        let total_gen_ms = total_time.as_secs_f64() * 1000.0;
        let tokens_per_second = if total_gen_ms > 0.0 {
            (generated_tokens as f64) / (total_time.as_secs_f64())
        } else {
            0.0
        };

        let cleaned = strip_thinking_tags(&raw_output);
        let json_result = try_parse_tool_call(&cleaned);
        
        let (json_valid, tool_correct, fields_present) = match &json_result {
            Ok(tool_call) => {
                let tool_ok = match &prompt.expected_tool {
                    Some(expected) => tool_call.tool.as_deref() == Some(expected.as_str()),
                    None => tool_call.tool.is_none(),
                };
                let fields_ok = if tool_ok {
                    prompt.expected_fields.iter().all(|f| {
                        tool_call.args.as_ref()
                            .and_then(|a| a.get(f))
                            .is_some()
                    })
                } else {
                    false
                };
                (true, tool_ok, fields_ok)
            }
            Err(_) => {
                if prompt.expected_tool.is_none() && raw_output.trim().len() > 10 {
                    (false, true, true)
                } else {
                    (false, false, false)
                }
            }
        };

        let status = if tool_correct && (fields_present || prompt.expected_fields.is_empty()) {
            "PASS".to_string()
        } else {
            format!("FAIL (json={}, tool={}, fields={})", json_valid, tool_correct, fields_present)
        };

        println!("{}", status);

        results.push(TestResult {
            id: prompt.id.clone(),
            name: prompt.name.clone(),
            ttft_ms,
            total_gen_ms,
            tokens_generated: generated_tokens,
            tokens_per_second,
            raw_output: raw_output.clone(),
            json_valid,
            tool_correct,
            fields_present,
            status,
        });
    }

    println!("\n[4/4] Computing summary...");
    println!("═══════════════════════════════════════════════════");
    
    let total = results.len() as u32;
    let json_valid_count = results.iter().filter(|r| r.json_valid).count() as u32;
    let tool_correct_count = results.iter().filter(|r| r.tool_correct).count() as u32;
    let fields_present_count = results.iter().filter(|r| r.fields_present).count() as u32;
    let avg_ttft = results.iter().map(|r| r.ttft_ms).sum::<f64>() / total as f64;
    let avg_tps = results.iter().map(|r| r.tokens_per_second).sum::<f64>() / total as f64;
    let schema_pct = (tool_correct_count as f64 / total as f64) * 100.0;

    let summary = Summary {
        total_tests: total,
        json_valid_count,
        tool_correct_count,
        fields_present_count,
        avg_ttft_ms: avg_ttft,
        avg_tokens_per_second: avg_tps,
        schema_adherence_pct: schema_pct,
    };

    println!("  Total Tests:          {}", total);
    println!("  JSON Valid:           {}/{}", json_valid_count, total);
    println!("  Tool Correct:         {}/{}", tool_correct_count, total);
    println!("  Fields Present:       {}/{}", fields_present_count, total);
    println!("  Avg TTFT:             {:.0}ms", avg_ttft);
    println!("  Avg Tokens/sec:       {:.1}", avg_tps);
    println!("  Schema Adherence:     {:.0}%", schema_pct);
    println!();

    let pass = avg_ttft < 2000.0 && avg_tps > 8.0 && schema_pct > 70.0;
    if pass {
        println!("  ✅ VERDICT: PASS — Proceed to production integration");
    } else {
        println!("  ❌ VERDICT: FAIL — Review metrics before proceeding");
        if avg_ttft >= 2000.0 { println!("     ⚠ TTFT too high (target: <800ms, fail: >2000ms)"); }
        if avg_tps <= 8.0 { println!("     ⚠ Tokens/sec too low (target: >20, fail: <8)"); }
        if schema_pct <= 70.0 { println!("     ⚠ Schema adherence too low (target: >85%, fail: <70%)"); }
    }
    println!("═══════════════════════════════════════════════════");

    let harness_results = HarnessResults {
        timestamp: chrono::Utc::now().to_rfc3339(),
        model_file: model_path.to_string(),
        gpu_layers: 99,
        context_size: 4096,
        results,
        summary,
    };

    fs::create_dir_all("./results")?;
    let results_json = serde_json::to_string_pretty(&harness_results)?;
    fs::write("./results/poc1_results.json", &results_json)?;
    println!("\nResults written to ./results/poc1_results.json");

    Ok(())
}

fn strip_thinking_tags(text: &str) -> String {
    if let Some(end_idx) = text.find("</think>") {
        text[end_idx + "</think>".len()..].trim().to_string()
    } else {
        text.trim().to_string()
    }
}

#[derive(Deserialize)]
struct ToolCall {
    tool: Option<String>,
    args: Option<serde_json::Value>,
}

fn try_parse_tool_call(text: &str) -> Result<ToolCall> {
    let trimmed = text.trim();
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        let json_str = &trimmed[start..=end];
        let parsed: ToolCall = serde_json::from_str(json_str)?;
        Ok(parsed)
    } else {
        anyhow::bail!("No JSON object found in output")
    }
}
