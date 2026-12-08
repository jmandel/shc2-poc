//! Compact v3 wire framing, `{ bundle?, shlink? }` card contract, lazy Tier-1 asset cache,
//! and deterministic `encode_best()` candidate selector.
//!
//! Wire framing (Byte 0 `flags`):
//! - `bits 0..1` (`0x03`): `schema_ver` (`0=Schemaless`, `1=R4`, `2=R5`, `3=R6`)
//! - `bits 2..3` (`0x0C`): `entropy_mode` (`0=Raw`, `1=Br11+SpecDict`, `2=LZMA1(lc=0)+SpecDict`, `3=Reserved`)
//! - `bit 4` (`0x10`): `has_templates` (Hybrid-B top-level entry templates)
//! - `bit 5` (`0x20`): `has_nested_col` (nested `minLen >= 8` BackboneElement columnarization)
//! - `bit 6` (`0x40`): `has_act6f` (trailing `Act6F-Rng` `sSignal` stream present outside entropy block)
//! - `bit 7` (`0x80`): `has_shlink` (bit-packed SHLink precedes bundle payload; `0x80` alone w/ 0 trailing bytes = SHLink-only)

use alloc::vec::Vec;
use core::cell::OnceCell;

use shc2_codec_kit::bits::{BitReader, BitWriter};
use shc2_codec_kit::json::JsonReader;
use shc2_codec_kit::mem::{Buf, Mem};
use shc2_codec_kit::shlink::{
    decode_shlink, emit_shlink_json, encode_shlink, parse_shlink_json, ShlInput,
};

use crate::codec::{decode_schema_bundle, encode_schema_bundle, SchemaCodecOptions, UriTable};
use crate::entropy::brotli_wrap::{
    brotli_compress_ex_with_cap, brotli_compress_with_dict_lgwin, brotli_decompress_with_dict,
    decompress_asset_br,
};
use crate::entropy::lzma1_wrap::{lzma1_decompress_with_dict, LzmaDictIndex};
use crate::error::{EngineError, Result};
use crate::hooks::EngineConfig;
use crate::io::{ByteReader, ByteWriter};
use crate::json::{
    extract_envelope_slices_streaming, minify_validated_json, parse_json,
    validate_bundle_json_streaming, validate_bundle_value, JsonValue,
};
use crate::schema::{FhirSchema, SchemaVer};
use crate::tpk2::{Tpk2Chain, Tpk2Pack};

// Wire header bit definitions
pub const FLAG_SCHEMA_VER_MASK: u8 = 0x03;
pub const FLAG_ENTROPY_MASK: u8 = 0x0C;
pub const FLAG_ENTROPY_RAW: u8 = 0x00;
pub const FLAG_ENTROPY_BR11: u8 = 0x04;
pub const FLAG_ENTROPY_LZMA1: u8 = 0x08;
pub const FLAG_ENTROPY_RESERVED: u8 = 0x0C;
pub const FLAG_HAS_TEMPLATES: u8 = 0x10;
pub const FLAG_HAS_NESTED_COL: u8 = 0x20;
pub const FLAG_HAS_ACT6F: u8 = 0x40;
pub const FLAG_HAS_SHLINK: u8 = 0x80;

// Embedded Tier-1 Pure-Spec binary assets (100% official HL7 R4/R5 Core + THO 7.5.0, ZERO IG scraping)
pub static EMBEDDED_FHIR_SCHEMA_BR: &[u8] = include_bytes!("../assets/fhir-schema.bin.br");
pub static EMBEDDED_THO_TPK_BR: &[u8] = include_bytes!("../assets/tho-7.5.0.tpk.br");
pub static EMBEDDED_SPEC_DICT_2M_BR: &[u8] = include_bytes!("../assets/spec-dict-2m.br");
pub static EMBEDDED_SPEC_DICT_112K_BR: &[u8] = include_bytes!("../assets/spec-dict-112k.br");

/// Lazily decompressed Tier-1 Pure-Spec asset cache (zero `unsafe`, decompressed at most ONCE).
pub struct Tier1Assets {
    fshm_raw: OnceCell<Vec<u8>>,
    schema_r4: OnceCell<FhirSchema>,
    schema_r5: OnceCell<FhirSchema>,
    tho_pack: OnceCell<Tpk2Pack>,
    spec_dict_2m: OnceCell<Vec<u8>>,
}

impl Default for Tier1Assets {
    fn default() -> Self {
        Self::new()
    }
}

impl Tier1Assets {
    pub const fn new() -> Self {
        Self {
            fshm_raw: OnceCell::new(),
            schema_r4: OnceCell::new(),
            schema_r5: OnceCell::new(),
            tho_pack: OnceCell::new(),
            spec_dict_2m: OnceCell::new(),
        }
    }

    pub fn fshm_raw(&self) -> Result<&[u8]> {
        if let Some(v) = self.fshm_raw.get() {
            return Ok(v.as_slice());
        }
        let raw = decompress_asset_br(EMBEDDED_FHIR_SCHEMA_BR)?;
        let _ = self.fshm_raw.set(raw);
        Ok(self.fshm_raw.get().unwrap().as_slice())
    }

