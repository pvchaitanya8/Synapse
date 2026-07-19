use std::sync::Arc;
use std::time::Instant;
use anyhow::Result;

use arrow_array::{
    FixedSizeListArray, Float32Array, RecordBatch, RecordBatchIterator,
    StringArray,
};
use arrow_schema::{DataType, Field, Schema};
use lancedb::connect;
use lancedb::query::{ExecutableQuery, QueryBase};
use rand::Rng;

const VECTOR_DIM: i32 = 384;
const NUM_VECTORS: usize = 2000;
const DB_PATH: &str = "./lance_data";

#[tokio::main]
async fn main() -> Result<()> {
    println!("═══════════════════════════════════════════════════");
    println!("  SYNAPSE POC 3.5: LanceDB Compile & Query Check");
    println!("═══════════════════════════════════════════════════\n");

    // --- Step 1: Connect to LanceDB ---
    println!("[1/5] Connecting to LanceDB at {}...", DB_PATH);
    let db = connect(DB_PATH).execute().await?;
    println!("      Connected.\n");

    // --- Step 2: Create table with schema ---
    println!("[2/5] Creating table with {} vectors (dim={})...", NUM_VECTORS, VECTOR_DIM);
    let insert_start = Instant::now();

    let schema = Arc::new(Schema::new(vec![
        Field::new("block_id", DataType::Utf8, false),
        Field::new("page_id", DataType::Utf8, false),
        Field::new(
            "vector",
            DataType::FixedSizeList(
                Arc::new(Field::new("item", DataType::Float32, true)),
                VECTOR_DIM,
            ),
            false,
        ),
    ]));

    // Generate random vectors (simulating embeddings)
    let mut rng = rand::rng();
    let mut block_ids = Vec::with_capacity(NUM_VECTORS);
    let mut page_ids = Vec::with_capacity(NUM_VECTORS);
    let mut all_values = Vec::with_capacity(NUM_VECTORS * VECTOR_DIM as usize);

    for i in 0..NUM_VECTORS {
        block_ids.push(format!("block-{:04}", i));
        page_ids.push(format!("page-{:03}", i / 10)); // 10 blocks per page, 200 pages
        for _ in 0..VECTOR_DIM {
            all_values.push(rng.random::<f32>());
        }
    }

    let block_id_array = Arc::new(StringArray::from(block_ids));
    let page_id_array = Arc::new(StringArray::from(page_ids));
    let values_array = Float32Array::from(all_values);
    let field = Arc::new(Field::new("item", DataType::Float32, true));
    let vector_array = Arc::new(
        FixedSizeListArray::try_new(field, VECTOR_DIM, Arc::new(values_array) as Arc<dyn arrow_array::Array>, None)?
    );

    let batch = RecordBatch::try_new(
        schema.clone(),
        vec![block_id_array, page_id_array, vector_array],
    )?;

    // Drop existing table if it exists (for re-runs)
    let table_names = db.table_names().execute().await?;
    if table_names.contains(&"block_embeddings".to_string()) {
        db.drop_table("block_embeddings", &[] as &[String]).await?;
    }

    let table = db
        .create_table("block_embeddings", vec![batch])
        .execute()
        .await?;

    let insert_ms = insert_start.elapsed().as_secs_f64() * 1000.0;
    println!("      Inserted {} vectors in {:.0}ms\n", NUM_VECTORS, insert_ms);

    // --- Step 3: Query (ANN search) ---
    println!("[3/5] Running ANN query (top-5 nearest neighbors)...");

    // Generate a random query vector
    let query_vec: Vec<f32> = (0..VECTOR_DIM).map(|_| rng.random::<f32>()).collect();

    let query_start = Instant::now();
    let mut stream = table
        .vector_search(query_vec)?
        .limit(5)
        .execute()
        .await?;

    let query_ms = query_start.elapsed().as_secs_f64() * 1000.0;

    // Collect results
    use futures::stream::StreamExt;
    let mut batches = Vec::new();
    let mut strm = stream;
    while let Some(result) = strm.next().await {
        batches.push(result?);
    }
    let total_rows: usize = batches.iter().map(|b| b.num_rows()).sum();

    println!("      Found {} results in {:.1}ms\n", total_rows, query_ms);

    // Print top results
    for batch in &batches {
        let block_ids = batch
            .column_by_name("block_id")
            .unwrap()
            .as_any()
            .downcast_ref::<StringArray>()
            .unwrap();
        let page_ids = batch
            .column_by_name("page_id")
            .unwrap()
            .as_any()
            .downcast_ref::<StringArray>()
            .unwrap();

        for i in 0..batch.num_rows() {
            println!(
                "      #{}: block={}, page={}",
                i + 1,
                block_ids.value(i),
                page_ids.value(i)
            );
        }
    }

    // --- Step 4: Persistence check ---
    println!("\n[4/5] Verifying persistence...");
    let row_count = table.count_rows(None).await?;
    println!("      Table 'block_embeddings' has {} rows persisted on disk.", row_count);

    // --- Step 5: Summary ---
    println!("\n[5/5] Summary");
    println!("═══════════════════════════════════════════════════");

    let insert_pass = insert_ms < 5000.0;
    let query_pass = query_ms < 50.0;
    let persist_pass = row_count == NUM_VECTORS;

    println!("  Vectors:       {}", NUM_VECTORS);
    println!("  Dimensions:    {}", VECTOR_DIM);
    println!("  Insert Time:   {:.0}ms  (target: <5000ms)", insert_ms);
    println!("  Query Time:    {:.1}ms  (target: <50ms)", query_ms);
    println!("  Persisted:     {} rows  (expected: {})", row_count, NUM_VECTORS);
    println!();

    if insert_pass && query_pass && persist_pass {
        println!("  ✅ VERDICT: PASS — LanceDB is production-ready for Ghost Links");
    } else {
        println!("  ❌ VERDICT: FAIL");
        if !insert_pass { println!("     ⚠ Insert too slow: {:.0}ms", insert_ms); }
        if !query_pass { println!("     ⚠ Query too slow: {:.1}ms", query_ms); }
        if !persist_pass { println!("     ⚠ Persistence mismatch: {} vs {}", row_count, NUM_VECTORS); }
    }
    println!("═══════════════════════════════════════════════════");

    Ok(())
}
