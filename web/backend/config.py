import os

from pydantic import SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    database_url: str
    google_client_id: str
    google_client_secret: str
    jwt_secret_key: str
    # The browser is served with /api proxied to this backend under one origin.
    web_origin: str = "http://localhost:5173"
    # Supply an independent key only in a dedicated synthetic demo environment.
    web_guest_demo_enabled: bool = False
    web_guest_key: SecretStr = SecretStr("")
    web_shared_vault_enabled: bool = False
    web_evaluator_preview_enabled: bool = False
    web_evaluator_google_subjects: frozenset[str] = frozenset()

    @model_validator(mode="after")
    def validate_evaluator_boundary(self) -> "Settings":
        if self.web_evaluator_preview_enabled and (
            self.web_guest_demo_enabled or self.web_shared_vault_enabled or not self.web_evaluator_google_subjects
        ):
            raise ValueError("Evaluator preview requires its own admission roster and disabled guest and shared access.")
        return self
    google_redirect_uri: str = "http://localhost:8000/api/v1/auth/google/callback"
    # Separate, registered callback and operational AEAD key for proof-bound
    # native/mobile handoff. Blank means unavailable; never reuse JWT/app keys.
    google_handoff_redirect_uri: str = ""
    oauth_handoff_key: SecretStr = SecretStr("")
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
    # Optional enhanced Expo push security; never returned by an API.
    expo_access_token: str = ""

    # Cloudflare R2 — all four must be set to enable presigned URL generation
    r2_account_id: str = ""
    r2_endpoint_url: str = ""
    r2_access_key_id: str = ""
    r2_secret_access_key: str = ""
    r2_bucket_name: str = ""

    # Legacy configuration retained for compatibility; automatic reporting is
    # disabled by product policy and these values cannot enable it.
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
        hide_input_in_errors=True,
    )


# Explicit empty path permits a controlled environment-only process. The normal
# application default remains .env; this is not a network/authorization sandbox.
settings = Settings(_env_file=os.environ.get('SYNAPSE_ENV_FILE', '.env') or None)