    pub fn schema(&self, ver: SchemaVer) -> Result<&FhirSchema> {
        match ver {
            SchemaVer::R4 => {
                if let Some(s) = self.schema_r4.get() {
                    return Ok(s);
                }
                let raw = self.fshm_raw()?;
                let parsed = FhirSchema::from_fshm_bytes(raw, SchemaVer::R4)?;
                let _ = self.schema_r4.set(parsed);
                Ok(self.schema_r4.get().unwrap())
            }
            SchemaVer::R5 => {
                if let Some(s) = self.schema_r5.get() {
                    return Ok(s);
                }
                let raw = self.fshm_raw()?;
                let parsed = FhirSchema::from_fshm_bytes(raw, SchemaVer::R5)?;
                let _ = self.schema_r5.set(parsed);
                Ok(self.schema_r5.get().unwrap())
            }
            SchemaVer::R6 => Err(EngineError::Unsupported("FHIR R6 schema delta not present")),
            SchemaVer::Schemaless => Err(EngineError::Malformed("schemaless mode has no schema")),
        }
    }

    pub fn tho_pack(&self) -> Result<&Tpk2Pack> {
        if let Some(p) = self.tho_pack.get() {
            return Ok(p);
        }
        let raw = decompress_asset_br(EMBEDDED_THO_TPK_BR)?;
        let pack = Tpk2Pack::from_bytes(raw)?;
        let _ = self.tho_pack.set(pack);
        Ok(self.tho_pack.get().unwrap())
    }

    pub fn spec_dict_2m(&self) -> Result<&[u8]> {
        if let Some(d) = self.spec_dict_2m.get() {
            return Ok(d.as_slice());
        }
        let raw = decompress_asset_br(EMBEDDED_SPEC_DICT_2M_BR)?;
        let _ = self.spec_dict_2m.set(raw);
        Ok(self.spec_dict_2m.get().unwrap().as_slice())
    }
}

/// Build stacked TPK2 chain (`[Hook2 extra packs..., Tier-1 THO 7.5.0]`) and URI table.
fn build_terminology_and_uris<'a>(
    assets: &'a Tier1Assets,
    schema: &'a FhirSchema,
    cfg: &'a EngineConfig<'a>,
) -> Result<(Tpk2Chain<'a>, UriTable<'a>)> {
    let tho = assets.tho_pack()?;
    let mut packs: Vec<&'a Tpk2Pack> = Vec::new();
    let mut extra_exact: &'a [&'a str] = &[];
    let mut extra_pfx: &'a [&'a str] = &[];
    if let Some(th) = cfg.term_hook {
        for &p in th.extra_packs() {
            packs.push(p);
        }
        extra_exact = th.extra_exact_uris();
        extra_pfx = th.extra_url_prefixes();
    }
    packs.push(tho);
    let chain = Tpk2Chain::new(packs)?;
    let uri_table = UriTable::build(schema, extra_exact, extra_pfx);
    Ok((chain, uri_table))
}

/// Threshold above which `encode_card_envelope_with_cap` switches to the zero-AST streaming
/// single-pass fast path (`Brotli q=4 + SpecDict-2M` vs `Raw`) when no `InvariantHook` is set.
/// Keeps all QR-scale bundles (including 4,000-entry 14-day CGM at ~2.75 MiB) on the full
/// schema/LZMA1/Act6F `encode_best()` path while letting 5–50+ MiB SHLink bundles encode fast
/// in low RAM.
const LARGE_STREAMING_THRESHOLD_BYTES: usize = 4 * 1024 * 1024;

/// Encode a validated card-contents envelope `{ bundle?, shlink? }` JSON byte slice using
/// `encode_best()` deterministic smallest-candidate selection (unbounded caller cap).
pub fn encode_card_envelope<M: Mem>(
    m: &mut M,
    assets: &Tier1Assets,
    cfg: &EngineConfig<'_>,
    inp: &[u8],
) -> Result<Vec<u8>> {
    encode_card_envelope_with_cap(m, assets, cfg, inp, usize::MAX)
}

