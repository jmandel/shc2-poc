//! `ips-full` v3 Core: 3-Hook IPS Pocket Card over `shc2-fhir-engine`.
//!
//! Strictly `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`, zero panics.
//!
//! Architecture:
//! - **Hook 1 (`IpsInvariantHook`)**: Pure JSON-value exact-match `strip()` / `hydrate()`.
//! - **Hook 2 (`IpsTerminologyHook`)**: Tier-2 `TPK2` packs (`pack-open-clinical`,
//!   `pack-drug-standards`, `pack-snomed-full`) + 15-concept `IPS-Absent` local pack + Tier-1 THO.
//! - **Dual-Mode Validation Contract**:
//!   - Closed-Profile Mode (`Bundle.meta.profile` declares `shc2-ips-bundle`): strict closed-profile
//!     validation + canonical normalization + deterministic UUID v5 `Bundle.identifier` folding.
//!   - Open-World Mode (real upstream HL7 IPS / EU EPS / arbitrary FHIR Bundles): 100% zero-coercion
//!     lossless round-trip!
//! - **Bounded 64 MiB WASM RAM**: Releases Tier-2 packs between Phase 1 (schema encode) and Phase 2
//!   (Brotli-11 `-w 21` + LZMA1 `lc=0`) during `shc_encode`, while caching Tier-2 packs once per
//!   instance during `shc_decode`.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod hooks;
pub mod packs;
pub mod sha256;
pub mod validate;

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use shc2_codec_kit::bits::{BitReader, BitWriter};
use shc2_codec_kit::json::JsonReader;
use shc2_codec_kit::mem::{alloc, fail, Buf, Mem, Out, St};
use shc2_codec_kit::shlink::{
    decode_shlink, emit_shlink_json, encode_shlink, parse_shlink_json, ShlInput,
};
use shc2_fhir_engine::codec::{
    decode_schema_bundle, encode_schema_bundle, SchemaCodecOptions, UriTable,
};
use shc2_fhir_engine::entropy::brotli_wrap::{
    brotli_compress_with_dict_lgwin, brotli_decompress_with_dict,
};
use shc2_fhir_engine::entropy::lzma1_wrap::{lzma1_decompress_with_dict, LzmaDictIndex};
use shc2_fhir_engine::io::ByteReader;
use shc2_fhir_engine::json::minify_validated_json;
use shc2_fhir_engine::wire::{
    FLAG_ENTROPY_BR11, FLAG_ENTROPY_LZMA1, FLAG_ENTROPY_MASK, FLAG_ENTROPY_RAW,
    FLAG_ENTROPY_RESERVED, FLAG_HAS_ACT6F, FLAG_HAS_NESTED_COL, FLAG_HAS_SHLINK,
    FLAG_HAS_TEMPLATES, FLAG_SCHEMA_VER_MASK,
};
use shc2_fhir_engine::{
    parse_json, validate_bundle_value, EngineError, InvariantHook, JsonValue, Result, SchemaVer,
    Tpk2Chain, MAX_OUTPUT_BYTES,
};

use crate::hooks::{is_shc2_ips_bundle, IpsInvariantHook};
pub use crate::packs::IpsAssets;
use crate::packs::IpsPacks;
use crate::validate::{validate_and_canonicalize_closed_ips, validate_closed_ips};

const IPS_HOOK: IpsInvariantHook = IpsInvariantHook;
const MIN_TEMPLATE_GROUP_SIZE: usize = 4;
const NESTED_COL_MIN_LEN: usize = 8;

