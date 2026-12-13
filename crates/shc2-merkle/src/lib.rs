//! `shc2-merkle`: Clean, domain-agnostic Merkle-object FHIR compression engine (`merkle-v1`).

pub mod cbor;
#[cfg(feature = "encode")]
pub mod cost;
mod columns;
pub mod dremel;
pub mod engine;
pub mod json_text;
#[cfg(all(test, feature = "encode"))]
mod proptests;
pub mod merkle;
pub mod numeric;
pub mod path;
pub mod predict;
pub mod range;
pub mod schema;
pub mod table;
pub mod text_ppm;
pub mod view;
pub mod vocab;

#[cfg(feature = "pack-builder")]
pub mod pack_builder;
#[cfg(feature = "pack-builder")]
pub mod pack_check;
#[cfg(feature = "pack-builder")]
mod assets;

use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    Cbor(String),
    Format(String),
    Integrity(String),
    NotFound(String),
    Io(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Cbor(s) => write!(f, "CBOR error: {s}"),
            Error::Format(s) => write!(f, "format error: {s}"),
            Error::Integrity(s) => write!(f, "integrity error: {s}"),
            Error::NotFound(s) => write!(f, "not found: {s}"),
            Error::Io(s) => write!(f, "I/O error: {s}"),
        }
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;

pub use engine::{
    inspect_card_header, CardBreakdown, CardHeaderInfo,
    MerkleEngine,
};
#[cfg(feature = "brotli-enc")]
pub use merkle::brotli_compress;
pub use merkle::{
    brotli_decompress, hex_decode_hash, hex_encode, inspect_manifest_bytes, sha256_bytes,
    CalendarGridPrior, CohortCalendarPrior, CondColGe, ManifestObj, MerkleStore, NeighborPredictor,
    ObjectKind, PriorObj, ResolvedManifest, SeriesPredictorSpec, SeriesRef, Sha256Hash, TableObj,
    TableRule,
};
pub use schema::{CompiledSchema, FhirElemDef, FhirTypeDef, PrimKind, SchemaObj, ValueSetDef};
pub use text_ppm::{StaticTextModel, TextPpm};
#[cfg(feature = "encode")]
pub use view::structural_diff;
pub use view::{
    apply_patch, canon_eq, IndexedLayerDef, IndexedTableDef, TableColDef, ViewObj,
};
pub use vocab::{CompiledVocab, DisplayTransform, VocabConcept, VocabObj, VocabSystem};

#[cfg(all(target_arch = "wasm32", any(feature = "wasm", feature = "wasm-no-brotli")))]
mod wasm_exports {
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        static WASM_ENGINE: RefCell<MerkleEngine> = RefCell::new(MerkleEngine::new(MerkleStore::new_memory()));
        #[cfg(feature = "encode")]
        static LAST_BREAKDOWN: RefCell<Option<CardBreakdown>> = const { RefCell::new(None) };
        static WASM_RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    fn set_result(bytes: Vec<u8>) -> i32 {
        let len = bytes.len() as i32;
        WASM_RESULT.with(|r| *r.borrow_mut() = bytes);
        len
    }

    fn set_err(code: i32, msg: impl Into<String>) -> i32 {
        WASM_RESULT.with(|r| *r.borrow_mut() = msg.into().into_bytes());
        code
    }

    fn err_code(err: &Error) -> i32 {
        match err {
            Error::Format(_) | Error::Cbor(_) => -1,
            Error::NotFound(_) => -2,
            Error::Integrity(_) => -3,
            Error::Io(_) => -4,
        }
    }