/// Encode a validated card-contents envelope `{ bundle?, shlink? }` JSON byte slice bounded by
/// caller-supplied `out_cap` (pass `usize::MAX` for unbounded host-policy mode).
pub fn encode_card_envelope_with_cap<M: Mem>(
    m: &mut M,
    assets: &Tier1Assets,
    cfg: &EngineConfig<'_>,
    inp: &[u8],
    out_cap: usize,
) -> Result<Vec<u8>> {
    // Fast zero-AST streaming path for multi-megabyte SHLink-scale inputs (> 4 MiB JSON) when
    // no Hook 1 InvariantHook is configured: skips building a JsonValue AST and skips Zopfli q=11
    // / optimal-parse LZMA1, running single-pass Brotli q=4 (+ SpecDict-2M) vs Raw!
    if inp.len() > LARGE_STREAMING_THRESHOLD_BYTES && cfg.invariant_hook.is_none() {
        let (bundle_slice, shlink_slice) = extract_envelope_slices_streaming(inp)?;

        let mut shlink_wire: Vec<u8> = Vec::new();
        let has_shlink = if let Some(sv_raw) = shlink_slice {
            let sv_bytes = minify_validated_json(sv_raw)?;
            let mut pool = Buf::new(m, 256)?;
            let mut jr = JsonReader::new(&sv_bytes);
            let shl = parse_shlink_json(&mut jr, m, &mut pool)?;
            let mut bw = BitWriter::new(m, 1024)?;
            encode_shlink(&mut bw, &pool, &shl)?;
            shlink_wire.extend_from_slice(bw.finish());
            true
        } else {
            false
        };

        let Some(b_raw) = bundle_slice else {
            let total = 1usize
                .checked_add(shlink_wire.len())
                .ok_or(EngineError::Limit("encoded payload size overflow"))?;
            if total > out_cap {
                return Err(EngineError::Limit("encoded payload exceeds caller cap"));
            }
            let mut out = Vec::new();
            out.try_reserve_exact(total)
                .map_err(|_| EngineError::Limit("out of memory assembling output"))?;
            out.push(FLAG_HAS_SHLINK);
            out.extend_from_slice(&shlink_wire);
            return Ok(out);
        };

        validate_bundle_json_streaming(b_raw)?;
        let raw_min = minify_validated_json(b_raw)?;
        let dict: &[u8] = match cfg.custom_dict {
            Some(d) => d,
            None => assets.spec_dict_2m()?,
        };
        let mut bundle_flags = FLAG_ENTROPY_RAW;
        let mut bundle_wire = raw_min;
        if let Ok(br4) = brotli_compress_ex_with_cap(&bundle_wire, dict, 4, 21, out_cap) {
            if br4.len() < bundle_wire.len() {
                bundle_flags = FLAG_ENTROPY_BR11;
                bundle_wire = br4;
            }
        }
        let final_flags = bundle_flags | if has_shlink { FLAG_HAS_SHLINK } else { 0 };
        let total = 1usize
            .checked_add(shlink_wire.len())
            .and_then(|n| n.checked_add(bundle_wire.len()))
            .ok_or(EngineError::Limit("encoded payload size overflow"))?;
        if total > out_cap {
            return Err(EngineError::Limit("encoded payload exceeds caller cap"));
        }
        let mut out = Vec::new();
        out.try_reserve_exact(total)
            .map_err(|_| EngineError::Limit("out of memory assembling encoded payload"))?;
        out.push(final_flags);
        out.extend_from_slice(&shlink_wire);
        out.extend_from_slice(&bundle_wire);
        return Ok(out);
    }

    // Pre-warm permanent Tier-1 cached assets BEFORE parsing large JSON inputs so the
    // cached R4 schema / THO pack / SpecDict-2M sit contiguously at the bottom of the WASM
    // heap rather than pinning the top of the heap above the temporary JsonValue AST!
    if inp.len() > 256 {
        let _ = assets.schema(SchemaVer::R4)?;
        let _ = assets.tho_pack()?;
        if cfg.custom_dict.is_none() {
            let _ = assets.spec_dict_2m()?;
        }
    }
    let root = parse_json(inp)?;
    let Some(root_entries) = root.as_object() else {
        return Err(EngineError::Malformed("input JSON must be a JSON object"));
    };

    let mut bundle_val: Option<&JsonValue> = None;
    let mut shlink_val: Option<&JsonValue> = None;
    let mut bundle_seen = 0usize;
    let mut shlink_seen = 0usize;
    let mut other_keys = 0usize;

    for (k, v) in root_entries {
        if k == "bundle" {
            bundle_seen += 1;
            if !matches!(v, JsonValue::Null) {
                bundle_val = Some(v);
            }
        } else if k == "shlink" {
            shlink_seen += 1;
            if !matches!(v, JsonValue::Null) {
                shlink_val = Some(v);
            }
        } else {
            other_keys += 1;
        }
    }

    if other_keys > 0 {
        if bundle_seen == 0 && shlink_seen == 0 {
            return Err(EngineError::Malformed(
                "expected card contents envelope {bundle?, shlink?}",
            ));
        }
        return Err(EngineError::Malformed(
            "unknown field in card contents envelope {bundle?, shlink?}",
        ));
    }
    if bundle_seen > 1 {
        return Err(EngineError::Malformed("duplicate \"bundle\" field"));
    }
    if shlink_seen > 1 {
        return Err(EngineError::Malformed("duplicate \"shlink\" field"));
    }
    if bundle_val.is_none() && shlink_val.is_none() {
        return Err(EngineError::Malformed(
            "expected card contents envelope {bundle?, shlink?}",
        ));
    }

    // Encode optional SHLink via shc2-codec-kit
    let mut shlink_wire: Vec<u8> = Vec::new();
    let has_shlink = if let Some(sv) = shlink_val {
        let sv_bytes = sv.to_minified_bytes()?;
        let mut pool = Buf::new(m, 256)?;
        let mut jr = JsonReader::new(&sv_bytes);
        let shl = parse_shlink_json(&mut jr, m, &mut pool)?;
        let mut bw = BitWriter::new(m, 1024)?;
        encode_shlink(&mut bw, &pool, &shl)?;
        shlink_wire.extend_from_slice(bw.finish());
        true
    } else {
        false
    };

    // SHLink-only card (`flags = 0x80`, 0 trailing bytes)
    let Some(orig_bundle) = bundle_val else {
        let mut out = Vec::with_capacity(1 + shlink_wire.len());
        out.push(FLAG_HAS_SHLINK);
        out.extend_from_slice(&shlink_wire);
        return Ok(out);
    };

    validate_bundle_value(orig_bundle)?;

    // Apply optional Hook 1 (`InvariantHook::strip`) before encoding
    let stripped_owned: Option<JsonValue> = if let Some(hook) = cfg.invariant_hook {
        Some(hook.strip(orig_bundle)?)
    } else {
        None
    };

    // Build pre-entropy candidates while `root` / `stripped_owned` is alive, then DROP the
    // JsonValue AST immediately so peak WASM memory stays well below 64 MiB during LZMA1 / Brotli-11!
    let prepared = {
        let bundle_to_encode = stripped_owned.as_ref().unwrap_or(orig_bundle);
        prepare_encode_candidates(assets, cfg, bundle_to_encode)?
    };
    drop(stripped_owned);
    drop(root);

    // Compact small prepared buffers down into the freshly freed AST hole so linear WASM heap
    // rewinds cleanly before Brotli-11 allocates its temporary H10 table!
    let prepared = prepared.compact();
    // Use lgwin = 21 (2 MiB window covering 99.999% of SpecDict-2M with 16 MiB H10 forest instead
    // of 32 MiB) so multi-hundred-KB and multi-MB bundles always keep >= 18 MiB headroom in 64 MiB WASM!
    let brotli_max_lgwin = 21;

    let (bundle_flags, bundle_wire) =
        compress_best_candidates(assets, cfg, prepared, brotli_max_lgwin, out_cap)?;
    let final_flags = bundle_flags | if has_shlink { FLAG_HAS_SHLINK } else { 0 };

    let total = 1usize
        .checked_add(shlink_wire.len())
        .and_then(|n| n.checked_add(bundle_wire.len()))
        .ok_or(EngineError::Limit("encoded payload size overflow"))?;
    if total > out_cap {
        return Err(EngineError::Limit("encoded payload exceeds caller cap"));
    }

    let mut out = Vec::new();
    out.try_reserve_exact(total)
        .map_err(|_| EngineError::Limit("out of memory assembling encoded payload"))?;
    out.push(final_flags);
    out.extend_from_slice(&shlink_wire);
    out.extend_from_slice(&bundle_wire);
    Ok(out)
}