pub fn encode<M: Mem>(m: &mut M, assets: &IpsAssets, inp: &[u8]) -> Out {
    match encode_inner(m, assets, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

pub fn decode<M: Mem>(m: &mut M, assets: &IpsAssets, inp: &[u8]) -> Out {
    match decode_inner(m, assets, inp) {
        Ok(vec) => copy_to_arena(m, &vec),
        Err(e) => fail(m, e.to_kit_error()),
    }
}

fn copy_to_arena<M: Mem>(m: &mut M, data: &[u8]) -> Out {
    match alloc::<M, u8>(m, data.len()) {
        Ok(dst) => {
            dst.copy_from_slice(data);
            Out {
                status: St::Ok as u32,
                data: dst,
            }
        }
        Err(e) => fail(m, e),
    }
}

struct SchemaCand {
    schema_ver_bits: u8,
    has_templates: bool,
    has_nested_col: bool,
    main_bytes: Vec<u8>,
}

struct Prepared {
    raw_min: Option<Vec<u8>>,
    raw_min_len: usize,
    schema_cands: Vec<SchemaCand>,
    min_schema_raw_len: usize,
}

impl Prepared {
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
            cands.push(SchemaCand {
                schema_ver_bits: c.schema_ver_bits,
                has_templates: c.has_templates,
                has_nested_col: c.has_nested_col,
                main_bytes,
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

fn build_chain_and_uri<'a>(
    assets: &'a IpsAssets,
    packs: &'a IpsPacks,
    schema: &'a shc2_fhir_engine::FhirSchema,
) -> Result<(Tpk2Chain<'a>, UriTable<'a>)> {
    let tho = assets.tier1.tho_pack()?;
    let all_packs = vec![
        &packs.ips_local,
        &packs.open_clinical,
        &packs.drug_standards,
        &packs.snomed_full,
        tho,
    ];
    let chain = Tpk2Chain::new(all_packs)?;
    let uri = UriTable::build(
        schema,
        crate::packs::IPS_EXTRA_EXACT_URIS,
        crate::packs::IPS_EXTRA_URL_PREFIXES,
    );
    Ok((chain, uri))
}

fn prepare_schema_candidates(
    assets: &IpsAssets,
    packs: &IpsPacks,
    bundle: &JsonValue,
) -> Result<Prepared> {
    let n_entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    let schema_r4 = assets.tier1.schema(SchemaVer::R4)?;
    let (tpk_r4, uri_r4) = build_chain_and_uri(assets, packs, schema_r4)?;

    let mut schema_cands: Vec<SchemaCand> = Vec::new();
    let mut min_schema_raw_len = usize::MAX;

    let mut add_cands = |schema_ver_bits: u8,
                         schema: &shc2_fhir_engine::FhirSchema,
                         tpk: &Tpk2Chain<'_>,
                         uri: &UriTable<'_>|
     -> Result<usize> {
        let tmpl = encode_schema_bundle(
            bundle,
            schema,
            tpk,
            uri,
            &[],
            SchemaCodecOptions {
                has_templates: true,
                min_group_size: MIN_TEMPLATE_GROUP_SIZE,
                has_nested_col: false,
                nested_col_min_len: NESTED_COL_MIN_LEN,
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
            main_bytes: tmpl.main_bytes,
        });

        if did_tmpl && n_entries <= 200 {
            let base = encode_schema_bundle(
                bundle,
                schema,
                tpk,
                uri,
                &[],
                SchemaCodecOptions {
                    has_templates: false,
                    min_group_size: MIN_TEMPLATE_GROUP_SIZE,
                    has_nested_col: false,
                    nested_col_min_len: NESTED_COL_MIN_LEN,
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
                    main_bytes: base.main_bytes,
                });
            }
        }

        let nest = encode_schema_bundle(
            bundle,
            schema,
            tpk,
            uri,
            &[],
            SchemaCodecOptions {
                has_templates: did_tmpl,
                min_group_size: MIN_TEMPLATE_GROUP_SIZE,
                has_nested_col: true,
                nested_col_min_len: NESTED_COL_MIN_LEN,
                use_act6f: false,
                split_streams: true,
            },
        )?;
        if nest.nested_col_used {
            min_schema_raw_len = min_schema_raw_len.min(nest.main_bytes.len());
            schema_cands.push(SchemaCand {
                schema_ver_bits,
                has_templates: did_tmpl,
                has_nested_col: true,
                main_bytes: nest.main_bytes,
            });
        }
        Ok(unknown_cnt)
    };

    let r4_unknowns = add_cands(SchemaVer::R4 as u8, schema_r4, &tpk_r4, &uri_r4)?;
    if r4_unknowns > 0 && schema_r4.has_r5_delta {
        if let Ok(schema_r5) = assets.tier1.schema(SchemaVer::R5) {
            let (tpk_r5, uri_r5) = build_chain_and_uri(assets, packs, schema_r5)?;
            let _ = add_cands(SchemaVer::R5 as u8, schema_r5, &tpk_r5, &uri_r5);
        }
    }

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

    Ok(Prepared {
        raw_min,
        raw_min_len,
        schema_cands,
        min_schema_raw_len,
    })
}

fn compress_best(assets: &IpsAssets, mut prep: Prepared) -> Result<(u8, Vec<u8>)> {
    let dict = assets.tier1.spec_dict_2m()?;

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

    let br_cand_limit = prep
        .min_schema_raw_len
        .saturating_mul(13)
        .saturating_div(10)
        .saturating_add(256);

    for cand in &prep.schema_cands {
        if cand.main_bytes.len() > br_cand_limit {
            continue;
        }
        let flags = cand.schema_ver_bits
            | FLAG_ENTROPY_BR11
            | if cand.has_templates { FLAG_HAS_TEMPLATES } else { 0 }
            | if cand.has_nested_col { FLAG_HAS_NESTED_COL } else { 0 };
        if let Ok(comp) = brotli_compress_with_dict_lgwin(&cand.main_bytes, dict, 21) {
            consider(flags, comp);
        }
    }

    if let Some(raw_min) = raw_for_flat {
        if prep.raw_min_len <= 2048
            || (prep.raw_min_len <= 128 * 1024
                && prep.min_schema_raw_len.saturating_mul(2) >= prep.raw_min_len)
        {
            if let Ok(flat_br) = brotli_compress_with_dict_lgwin(&raw_min, dict, 21) {
                consider(FLAG_ENTROPY_BR11, flat_br);
            }
        }
    }

    if prep.min_schema_raw_len <= 256 * 1024 {
        let mut lzma_idx = LzmaDictIndex::build(dict)?;
        for cand in &prep.schema_cands {
            if cand.main_bytes.len() > 256 * 1024 {
                continue;
            }
            let flags = cand.schema_ver_bits
                | FLAG_ENTROPY_LZMA1
                | if cand.has_templates { FLAG_HAS_TEMPLATES } else { 0 }
                | if cand.has_nested_col { FLAG_HAS_NESTED_COL } else { 0 };
            if let Ok(comp) = lzma_idx.compress(&cand.main_bytes) {
                consider(flags, comp);
            }
        }
        drop(lzma_idx);
    }

    let wire = best_wire.ok_or(EngineError::Malformed("no valid encoded candidate produced"))?;
    Ok((best_flags, wire))
}

fn assemble_card_wire(
    bundle_flags: u8,
    has_shlink: bool,
    shlink_wire: &[u8],
    bundle_wire: &[u8],
) -> Result<Vec<u8>> {
    let final_flags = bundle_flags | if has_shlink { FLAG_HAS_SHLINK } else { 0 };
    let total = 1usize
        .checked_add(shlink_wire.len())
        .and_then(|n| n.checked_add(bundle_wire.len()))
        .ok_or(EngineError::Limit("encoded payload size overflow"))?;
    if total > MAX_OUTPUT_BYTES {
        return Err(EngineError::Limit("encoded payload exceeds 16 MiB limit"));
    }
    let mut out = Vec::with_capacity(total);
    out.push(final_flags);
    out.extend_from_slice(shlink_wire);
    out.extend_from_slice(bundle_wire);
    Ok(out)
}

fn extract_urn_uuid_v5_target(bundle: &JsonValue) -> Option<[u8; 36]> {
    let id = bundle.get("identifier")?;
    if id.get("system").and_then(|v| v.as_str()) != Some("urn:ietf:rfc:3986") {
        return None;
    }
    let val = id.get("value").and_then(|v| v.as_str())?;
    let rest = val.strip_prefix("urn:uuid:")?;
    if rest.len() != 36 {
        return None;
    }
    let mut arr = [0u8; 36];
    arr.copy_from_slice(rest.as_bytes());
    Some(arr)
}

fn encode_inner<M: Mem>(m: &mut M, assets: &IpsAssets, inp: &[u8]) -> Result<Vec<u8>> {
    if inp.len() > MAX_OUTPUT_BYTES {
        return Err(EngineError::Limit("input exceeds 16 MiB limit"));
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
        return Err(EngineError::Malformed(
            "expected card contents envelope {bundle?, shlink?}",
        ));
    }
    if bundle_seen > 1 || shlink_seen > 1 || (bundle_val.is_none() && shlink_val.is_none()) {
        return Err(EngineError::Malformed(
            "expected card contents envelope {bundle?, shlink?}",
        ));
    }

    // Encode optional SHLink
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

    // SHLink-only card (`flags = 0x80`)
    let Some(orig_bundle) = bundle_val else {
        let mut out = Vec::with_capacity(1 + shlink_wire.len());
        out.push(FLAG_HAS_SHLINK);
        out.extend_from_slice(&shlink_wire);
        return Ok(out);
    };

    validate_bundle_value(orig_bundle)?;
    let closed_mode = is_shc2_ips_bundle(orig_bundle);
    // Fast-reject invalid closed-profile bundles BEFORE decompressing 35.5 MiB Tier-2 packs!
    if closed_mode {
        validate_closed_ips(orig_bundle)?;
    }

    // Pre-warm permanent small Tier-1 assets (schema + THO + SpecDict-2M ~5.65 MiB) at heap bottom
    // BEFORE allocating Tier-2 packs!
    if inp.len() > 256 {
        let _ = assets.tier1.schema(SchemaVer::R4)?;
        let _ = assets.tier1.tho_pack()?;
        let _ = assets.tier1.spec_dict_2m()?;
    }

    // Phase 1: Validate (closed-mode only), Hook 1 strip, and Schema encode using transient Tier-2 packs!
    // Also prepare optional no-identifier candidate for deterministic UUID v5 folding when applicable.
    let (prepared_main, prepared_no_id, uuid_v5_target): (Prepared, Option<Prepared>, Option<[u8; 36]>) =
        assets.with_packs_transient(|packs| {
            let schema_r4 = assets.tier1.schema(SchemaVer::R4)?;
            let (tpk, _) = build_chain_and_uri(assets, packs, schema_r4)?;

            let working_bundle = if closed_mode {
                let (canon, _had_id) = validate_and_canonicalize_closed_ips(orig_bundle, &tpk)?;
                canon
            } else {
                orig_bundle.clone()
            };
            drop(tpk);

            let uuid_target = if closed_mode {
                extract_urn_uuid_v5_target(&working_bundle)
            } else {
                None
            };

            let stripped_main = IPS_HOOK.strip(&working_bundle)?;
            let prep_main = prepare_schema_candidates(assets, packs, &stripped_main)?;

            let prep_no_id = if uuid_target.is_some() {
                let mut stripped_no_id = stripped_main;
                stripped_no_id.obj_remove("identifier");
                Some(prepare_schema_candidates(assets, packs, &stripped_no_id)?)
            } else {
                None
            };

            Ok((prep_main, prep_no_id, uuid_target))
        })?;

    // Drop large input JsonValue AST BEFORE Phase 2 entropy compression!
    drop(root);

    // Phase 2: Compress prepared candidates with SpecDict-2M (Tier-2 packs already released -> <= 30 MiB!)
    if let (Some(target_uuid), Some(prep_no_id)) = (uuid_v5_target, prepared_no_id) {
        let (f_no_id, w_no_id) = compress_best(assets, prep_no_id.compact())?;
        let candidate = assemble_card_wire(f_no_id, has_shlink, &shlink_wire, &w_no_id)?;
        let digest = sha256::sha256(&candidate);
        let derived = sha256::format_uuid_v5(&digest);
        if derived == target_uuid {
            return Ok(candidate);
        }
    }

    let (bundle_flags, bundle_wire) = compress_best(assets, prepared_main.compact())?;
    assemble_card_wire(bundle_flags, has_shlink, &shlink_wire, &bundle_wire)
}

fn decode_inner<M: Mem>(m: &mut M, assets: &IpsAssets, inp: &[u8]) -> Result<Vec<u8>> {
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

    // SHLink-only card (`flags == 0x80` and 0 trailing bytes)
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

    // Pre-warm Tier-1 small assets at heap bottom before Tier-2 packs
    if schema_ver != SchemaVer::Schemaless {
        let _ = assets.tier1.schema(schema_ver)?;
        let _ = assets.tier1.tho_pack()?;
    }
    if matches!(entropy_mode, FLAG_ENTROPY_BR11 | FLAG_ENTROPY_LZMA1) {
        let _ = assets.tier1.spec_dict_2m()?;
    }

    let (comp_bytes, signal_bytes): (&[u8], &[u8]) = if has_act6f {
        let mut rr = ByteReader::new(rest);
        let main_len = rr.uvar_usize()?;
        let main_slice = rr.bytes(main_len)?;
        let sig_slice = rest
            .get(rr.pos..)
            .ok_or(EngineError::Malformed("signal slice out of bounds"))?;
        if sig_slice.is_empty() {
            return Err(EngineError::Malformed(
                "has_act6f set but signal stream is empty",
            ));
        }
        (main_slice, sig_slice)
    } else {
        (rest, &[])
    };

    let decompressed_owned: Vec<u8>;
    let payload_bytes: &[u8] = match entropy_mode {
        FLAG_ENTROPY_RAW => {
            if comp_bytes.len() > MAX_OUTPUT_BYTES {
                return Err(EngineError::Limit("raw payload exceeds 16 MiB limit"));
            }
            comp_bytes
        }
        FLAG_ENTROPY_BR11 => {
            let dict = assets.tier1.spec_dict_2m()?;
            decompressed_owned = brotli_decompress_with_dict(comp_bytes, dict, MAX_OUTPUT_BYTES)?;
            &decompressed_owned
        }
        FLAG_ENTROPY_LZMA1 => {
            let dict = assets.tier1.spec_dict_2m()?;
            decompressed_owned = lzma1_decompress_with_dict(comp_bytes, dict, MAX_OUTPUT_BYTES)?;
            &decompressed_owned
        }
        _ => return Err(EngineError::Unsupported("unsupported entropy mode")),
    };

    let mut hydrated = if schema_ver == SchemaVer::Schemaless {
        let parsed = parse_json(payload_bytes)?;
        let _ = minify_validated_json(payload_bytes)?;
        IPS_HOOK.hydrate(&parsed)?
    } else {
        let decoded = assets.with_packs_cached(|packs| {
            let schema = assets.tier1.schema(schema_ver)?;
            let (tpk, uri) = build_chain_and_uri(assets, packs, schema)?;
            decode_schema_bundle(payload_bytes, signal_bytes, schema, &tpk, &uri, &[])
        })?;
        IPS_HOOK.hydrate(&decoded)?
    };

    // In Closed-Profile Mode, if Bundle.identifier was folded/omitted, inject deterministic UUID v5
    if is_shc2_ips_bundle(&hydrated) && hydrated.get("identifier").is_none() {
        let digest = sha256::sha256(inp);
        let uuid_bytes = sha256::format_uuid_v5(&digest);
        let uuid_str = core::str::from_utf8(&uuid_bytes).unwrap_or("");
        let id_val = JsonValue::Object(vec![
            (
                String::from("system"),
                JsonValue::String(String::from("urn:ietf:rfc:3986")),
            ),
            (
                String::from("value"),
                JsonValue::String(format!("urn:uuid:{uuid_str}")),
            ),
        ]);
        if let Some(entries) = hydrated.as_object_mut() {
            let pos = entries
                .iter()
                .position(|(k, _)| k == "meta")
                .map(|p| p + 1)
                .unwrap_or(1);
            entries.insert(pos, (String::from("identifier"), id_val));
        }
    }

    validate_bundle_value(&hydrated)?;
    let bundle_json_bytes = hydrated.to_minified_bytes()?;

    // Assemble card-contents envelope JSON: `{"bundle":...}` or `{"bundle":...,"shlink":...}`
    let mut shl_json_bytes: Vec<u8> = Vec::new();
    if has_shlink {
        let mut sb = Buf::new(m, 256)?;
        emit_shlink_json(m, &mut sb, &pool, &shl);
        if sb.oom {
            return Err(EngineError::Limit("out of memory"));
        }
        shl_json_bytes.extend_from_slice(sb.into_slice());
    }

    let total_len = 11
        + bundle_json_bytes.len()
        + if has_shlink {
            10 + shl_json_bytes.len()
        } else {
            0
        };
    if total_len > MAX_OUTPUT_BYTES {
        return Err(EngineError::Limit("decoded envelope exceeds 16 MiB limit"));
    }

    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(b"{\"bundle\":");
    out.extend_from_slice(&bundle_json_bytes);
    if has_shlink {
        out.extend_from_slice(b",\"shlink\":");
        out.extend_from_slice(&shl_json_bytes);
    }
    out.push(b'}');
    Ok(out)
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use shc2_codec_kit::mem::Pod;
    use std::boxed::Box;
    use std::string::String;
    use std::vec;

    struct SafeTestMem {
        used: usize,
    }

    impl Mem for SafeTestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            let slice = Box::leak(vec![T::default(); n].into_boxed_slice());
            self.used += n * core::mem::size_of::<T>();
            Some(slice)
        }
        fn used(&self) -> usize {
            self.used
        }
    }

    fn run_rt(assets: &IpsAssets, json_in: &str) -> (Vec<u8>, String) {
        let mut m1 = SafeTestMem { used: 0 };
        let enc = encode(&mut m1, assets, json_in.as_bytes());
        assert_eq!(
            enc.status,
            0,
            "encode failed: {}",
            core::str::from_utf8(enc.data).unwrap_or("?")
        );
        let wire = enc.data.to_vec();

        let mut m2 = SafeTestMem { used: 0 };
        let dec = decode(&mut m2, assets, &wire);
        assert_eq!(
            dec.status,
            0,
            "decode failed: {}",
            core::str::from_utf8(dec.data).unwrap_or("?")
        );
        let decoded = String::from_utf8(dec.data.to_vec()).unwrap();

        let mut m3 = SafeTestMem { used: 0 };
        let re = encode(&mut m3, assets, decoded.as_bytes());
        assert_eq!(
            re.status,
            0,
            "re-encode failed: {}",
            core::str::from_utf8(re.data).unwrap_or("?")
        );
        assert_eq!(re.data, wire.as_slice(), "wire2 !== wire1");
        (wire, decoded)
    }

    fn minimal_closed_bundle(extra: &str) -> String {
        std::format!(
            r#"{{
              "resourceType": "Bundle",
              "meta": {{ "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle"] }},
              {extra}
              "type": "document",
              "timestamp": "2026-04-02T00:00:00Z",
              "entry": [
                {{
                  "fullUrl": "resource:0",
                  "resource": {{
                    "resourceType": "Composition",
                    "id": "0",
                    "status": "final",
                    "type": {{ "coding": [{{ "system": "http://loinc.org", "code": "60591-5" }}] }},
                    "subject": {{ "reference": "resource:1" }},
                    "date": "2026-04-02T00:00:00Z",
                    "author": [{{ "reference": "resource:2" }}],
                    "title": "International Patient Summary",
                    "custodian": {{ "reference": "resource:2" }},
                    "section": [
                      {{
                        "title": "Allergies and Intolerances",
                        "code": {{ "coding": [{{ "system": "http://loinc.org", "code": "48765-2" }}] }},
                        "text": {{ "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">Information unavailable: allergies</div>" }},
                        "emptyReason": {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "unavailable" }}] }}
                      }},
                      {{
                        "title": "Medication List",
                        "code": {{ "coding": [{{ "system": "http://loinc.org", "code": "10160-0" }}] }},
                        "text": {{ "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">Not asked: medications</div>" }},
                        "emptyReason": {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "notasked" }}] }}
                      }},
                      {{
                        "title": "Problem List",
                        "code": {{ "coding": [{{ "system": "http://loinc.org", "code": "11450-4" }}] }},
                        "text": {{ "status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">No known problems</div>" }},
                        "emptyReason": {{ "coding": [{{ "system": "http://terminology.hl7.org/CodeSystem/list-empty-reason", "code": "nilknown" }}] }}
                      }}
                    ]
                  }}
                }},
                {{
                  "fullUrl": "resource:1",
                  "resource": {{
                    "resourceType": "Patient",
                    "id": "1",
                    "identifier": [{{ "system": "http://hospital.example.org/mrn", "value": "MRN-1" }}],
                    "name": [{{ "family": "Doe", "given": ["Jane"] }}],
                    "gender": "female",
                    "birthDate": "1980-05-12"
                  }}
                }},
                {{
                  "fullUrl": "resource:2",
                  "resource": {{
                    "resourceType": "Organization",
                    "id": "2",
                    "name": "Example Clinic",
                    "address": [{{ "country": "US" }}]
                  }}
                }}
              ]
            }}"#
        )
    }

    #[test]
    fn sha256_and_uuid_v5_known_vector() {
        let digest = sha256::sha256(b"abc");
        let uuid = sha256::format_uuid_v5(&digest);
        assert_eq!(
            core::str::from_utf8(&uuid).unwrap(),
            "ba7816bf-8f01-5fea-8141-40de5dae2223"
        );
    }

    fn json_eq_unordered(a: &JsonValue, b: &JsonValue) -> bool {
        match (a, b) {
            (JsonValue::Array(xs), JsonValue::Array(ys)) => {
                xs.len() == ys.len() && xs.iter().zip(ys.iter()).all(|(x, y)| json_eq_unordered(x, y))
            }
            (JsonValue::Object(xs), JsonValue::Object(ys)) => {
                xs.len() == ys.len()
                    && xs.iter().all(|(k, v)| {
                        ys.iter()
                            .find(|(yk, _)| yk == k)
                            .is_some_and(|(_, yv)| json_eq_unordered(v, yv))
                    })
            }
            _ => a == b,
        }
    }

    #[test]
    fn closed_profile_roundtrip_and_shlink_and_rejections() {
        let assets = IpsAssets::new();
        let input = std::format!(r#"{{"bundle":{}}}"#, minimal_closed_bundle(""));
        let (_w, dec) = run_rt(&assets, &input);
        assert!(dec.contains("shc2-ips-bundle"));
        assert!(dec.contains("urn:uuid:"));
        assert!(dec.contains("\"display\":\"Unavailable\""));

        // SHLink-only
        let shl = r#"{"shlink":{"url":"https://shl.example.org/m/abc","key":"dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA","exp":1798761600,"flag":"LP","label":"Full IPS"}}"#;
        let (ws, ds) = run_rt(&assets, shl);
        assert_eq!(ws[0], FLAG_HAS_SHLINK);
        assert_eq!(ds, shl);

        // Hybrid bundle + shlink
        let hyb = std::format!(
            r#"{{"bundle":{},"shlink":{{"url":"https://shl.example.org/m/abc","key":"dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA"}}}}"#,
            minimal_closed_bundle("")
        );
        let (_wh, dh) = run_rt(&assets, &hyb);
        assert!(dh.contains("\"bundle\":{"));
        assert!(dh.contains(",\"shlink\":{"));

        // Closed-profile rejects Patient.telecom
        let bad = minimal_closed_bundle("").replace(
            r#""gender": "female""#,
            r#""gender": "female", "telecom": [{"system":"phone","value":"555-1234"}]"#,
        );
        let mut m = SafeTestMem { used: 0 };
        let res = encode(&mut m, &assets, std::format!(r#"{{"bundle":{bad}}}"#).as_bytes());
        assert_eq!(res.status, St::Malformed as u32);
    }

    #[test]
    fn open_world_zero_coercion_lossless_roundtrip() {
        let assets = IpsAssets::new();
        // Upstream HL7 IPS bundle (NOT shc2-ips-bundle) with extra extension + extra Practitioner resource + telecom!
        let open_world = r#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"]},"type":"document","timestamp":"2026-04-02T00:00:00Z","entry":[{"fullUrl":"urn:uuid:pat-1","resource":{"resourceType":"Patient","id":"pat-1","extension":[{"url":"http://example.org/ext/custom","valueString":"preserved-verbatim"}],"name":[{"family":"Open","given":["World"]}],"telecom":[{"system":"phone","value":"+1-555-0199"}]}},{"fullUrl":"urn:uuid:prac-1","resource":{"resourceType":"Practitioner","id":"prac-1","name":[{"family":"House","given":["Gregory"]}]}}]}}"#;
        let (_w, dec) = run_rt(&assets, open_world);
        assert!(json_eq_unordered(
            &parse_json(dec.as_bytes()).unwrap(),
            &parse_json(open_world.as_bytes()).unwrap()
        ));
    }
}
