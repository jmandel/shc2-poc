//! `shc2-merkle`: Clean, domain-agnostic Merkle-object FHIR compression engine (`merkle-v1`).

pub mod cbor;
pub mod engine;
pub mod merkle;
pub mod numeric;
pub mod range;
pub mod schema;
pub mod view;
pub mod vocab;

#[cfg(feature = "pack-builder")]
pub mod pack_builder;
#[cfg(feature = "pack-builder")]
pub mod packs_clinical;
#[cfg(feature = "pack-builder")]
pub mod packs_signal;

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

pub use engine::{AblationConfig, HashMode, MerkleEngine};
#[cfg(feature = "encode")]
pub use merkle::brotli_compress;
pub use merkle::{
    brotli_decompress, hex_decode_hash, hex_encode, sha256_bytes, CalendarGridPrior,
    CohortCalendarPrior, CondColGe, ManifestObj, MerkleStore, NeighborPredictor, NumericHint,
    ObjectKind, PriorObj, ResolvedManifest, SeriesPredictorSpec, Sha256Hash, TableObj, TableRule,
};
pub use schema::{CompiledSchema, FhirElemDef, FhirTypeDef, PrimKind, SchemaObj, ValueSetDef};
#[cfg(feature = "encode")]
pub use view::structural_diff;
pub use view::{apply_patch, canon_eq, IndexedLayerDef, IndexedTableDef, TableColDef, ViewObj, ViewProfile};
pub use vocab::{CompiledVocab, DisplayTransform, VocabConcept, VocabObj, VocabSystem};

#[cfg(target_arch = "wasm32")]
mod wasm_exports {
    use super::*;
    use std::cell::RefCell;

    thread_local! { static WASM_STORE: RefCell<MerkleStore> = RefCell::new(MerkleStore::new_memory()); }

    #[no_mangle]
    pub extern "C" fn shc2_alloc(len: usize) -> *mut u8 {
        let mut v = Vec::<u8>::with_capacity(len);
        let p = v.as_mut_ptr();
        std::mem::forget(v);
        p
    }

    #[no_mangle]
    pub extern "C" fn shc2_free(ptr: *mut u8, len: usize) {
        if !ptr.is_null() { unsafe { let _ = Vec::from_raw_parts(ptr, 0, len); } }
    }

    #[no_mangle]
    pub extern "C" fn shc2_put_object(ptr: *const u8, len: usize) -> i32 {
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        WASM_STORE.with(|s| if s.borrow_mut().put_raw(slice.to_vec()).is_ok() { 0 } else { -1 })
    }

    #[cfg(feature = "encode")]
    #[no_mangle]
    pub extern "C" fn shc2_merkle_encode(json_ptr: *const u8, json_len: usize, manifest_ptr: *const u8, out_ptr: *mut u8, out_cap: usize) -> i32 {
        let Ok(doc) = serde_json::from_slice::<serde_json::Value>(unsafe { std::slice::from_raw_parts(json_ptr, json_len) }) else { return -2 };
        let manifest = if manifest_ptr.is_null() { None } else {
            let mut h = [0u8; 32];
            h.copy_from_slice(unsafe { std::slice::from_raw_parts(manifest_ptr, 32) });
            Some(h)
        };
        let cfg = if manifest.is_some() { AblationConfig::a4_full() } else { AblationConfig::a0_flat() };
        let res = WASM_STORE.with(|s| MerkleEngine::new(s.borrow().clone()).encode_card(&doc, manifest, &cfg));
        match res {
            Ok(b) if b.len() <= out_cap => { unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), out_ptr, b.len()); } b.len() as i32 }
            Ok(_) => -3, Err(_) => -4,
        }
    }

    #[no_mangle]
    pub extern "C" fn shc2_merkle_decode(card_ptr: *const u8, card_len: usize, out_ptr: *mut u8, out_cap: usize) -> i32 {
        let card = unsafe { std::slice::from_raw_parts(card_ptr, card_len) };
        let res = WASM_STORE.with(|s| MerkleEngine::new(s.borrow().clone()).decode_card(card));
        match res {
            Ok(doc) => match serde_json::to_vec(&doc) {
                Ok(j) if j.len() <= out_cap => { unsafe { std::ptr::copy_nonoverlapping(j.as_ptr(), out_ptr, j.len()); } j.len() as i32 }
                Ok(_) => -3, Err(_) => -5,
            },
            Err(_) => -4,
        }
    }
}