    fn read_slice<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
        if len == 0 || ptr.is_null() {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(ptr, len) }
        }
    }

    fn parse_hash_hex(ptr: *const u8, len: usize) -> Result<Sha256Hash> {
        let s = std::str::from_utf8(read_slice(ptr, len))
            .map_err(|_| Error::Format("invalid UTF-8 hash".into()))?;
        hex_decode_hash(s)
    }

    #[no_mangle]
    pub extern "C" fn alloc(len: usize) -> *mut u8 {
        let mut v = Vec::<u8>::with_capacity(len.max(1));
        let p = v.as_mut_ptr();
        std::mem::forget(v);
        p
    }

    #[no_mangle]
    pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
        if !ptr.is_null() {
            unsafe {
                let _ = Vec::from_raw_parts(ptr, 0, len.max(1));
            }
        }
    }

    #[no_mangle]
    pub extern "C" fn shc2_result_ptr() -> *const u8 {
        WASM_RESULT.with(|r| r.borrow().as_ptr())
    }

    #[no_mangle]
    pub extern "C" fn shc2_result_len() -> usize {
        WASM_RESULT.with(|r| r.borrow().len())
    }

    #[no_mangle]
    pub extern "C" fn shc2_put_object(ptr: *const u8, len: usize) -> i32 {
        let raw = read_slice(ptr, len);
        if raw.len() < merkle::MKV1_HEADER_LEN
            || &raw[..4] != merkle::MKV1_MAGIC
            || raw[4] != merkle::MKV1_VERSION
        {
            return set_err(-1, "invalid MKV1 envelope header");
        }
        if let Err(e) = ObjectKind::from_u8(raw[5]) {
            return set_err(-1, e.to_string());
        }
        if raw[6] != merkle::ENCODING_RAW && raw[6] != merkle::ENCODING_BROTLI {
            return set_err(-1, format!("unknown MKV1 encoding {}", raw[6]));
        }
        let res = WASM_ENGINE.with(|eng| eng.borrow_mut().store.put_raw(raw.to_vec()));
        match res {
            Ok(h) => set_result(hex_encode(&h).into_bytes()),
            Err(e) => set_err(err_code(&e), e.to_string()),
        }
    }

    #[no_mangle]
    pub extern "C" fn shc2_has_object(hash_hex_ptr: *const u8, hash_hex_len: usize) -> i32 {
        let h = match parse_hash_hex(hash_hex_ptr, hash_hex_len) {
            Ok(h) => h,
            Err(e) => return set_err(-1, e.to_string()),
        };
        WASM_ENGINE.with(|eng| i32::from(eng.borrow().store.contains(&h)))
    }

    #[no_mangle]
    pub extern "C" fn shc2_set_a0_baseline(hash_hex_ptr: *const u8, hash_hex_len: usize) -> i32 {
        let h = match parse_hash_hex(hash_hex_ptr, hash_hex_len) {
            Ok(h) => h,
            Err(e) => return set_err(-1, e.to_string()),
        };
        WASM_ENGINE.with(|eng| eng.borrow_mut().set_a0_baseline(h));
        set_result(Vec::new())
    }

    #[no_mangle]
    pub extern "C" fn shc2_inspect_header(card_ptr: *const u8, card_len: usize) -> i32 {
        let card = read_slice(card_ptr, card_len);
        match inspect_card_header(card) {
            Ok(info) => match serde_json::to_vec(&info.to_json_value()) {
                Ok(j) => set_result(j),
                Err(e) => set_err(-4, e.to_string()),
            },
            Err(e) => set_err(err_code(&e), e.to_string()),
        }
    }

    #[no_mangle]
    pub extern "C" fn shc2_inspect_manifest(ptr: *const u8, len: usize) -> i32 {
        let raw = read_slice(ptr, len);
        match inspect_manifest_bytes(raw) {
            Ok(m) => {
                use serde_json::{Map, Value};
                let sv = |xs: Vec<String>| Value::Array(xs.into_iter().map(Value::String).collect());
                let mut obj = Map::new();
                obj.insert("id".into(), Value::String(m.id));
                obj.insert("schema".into(), m.schema.map_or(Value::Null, Value::String));
                obj.insert("dict".into(), m.dict.map_or(Value::Null, Value::String));
                obj.insert("text_model".into(), m.text_model.map_or(Value::Null, Value::String));
                obj.insert("vocab".into(), sv(m.vocab));
                obj.insert("prior".into(), sv(m.prior));
                obj.insert("table".into(), sv(m.table));
                obj.insert("view".into(), sv(m.view));
                match serde_json::to_vec(&Value::Object(obj)) {
                    Ok(j) => set_result(j),
                    Err(e) => set_err(-4, e.to_string()),
                }
            }
            Err(e) => set_err(err_code(&e), e.to_string()),
        }
    }

    #[no_mangle]
    pub extern "C" fn shc2_decode(card_ptr: *const u8, card_len: usize) -> i32 {
        let card = read_slice(card_ptr, card_len);
        let res = WASM_ENGINE.with(|eng| eng.borrow_mut().decode_card(card));
        match res {
            Ok(doc) => set_result(json_text::to_json_exact(&doc).into_bytes()),
            Err(e) => set_err(err_code(&e), e.to_string()),
        }
    }

    /// Byte counts and ideal prediction costs from the most recent successful encode.
    #[cfg(feature = "encode")]
    #[no_mangle]
    pub extern "C" fn shc2_last_breakdown() -> i32 {
        LAST_BREAKDOWN.with(|b| match b.borrow().as_ref() {
            Some(stats) => set_result(serde_json::to_vec(&stats).unwrap_or_default()),
            None => set_err(-1, "no successful encode"),
        })
    }

    #[cfg(feature = "encode")]
    #[no_mangle]
    pub extern "C" fn shc2_encode(
        json_ptr: *const u8,
        json_len: usize,
        manifest_hex_ptr: *const u8,
        manifest_hex_len: usize,
    ) -> i32 {
        LAST_BREAKDOWN.with(|b| *b.borrow_mut() = None);
        let doc: serde_json::Value = match std::str::from_utf8(read_slice(json_ptr, json_len)).map_err(|e| Error::Format(e.to_string())).and_then(json_text::parse_json_exact) {
            Ok(v) => v,
            Err(e) => return set_err(-1, format!("invalid JSON: {e}")),
        };
        let manifest = if manifest_hex_len == 0 || manifest_hex_ptr.is_null() {
            None
        } else {
            match parse_hash_hex(manifest_hex_ptr, manifest_hex_len) {
                Ok(h) => Some(h),
                Err(e) => return set_err(-1, e.to_string()),
            }
        };
        let res = WASM_ENGINE.with(|eng| eng.borrow_mut().encode_card_with_breakdown(&doc, manifest));
        match res {
            Ok((bytes, stats)) => {
                LAST_BREAKDOWN.with(|b| *b.borrow_mut() = Some(stats));
                set_result(bytes)
            }
            Err(e) => set_err(err_code(&e), e.to_string()),
        }
    }
}
