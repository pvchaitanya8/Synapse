use std::io;

use rusqlite::Error as SqliteError;
use thiserror::Error;

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("io error: {0}")]
    Io(#[from] io::Error),
    #[error("serde json error: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("base64 decode error: {0}")]
    Base64(#[from] base64::DecodeError),
    #[error("crypto failure")]
    CryptoFailure,
    #[error("invalid pin")]
    InvalidPin,
    #[error("app is locked")]
    AppLocked,
    #[error("vault metadata missing: {0}")]
    VaultMetaMissing(String),
    #[error("invalid metadata: {0}")]
    InvalidMetadata(String),
    #[error("path resolution failed")]
    PathResolution,
    #[error("operation not permitted on local vault")]
    VaultTypeProhibited,
    #[error("sqlite error: {0}")]
    Sqlite(#[from] SqliteError),
}
