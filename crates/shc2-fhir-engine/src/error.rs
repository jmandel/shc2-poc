//! Engine error types and safety limits (strictly `#![no_std]`, zero panics).

use shc2_codec_kit::mem::{limit, malformed, unsupported, E};

/// Default unbounded output limit for library calls (`usize::MAX`; callers/hosts enforce
/// policy ceilings via `*_with_cap` and runtime/sandbox limits rather than a 16 MiB protocol wall).
pub const MAX_OUTPUT_BYTES: usize = usize::MAX;
/// Hard maximum JSON / schema nesting depth (stack safety guard against malformed deep nesting).
pub const MAX_JSON_DEPTH: usize = 128;
/// Upper sanity bound on items in a single columnarized array / template group (actual allocations
/// are further bounded by fallible `try_reserve` OOM checks and host memory policy).
pub const MAX_COL_ITEMS: usize = 64_000_000;
/// Upper sanity bound on entries in a decoded FHIR Bundle (supports multi-year 100k–1M+ entry bundles).
pub const MAX_BUNDLE_ENTRIES: usize = 10_000_000;
/// Upper sanity bound on unique strings/entries in a local column dictionary.
pub const MAX_LOCAL_DICT: usize = 16_000_000;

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
