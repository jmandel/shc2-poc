//! Shared `#![no_std]`, zero-float, zero-panic building blocks for SHC2 dense-QR WASM codecs.
//!
//! All clinical, parsing, bit-packing, date, JSON, DEFLATE, string-pool, and SHLink modules
//! enforce `#[forbid(unsafe_code)]`. Only `wasm_abi` touches raw linear memory for the
//! CODEC-ABI v0.2 export shims.

#![no_std]

#[cfg(test)]
extern crate std;

#[forbid(unsafe_code)]
pub mod bits;
#[forbid(unsafe_code)]
pub mod date;
#[cfg(feature = "deflate")]
#[forbid(unsafe_code)]
pub mod deflate;
#[forbid(unsafe_code)]
pub mod json;
#[forbid(unsafe_code)]
pub mod mem;
#[forbid(unsafe_code)]
pub mod rc;
#[forbid(unsafe_code)]
pub mod shlink;
#[forbid(unsafe_code)]
pub mod strpool;
#[forbid(unsafe_code)]
pub mod strpool_tables;

pub mod wasm_abi;

pub use bits::{BitReader, BitWriter, MAX_CARD_BYTES};
pub use date::{
    civil_from_days, days_from_civil, days_in_month, decode_compact_date, encode_compact_date,
    eq_date, is_leap_year, parse_compact_date, write_bundle_timestamp, write_compact_date,
    CompactDate,
};
#[cfg(feature = "deflate")]
pub use deflate::{deflate_raw_with_dict, inflate_raw, inflate_raw_exact};
pub use json::{JsonReader, JsonWriter};
pub use mem::{
    alloc, at, fail, is_valid_utf8, limit, malformed, put, unsupported, Av, Buf, Decimal, Mem,
    Out, Pod, St, StrRef, E, R,
};
pub use shlink::{
    base64url_decode_32, base64url_encode_32, decode_shlink, decode_shlink_pooled,
    emit_shlink_json, encode_shlink, encode_shlink_pooled, parse_shlink_json, ShlInput,
};
pub use strpool::{
    read_pool_section, read_versioned_pooled, write_pool_section, write_versioned_pooled_into,
    write_versioned_pooled_payload, PoolProfile, StrPoolReader, StrPoolWriter, MODE_DEFLATE,
    MODE_HUFF, MODE_RAW,
};