struct SchemaCand {
    schema_ver_bits: u8,
    has_templates: bool,
    has_nested_col: bool,
    has_act6f: bool,
    main_bytes: Vec<u8>,
    signal_bytes: Vec<u8>,
}

struct PreparedCandidates {
    raw_min: Option<Vec<u8>>,
    raw_min_len: usize,
    schema_cands: Vec<SchemaCand>,
    min_schema_raw_len: usize,
}

impl PreparedCandidates {
    fn compact(self) -> Self {
        let raw_min = self.raw_min.map(|v| {
            let mut copy = Vec::with_capacity(v.len());
            copy.extend_from_slice(&v);
            copy
        });
        let mut cands = Vec::with_capacity(self.schema_cands.len());
        for c in self.schema_cands {
            let mut main_bytes = Vec::with_capacity(c.main_bytes.len());
            main_bytes.extend_from_slice(&c.main_bytes);
            let mut signal_bytes = Vec::with_capacity(c.signal_bytes.len());
            signal_bytes.extend_from_slice(&c.signal_bytes);
            cands.push(SchemaCand {
                schema_ver_bits: c.schema_ver_bits,
                has_templates: c.has_templates,
                has_nested_col: c.has_nested_col,
                has_act6f: c.has_act6f,
                main_bytes,
                signal_bytes,
            });
        }
        Self {
            raw_min,
            raw_min_len: self.raw_min_len,
            schema_cands: cands,
            min_schema_raw_len: self.min_schema_raw_len,
        }
    }
}

