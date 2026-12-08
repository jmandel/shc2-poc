//! Engine error types and safety limits (strictly `#![no_std]`, zero panics).

use shc2_codec_kit::mem::{limit, malformed, unsupported, E};

/// Hard maximum decoded/encoded JSON output size (16 MiB).
pub const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
/// Hard maximum JSON / schema nesting depth.
pub const MAX_JSON_DEPTH: usize = 128;
/// Hard maximum number of items in a single columnarized array / template group.
pub const MAX_COL_ITEMS: usize = 2_000_000;
/// Hard maximum number of entries in a decoded FHIR Bundle.
pub const MAX_BUNDLE_ENTRIES: usize = 250_000;
/// Hard maximum number of unique strings/entries in a local column dictionary.
pub const MAX_LOCAL_DICT: usize = 131_072;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineError {
    Malformed(&'static str),
    Unsupported(&'static str),
    Limit(&'static str),
}

pub type Result<T> = core::result::Result<T, EngineError>;

impl EngineError {
    #[inline]
    pub fn to_kit_error(self) -> E {
        match self {
            EngineError::Malformed(msg) => malformed(msg),
            EngineError::Unsupported(msg) => unsupported(msg),
            EngineError::Limit(msg) => limit(msg),
        }
    }
}

impl From<E> for EngineError {
    #[inline]
    fn from(e: E) -> Self {
        use shc2_codec_kit::St;
        match e.st {
            St::Unsupported => EngineError::Unsupported(e.msg),
            St::Limit => EngineError::Limit(e.msg),
            _ => EngineError::Malformed(e.msg),
        }
    }
}
