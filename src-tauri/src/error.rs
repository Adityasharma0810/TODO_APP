use serde::ser::{Serialize, Serializer};
use thiserror::Error;

/// Every fallible backend operation returns this typed error.
/// It serializes as a plain message so the frontend can display it directly.
#[derive(Debug, Error)]
pub enum AppError {
    #[error("{}", database_message(.0))]
    Database(#[from] rusqlite::Error),
    #[error("File system error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Please check the input: {0}")]
    Validation(String),
    #[error("Not found: {0}")]
    NotFound(String),
    #[error("The data folder is not available: {0}")]
    DataUnavailable(String),
    #[error("The database failed its integrity check: {0}")]
    Corrupt(String),
    #[error("Window error: {0}")]
    Window(#[from] tauri::Error),
    #[error("{0}")]
    Other(String),
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl AppError {
    pub fn other(message: impl Into<String>) -> Self {
        Self::Other(message.into())
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::Validation(message.into())
    }
}

fn database_message(error: &rusqlite::Error) -> String {
    use rusqlite::ErrorCode::*;
    match error.sqlite_error_code() {
        Some(DiskFull) => "The drive is full. Free some space and retry.".into(),
        Some(ReadOnly | PermissionDenied) => {
            "The folder is read-only. Check write access and retry.".into()
        }
        Some(SystemIoFailure | CannotOpen) => {
            "Cannot access your data. Reconnect the drive and check folder permissions.".into()
        }
        _ => format!("Database error: {error}"),
    }
}
