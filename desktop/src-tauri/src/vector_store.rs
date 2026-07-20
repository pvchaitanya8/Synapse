use std::sync::Arc;
use anyhow::Result;
use arrow_array::{FixedSizeListArray, Float32Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema};
use lancedb::query::{ExecutableQuery, QueryBase};
use tokio::sync::Mutex;

const VECTOR_DIM: i32 = 384;

pub struct VectorStore {
    db_path: String,
    db: Mutex<Option<lancedb::Connection>>,
}

impl VectorStore {
    pub fn new(db_path: String) -> Self {
        Self {
            db_path,
            db: Mutex::new(None),
        }
    }

    async fn ensure_connected(&self) -> Result<()> {
        let mut guard = self.db.lock().await;
        if guard.is_some() {
            return Ok(());
        }
        let conn = lancedb::connect(&self.db_path).execute().await?;
        *guard = Some(conn);
        Ok(())
    }

    /// Upsert block embeddings. If the table doesn't exist, create it.
    /// If blocks already exist (by block_id), they will be replaced.
    pub async fn upsert_embeddings(
        &self,
        block_ids: Vec<String>,
        page_ids: Vec<String>,
        vectors: Vec<Vec<f32>>,
    ) -> Result<()> {
        self.ensure_connected().await?;
        let guard = self.db.lock().await;
        let db = guard.as_ref().ok_or_else(|| anyhow::anyhow!("VectorStore not connected"))?;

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

        let block_id_array = Arc::new(StringArray::from(block_ids));
        let page_id_array = Arc::new(StringArray::from(page_ids));
        let values_flat: Vec<f32> = vectors.into_iter().flatten().collect();
        let values_array = Float32Array::from(values_flat);
        let field = Arc::new(Field::new("item", DataType::Float32, true));
        let vector_array = Arc::new(
            FixedSizeListArray::try_new(
                field, VECTOR_DIM,
                Arc::new(values_array) as Arc<dyn arrow_array::Array>,
                None,
            )?
        );

        let batch = RecordBatch::try_new(
            schema.clone(),
            vec![block_id_array.clone() as _, page_id_array.clone() as _, vector_array.clone() as _],
        )?;

        let table_names = db.table_names().execute().await?;
        if table_names.contains(&"block_embeddings".to_string()) {
            // Overwrite mode: drop and recreate for now.
            // A production version would use merge/upsert.
            db.drop_table("block_embeddings", &[] as &[String]).await?;
        }
        db.create_table("block_embeddings", vec![batch])
            .execute()
            .await?;

        Ok(())
    }

    /// Find the top-K most similar blocks to the given vector.
    /// Returns Vec<(block_id, page_id, distance)>.
    pub async fn search_similar(
        &self,
        query_vector: Vec<f32>,
        limit: usize,
    ) -> Result<Vec<(String, String, f32)>> {
        self.ensure_connected().await?;
        let guard = self.db.lock().await;
        let db = guard.as_ref().ok_or_else(|| anyhow::anyhow!("VectorStore not connected"))?;

        let table = db.open_table("block_embeddings").execute().await?;
        let mut stream = table
            .vector_search(query_vector)?
            .limit(limit)
            .execute()
            .await?;

        use futures::stream::StreamExt;
        let mut results = Vec::new();
        while let Some(Ok(batch)) = stream.next().await {
            let block_id_col = batch.column_by_name("block_id")
                .ok_or_else(|| anyhow::anyhow!("missing block_id column"))?;
            let block_ids = block_id_col.as_any().downcast_ref::<StringArray>()
                .ok_or_else(|| anyhow::anyhow!("block_id downcast failed"))?;
            let page_id_col = batch.column_by_name("page_id")
                .ok_or_else(|| anyhow::anyhow!("missing page_id column"))?;
            let page_ids = page_id_col.as_any().downcast_ref::<StringArray>()
                .ok_or_else(|| anyhow::anyhow!("page_id downcast failed"))?;
            // LanceDB returns a _distance column
            let distance_col = batch.column_by_name("_distance")
                .ok_or_else(|| anyhow::anyhow!("missing _distance column"))?;
            let distances = distance_col.as_any().downcast_ref::<Float32Array>()
                .ok_or_else(|| anyhow::anyhow!("_distance downcast failed"))?;

            for i in 0..batch.num_rows() {
                results.push((
                    block_ids.value(i).to_string(),
                    page_ids.value(i).to_string(),
                    distances.value(i),
                ));
            }
        }

        Ok(results)
    }
}

pub fn default_vector_store() -> VectorStore {
    let home = dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let db_path = home.join(".synapse").join("vectors")
        .to_string_lossy().to_string();
    VectorStore::new(db_path)
}