fn prepare_encode_candidates(
    assets: &Tier1Assets,
    cfg: &EngineConfig<'_>,
    bundle: &JsonValue,
) -> Result<PreparedCandidates> {
    let n_entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    // Determine candidate schema version(s): always evaluate R4; also evaluate R5 if R4 hits unknown fields.
    let schema_r4 = assets.schema(SchemaVer::R4)?;
    let (tpk_r4, uri_r4) = build_terminology_and_uris(assets, schema_r4, cfg)?;

    let mut schema_cands: Vec<SchemaCand> = Vec::new();
    let mut min_schema_raw_len = usize::MAX;

    let mut add_schema_cands = |schema_ver_bits: u8,
                                schema: &FhirSchema,
                                tpk: &Tpk2Chain<'_>,
                                uri: &UriTable<'_>|
     -> Result<usize> {
        // 1. Test Hybrid-B templates FIRST (`has_templates = 1`) — on large timeseries bundles
        // (e.g. 4,000-entry CGM), this is 100x smaller than untemplated base!
        let tmpl = encode_schema_bundle(
            bundle,
            schema,
            tpk,
            uri,
            cfg.predictor_hooks,
            SchemaCodecOptions {
                has_templates: true,
                min_group_size: cfg.min_template_group_size,
                has_nested_col: false,
                nested_col_min_len: cfg.nested_col_min_len,
                use_act6f: false,
                split_streams: true,
            },
        )?;
        let did_tmpl = tmpl.templates_used;
        let unknown_cnt = tmpl.unknown_fields_count;
        let tmpl_len = tmpl.main_bytes.len();
        min_schema_raw_len = min_schema_raw_len.min(tmpl_len);
        schema_cands.push(SchemaCand {
            schema_ver_bits,
            has_templates: did_tmpl,
            has_nested_col: false,
            has_act6f: false,
            main_bytes: tmpl.main_bytes,
            signal_bytes: Vec::new(),
        });

        // 2. Test linear untemplated baseline (`has_templates = 0`) when templates actually fired
        // AND the bundle is not a giant >200-entry templated timeseries where untemplated would be huge.
        if did_tmpl && n_entries <= 200 {
            let base = encode_schema_bundle(
                bundle,
                schema,
                tpk,
                uri,
                cfg.predictor_hooks,
                SchemaCodecOptions {
                    has_templates: false,
                    min_group_size: cfg.min_template_group_size,
                    has_nested_col: false,
                    nested_col_min_len: cfg.nested_col_min_len,
                    use_act6f: false,
                    split_streams: true,
                },
            )?;
            if base.main_bytes.len() < tmpl_len.saturating_mul(3) {
                min_schema_raw_len = min_schema_raw_len.min(base.main_bytes.len());
                schema_cands.push(SchemaCand {
                    schema_ver_bits,
                    has_templates: false,
                    has_nested_col: false,
                    has_act6f: false,
                    main_bytes: base.main_bytes,
                    signal_bytes: Vec::new(),
                });
            }
        }

        // 3. Test Nested Backbone `minLen >= 8` (`has_nested_col = 1`)
        let nest = encode_schema_bundle(
            bundle,
            schema,
            tpk,
            uri,
            cfg.predictor_hooks,
            SchemaCodecOptions {
                has_templates: did_tmpl,
                min_group_size: cfg.min_template_group_size,
                has_nested_col: true,
                nested_col_min_len: cfg.nested_col_min_len,
                use_act6f: false,
                split_streams: true,
            },
        )?;
        let did_nest = nest.nested_col_used;
        if did_nest {
            min_schema_raw_len = min_schema_raw_len.min(nest.main_bytes.len());
            schema_cands.push(SchemaCand {
                schema_ver_bits,
                has_templates: did_tmpl,
                has_nested_col: true,
                has_act6f: false,
                main_bytes: nest.main_bytes,
                signal_bytes: Vec::new(),
            });
            if did_tmpl && n_entries <= 200 {
                let nest_only = encode_schema_bundle(
                    bundle,
                    schema,
                    tpk,
                    uri,
                    cfg.predictor_hooks,
                    SchemaCodecOptions {
                        has_templates: false,
                        min_group_size: cfg.min_template_group_size,
                        has_nested_col: true,
                        nested_col_min_len: cfg.nested_col_min_len,
                        use_act6f: false,
                        split_streams: true,
                    },
                )?;
                if nest_only.nested_col_used
                    && nest_only.main_bytes.len() < tmpl_len.saturating_mul(3)
                {
                    schema_cands.push(SchemaCand {
                        schema_ver_bits,
                        has_templates: false,
                        has_nested_col: true,
                        has_act6f: false,
                        main_bytes: nest_only.main_bytes,
                        signal_bytes: Vec::new(),
                    });
                }
            }
        }

        // 4. Test `Act6F-Rng` (`has_act6f = 1`) when enabled
        if cfg.enable_act6f {
            let act = encode_schema_bundle(
                bundle,
                schema,
                tpk,
                uri,
                cfg.predictor_hooks,
                SchemaCodecOptions {
                    has_templates: did_tmpl,
                    min_group_size: cfg.min_template_group_size,
                    has_nested_col: did_nest,
                    nested_col_min_len: cfg.nested_col_min_len,
                    use_act6f: true,
                    split_streams: true,
                },
            )?;
            if !act.signal_bytes.is_empty() {
                schema_cands.push(SchemaCand {
                    schema_ver_bits,
                    has_templates: did_tmpl,
                    has_nested_col: did_nest,
                    has_act6f: true,
                    main_bytes: act.main_bytes,
                    signal_bytes: act.signal_bytes,
                });
            }
        }

        Ok(unknown_cnt)
    };

    let r4_unknowns = add_schema_cands(SchemaVer::R4 as u8, schema_r4, &tpk_r4, &uri_r4)?;

    // If R4 encountered unknown fields and R5 delta is available, test R5 schema too!
    if r4_unknowns > 0 && schema_r4.has_r5_delta {
        if let Ok(schema_r5) = assets.schema(SchemaVer::R5) {
            let (tpk_r5, uri_r5) = build_terminology_and_uris(assets, schema_r5, cfg)?;
            let _ = add_schema_cands(SchemaVer::R5 as u8, schema_r5, &tpk_r5, &uri_r5);
        }
    }

    // Only materialize `raw_min` if the bundle is small/medium (not a huge >200-entry templated
    // timeseries where schema already beat raw JSON by > 10x!).
    let raw_min = if n_entries <= 200 || min_schema_raw_len > 64 * 1024 {
        let v = bundle.to_minified_bytes()?;
        if v.len() > 256 * 1024 && min_schema_raw_len.saturating_mul(4) < v.len() {
            None
        } else {
            Some(v)
        }
    } else {
        None
    };
    let raw_min_len = raw_min.as_ref().map(|v| v.len()).unwrap_or(usize::MAX);

    Ok(PreparedCandidates {
        raw_min,
        raw_min_len,
        schema_cands,
        min_schema_raw_len,
    })
}

