use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{engine::general_purpose::URL_SAFE, Engine as _};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use tokio::sync::Mutex;
use zeroize::Zeroize;

const DEFAULT_API_BASE_URL: &str = "https://backend-production-44ae.up.railway.app";
const AUTH_TOKENS_FILE: &str = "auth_tokens.json";
const REFRESH_SKEW_SECONDS: i64 = 60;

fn api_base_url() -> String {
    std::env::var("SYNAPSE_API_BASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_API_BASE_URL.to_string())
        .trim_end_matches('/')
        .to_string()
}

fn api_url(path: &str) -> String {
    format!("{}{}", api_base_url(), path)
}

fn auth_url(path: &str) -> String {
    api_url(&format!("/api/v1/auth{path}"))
}

#[derive(Clone, Serialize, Deserialize)]
pub struct StoredTokens {
    pub access_token: String,
    pub refresh_token: String,
    pub user_id: String,
    pub user_email: String,
    pub user_name: String,
}

impl StoredTokens {
    fn wipe(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
        self.user_id.zeroize();
        self.user_email.zeroize();
        self.user_name.zeroize();
    }
}

pub struct AuthState {
    pub tokens: Mutex<Option<StoredTokens>>,
    data_dir: PathBuf,
}

impl AuthState {
    pub fn new(data_dir: PathBuf) -> Self {
        let tokens_path = data_dir.join(AUTH_TOKENS_FILE);
        let tokens = Self::load_tokens_from_path(&tokens_path)
            .ok()
            .flatten();

        Self {
            tokens: Mutex::new(tokens),
            data_dir,
        }
    }

    fn tokens_path(&self) -> PathBuf {
        self.data_dir.join(AUTH_TOKENS_FILE)
    }

    fn load_tokens_from_path(path: &Path) -> Result<Option<StoredTokens>, String> {
        if !path.exists() {
            return Ok(None);
        }

        let raw = fs::read_to_string(path)
            .map_err(|err| format!("failed reading {}: {err}", path.display()))?;
        let tokens: StoredTokens = serde_json::from_str(&raw)
            .map_err(|err| format!("failed parsing {}: {err}", path.display()))?;
        Ok(Some(tokens))
    }

    fn save_tokens(&self, tokens: &StoredTokens) -> Result<(), String> {
        fs::create_dir_all(&self.data_dir)
            .map_err(|err| format!("failed creating {}: {err}", self.data_dir.display()))?;

        let path = self.tokens_path();
        let payload = serde_json::to_string_pretty(tokens)
            .map_err(|err| format!("failed serializing tokens: {err}"))?;
        fs::write(&path, payload).map_err(|err| format!("failed writing {}: {err}", path.display()))
    }

    fn delete_tokens_file(&self) -> Result<(), String> {
        let path = self.tokens_path();
        if !path.exists() {
            return Ok(());
        }

        fs::remove_file(&path).map_err(|err| format!("failed deleting {}: {err}", path.display()))
    }

    pub async fn clear_tokens(&self) {
        let mut guard = self.tokens.lock().await;
        if let Some(mut existing) = guard.take() {
            existing.wipe();
        }
        drop(guard);
        let _ = self.delete_tokens_file();
    }

    pub async fn get_access_token(&self) -> Option<String> {
        let current_tokens = {
            let guard = self.tokens.lock().await;
            guard.clone()
        };

        let current_tokens = current_tokens?;
        if !token_expiring_soon(&current_tokens.access_token) {
            return Some(current_tokens.access_token);
        }

        let refreshed = match refresh_tokens(&current_tokens.refresh_token).await {
            Ok(refresh) => refresh,
            Err(_) => {
                self.clear_tokens().await;
                return None;
            }
        };

        let mut updated_tokens = current_tokens;
        updated_tokens.access_token = refreshed.access_token;
        updated_tokens.refresh_token = refreshed.refresh_token;

        {
            let mut guard = self.tokens.lock().await;
            if let Some(mut existing) = guard.take() {
                existing.wipe();
            }
            *guard = Some(updated_tokens.clone());
        }

        if self.save_tokens(&updated_tokens).is_err() {
            self.clear_tokens().await;
            return None;
        }

        Some(updated_tokens.access_token)
    }
}

#[derive(Deserialize)]
struct RefreshResponse {
    access_token: String,
    refresh_token: String,
}

async fn refresh_tokens(refresh_token: &str) -> Result<RefreshResponse, String> {
    let client = Client::new();
    let response = client
        .post(auth_url("/refresh"))
        .json(&json!({ "refresh_token": refresh_token }))
        .send()
        .await
        .map_err(|err| format!("refresh request failed: {err}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response
            .text()
            .await
            .unwrap_or_else(|_| "unable to read response body".to_string());
        return Err(format!("refresh failed with {status}: {body}"));
    }

    response
        .json::<RefreshResponse>()
        .await
        .map_err(|err| format!("failed parsing refresh response: {err}"))
}

fn token_expiring_soon(jwt: &str) -> bool {
    let exp = decode_jwt_exp(jwt);
    let exp = match exp {
        Some(value) => value,
        None => return true,
    };

    let now = match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(value) => value.as_secs() as i64,
        Err(_) => return true,
    };

    exp <= now + REFRESH_SKEW_SECONDS
}

fn decode_jwt_exp(jwt: &str) -> Option<i64> {
    let mut segments = jwt.split('.');
    let _header = segments.next()?;
    let payload_segment = segments.next()?;

    let mut payload_padded = payload_segment.to_string();
    let remainder = payload_padded.len() % 4;
    if remainder != 0 {
        payload_padded.push_str(&"=".repeat(4 - remainder));
    }

    let payload_bytes = URL_SAFE.decode(payload_padded).ok()?;
    let payload_value: Value = serde_json::from_slice(&payload_bytes).ok()?;
    payload_value.get("exp")?.as_i64()
}

#[tauri::command]
pub async fn start_google_oauth(state: State<'_, std::sync::Arc<AuthState>>) -> Result<Value, String> {
    let client = Client::new();
    let mut request = client.post(auth_url("/google/init"));
    
    if let Some(token) = state.get_access_token().await {
        request = request.bearer_auth(token);
    }
    
    let response = request
        .send()
        .await
        .map_err(|err| format!("failed to start google oauth: {err}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response
            .text()
            .await
            .unwrap_or_else(|_| "unable to read response body".to_string());
        return Err(format!("google oauth init failed with {status}: {body}"));
    }

    let payload: Value = response
        .json()
        .await
        .map_err(|err| format!("invalid google init payload: {err}"))?;
    let auth_url = payload
        .get("auth_url")
        .and_then(Value::as_str)
        .ok_or_else(|| "google init payload missing auth_url".to_string())?;
    open::that(auth_url).map_err(|err| format!("failed opening browser: {err}"))?;

    Ok(payload)
}

#[tauri::command]
pub async fn poll_google_oauth(
    state_token: String,
    state: State<'_, std::sync::Arc<AuthState>>,
) -> Result<Value, String> {
    let client = Client::new();
    let response = client
        .get(auth_url("/google/poll"))
        .query(&[("state_token", state_token)])
        .send()
        .await
        .map_err(|err| format!("failed polling google oauth: {err}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response
            .text()
            .await
            .unwrap_or_else(|_| "unable to read response body".to_string());
        return Err(format!("google oauth poll failed with {status}: {body}"));
    }

    let payload: Value = response
        .json()
        .await
        .map_err(|err| format!("invalid google poll payload: {err}"))?;
    let status = payload.get("status").and_then(Value::as_str).unwrap_or("");
    if status != "complete" {
        return Ok(payload);
    }

    let user = payload
        .get("user")
        .ok_or_else(|| "google poll payload missing user".to_string())?;

    let tokens = StoredTokens {
        access_token: payload
            .get("access_token")
            .and_then(Value::as_str)
            .ok_or_else(|| "google poll payload missing access_token".to_string())?
            .to_string(),
        refresh_token: payload
            .get("refresh_token")
            .and_then(Value::as_str)
            .ok_or_else(|| "google poll payload missing refresh_token".to_string())?
            .to_string(),
        user_id: user
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| "google poll payload missing user.id".to_string())?
            .to_string(),
        user_email: user
            .get("email")
            .and_then(Value::as_str)
            .ok_or_else(|| "google poll payload missing user.email".to_string())?
            .to_string(),
        user_name: user
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| "google poll payload missing user.name".to_string())?
            .to_string(),
    };

    {
        let mut guard = state.tokens.lock().await;
        if let Some(mut existing) = guard.take() {
            existing.wipe();
        }
        *guard = Some(tokens.clone());
    }

    state.save_tokens(&tokens)?;
    Ok(payload)
}

#[tauri::command]
pub async fn get_auth_state(
    state: State<'_, std::sync::Arc<AuthState>>,
) -> Result<Option<Value>, String> {
    let guard = state.tokens.lock().await;
    if let Some(tokens) = guard.as_ref() {
        return Ok(Some(json!({
            "id": tokens.user_id.clone(),
            "email": tokens.user_email.clone(),
            "name": tokens.user_name.clone(),
        })));
    }

    Ok(None)
}

#[tauri::command]
pub async fn validate_auth_session(
    state: State<'_, std::sync::Arc<AuthState>>,
) -> Result<(), String> {
    // Attempt to obtain a valid access token. This will trigger a refresh
    // if the current token is expiring. If refresh fails, the session is
    // stale and we return an error so the frontend forces re-login.
    match state.get_access_token().await {
        Some(_) => Ok(()),
        None => Err("auth session is invalid or expired".to_string()),
    }
}

#[tauri::command]
pub async fn get_access_token(
    state: State<'_, std::sync::Arc<AuthState>>,
) -> Result<Option<String>, String> {
    Ok(state.get_access_token().await)
}

#[tauri::command]
pub async fn logout(state: State<'_, std::sync::Arc<AuthState>>) -> Result<(), String> {
    state.clear_tokens().await;
    Ok(())
}

#[tauri::command]
pub async fn flush_analytics_events(
    state: State<'_, std::sync::Arc<AuthState>>,
    events: Value,
) -> Result<(), String> {
    let Some(token) = state.get_access_token().await else {
        return Ok(());
    };
    let client = Client::new();
    let _ = client
        .post(api_url("/api/v1/analytics/events"))
        .bearer_auth(token)
        .json(&events)
        .send()
        .await;
    Ok(())
}

#[tauri::command]
pub async fn delete_account_route(state: State<'_, std::sync::Arc<AuthState>>) -> Result<(), String> {
    let token = state.get_access_token().await.ok_or_else(|| "Not authenticated".to_string())?;
    let client = Client::new();
    let response = client
        .delete(api_url("/api/v1/users/me"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|err| format!("request failed: {err}"))?;

    if !response.status().is_success() {
        return Err(format!("delete account failed with status {}", response.status()));
    }
    
    // Clear local tokens just in case
    state.clear_tokens().await;
    Ok(())
}

#[tauri::command]
pub async fn complete_onboarding_remote(
    state: State<'_, std::sync::Arc<AuthState>>,
) -> Result<(), String> {
    let Some(token) = state.get_access_token().await else {
        return Ok(());  // not authenticated — skip silently
    };
    let client = Client::new();
    let _ = client
        .post(api_url("/api/v1/onboarding/complete"))
        .bearer_auth(token)
        .send()
        .await;
    Ok(())
}

#[tauri::command]
pub async fn submit_exit_survey_remote(
    state: State<'_, std::sync::Arc<AuthState>>,
    reason: String,
    elaboration: String,
) -> Result<(), String> {
    let Some(token) = state.get_access_token().await else {
        return Ok(());
    };
    let client = Client::new();
    let _ = client
        .post(api_url("/api/v1/onboarding/exit-survey"))
        .bearer_auth(token)
        .json(&serde_json::json!({ "reason": reason, "elaboration": elaboration }))
        .send()
        .await;
    Ok(())
}

#[tauri::command]
pub async fn submit_feedback(
    state: State<'_, std::sync::Arc<AuthState>>,
    severity: String,
    title: String,
    body: Option<String>,
    screen: Option<String>,
    app_version: Option<String>,
    platform: Option<String>,
) -> Result<(), String> {
    let token = state
        .get_access_token()
        .await
        .ok_or_else(|| "Not authenticated".to_string())?;
    let client = Client::new();
    let mut payload = serde_json::json!({
        "severity": severity,
        "title": title,
        "platform": platform.unwrap_or_else(|| "desktop".to_string()),
    });
    if let Some(b) = body {
        payload["body"] = serde_json::Value::String(b);
    }
    if let Some(s) = screen {
        payload["screen"] = serde_json::Value::String(s);
    }
    if let Some(v) = app_version {
        payload["app_version"] = serde_json::Value::String(v);
    }
    let response = client
        .post(api_url("/api/v1/feedback/"))
        .bearer_auth(token)
        .json(&payload)
        .send()
        .await
        .map_err(|err| format!("network error: {err}"))?;
    if !response.status().is_success() {
        return Err(format!("server error: {}", response.status()));
    }
    Ok(())
}

#[tauri::command]
pub async fn search_vault_remote(
    state: State<'_, std::sync::Arc<AuthState>>,
    vault_id: String,
    query: String,
    entity_types: Option<Vec<String>>,
    tag_id: Option<String>,
    status: Option<String>,
    start: Option<String>,
    end: Option<String>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let token = state
        .get_access_token()
        .await
        .ok_or_else(|| "Not authenticated".to_string())?;
    let client = Client::new();
    let mut request = client
        .get(api_url(&format!("/api/v1/vaults/{vault_id}/search")))
        .bearer_auth(token)
        .query(&[("query", query)]);

    if let Some(types) = entity_types {
        for entity_type in types {
            request = request.query(&[("entity_type", entity_type)]);
        }
    }
    if let Some(value) = tag_id {
        request = request.query(&[("tag_id", value)]);
    }
    if let Some(value) = status {
        request = request.query(&[("status", value)]);
    }
    if let Some(value) = start {
        request = request.query(&[("start", value)]);
    }
    if let Some(value) = end {
        request = request.query(&[("end", value)]);
    }
    if let Some(value) = limit {
        request = request.query(&[("limit", value)]);
    }

    let response = request
        .send()
        .await
        .map_err(|err| format!("network error: {err}"))?;
    let status = response.status();
    let payload = response
        .json::<Value>()
        .await
        .map_err(|err| format!("invalid search response: {err}"))?;
    if !status.is_success() {
        return Err(format!("search failed with status {status}: {payload}"));
    }
    Ok(payload)
}

#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}
