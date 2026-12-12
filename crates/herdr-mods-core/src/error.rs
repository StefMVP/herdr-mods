use std::path::PathBuf;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("I/O error at {path}: {detail}")]
    Io { path: PathBuf, detail: String },

    #[error("Invalid TOML config at {path}: {detail}")]
    ConfigParse { path: PathBuf, detail: String },

    #[error("Invalid JSON at {path}: {detail}")]
    JsonParse { path: PathBuf, detail: String },

    #[error("Unknown managed mod: {0}")]
    UnknownMod(String),

    #[error("Missing repository asset: {0}")]
    MissingSource(PathBuf),

    #[error("Injected fault at {path}: {detail}")]
    InjectedFault { path: PathBuf, detail: String },
}