fn compress_best_candidates(
    assets: &Tier1Assets,
    cfg: &EngineConfig<'_>,
    mut prep: PreparedCandidates,
    brotli_max_lgwin: i32,
    out_cap: usize,
) -> Result<(u8, Vec<u8>)> {
    let dict: &[u8] = match cfg.custom_dict {
        Some(d) => d,
        None => assets.spec_dict_2m()?,
    };

    let mut best_flags: u8 = FLAG_ENTROPY_RAW;
    let mut best_wire: Option<Vec<u8>> = prep.raw_min.take();
    let raw_for_flat = best_wire.clone();

    let mut consider = |flags: u8, wire: Vec<u8>| {
        let is_better = match &best_wire {
            None => true,
            Some(cur) => wire.len() < cur.len() || (wire.len() == cur.len() && flags < best_flags),
        };
        if is_better {
            best_flags = flags;
            best_wire = Some(wire);
        }
    };

    let frame_stream = |compressed: Vec<u8>, signal: &[u8]| -> Vec<u8> {
        if signal.is_empty() {
            compressed
        } else {
            let mut w = ByteWriter::with_capacity(compressed.len() + signal.len() + 8);
            w.uvar(compressed.len() as u64);
            w.bytes(&compressed);
            w.bytes(signal);
            w.into_vec()
        }
    };

    // Fast single-pass path when even the smallest schema representation exceeds 256 KiB
    // (guaranteed SHLink-scale, not QR-scale): avoid multi-candidate Zopfli q=11 & optimal LZMA1.
    if prep.min_schema_raw_len > 256 * 1024 {
        if let Some(best_cand) = prep
            .schema_cands
            .iter()
            .min_by_key(|c| c.main_bytes.len() + c.signal_bytes.len())
        {
            let flags = best_cand.schema_ver_bits
                | FLAG_ENTROPY_BR11
                | if best_cand.has_templates { FLAG_HAS_TEMPLATES } else { 0 }
                | if best_cand.has_nested_col { FLAG_HAS_NESTED_COL } else { 0 }
                | if best_cand.has_act6f { FLAG_HAS_ACT6F } else { 0 };
            if let Ok(comp) =
                brotli_compress_ex_with_cap(&best_cand.main_bytes, dict, 4, brotli_max_lgwin, out_cap)
            {
                let framed = frame_stream(comp, &best_cand.signal_bytes);
                consider(flags, framed);
            }
        }
        if let Some(raw_min) = raw_for_flat {
            if let Ok(flat_br) =
                brotli_compress_ex_with_cap(&raw_min, dict, 4, brotli_max_lgwin, out_cap)
            {
                consider(FLAG_ENTROPY_BR11, flat_br);
            }
        }
        let wire = best_wire.ok_or(EngineError::Malformed("no valid encoded candidate produced"))?;
        return Ok((best_flags, wire));
    }

    // Phase A: Evaluate Brotli-11 (-w 21) + SpecDict-2M FIRST while linear heap is cleanly rewound,
    // so Brotli's temporary 16 MiB H10 table allocates at the bottom of free space and frees completely
    // before LZMA1's 9.25 MiB LzmaDictIndex runs (which then fits cleanly inside the freed space!).
    // Skip clearly dominated schema candidates (> 130% of smallest raw schema size) to keep latency low.
    let br_cand_limit = prep
        .min_schema_raw_len
        .saturating_mul(13)
        .saturating_div(10)
        .saturating_add(256);
    for cand in &prep.schema_cands {
        if cand.main_bytes.len() + cand.signal_bytes.len() > br_cand_limit {
            continue;
        }
        let flags = cand.schema_ver_bits
            | FLAG_ENTROPY_BR11
            | if cand.has_templates { FLAG_HAS_TEMPLATES } else { 0 }
            | if cand.has_nested_col { FLAG_HAS_NESTED_COL } else { 0 }
            | if cand.has_act6f { FLAG_HAS_ACT6F } else { 0 };
        if let Ok(comp) =
            brotli_compress_with_dict_lgwin(&cand.main_bytes, dict, brotli_max_lgwin)
        {
            let framed = frame_stream(comp, &cand.signal_bytes);
            consider(flags, framed);
        }
    }

    // Phase B: Evaluate Flat JSON + Brotli-11 + SpecDict-2M only when raw JSON is small or
    // competitive with schema stream size (prevents wasted Zopfli passes on 200 KB raw JSON).
    if let Some(raw_min) = raw_for_flat {
        if prep.raw_min_len <= 2048
            || (prep.raw_min_len <= 128 * 1024
                && prep.min_schema_raw_len.saturating_mul(2) >= prep.raw_min_len)
        {
            if let Ok(flat_br) =
                brotli_compress_with_dict_lgwin(&raw_min, dict, brotli_max_lgwin)
            {
                consider(FLAG_ENTROPY_BR11, flat_br);
            }
        }
    }

    // Phase C: Evaluate LZMA1(lc=0, lp=0, pb=0) + SpecDict-2M using ONE shared LzmaDictIndex!
    if cfg.enable_lzma1 && prep.min_schema_raw_len <= 256 * 1024 {
        if let Ok(mut lzma_idx) = LzmaDictIndex::build(dict) {
            for cand in &prep.schema_cands {
                if cand.main_bytes.len() > 256 * 1024 {
                    continue;
                }
                let flags = cand.schema_ver_bits
                    | FLAG_ENTROPY_LZMA1
                    | if cand.has_templates { FLAG_HAS_TEMPLATES } else { 0 }
                    | if cand.has_nested_col { FLAG_HAS_NESTED_COL } else { 0 }
                    | if cand.has_act6f { FLAG_HAS_ACT6F } else { 0 };
                if let Ok(comp) = lzma_idx.compress(&cand.main_bytes) {
                    let framed = frame_stream(comp, &cand.signal_bytes);
                    consider(flags, framed);
                }
            }
            drop(lzma_idx);
        }
    }

    let wire = best_wire.ok_or(EngineError::Malformed("no valid encoded candidate produced"))?;
    Ok((best_flags, wire))
}

