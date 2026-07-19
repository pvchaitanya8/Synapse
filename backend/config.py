from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    database_url: str
    google_client_id: str
    google_client_secret: str
    jwt_secret_key: str
    google_redirect_uri: str = "http://localhost:8000/api/v1/auth/google/callback"
    jwt_access_token_expire_minutes: int = 15
    jwt_refresh_token_expire_days: int = 30
    cors_origins: str = (
        "http://localhost:1420,http://localhost:5173,"
        "http://tauri.localhost,https://tauri.localhost,tauri://localhost"
    )
    llm_mock_enabled: bool = False
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash"
    gemini_api_base_url: str = "https://generativelanguage.googleapis.com/v1beta"

    # PostgreSQL connection pool (tune via env in Railway)
    database_pool_size: int = 10
    database_max_overflow: int = 20
    database_pool_mode: str = "queue"
    database_connect_timeout_seconds: int = 30

    # Redis — empty string disables Redis (falls back to in-memory rate limiting)
    redis_url: str = ""
    rate_limit_enabled: bool = True

    # Cloudflare R2 — all four must be set to enable presigned URL generation
    r2_account_id: str = ""
    r2_endpoint_url: str = ""
    r2_access_key_id: str = ""
    r2_secret_access_key: str = ""
    r2_bucket_name: str = ""

    # Sentry — empty DSN disables error monitoring
    sentry_dsn: str = ""
    sentry_environment: str = "development"
    sentry_traces_sample_rate: float = 0.1

    # LangSmith trace deletion - empty API key disables best-effort trace purge
    langsmith_api_key: str = ""
    langchain_api_key: str = ""
    langsmith_trace_delete_url: str = "https://api.smith.langchain.com/api/v1/runs/delete"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