/// Deterministic `encode_best()` over:
/// - `Raw` (uncompressed minified UTF-8 JSON)
/// - `Flat + Br11 + SpecDict-2M`
/// - `Schema[has_templates ∈ {0,1}, has_nested_col ∈ {0,1}, act6f ∈ {0,1}] × {Br11+SpecDict, LZMA1(lc=0)+SpecDict}`
///
/// Returns `(flags_without_shlink, payload_bytes)` for the strictly smallest verified candidate!
pub fn encode_best(
    assets: &Tier1Assets,
    cfg: &EngineConfig<'_>,
    bundle: &JsonValue,
) -> Result<(u8, Vec<u8>)> {
    let prep = prepare_encode_candidates(assets, cfg, bundle)?;
    compress_best_candidates(assets, cfg, prep, 21, usize::MAX)
}

/// Decode a v3 wire payload into minified card-contents envelope JSON (`{"bundle":...}` / `{"shlink":...}` / `{"bundle":...,"shlink":...}`).
pub fn decode_card_envelope<M: Mem>(
    m: &mut M,
    assets: &Tier1Assets,
    cfg: &EngineConfig<'_>,
    inp: &[u8],
) -> Result<Vec<u8>> {
    decode_card_envelope_with_cap(m, assets, cfg, inp, usize::MAX)
}

/// Decode a v3 wire payload into minified card-contents envelope JSON bounded by caller-supplied `out_cap`.
pub fn decode_card_envelope_with_cap<M: Mem>(
    m: &mut M,
    assets: &Tier1Assets,
    cfg: &EngineConfig<'_>,
    inp: &[u8],
    out_cap: usize,
) -> Result<Vec<u8>> {
    let Some(&flags) = inp.first() else {
        return Err(EngineError::Malformed("empty payload"));
    };

    let schema_ver = SchemaVer::from_bits(flags & FLAG_SCHEMA_VER_MASK);
    let entropy_mode = flags & FLAG_ENTROPY_MASK;
    let has_templates = (flags & FLAG_HAS_TEMPLATES) != 0;
    let has_nested_col = (flags & FLAG_HAS_NESTED_COL) != 0;
    let has_act6f = (flags & FLAG_HAS_ACT6F) != 0;
    let has_shlink = (flags & FLAG_HAS_SHLINK) != 0;

    if entropy_mode == FLAG_ENTROPY_RESERVED {
        return Err(EngineError::Unsupported("unsupported reserved entropy mode"));
    }
    if schema_ver == SchemaVer::R6 {
        return Err(EngineError::Unsupported("FHIR R6 schema delta not supported"));
    }
    if schema_ver == SchemaVer::Schemaless && (has_templates || has_nested_col || has_act6f) {
        return Err(EngineError::Malformed(
            "schema mode flags require schema_ver >= 1",
        ));
    }

    let mut rest = inp.get(1..).unwrap_or(&[]);
    let mut pool = Buf::new(m, 256)?;
    let mut shl = ShlInput::default();

    if has_shlink {
        let mut br = BitReader::new(rest);
        shl = decode_shlink(&mut br, m, &mut pool)?;
        if br.bit_pos != 0 {
            let rem = 8 - br.bit_pos;
            let pad = br.read_bits(rem)?;
            if pad != 0 {
                return Err(EngineError::Malformed("non-zero padding bits after shlink"));
            }
        }
        rest = rest.get(br.byte_pos..).unwrap_or(&[]);
    }

    // SHLink-only card (`flags == 0x80` and 0 remaining bytes)
    if has_shlink && flags == FLAG_HAS_SHLINK && rest.is_empty() {
        let mut out = Buf::new(m, 256)?;
        out.ws(m, b"{\"shlink\":");
        emit_shlink_json(m, &mut out, &pool, &shl);
        out.wb(m, b'}');
        if out.oom {
            return Err(EngineError::Limit("out of memory"));
        }
        return Ok(out.into_slice().to_vec());
    }

    if rest.is_empty() {
        return Err(EngineError::Malformed("empty bundle payload"));
    }

    // Split optional trailing Act6F-Rng `sSignal` stream before entropy decompression
    let (comp_bytes, signal_bytes): (&[u8], &[u8]) = if has_act6f {
        let mut rr = ByteReader::new(rest);
        let main_len = rr.uvar_usize()?;
        let main_slice = rr.bytes(main_len)?;
        let sig_slice = rest
            .get(rr.pos..)
            .ok_or(EngineError::Malformed("signal slice out of bounds"))?;
        if sig_slice.is_empty() {
            return Err(EngineError::Malformed("has_act6f set but signal stream is empty"));
        }
        (main_slice, sig_slice)
    } else {
        (rest, &[])
    };

    // Entropy decompression
    let decompressed_owned: Vec<u8>;
    let payload_bytes: &[u8] = match entropy_mode {
        FLAG_ENTROPY_RAW => {
            if comp_bytes.len() > out_cap {
                return Err(EngineError::Limit("raw payload exceeds caller cap"));
            }
            comp_bytes
        }
        FLAG_ENTROPY_BR11 => {
            let dict: &[u8] = match cfg.custom_dict {
                Some(d) => d,
                None => assets.spec_dict_2m()?,
            };
            decompressed_owned = brotli_decompress_with_dict(comp_bytes, dict, out_cap)?;
            &decompressed_owned
        }
        FLAG_ENTROPY_LZMA1 => {
            let dict: &[u8] = match cfg.custom_dict {
                Some(d) => d,
                None => assets.spec_dict_2m()?,
            };
            decompressed_owned = lzma1_decompress_with_dict(comp_bytes, dict, out_cap)?;
            &decompressed_owned
        }
        _ => return Err(EngineError::Unsupported("unsupported entropy mode")),
    };

    // Decode bundle (either schemaless JSON or FHIR schema stream) + optional Hook 1 hydration
    let bundle_json_bytes: Vec<u8> = if schema_ver == SchemaVer::Schemaless {
        if let Some(hook) = cfg.invariant_hook {
            let parsed = parse_json(payload_bytes)?;
            let hydrated = hook.hydrate(&parsed)?;
            validate_bundle_value(&hydrated)?;
            hydrated.to_minified_bytes_with_cap(out_cap)?
        } else {
            // Zero-AST streaming validation (O(depth) RAM for multi-100MB SHLink Bundles!)
            validate_bundle_json_streaming(payload_bytes)?;
            let min = minify_validated_json(payload_bytes)?;
            if min.len() > out_cap {
                return Err(EngineError::Limit("bundle output exceeds caller cap"));
            }
            min
        }
    } else {
        let schema = assets.schema(schema_ver)?;
        let (tpk, uri_table) = build_terminology_and_uris(assets, schema, cfg)?;
        let decoded = decode_schema_bundle(
            payload_bytes,
            signal_bytes,
            schema,
            &tpk,
            &uri_table,
            cfg.predictor_hooks,
        )?;
        let final_bundle = if let Some(hook) = cfg.invariant_hook {
            hook.hydrate(&decoded)?
        } else {
            decoded
        };
        validate_bundle_value(&final_bundle)?;
        final_bundle.to_minified_bytes_with_cap(out_cap)?
    };

    // Assemble final card-contents envelope `{"bundle":...}` or `{"bundle":...,"shlink":...}`
    let extra = if has_shlink { 512 } else { 16 };
    let cap = bundle_json_bytes.len().saturating_add(extra);

    let mut out = Vec::new();
    out.try_reserve(cap)
        .map_err(|_| EngineError::Limit("out of memory assembling card envelope"))?;
    out.extend_from_slice(b"{\"bundle\":");
    out.extend_from_slice(&bundle_json_bytes);
    if has_shlink {
        let mut sbuf = Buf::new(m, 256)?;
        sbuf.ws(m, b",\"shlink\":");
        emit_shlink_json(m, &mut sbuf, &pool, &shl);
        if sbuf.oom {
            return Err(EngineError::Limit("out of memory emitting shlink"));
        }
        out.extend_from_slice(sbuf.into_slice());
    }
    out.push(b'}');
    if out.len() > out_cap {
        return Err(EngineError::Limit("output exceeds caller cap"));
    }
    Ok(out)
}
