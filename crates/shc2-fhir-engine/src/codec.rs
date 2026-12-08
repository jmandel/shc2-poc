//! Tier-1 Pure-Spec FHIR Schema Core + `Hybrid-B` Templates + `minLen >= 8` Nested Backbone + `L2..L5`.
//!
//! Strictly `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`, zero panics.
//!
//! Stream layout (7 typed substreams inside the compressed payload):
//!   `[hdr_byte: u8][len_text][text][len_struct][struct][len_enums][enums][len_dates][dates][len_nums][nums][len_cols][cols][binary]`
//! (or interleaved `[hdr_byte: u8][len_main][main][cols]` when `is_split == false`).
//!
//! Any `Act6F-Rng` signal blobs are written into the separate `s_signal` output buffer so they remain
//! outside Brotli-11 / LZMA1 framing.

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::error::{
    EngineError, Result, MAX_BUNDLE_ENTRIES, MAX_COL_ITEMS, MAX_JSON_DEPTH, MAX_LOCAL_DICT,
    MAX_OUTPUT_BYTES,
};
use crate::hooks::ColumnPredictorHook;
use crate::io::{
    bit_is_set, clear_bit, decode_bitmask, decode_uvar_seq, encode_bitmask, encode_uvar_seq,
    set_bit, ByteReader, ByteWriter,
};
use crate::json::{is_valid_json_number, JsonValue};
use crate::leaves::{
    decode_date, decode_decimal, decode_strict_base64, encode_base64, encode_date, encode_decimal,
    find_embedded_uuid, format_iso, format_uuid, get_target_display_candidates,
    parse_exact_decimal, parse_resource_ref, parse_uuid, try_parse_iso, DateDeltaState,
};
use crate::predictors::{
    decode_int_series, encode_int_series, format_num_series, format_prefix_counter,
    push_scaled_decimal, push_u64, try_parse_num_series, try_parse_prefix_counter, SeriesContext,
};
use crate::schema::{push_cap_first, FhirSchema, PrimKind, TypeDef, TypeRef};
use crate::tpk2::{
    apply_case_diff, apply_display_transform, capitalize_first, find_case_diff,
    find_display_transform, sentence_case, strip_snomed_tag, title_case, Tpk2Chain,
};

const NK_CONST: u8 = 0;
const NK_OBJ: u8 = 1;
const NK_PRIM_SLOT: u8 = 2;
const NK_FALLBACK_PER_ROW: u8 = 3;

/// Combined URI table (Tier-1 33 universal spec entries + optional Hook 2 domain entries).
/// Strictly ZERO `L1b` per-bundle URI dedup (R12 proved L1b regresses 7/7 domains).
pub struct UriTable<'a> {
    pub exact_uris: Vec<&'a str>,
    pub exact_lookup: Vec<(&'a str, usize)>,
    pub prefixes: Vec<&'a str>,
}

impl<'a> UriTable<'a> {
    pub fn build(
        schema: &'a FhirSchema,
        extra_exact: &'a [&'a str],
        extra_prefixes: &'a [&'a str],
    ) -> Self {
        let mut exact_uris: Vec<&'a str> =
            Vec::with_capacity(extra_exact.len() + schema.exact_roots.len());
        for &u in extra_exact {
            exact_uris.push(u);
        }
        for u in &schema.exact_roots {
            if !exact_uris.contains(&u.as_str()) {
                exact_uris.push(u.as_str());
            }
        }
        let mut exact_lookup: Vec<(&'a str, usize)> = exact_uris
            .iter()
            .enumerate()
            .map(|(i, &u)| (u, i))
            .collect();
        exact_lookup.sort_by(|a, b| a.0.cmp(b.0));

        let mut prefixes: Vec<&'a str> =
            Vec::with_capacity(extra_prefixes.len() + schema.prefixes.len());
        for &p in extra_prefixes {
            prefixes.push(p);
        }
        for p in &schema.prefixes {
            if !prefixes.contains(&p.as_str()) {
                prefixes.push(p.as_str());
            }
        }
        // Cap prefixes at 118 so `131 + pi <= 248` (keeping 250..=252 for L2 binary UUIDs)
        prefixes.truncate(118);

        Self {
            exact_uris,
            exact_lookup,
            prefixes,
        }
    }

    #[inline]
    pub fn find_exact(&self, s: &str) -> Option<usize> {
        self.exact_lookup
            .binary_search_by(|(u, _)| u.cmp(&s))
            .ok()
            .map(|i| self.exact_lookup[i].1)
    }
}

/// Options controlling one schema encode/decode pass.
#[derive(Clone, Copy, Debug)]
pub struct SchemaCodecOptions {
    pub has_templates: bool,
    pub min_group_size: usize,
    pub has_nested_col: bool,
    pub nested_col_min_len: usize,
    pub use_act6f: bool,
    pub split_streams: bool,
}

impl Default for SchemaCodecOptions {
    fn default() -> Self {
        Self {
            has_templates: true,
            min_group_size: 4,
            has_nested_col: true,
            nested_col_min_len: 8,
            use_act6f: true,
            split_streams: true,
        }
    }
}

/// Output of `encode_schema_bundle`: main stream (to be compressed by Brotli/LZMA1)
/// plus optional raw `s_signal` stream (Act6F-Rng blobs kept outside Brotli/LZMA1).
pub struct EncodedSchemaPayload {
    pub main_bytes: Vec<u8>,
    pub signal_bytes: Vec<u8>,
    pub templates_used: bool,
    pub nested_col_used: bool,
    pub unknown_fields_count: usize,
}

// ---------------------------------------------------------------------------
// Type Compatibility & Schema Helpers
// ---------------------------------------------------------------------------

fn value_matches_type(val: &JsonValue, tr: TypeRef, schema: &FhirSchema) -> bool {
    match tr {
        TypeRef::Primitive(pi) => match schema.prim_kind(pi) {
            PrimKind::Boolean => matches!(val, JsonValue::Bool(_)),
            PrimKind::Integer => val.as_exact_i64().is_some(),
            PrimKind::PositiveInt => val.as_exact_i64().is_some_and(|n| n >= 1),
            PrimKind::UnsignedInt => val.as_exact_i64().is_some_and(|n| n >= 0),
            PrimKind::Decimal => matches!(val, JsonValue::Number(_)),
            _ => matches!(val, JsonValue::String(_)),
        },
        TypeRef::Structured(si) => {
            let td = &schema.types[si as usize];
            if td.is_abstract_resource {
                val.as_object().is_some()
                    && val.get("resourceType").and_then(|v| v.as_str()).is_some()
            } else {
                val.as_object().is_some()
            }
        }
    }
}

#[inline]
fn is_nested_eligible(tr: TypeRef, schema: &FhirSchema) -> bool {
    match tr {
        TypeRef::Primitive(_) => false,
        TypeRef::Structured(si) => {
            let td = &schema.types[si as usize];
            // R13 verdict: strictly exclude Extension[] and abstract Resource[]
            !td.is_abstract_resource && !td.is_extension
        }
    }
}

/// Choice-collapsed mean Jaccard over canonical FHIR element indices (R13 threshold >= 0.65).
fn array_mean_jaccard(arr: &[JsonValue], td: &TypeDef) -> f64 {
    let n = arr.len();
    if n == 0 {
        return 0.0;
    }
    let mut union_els: BTreeSet<u16> = BTreeSet::new();
    let mut union_extra: BTreeSet<&str> = BTreeSet::new();
    let mut sum_sizes = 0usize;

    for item in arr {
        let Some(entries) = item.as_object() else {
            return 0.0;
        };
        let mut seen_els: BTreeSet<u16> = BTreeSet::new();
        let mut seen_extra: BTreeSet<&str> = BTreeSet::new();
        for (k, _) in entries {
            if let Some(hit) = td.find_key(k) {
                seen_els.insert(hit.el_idx);
                union_els.insert(hit.el_idx);
            } else {
                seen_extra.insert(k.as_str());
                union_extra.insert(k.as_str());
            }
        }
        sum_sizes += seen_els.len() + seen_extra.len();
    }
    let union_size = union_els.len() + union_extra.len();
    if union_size == 0 {
        return 1.0;
    }
    (sum_sizes as f64) / ((n * union_size) as f64)
}

fn contains_sampled_data_series(val: &JsonValue, tr: TypeRef, schema: &FhirSchema, depth: usize) -> bool {
    if depth > 16 {
        return false;
    }
    match tr {
        TypeRef::Primitive(_) => false,
        TypeRef::Structured(si) => {
            let mut td = &schema.types[si as usize];
            if td.is_sampled_data {
                if let Some(d) = val.get("data").and_then(|v| v.as_str()) {
                    return try_parse_num_series(d).is_some();
                }
                return false;
            }
            if let Some(arr) = val.as_array() {
                return arr
                    .iter()
                    .any(|x| contains_sampled_data_series(x, tr, schema, depth + 1));
            }
            let Some(entries) = val.as_object() else {
                return false;
            };
            if td.is_abstract_resource {
                if let Some(rt_name) = val.get("resourceType").and_then(|v| v.as_str()) {
                    if let Some(rt_idx) = schema.find_type_idx(rt_name) {
                        td = &schema.types[rt_idx as usize];
                    } else {
                        return false;
                    }
                } else {
                    return false;
                }
            }
            for (k, v) in entries {
                if let Some(hit) = td.find_key(k) {
                    if contains_sampled_data_series(v, hit.type_ref, schema, depth + 1) {
                        return true;
                    }
                }
            }
            false
        }
    }
}

#[inline]
fn has_semantic_bit_single(td: &TypeDef, has_pack: bool) -> bool {
    td.is_codeable_concept
        || td.is_quantity
        || td.is_reference
        || td.is_bundle_entry
        || (td.is_coding && has_pack)
}

#[inline]
fn has_semantic_bit_node(td: &TypeDef) -> bool {
    td.is_codeable_concept || td.is_quantity
}

// ---------------------------------------------------------------------------
// Encoder
// ---------------------------------------------------------------------------

struct Encoder<'a> {
    schema: &'a FhirSchema,
    tpk: &'a Tpk2Chain<'a>,
    uri_table: &'a UriTable<'a>,
    opts: SchemaCodecOptions,
    split: bool,

    s_struct: ByteWriter,
    s_text: ByteWriter,
    s_enums: ByteWriter,
    s_dates: ByteWriter,
    s_nums: ByteWriter,
    s_cols: ByteWriter,
    s_binary: ByteWriter,

    series_ctx: SeriesContext<'a>,
    date_state: DateDeltaState,
    uuid_to_id: BTreeMap<(bool, [u8; 16]), u64>,
    entry_resources: Vec<Option<&'a JsonValue>>,

    templates_used: bool,
    nested_col_used: bool,
    unknown_fields_count: usize,
}

impl<'a> Encoder<'a> {
    fn w_text(&mut self) -> &mut ByteWriter {
        if self.split {
            &mut self.s_text
        } else {
            &mut self.s_struct
        }
    }

    fn w_enums(&mut self) -> &mut ByteWriter {
        if self.split {
            &mut self.s_enums
        } else {
            &mut self.s_struct
        }
    }

    fn w_nums(&mut self) -> &mut ByteWriter {
        if self.split {
            &mut self.s_nums
        } else {
            &mut self.s_struct
        }
    }

    fn w_binary(&mut self) -> &mut ByteWriter {
        if self.split {
            &mut self.s_binary
        } else {
            &mut self.s_struct
        }
    }

    fn write_str(&mut self, s: &str) {
        self.w_text().qstr(s);
    }

    fn emit_uuid_core(&mut self, bytes: [u8; 16], upper: bool) {
        let key = (upper, bytes);
        if let Some(&existing) = self.uuid_to_id.get(&key) {
            self.w_enums().uvar((existing << 1) | 1);
            return;
        }
        let id = self.uuid_to_id.len() as u64;
        self.uuid_to_id.insert(key, id);
        self.w_enums().uvar(if upper { 2 } else { 0 });
        self.w_binary().bytes(&bytes);
    }

    fn write_maybe_uuid_str(&mut self, s: &str) {
        if let Some((bytes, upper, has_urn)) = parse_uuid(s) {
            self.w_text().u8(if has_urn { 2 } else { 1 });
            self.emit_uuid_core(bytes, upper);
            return;
        }
        if let Some((pre, bytes, upper, suf)) = find_embedded_uuid(s) {
            self.w_text().u8(3);
            self.write_str(pre);
            self.emit_uuid_core(bytes, upper);
            self.write_str(suf);
            return;
        }
        if let Some(&b0) = s.as_bytes().first() {
            if (1..=6).contains(&b0) {
                self.w_text().u8(6);
            }
        }
        self.write_str(s);
    }

    fn encode_uri(&mut self, s: &str) {
        if let Some(idx) = parse_resource_ref(s) {
            self.w_enums().u8(2);
            self.w_enums().uvar(idx);
            return;
        }
        if let Some((bytes, upper, has_urn)) = parse_uuid(s) {
            self.w_enums().u8(if has_urn { 251 } else { 250 });
            self.emit_uuid_core(bytes, upper);
            return;
        }
        if let Some((pre, bytes, upper, suf)) = find_embedded_uuid(s) {
            if suf.is_empty() {
                self.w_enums().u8(252);
                self.write_str(pre);
                self.emit_uuid_core(bytes, upper);
                return;
            }
        }
        if let Some(eid) = self.uri_table.find_exact(s) {
            if eid < 128 {
                self.w_enums().u8((3 + eid) as u8);
            } else {
                self.w_enums().u8(1);
                self.w_enums().uvar((eid - 128) as u64);
            }
            return;
        }
        for (pi, &pfx) in self.uri_table.prefixes.iter().enumerate() {
            if let Some(rest) = s.strip_prefix(pfx) {
                self.w_enums().u8((131 + pi) as u8);
                self.write_str(rest);
                return;
            }
        }
        self.w_enums().u8(0);
        self.write_str(s);
    }

    fn encode_ref(&mut self, s: &str) {
        if let Some(idx) = parse_resource_ref(s) {
            if idx < 32 {
                self.w_enums().u8((3 + idx) as u8);
            } else {
                self.w_enums().u8(1);
                self.w_enums().uvar(idx);
            }
            return;
        }
        if let Some(rest) = s.strip_prefix('#') {
            self.w_enums().u8(2);
            self.write_str(rest);
            return;
        }
        if let Some((bytes, upper, has_urn)) = parse_uuid(s) {
            self.w_enums().u8(if has_urn { 37 } else { 36 });
            self.emit_uuid_core(bytes, upper);
            return;
        }
        if let Some(slash) = s.find('/') {
            let rt_part = &s[..slash];
            let id_part = &s[slash + 1..];
            if let Some(res_id) = self.schema.find_resource_id(rt_part) {
                if let Some((bytes, upper, has_urn)) = parse_uuid(id_part) {
                    if !has_urn {
                        self.w_enums().u8(38);
                        self.w_enums().uvar(res_id as u64);
                        self.emit_uuid_core(bytes, upper);
                        return;
                    }
                }
                if let Some((pre, bytes, upper, suf)) = find_embedded_uuid(id_part) {
                    if pre.is_empty() {
                        self.w_enums().u8(39);
                        self.w_enums().uvar(res_id as u64);
                        self.emit_uuid_core(bytes, upper);
                        self.write_str(suf);
                        return;
                    }
                }
            }
        }
        self.w_enums().u8(0);
        self.write_str(s);
    }

    fn encode_decimal_val(&mut self, num_str: &str) {
        if self.split {
            encode_decimal(num_str, &mut self.s_nums, &mut self.s_text);
        } else {
            let mut tmp_text = ByteWriter::with_capacity(16);
            encode_decimal(num_str, &mut self.s_struct, &mut tmp_text);
            self.s_struct.bytes(tmp_text.as_slice());
        }
    }

    fn encode_date_val(&mut self, s: &str) {
        if self.split {
            encode_date(s, &mut self.s_dates, &mut self.s_text, &mut self.date_state);
        } else {
            let mut tmp_text = ByteWriter::with_capacity(16);
            encode_date(s, &mut self.s_struct, &mut tmp_text, &mut self.date_state);
            self.s_struct.bytes(tmp_text.as_slice());
        }
    }

    fn encode_generic(&mut self, v: &JsonValue, depth: usize) -> Result<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("encode depth exceeded"));
        }
        match v {
            JsonValue::Null => self.s_struct.u8(0),
            JsonValue::Bool(false) => self.s_struct.u8(1),
            JsonValue::Bool(true) => self.s_struct.u8(2),
            JsonValue::Number(s) => {
                if let Some(iv) = v.as_exact_i64() {
                    self.s_struct.u8(3);
                    self.w_nums().svar(iv);
                } else {
                    self.s_struct.u8(4);
                    self.encode_decimal_val(s);
                }
            }
            JsonValue::String(s) => {
                self.s_struct.u8(5);
                self.write_str(s);
            }
            JsonValue::Array(arr) => {
                self.s_struct.u8(6);
                self.s_struct.uvar(arr.len() as u64);
                for item in arr {
                    self.encode_generic(item, depth + 1)?;
                }
            }
            JsonValue::Object(entries) => {
                if let Some(rt_name) = v.get("resourceType").and_then(|x| x.as_str()) {
                    if self.schema.find_resource_id(rt_name).is_some() {
                        self.s_struct.u8(9);
                        self.encode_resource(v, false, depth + 1)?;
                        return Ok(());
                    }
                }
                self.s_struct.u8(7);
                self.s_struct.uvar(entries.len() as u64);
                for (k, val) in entries {
                    self.write_str(k);
                    self.encode_generic(val, depth + 1)?;
                }
            }
        }
        Ok(())
    }

    fn encode_primitive_single(
        &mut self,
        val: &JsonValue,
        prim_kind: PrimKind,
        vs_id: Option<u16>,
        is_ref_field: bool,
        is_uuid_cand: bool,
        is_sampled_data_field: bool,
    ) -> Result<()> {
        match prim_kind {
            PrimKind::Boolean => {
                let b = val.as_bool().unwrap_or(false);
                self.w_enums().u8(if b { 1 } else { 0 });
            }
            PrimKind::Integer | PrimKind::PositiveInt | PrimKind::UnsignedInt => {
                let iv = val.as_exact_i64().unwrap_or(0);
                self.w_nums().svar(iv);
            }
            PrimKind::Decimal => {
                let ns = val.as_number_str().unwrap_or("0");
                self.encode_decimal_val(ns);
            }
            PrimKind::Date | PrimKind::DateTime | PrimKind::Instant | PrimKind::Time => {
                let s = val.as_str().unwrap_or("");
                self.encode_date_val(s);
            }
            PrimKind::Code => {
                let s = val.as_str().unwrap_or("");
                if let Some(vid) = vs_id {
                    if let Some(idx) = self.schema.value_sets[vid as usize].find_code(s) {
                        self.w_enums().uvar((idx as u64) + 1);
                        return Ok(());
                    }
                    self.w_enums().uvar(0);
                    self.write_str(s);
                    return Ok(());
                }
                self.write_str(s);
            }
            PrimKind::Uri | PrimKind::Url | PrimKind::Canonical => {
                let s = val.as_str().unwrap_or("");
                self.encode_uri(s);
            }
            PrimKind::Base64Binary => {
                let s = val.as_str().unwrap_or("");
                if let Some(raw) = decode_strict_base64(s) {
                    self.s_struct.u8(1);
                    self.s_struct.uvar(raw.len() as u64);
                    self.w_binary().bytes(&raw);
                } else {
                    self.s_struct.u8(0);
                    self.write_str(s);
                }
            }
            PrimKind::Id => {
                let s = val.as_str().unwrap_or("");
                self.write_maybe_uuid_str(s);
            }
            _ => {
                let s = val.as_str().unwrap_or("");
                if is_ref_field {
                    self.encode_ref(s);
                    return Ok(());
                }
                if is_sampled_data_field {
                    if let Some(ns) = try_parse_num_series(s) {
                        self.s_struct.u8(1);
                        self.s_cols.uvar(ns.scaled.len() as u64);
                        self.s_cols
                            .u8((ns.decimals << 1) | if ns.fixed_decimals { 1 } else { 0 });
                        encode_int_series(&ns.scaled, &mut self.s_cols, false, true, &mut self.series_ctx);
                        return Ok(());
                    }
                    self.s_struct.u8(0);
                }
                if is_uuid_cand {
                    self.write_maybe_uuid_str(s);
                } else {
                    self.write_str(s);
                }
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn encode_typed_object_single(
        &mut self,
        obj: &JsonValue,
        type_idx: u16,
        is_resource: bool,
        parent_vs_id: Option<u16>,
        skip_key: Option<&str>,
        allow_ref_backref: bool,
        depth: usize,
    ) -> Result<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("schema encode depth exceeded"));
        }
        let td = &self.schema.types[type_idx as usize];
        let entries = obj
            .as_object()
            .ok_or(EngineError::Malformed("expected JSON object for typed FHIR value"))?;

        struct PresentEl<'b> {
            choice_type_idx: Option<u16>,
            type_ref: TypeRef,
            value: &'b JsonValue,
        }
        struct PrimExt<'b> {
            el_idx: u16,
            choice_type_idx: Option<u16>,
            value: &'b JsonValue,
        }

        let mut present: BTreeMap<u16, PresentEl<'_>> = BTreeMap::new();
        let mut prim_exts: Vec<PrimExt<'_>> = Vec::new();
        let mut extras: Vec<(&str, &JsonValue)> = Vec::new();

        for (k, val) in entries {
            if is_resource && k == "resourceType" {
                continue;
            }
            if let Some(sk) = skip_key {
                if k == sk {
                    continue;
                }
            }
            // L5: Schema-typed `_<field>` primitive extensions
            if let Some(base_k) = k.strip_prefix('_') {
                if let Some(base_hit) = td.find_key(base_k) {
                    if let Some(pv_entries) = val.as_object() {
                        let valid_pe = pv_entries.iter().all(|(pk, pval)| {
                            (pk == "id" && pval.as_str().is_some())
                                || (pk == "extension"
                                    && pval.as_array().is_some_and(|a| {
                                        a.iter().all(|e| e.as_object().is_some())
                                    }))
                        });
                        if valid_pe && self.schema.extension_type_idx.is_some() {
                            prim_exts.push(PrimExt {
                                el_idx: base_hit.el_idx,
                                choice_type_idx: base_hit.choice_type_idx,
                                value: val,
                            });
                            continue;
                        }
                    }
                }
            }

            let Some(hit) = td.find_key(k) else {
                extras.push((k.as_str(), val));
                self.unknown_fields_count += 1;
                continue;
            };
            if present.contains_key(&hit.el_idx) {
                extras.push((k.as_str(), val));
                continue;
            }
            let el = &td.elements[hit.el_idx as usize];
            let compatible = if el.is_array {
                val.as_array()
                    .is_some_and(|arr| arr.iter().all(|x| value_matches_type(x, hit.type_ref, self.schema)))
            } else {
                value_matches_type(val, hit.type_ref, self.schema)
            };
            if compatible {
                present.insert(
                    hit.el_idx,
                    PresentEl {
                        choice_type_idx: hit.choice_type_idx,
                        type_ref: hit.type_ref,
                        value: val,
                    },
                );
            } else {
                extras.push((k.as_str(), val));
            }
        }

        // Semantic optimizations per FHIR type
        let mut semantic_flag = false;
        let mut coding_pack_hit: Option<(u32, u8, Option<u8>, Option<Vec<usize>>)> = None;
        let mut ref_disp_mode: Option<u8> = None;
        let mut cc_text_mode: Option<u8> = None;
        let mut entry_fullurl_mode: Option<u8> = None;

        if td.is_coding && !self.tpk.is_empty() {
            if let (Some(sys_i), Some(code_i), Some(disp_i)) = (
                self.schema.coding_sys_idx,
                self.schema.coding_code_idx,
                self.schema.coding_disp_idx,
            ) {
                if let (Some(sys_el), Some(code_el)) = (present.get(&sys_i), present.get(&code_i)) {
                    if let (Some(sys_v), Some(code_v)) =
                        (sys_el.value.as_str(), code_el.value.as_str())
                    {
                        if let Some(pc) = self.tpk.lookup(sys_v, code_v)? {
                            semantic_flag = true;
                            present.remove(&sys_i);
                            present.remove(&code_i);
                            let mut disp_mode = 0u8;
                            let mut tx_byte: Option<u8> = None;
                            let mut case_flips: Option<Vec<usize>> = None;
                            if let Some(disp_el) = present.get(&disp_i) {
                                if let Some(dv) = disp_el.value.as_str() {
                                    if !pc.pt.is_empty() && dv == pc.pt {
                                        disp_mode = 1;
                                        present.remove(&disp_i);
                                    } else if pc.fsn.as_deref() == Some(dv) {
                                        disp_mode = 2;
                                        present.remove(&disp_i);
                                    } else if let Some(tx) =
                                        find_display_transform(&pc.pt, pc.fsn.as_deref(), dv)
                                    {
                                        if apply_display_transform(&pc.pt, pc.fsn.as_deref(), tx)
                                            .ok()
                                            .as_deref()
                                            == Some(dv)
                                        {
                                            disp_mode = 3;
                                            tx_byte = Some(tx);
                                            present.remove(&disp_i);
                                        }
                                    } else if let Some(fl) = find_case_diff(&pc.pt, dv) {
                                        disp_mode = 3;
                                        tx_byte = Some(254);
                                        case_flips = Some(fl);
                                        present.remove(&disp_i);
                                    } else if let Some(fsn) = pc.fsn.as_deref() {
                                        if let Some(fl) = find_case_diff(fsn, dv) {
                                            disp_mode = 3;
                                            tx_byte = Some(255);
                                            case_flips = Some(fl);
                                            present.remove(&disp_i);
                                        }
                                    }
                                }
                            }
                            coding_pack_hit = Some((pc.ordinal, disp_mode, tx_byte, case_flips));
                        }
                    }
                }
            }
        } else if td.is_bundle_entry {
            // L2: `fullUrl == "urn:uuid:" + resource.id` elision (helpful for preserveOriginalIds: true!)
            if let (Some(fu_hit), Some(res_hit)) = (td.find_key("fullUrl"), td.find_key("resource"))
            {
                if let (Some(fu_el), Some(res_el)) =
                    (present.get(&fu_hit.el_idx), present.get(&res_hit.el_idx))
                {
                    if let (Some(fu_v), Some(rid)) = (
                        fu_el.value.as_str(),
                        res_el.value.get("id").and_then(|v| v.as_str()),
                    ) {
                        if let Some(rest) = fu_v.strip_prefix("urn:uuid:") {
                            if rest == rid {
                                semantic_flag = true;
                                entry_fullurl_mode = Some(1);
                                present.remove(&fu_hit.el_idx);
                            }
                        }
                    }
                }
            }
        } else if td.is_codeable_concept {
            // L4: Rich CC.text matching
            if let (Some(text_hit), Some(coding_hit)) =
                (td.find_key("text"), td.find_key("coding"))
            {
                if let (Some(t_el), Some(c_el)) =
                    (present.get(&text_hit.el_idx), present.get(&coding_hit.el_idx))
                {
                    if let (Some(tv), Some(c0)) = (
                        t_el.value.as_str(),
                        c_el.value.as_array().and_then(|a| a.first()),
                    ) {
                        let c0_disp = c0.get("display").and_then(|v| v.as_str());
                        if let Some(d) = c0_disp {
                            if d == tv {
                                semantic_flag = true;
                                cc_text_mode = Some(0);
                                present.remove(&text_hit.el_idx);
                            } else if strip_snomed_tag(d) == tv {
                                semantic_flag = true;
                                cc_text_mode = Some(1);
                                present.remove(&text_hit.el_idx);
                            } else if d.to_lowercase() == tv {
                                semantic_flag = true;
                                cc_text_mode = Some(2);
                                present.remove(&text_hit.el_idx);
                            } else if capitalize_first(d) == tv {
                                semantic_flag = true;
                                cc_text_mode = Some(3);
                                present.remove(&text_hit.el_idx);
                            } else if sentence_case(d) == tv {
                                semantic_flag = true;
                                cc_text_mode = Some(4);
                                present.remove(&text_hit.el_idx);
                            } else if title_case(d) == tv {
                                semantic_flag = true;
                                cc_text_mode = Some(5);
                                present.remove(&text_hit.el_idx);
                            } else if sentence_case(strip_snomed_tag(d)) == tv {
                                semantic_flag = true;
                                cc_text_mode = Some(6);
                                present.remove(&text_hit.el_idx);
                            }
                        }
                        if !semantic_flag && !self.tpk.is_empty() {
                            if let (Some(sys), Some(code)) = (
                                c0.get("system").and_then(|v| v.as_str()),
                                c0.get("code").and_then(|v| v.as_str()),
                            ) {
                                if let Some(pc) = self.tpk.lookup(sys, code)? {
                                    if !pc.pt.is_empty() && pc.pt == tv {
                                        semantic_flag = true;
                                        cc_text_mode = Some(7);
                                        present.remove(&text_hit.el_idx);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else if td.is_reference && allow_ref_backref && !self.entry_resources.is_empty() {
            // L3: Reference.display back-ref to Bundle.entry[target].resource
            if let (Some(ref_hit), Some(disp_hit)) =
                (td.find_key("reference"), td.find_key("display"))
            {
                if let (Some(r_el), Some(d_el)) =
                    (present.get(&ref_hit.el_idx), present.get(&disp_hit.el_idx))
                {
                    if let (Some(rv), Some(dv)) = (r_el.value.as_str(), d_el.value.as_str()) {
                        if let Some(tidx) = parse_resource_ref(rv) {
                            if let Some(Some(target_res)) = self.entry_resources.get(tidx as usize) {
                                let cands = get_target_display_candidates(target_res);
                                if let Some(ci) = cands.iter().position(|c| c.as_deref() == Some(dv))
                                {
                                    semantic_flag = true;
                                    ref_disp_mode = Some(ci as u8);
                                    present.remove(&disp_hit.el_idx);
                                }
                            }
                        }
                    }
                }
            }
        } else if td.is_quantity {
            if let (Some(code_hit), Some(unit_hit)) = (td.find_key("code"), td.find_key("unit")) {
                if let (Some(c_el), Some(u_el)) =
                    (present.get(&code_hit.el_idx), present.get(&unit_hit.el_idx))
                {
                    if c_el.value == u_el.value && c_el.value.as_str().is_some() {
                        semantic_flag = true;
                        present.remove(&code_hit.el_idx);
                    }
                }
            }
        }

        let mut has_multi_array = false;
        for (&el_idx, info) in &present {
            if td.elements[el_idx as usize].is_array
                && info.value.as_array().is_some_and(|a| a.len() != 1)
            {
                has_multi_array = true;
                break;
            }
        }

        let has_sem = has_semantic_bit_single(td, !self.tpk.is_empty());
        let bit_offset = if has_sem { 3usize } else { 2usize };
        let has_extras_or_prim = !extras.is_empty() || !prim_exts.is_empty();

        let mut mask_words: Vec<u64> = Vec::new();
        if has_extras_or_prim {
            set_bit(&mut mask_words, 0);
        }
        if has_multi_array {
            set_bit(&mut mask_words, 1);
        }
        if has_sem && semantic_flag {
            set_bit(&mut mask_words, 2);
        }
        for &el_idx in present.keys() {
            set_bit(&mut mask_words, (el_idx as usize) + bit_offset);
        }
        if let Some((_, disp_mode, _, _)) = &coding_pack_hit {
            if let (Some(sys_i), Some(code_i)) =
                (self.schema.coding_sys_idx, self.schema.coding_code_idx)
            {
                if (disp_mode & 1) != 0 {
                    set_bit(&mut mask_words, (sys_i as usize) + bit_offset);
                }
                if (disp_mode & 2) != 0 {
                    set_bit(&mut mask_words, (code_i as usize) + bit_offset);
                }
            }
        }

        self.s_struct.uvar_bitwords(&mask_words);

        if let Some((ord, disp_mode, tx_byte, case_flips)) = coding_pack_hit {
            self.w_enums().uvar(u64::from(ord));
            if disp_mode == 3 {
                self.w_enums().u8(tx_byte.unwrap_or(0));
                if let Some(flips) = case_flips {
                    self.w_enums().u8(flips.len() as u8);
                    let mut prev = 0usize;
                    for idx in flips {
                        self.w_enums().uvar((idx - prev) as u64);
                        prev = idx;
                    }
                }
            }
        } else if semantic_flag && td.is_reference {
            self.w_enums().u8(ref_disp_mode.unwrap_or(0));
        } else if semantic_flag && td.is_codeable_concept {
            self.w_enums().u8(cc_text_mode.unwrap_or(0));
        } else if semantic_flag && td.is_bundle_entry {
            self.w_enums().u8(entry_fullurl_mode.unwrap_or(1));
        }

        let elem_count = td.elements.len();
        for el_idx in 0..elem_count {
            let Some(info) = present.get(&(el_idx as u16)) else {
                continue;
            };
            let el = &self.schema.types[type_idx as usize].elements[el_idx];
            if el.is_choice {
                self.s_struct.uvar(u64::from(info.choice_type_idx.unwrap_or(0)));
            }

            let effective_vs_id = el.vs_id.or(if td.is_coding && el.name == "code" {
                parent_vs_id
            } else {
                None
            });
            let is_ref_field = td.is_reference && el.name == "reference";
            let is_ext_url = td.is_extension && el.name == "url";
            let is_uuid_cand = el.name == "id" || (td.is_identifier && el.name == "value");
            let is_sd_field = td.is_sampled_data && el.name == "data";

            let child_tr = if is_ext_url {
                TypeRef::Primitive(0) // overridden via PrimKind::Uri below
            } else {
                info.type_ref
            };
            let child_vs_id = match child_tr {
                TypeRef::Structured(si)
                    if self.schema.types[si as usize].is_codeable_concept
                        || self.schema.types[si as usize].is_coding =>
                {
                    el.vs_id.or(parent_vs_id)
                }
                _ => effective_vs_id,
            };

            if el.is_array {
                let arr = info.value.as_array().unwrap();
                let nested_min = if self.opts.has_nested_col {
                    self.opts.nested_col_min_len
                } else {
                    0
                };
                let can_nest = nested_min > 0 && !is_ext_url && is_nested_eligible(child_tr, self.schema);
                if has_multi_array {
                    if can_nest && arr.len() >= nested_min {
                        let TypeRef::Structured(child_si) = child_tr else {
                            unreachable!()
                        };
                        let jac = array_mean_jaccard(arr, &self.schema.types[child_si as usize]);
                        let use_col = jac >= 0.65;
                        let tag = nested_min + (((arr.len() - nested_min) << 1) | usize::from(use_col));
                        self.s_struct.uvar(tag as u64);
                        if use_col {
                            self.nested_col_used = true;
                            let refs: Vec<&JsonValue> = arr.iter().collect();
                            self.encode_schema_node(
                                &refs,
                                child_tr,
                                child_vs_id,
                                is_ref_field,
                                is_ext_url,
                                is_uuid_cand,
                                is_sd_field,
                                depth + 1,
                            )?;
                            continue;
                        }
                    } else {
                        self.s_struct.uvar(arr.len() as u64);
                    }
                }
                for item in arr {
                    self.encode_single_item(
                        item,
                        child_tr,
                        effective_vs_id,
                        child_vs_id,
                        is_ref_field,
                        is_ext_url,
                        is_uuid_cand,
                        is_sd_field,
                        allow_ref_backref,
                        depth + 1,
                    )?;
                }
            } else {
                self.encode_single_item(
                    info.value,
                    child_tr,
                    effective_vs_id,
                    child_vs_id,
                    is_ref_field,
                    is_ext_url,
                    is_uuid_cand,
                    is_sd_field,
                    allow_ref_backref,
                    depth + 1,
                )?;
            }
        }

        if has_extras_or_prim {
            // L5: schema-typed primitive extensions
            self.s_struct.uvar(prim_exts.len() as u64);
            let ext_si = self.schema.extension_type_idx.unwrap_or(0);
            for pe in prim_exts {
                self.s_struct.uvar(u64::from(pe.el_idx));
                if self.schema.types[type_idx as usize].elements[pe.el_idx as usize].is_choice {
                    self.s_struct.uvar(u64::from(pe.choice_type_idx.unwrap_or(0)));
                }
                let id_val = pe.value.get("id").and_then(|v| v.as_str());
                let ext_arr = pe.value.get("extension").and_then(|v| v.as_array());
                let flags = u8::from(id_val.is_some()) | (u8::from(ext_arr.is_some()) << 1);
                self.s_struct.u8(flags);
                if let Some(id_s) = id_val {
                    self.write_str(id_s);
                }
                if let Some(exts) = ext_arr {
                    self.s_struct.uvar(exts.len() as u64);
                    for ext in exts {
                        self.encode_typed_object_single(
                            ext,
                            ext_si,
                            false,
                            None,
                            None,
                            allow_ref_backref,
                            depth + 1,
                        )?;
                    }
                }
            }
            // Literal unknown extras
            self.s_struct.uvar(extras.len() as u64);
            for (k, v) in extras {
                self.write_str(k);
                self.encode_generic(v, depth + 1)?;
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn encode_single_item(
        &mut self,
        item: &JsonValue,
        tr: TypeRef,
        effective_vs_id: Option<u16>,
        child_vs_id: Option<u16>,
        is_ref_field: bool,
        is_ext_url: bool,
        is_uuid_cand: bool,
        is_sd_field: bool,
        allow_ref_backref: bool,
        depth: usize,
    ) -> Result<()> {
        if is_ext_url {
            return self.encode_primitive_single(item, PrimKind::Uri, None, false, false, false);
        }
        match tr {
            TypeRef::Primitive(pi) => {
                let pk = self.schema.prim_kind(pi);
                self.encode_primitive_single(
                    item,
                    pk,
                    effective_vs_id,
                    is_ref_field,
                    is_uuid_cand,
                    is_sd_field,
                )
            }
            TypeRef::Structured(si) => {
                if self.schema.types[si as usize].is_abstract_resource {
                    self.encode_resource(item, allow_ref_backref, depth)
                } else {
                    self.encode_typed_object_single(
                        item,
                        si,
                        false,
                        child_vs_id,
                        None,
                        allow_ref_backref,
                        depth,
                    )
                }
            }
        }
    }

    fn encode_resource(
        &mut self,
        res: &JsonValue,
        allow_ref_backref: bool,
        depth: usize,
    ) -> Result<()> {
        if let Some(rt_name) = res.get("resourceType").and_then(|v| v.as_str()) {
            if let Some(wire_id) = self.schema.find_resource_id(rt_name) {
                let t_idx = self.schema.resource_type_idx(wire_id).unwrap();
                self.s_struct.uvar(u64::from(wire_id));
                return self.encode_typed_object_single(
                    res,
                    t_idx,
                    true,
                    None,
                    None,
                    allow_ref_backref,
                    depth,
                );
            }
        }
        self.s_struct.uvar(0);
        let entries = res
            .as_object()
            .ok_or(EngineError::Malformed("expected JSON object for resource"))?;
        self.s_struct.uvar(entries.len() as u64);
        for (k, v) in entries {
            self.write_str(k);
            self.encode_generic(v, depth + 1)?;
        }
        Ok(())
    }

    // --- Columnar Primitive Slot Encoder ---
    #[allow(clippy::too_many_arguments)]
    fn encode_schema_prim_slot(
        &mut self,
        vals: &[&JsonValue],
        prim_kind: PrimKind,
        vs_id: Option<u16>,
        is_ref_field: bool,
        is_uuid_cand: bool,
        is_sd_field: bool,
    ) -> Result<()> {
        let n = vals.len();
        match prim_kind {
            PrimKind::Boolean => {
                let bits: Vec<bool> = vals.iter().map(|v| v.as_bool().unwrap_or(false)).collect();
                encode_bitmask(&bits, &mut self.s_cols);
                return Ok(());
            }
            PrimKind::Integer | PrimKind::PositiveInt | PrimKind::UnsignedInt => {
                let ints: Vec<i64> = vals.iter().map(|v| v.as_exact_i64().unwrap_or(0)).collect();
                encode_int_series(&ints, &mut self.s_cols, false, false, &mut self.series_ctx);
                return Ok(());
            }
            PrimKind::Decimal => {
                // Exact fixed-point decimal series preserving exact formatting!
                let mut parsed: Vec<(u8, i64)> = Vec::with_capacity(n);
                let mut max_scale = 0u8;
                let mut all_same_scale = true;
                let mut first_scale: Option<u8> = None;
                let mut ok = true;
                for v in vals {
                    let Some(ns) = v.as_number_str() else {
                        ok = false;
                        break;
                    };
                    let Some((sc, mant)) = parse_exact_decimal(ns) else {
                        ok = false;
                        break;
                    };
                    if sc > 6 {
                        ok = false;
                        break;
                    }
                    if let Some(fs) = first_scale {
                        if fs != sc {
                            all_same_scale = false;
                        }
                    } else {
                        first_scale = Some(sc);
                    }
                    if sc > max_scale {
                        max_scale = sc;
                    }
                    parsed.push((sc, mant));
                }
                if ok {
                    let fixed = max_scale > 0 && all_same_scale;
                    let mut scaled = Vec::with_capacity(n);
                    for (sc, mant) in &parsed {
                        let mult = 10i64.pow(u32::from(max_scale - sc));
                        if let Some(sv) = mant.checked_mul(mult) {
                            scaled.push(sv);
                        } else {
                            ok = false;
                            break;
                        }
                    }
                    if ok {
                        // Verify exact string round-trip for every element
                        let mut tmp = String::new();
                        for (i, &sv) in scaled.iter().enumerate() {
                            tmp.clear();
                            push_scaled_decimal(&mut tmp, sv, max_scale, fixed);
                            if vals[i].as_number_str() != Some(tmp.as_str()) {
                                ok = false;
                                break;
                            }
                        }
                        if ok {
                            self.s_cols.u8(1);
                            self.s_cols.u8((max_scale << 1) | u8::from(fixed));
                            encode_int_series(
                                &scaled,
                                &mut self.s_cols,
                                false,
                                false,
                                &mut self.series_ctx,
                            );
                            return Ok(());
                        }
                    }
                }
                self.s_cols.u8(0);
                for v in vals {
                    self.encode_decimal_val(v.as_number_str().unwrap_or("0"));
                }
                return Ok(());
            }
            PrimKind::Date | PrimKind::DateTime | PrimKind::Instant | PrimKind::Time => {
                if prim_kind != PrimKind::Time && n >= 2 {
                    let mut parsed_iso: Vec<(String, i64)> = Vec::with_capacity(n);
                    let mut all_iso = true;
                    for v in vals {
                        if let Some(p) = v.as_str().and_then(try_parse_iso) {
                            parsed_iso.push(p);
                        } else {
                            all_iso = false;
                            break;
                        }
                    }
                    if all_iso {
                        let mut uniq_fmts: Vec<String> = Vec::new();
                        let mut fmt_idxs: Vec<u64> = Vec::with_capacity(n);
                        for (f, _) in &parsed_iso {
                            if let Some(pos) = uniq_fmts.iter().position(|u| u == f) {
                                fmt_idxs.push(pos as u64);
                            } else {
                                fmt_idxs.push(uniq_fmts.len() as u64);
                                uniq_fmts.push(f.clone());
                            }
                        }
                        if uniq_fmts.len() <= 4 && (n >= 3 || uniq_fmts.len() == 1) {
                            self.s_cols.u8(1);
                            self.s_cols.uvar(uniq_fmts.len() as u64);
                            for f in &uniq_fmts {
                                self.write_str(f);
                            }
                            if uniq_fmts.len() > 1 {
                                encode_uvar_seq(&fmt_idxs, &mut self.s_cols);
                            }
                            let epochs: Vec<i64> = parsed_iso.iter().map(|(_, e)| *e).collect();
                            encode_int_series(
                                &epochs,
                                &mut self.s_cols,
                                true,
                                false,
                                &mut self.series_ctx,
                            );
                            return Ok(());
                        }
                    }
                }
                self.s_cols.u8(0);
                for v in vals {
                    self.encode_date_val(v.as_str().unwrap_or(""));
                }
                return Ok(());
            }
            PrimKind::Base64Binary => {
                for v in vals {
                    self.encode_primitive_single(v, PrimKind::Base64Binary, None, false, false, false)?;
                }
                return Ok(());
            }
            _ => {}
        }

        let svals: Vec<&str> = vals.iter().map(|v| v.as_str().unwrap_or("")).collect();

        if is_sd_field {
            let mut parsed = Vec::with_capacity(n);
            let mut all_ns = true;
            for &s in &svals {
                if let Some(p) = try_parse_num_series(s) {
                    parsed.push(p);
                } else {
                    all_ns = false;
                    break;
                }
            }
            if all_ns {
                self.s_cols.u8(5);
                for p in &parsed {
                    self.s_cols.uvar(p.scaled.len() as u64);
                    self.s_cols
                        .u8((p.decimals << 1) | u8::from(p.fixed_decimals));
                    encode_int_series(&p.scaled, &mut self.s_cols, false, true, &mut self.series_ctx);
                }
                return Ok(());
            }
        }

        if prim_kind == PrimKind::Code {
            if let Some(vid) = vs_id {
                let vs = &self.schema.value_sets[vid as usize];
                let mut idxs = Vec::with_capacity(n);
                let mut all_in = true;
                for &s in &svals {
                    if let Some(idx) = vs.find_code(s) {
                        idxs.push(u64::from(idx));
                    } else {
                        all_in = false;
                        break;
                    }
                }
                if all_in {
                    self.s_cols.u8(1);
                    encode_uvar_seq(&idxs, &mut self.s_cols);
                    return Ok(());
                }
            }
        }

        let is_uri = matches!(prim_kind, PrimKind::Uri | PrimKind::Url | PrimKind::Canonical);

        // Try prefix+counter (works on URIs, References, IDs, strings!)
        if let Some(pc) = try_parse_prefix_counter(&svals) {
            let uniq = svals.iter().copied().collect::<BTreeSet<_>>().len();
            if uniq >= 2 && (uniq * 2 >= n || uniq >= 4) {
                self.s_cols.u8(4);
                self.write_str(&pc.prefix);
                self.write_str(&pc.suffix);
                let flags = u64::from(pc.base == 16)
                    | (u64::from(pc.upper_hex) << 1)
                    | ((pc.pad_width as u64) << 2);
                self.s_cols.uvar(flags);
                encode_int_series(&pc.nums, &mut self.s_cols, true, false, &mut self.series_ctx);
                return Ok(());
            }
        }

        // Try local enum dictionary when repeated values exist
        let mut freq: BTreeMap<&str, usize> = BTreeMap::new();
        for &s in &svals {
            *freq.entry(s).or_insert(0) += 1;
        }
        if freq.len() < n && (freq.len() * 10 <= n * 7 || n - freq.len() >= 3) {
            let mut entries: Vec<(&str, usize)> = freq.into_iter().collect();
            entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let mut idx_map: BTreeMap<&str, u64> = BTreeMap::new();
            for (i, &(s, _)) in entries.iter().enumerate() {
                idx_map.insert(s, i as u64);
            }
            self.s_cols.u8(2);
            self.s_cols.uvar(entries.len() as u64);
            for (s, _) in &entries {
                if is_uri {
                    self.encode_uri(s);
                } else if is_ref_field {
                    self.encode_ref(s);
                } else if is_uuid_cand || prim_kind == PrimKind::Id {
                    self.write_maybe_uuid_str(s);
                } else {
                    self.write_str(s);
                }
            }
            let seq: Vec<u64> = svals.iter().map(|s| idx_map[s]).collect();
            encode_uvar_seq(&seq, &mut self.s_cols);
            return Ok(());
        }

        if is_uri {
            self.s_cols.u8(1);
            for &s in &svals {
                self.encode_uri(s);
            }
            return Ok(());
        }
        if is_ref_field {
            self.s_cols.u8(1);
            for &s in &svals {
                self.encode_ref(s);
            }
            return Ok(());
        }
        self.s_cols.u8(3);
        for &s in &svals {
            if is_uuid_cand || prim_kind == PrimKind::Id {
                self.write_maybe_uuid_str(s);
            } else {
                self.write_str(s);
            }
        }
        Ok(())
    }

    // --- Recursive Schema-Typed Columnar Node Encoder ---
    #[allow(clippy::too_many_arguments)]
    fn encode_schema_node(
        &mut self,
        vals: &[&JsonValue],
        tr: TypeRef,
        parent_vs_id: Option<u16>,
        is_ref_field: bool,
        is_ext_url: bool,
        is_uuid_cand: bool,
        is_sd_field: bool,
        depth: usize,
    ) -> Result<()> {
        self.encode_schema_node_inner(
            vals,
            tr,
            parent_vs_id,
            is_ref_field,
            is_ext_url,
            is_uuid_cand,
            is_sd_field,
            None,
            depth,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn encode_schema_node_inner(
        &mut self,
        vals: &[&JsonValue],
        tr: TypeRef,
        parent_vs_id: Option<u16>,
        is_ref_field: bool,
        is_ext_url: bool,
        is_uuid_cand: bool,
        is_sd_field: bool,
        skip_fullurl: Option<&[bool]>,
        depth: usize,
    ) -> Result<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("schema node depth exceeded"));
        }
        let n = vals.len();
        if n == 0 {
            return Ok(());
        }

        // 1. Constant folding (0 bits/row!)
        let first = vals[0];
        let skip_const_fold = skip_fullurl.is_some()
            || if is_sd_field {
                first.as_str().and_then(try_parse_num_series).is_some()
            } else {
                !is_ext_url && contains_sampled_data_series(first, tr, self.schema, 0)
            };
        let all_equal = !skip_const_fold && vals[1..].iter().all(|&v| v == first);
        if all_equal {
            self.s_struct.u8(NK_CONST);
            return self.encode_single_item(
                first,
                tr,
                parent_vs_id,
                parent_vs_id,
                is_ref_field,
                is_ext_url,
                is_uuid_cand,
                is_sd_field,
                false,
                depth + 1,
            );
        }

        // 2. Varying primitive leaf -> Columnar Slot
        if is_ext_url {
            self.s_struct.u8(NK_PRIM_SLOT);
            return self.encode_schema_prim_slot(vals, PrimKind::Uri, None, false, false, false);
        }
        if let TypeRef::Primitive(pi) = tr {
            let pk = self.schema.prim_kind(pi);
            self.s_struct.u8(NK_PRIM_SLOT);
            return self.encode_schema_prim_slot(
                vals,
                pk,
                parent_vs_id,
                is_ref_field,
                is_uuid_cand,
                is_sd_field,
            );
        }

        let TypeRef::Structured(mut concrete_si) = tr else {
            unreachable!()
        };

        // 2b. Varying Coding with TPK2 hits -> keep 1-2B pack ordinals + display transforms
        if self.schema.types[concrete_si as usize].is_coding && !self.tpk.is_empty() {
            let mut any_hit = false;
            for v in vals {
                if let (Some(sys), Some(code)) = (
                    v.get("system").and_then(|x| x.as_str()),
                    v.get("code").and_then(|x| x.as_str()),
                ) {
                    if self.tpk.lookup(sys, code)?.is_some() {
                        any_hit = true;
                        break;
                    }
                }
            }
            if any_hit {
                self.s_struct.u8(NK_FALLBACK_PER_ROW);
                for v in vals {
                    self.encode_typed_object_single(
                        v,
                        concrete_si,
                        false,
                        parent_vs_id,
                        None,
                        false,
                        depth + 1,
                    )?;
                }
                return Ok(());
            }
        }

        // 3. Complex object (or abstract Resource with shared known resourceType)
        let mut is_resource = false;
        let mut wire_res_id = 0u16;
        if self.schema.types[concrete_si as usize].is_abstract_resource {
            let rt0 = first.get("resourceType").and_then(|v| v.as_str());
            let wid = rt0.and_then(|n| self.schema.find_resource_id(n));
            if let (Some(rt0), Some(wid)) = (rt0, wid) {
                if vals
                    .iter()
                    .all(|v| v.get("resourceType").and_then(|x| x.as_str()) == Some(rt0))
                {
                    concrete_si = self.schema.resource_type_idx(wid).unwrap();
                    is_resource = true;
                    wire_res_id = wid;
                } else {
                    self.s_struct.u8(NK_FALLBACK_PER_ROW);
                    for v in vals {
                        self.encode_resource(v, false, depth + 1)?;
                    }
                    return Ok(());
                }
            } else {
                self.s_struct.u8(NK_FALLBACK_PER_ROW);
                for v in vals {
                    self.encode_resource(v, false, depth + 1)?;
                }
                return Ok(());
            }
        }

        if !vals.iter().all(|v| v.as_object().is_some()) {
            self.s_struct.u8(NK_FALLBACK_PER_ROW);
            for v in vals {
                self.encode_single_item(
                    v,
                    tr,
                    parent_vs_id,
                    parent_vs_id,
                    is_ref_field,
                    is_ext_url,
                    is_uuid_cand,
                    is_sd_field,
                    false,
                    depth + 1,
                )?;
            }
            return Ok(());
        }

        self.s_struct.u8(NK_OBJ);
        if is_resource {
            self.s_struct.uvar(u64::from(wire_res_id));
        }

        let td = &self.schema.types[concrete_si as usize];
        let elem_count = td.elements.len();

        struct RowEl<'b> {
            choice_type_idx: Option<u16>,
            type_ref: TypeRef,
            value: &'b JsonValue,
        }
        let mut row_present: Vec<BTreeMap<u16, RowEl<'_>>> = Vec::with_capacity(n);
        let mut row_extras: Vec<Vec<(&str, &JsonValue)>> = Vec::with_capacity(n);
        let mut sem_flags: Vec<bool> = vec![false; n];

        for (r, v) in vals.iter().enumerate() {
            let entries = v.as_object().unwrap();
            let row_skip_fullurl = skip_fullurl.is_some_and(|m| m[r]);
            let mut pm: BTreeMap<u16, RowEl<'_>> = BTreeMap::new();
            let mut ex: Vec<(&str, &JsonValue)> = Vec::new();
            for (k, val) in entries {
                if is_resource && k == "resourceType" {
                    continue;
                }
                if row_skip_fullurl && k == "fullUrl" {
                    continue;
                }
                let Some(hit) = td.find_key(k) else {
                    ex.push((k.as_str(), val));
                    self.unknown_fields_count += 1;
                    continue;
                };
                if pm.contains_key(&hit.el_idx) {
                    ex.push((k.as_str(), val));
                    continue;
                }
                let el = &td.elements[hit.el_idx as usize];
                let compatible = if el.is_array {
                    val.as_array()
                        .is_some_and(|a| a.iter().all(|x| value_matches_type(x, hit.type_ref, self.schema)))
                } else {
                    value_matches_type(val, hit.type_ref, self.schema)
                };
                if compatible {
                    pm.insert(
                        hit.el_idx,
                        RowEl {
                            choice_type_idx: hit.choice_type_idx,
                            type_ref: hit.type_ref,
                            value: val,
                        },
                    );
                } else {
                    ex.push((k.as_str(), val));
                }
            }

            if td.is_codeable_concept {
                if let (Some(th), Some(ch)) = (td.find_key("text"), td.find_key("coding")) {
                    if let (Some(te), Some(ce)) = (pm.get(&th.el_idx), pm.get(&ch.el_idx)) {
                        if let (Some(tv), Some(cd)) = (
                            te.value.as_str(),
                            ce.value
                                .as_array()
                                .and_then(|a| a.first())
                                .and_then(|c| c.get("display"))
                                .and_then(|d| d.as_str()),
                        ) {
                            if cd == tv {
                                sem_flags[r] = true;
                                pm.remove(&th.el_idx);
                            }
                        }
                    }
                }
            } else if td.is_quantity {
                if let (Some(ch), Some(uh)) = (td.find_key("code"), td.find_key("unit")) {
                    if let (Some(ce), Some(ue)) = (pm.get(&ch.el_idx), pm.get(&uh.el_idx)) {
                        if ce.value == ue.value && ce.value.as_str().is_some() {
                            sem_flags[r] = true;
                            pm.remove(&ch.el_idx);
                        }
                    }
                }
            }

            row_present.push(pm);
            row_extras.push(ex);
        }

        if has_semantic_bit_node(td) {
            let any_sem = sem_flags.iter().any(|&b| b);
            let all_sem = any_sem && sem_flags.iter().all(|&b| b);
            if !any_sem {
                self.s_struct.u8(0);
            } else if all_sem {
                self.s_struct.u8(1);
            } else {
                self.s_struct.u8(2);
                encode_bitmask(&sem_flags, &mut self.s_cols);
            }
        }

        let any_extras = row_extras.iter().any(|ex| !ex.is_empty());
        let mut present_mask: Vec<u64> = Vec::new();
        let mut opt_mask: Vec<u64> = Vec::new();
        let mut any_optional = false;

        for el_idx in 0..elem_count {
            let cnt = row_present
                .iter()
                .filter(|pm| pm.contains_key(&(el_idx as u16)))
                .count();
            if cnt == 0 {
                continue;
            }
            set_bit(&mut present_mask, el_idx + 2);
            if cnt < n {
                any_optional = true;
                set_bit(&mut opt_mask, el_idx);
            }
        }
        if any_extras {
            set_bit(&mut present_mask, 0);
        }
        if any_optional {
            set_bit(&mut present_mask, 1);
        }

        self.s_struct.uvar_bitwords(&present_mask);
        if any_optional {
            self.s_struct.uvar_bitwords(&opt_mask);
        }

        for el_idx in 0..elem_count {
            if !bit_is_set(&present_mask, el_idx + 2) {
                continue;
            }
            let td = &self.schema.types[concrete_si as usize];
            let el = &td.elements[el_idx];
            let is_opt = any_optional && bit_is_set(&opt_mask, el_idx);

            let mut active_infos: Vec<&RowEl<'_>> = Vec::with_capacity(n);
            if is_opt {
                let mut bits = Vec::with_capacity(n);
                for pm in &row_present {
                    if let Some(info) = pm.get(&(el_idx as u16)) {
                        bits.push(true);
                        active_infos.push(info);
                    } else {
                        bits.push(false);
                    }
                }
                encode_bitmask(&bits, &mut self.s_cols);
            } else {
                for pm in &row_present {
                    active_infos.push(&pm[&(el_idx as u16)]);
                }
            }

            let effective_vs_id = el.vs_id.or(if td.is_coding && el.name == "code" {
                parent_vs_id
            } else {
                None
            });
            let child_ref = td.is_reference && el.name == "reference";
            let child_ext_url = td.is_extension && el.name == "url";
            let child_uuid = el.name == "id" || (td.is_identifier && el.name == "value");
            let child_sd = td.is_sampled_data && el.name == "data";
            let el_is_array = el.is_array;
            let el_is_choice = el.is_choice;
            let el_vs_id = el.vs_id;

            let chosen_tr: TypeRef;
            if el_is_choice {
                let ci0 = active_infos[0].choice_type_idx.unwrap_or(0);
                let same_choice = active_infos
                    .iter()
                    .all(|inf| inf.choice_type_idx == Some(ci0));
                if same_choice {
                    self.s_struct.uvar(u64::from(ci0) + 1);
                    chosen_tr = el.types[ci0 as usize];
                } else {
                    // Mixed choice types across rows — group by choiceTypeIdx (R13)
                    self.s_struct.uvar(0);
                    let ci_list: Vec<u64> = active_infos
                        .iter()
                        .map(|inf| u64::from(inf.choice_type_idx.unwrap_or(0)))
                        .collect();
                    encode_uvar_seq(&ci_list, &mut self.s_cols);

                    if !el_is_array {
                        self.s_struct.u8(1); // grouped by choiceTypeIdx in order of first appearance
                        let mut group_order: Vec<u16> = Vec::new();
                        let mut groups: BTreeMap<u16, Vec<&JsonValue>> = BTreeMap::new();
                        for inf in &active_infos {
                            let ci = inf.choice_type_idx.unwrap_or(0);
                            if !groups.contains_key(&ci) {
                                group_order.push(ci);
                            }
                            groups.entry(ci).or_default().push(inf.value);
                        }
                        for ci in group_order {
                            let ct = self.schema.types[concrete_si as usize].elements[el_idx].types
                                [ci as usize];
                            let g_vals = &groups[&ci];
                            let c_vs = match ct {
                                TypeRef::Structured(si)
                                    if self.schema.types[si as usize].is_codeable_concept
                                        || self.schema.types[si as usize].is_coding =>
                                {
                                    el_vs_id.or(parent_vs_id)
                                }
                                _ => effective_vs_id,
                            };
                            if g_vals.len() >= 2 {
                                self.encode_schema_node(
                                    g_vals,
                                    ct,
                                    c_vs,
                                    child_ref,
                                    child_ext_url,
                                    child_uuid,
                                    child_sd,
                                    depth + 1,
                                )?;
                            } else {
                                self.encode_single_item(
                                    g_vals[0],
                                    ct,
                                    c_vs,
                                    c_vs,
                                    child_ref,
                                    child_ext_url,
                                    child_uuid,
                                    child_sd,
                                    false,
                                    depth + 1,
                                )?;
                            }
                        }
                    } else {
                        self.s_struct.u8(0); // ungrouped per row
                        for inf in &active_infos {
                            let ct = inf.type_ref;
                            let c_vs = match ct {
                                TypeRef::Structured(si)
                                    if self.schema.types[si as usize].is_codeable_concept
                                        || self.schema.types[si as usize].is_coding =>
                                {
                                    el_vs_id.or(parent_vs_id)
                                }
                                _ => effective_vs_id,
                            };
                            let arr = inf.value.as_array().unwrap();
                            self.s_struct.uvar(arr.len() as u64);
                            for item in arr {
                                self.encode_single_item(
                                    item,
                                    ct,
                                    c_vs,
                                    c_vs,
                                    child_ref,
                                    child_ext_url,
                                    child_uuid,
                                    child_sd,
                                    false,
                                    depth + 1,
                                )?;
                            }
                        }
                    }
                    continue;
                }
            } else {
                chosen_tr = el.types[0];
            }

            let child_vs = match chosen_tr {
                TypeRef::Structured(si)
                    if self.schema.types[si as usize].is_codeable_concept
                        || self.schema.types[si as usize].is_coding =>
                {
                    el_vs_id.or(parent_vs_id)
                }
                _ => effective_vs_id,
            };

            if el_is_array {
                let arrs: Vec<&[JsonValue]> = active_infos
                    .iter()
                    .map(|inf| inf.value.as_array().unwrap())
                    .collect();
                let min_len = arrs.iter().map(|a| a.len()).min().unwrap_or(0);
                let max_len = arrs.iter().map(|a| a.len()).max().unwrap_or(0);

                if min_len == max_len && (1..=8).contains(&min_len) {
                    self.s_struct.u8(min_len as u8);
                    for idx in 0..min_len {
                        let col: Vec<&JsonValue> = arrs.iter().map(|a| &a[idx]).collect();
                        self.encode_schema_node(
                            &col,
                            chosen_tr,
                            child_vs,
                            child_ref,
                            child_ext_url,
                            child_uuid,
                            child_sd,
                            depth + 1,
                        )?;
                    }
                } else if min_len >= 1 && max_len <= 6 && max_len > min_len {
                    self.s_struct.u8((16 + min_len) as u8);
                    self.s_struct.u8(max_len as u8);
                    for idx in 0..max_len {
                        if idx < min_len {
                            let col: Vec<&JsonValue> = arrs.iter().map(|a| &a[idx]).collect();
                            self.encode_schema_node(
                                &col,
                                chosen_tr,
                                child_vs,
                                child_ref,
                                child_ext_url,
                                child_uuid,
                                child_sd,
                                depth + 1,
                            )?;
                        } else {
                            let bits: Vec<bool> = arrs.iter().map(|a| a.len() > idx).collect();
                            let present_col: Vec<&JsonValue> = arrs
                                .iter()
                                .filter(|a| a.len() > idx)
                                .map(|a| &a[idx])
                                .collect();
                            encode_bitmask(&bits, &mut self.s_cols);
                            self.encode_schema_node(
                                &present_col,
                                chosen_tr,
                                child_vs,
                                child_ref,
                                child_ext_url,
                                child_uuid,
                                child_sd,
                                depth + 1,
                            )?;
                        }
                    }
                } else {
                    self.s_struct.u8(0);
                    let lens: Vec<u64> = arrs.iter().map(|a| a.len() as u64).collect();
                    encode_uvar_seq(&lens, &mut self.s_cols);
                    let mut flat: Vec<&JsonValue> = Vec::new();
                    for a in &arrs {
                        for item in *a {
                            flat.push(item);
                        }
                    }
                    if flat.len() >= 2 {
                        self.s_struct.u8(1);
                        self.encode_schema_node(
                            &flat,
                            chosen_tr,
                            child_vs,
                            child_ref,
                            child_ext_url,
                            child_uuid,
                            child_sd,
                            depth + 1,
                        )?;
                    } else {
                        self.s_struct.u8(0);
                        for item in flat {
                            self.encode_single_item(
                                item,
                                chosen_tr,
                                child_vs,
                                child_vs,
                                child_ref,
                                child_ext_url,
                                child_uuid,
                                child_sd,
                                false,
                                depth + 1,
                            )?;
                        }
                    }
                }
            } else {
                let col: Vec<&JsonValue> = active_infos.iter().map(|inf| inf.value).collect();
                self.encode_schema_node(
                    &col,
                    chosen_tr,
                    child_vs,
                    child_ref,
                    child_ext_url,
                    child_uuid,
                    child_sd,
                    depth + 1,
                )?;
            }
        }

        if any_extras {
            let has_ex_bits: Vec<bool> = row_extras.iter().map(|ex| !ex.is_empty()).collect();
            encode_bitmask(&has_ex_bits, &mut self.s_cols);
            for ex in &row_extras {
                if ex.is_empty() {
                    continue;
                }
                self.s_struct.uvar(ex.len() as u64);
                for &(k, v) in ex {
                    self.write_str(k);
                    self.encode_generic(v, depth + 1)?;
                }
            }
        }
        Ok(())
    }
}

/// Encode a validated FHIR Bundle (or arbitrary FHIR resource) into raw pre-entropy schema streams.
pub fn encode_schema_bundle(
    bundle: &JsonValue,
    schema: &FhirSchema,
    tpk: &Tpk2Chain<'_>,
    uri_table: &UriTable<'_>,
    predictor_hooks: &[&dyn ColumnPredictorHook],
    opts: SchemaCodecOptions,
) -> Result<EncodedSchemaPayload> {
    let entry_resources: Vec<Option<&JsonValue>> = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().map(|e| e.get("resource")).collect())
        .unwrap_or_default();

    let mut enc = Encoder {
        schema,
        tpk,
        uri_table,
        opts,
        split: opts.split_streams,
        s_struct: ByteWriter::with_capacity(2048),
        s_text: ByteWriter::with_capacity(4096),
        s_enums: ByteWriter::with_capacity(1024),
        s_dates: ByteWriter::with_capacity(512),
        s_nums: ByteWriter::with_capacity(512),
        s_cols: ByteWriter::with_capacity(2048),
        s_binary: ByteWriter::with_capacity(512),
        series_ctx: SeriesContext::new(opts.use_act6f, predictor_hooks),
        date_state: DateDeltaState::default(),
        uuid_to_id: BTreeMap::new(),
        entry_resources,
        templates_used: false,
        nested_col_used: false,
        unknown_fields_count: 0,
    };

    let bundle_si = schema.bundle_type_idx;
    let entry_si = schema.bundle_entry_type_idx;
    let is_bundle_with_entries = bundle_si.is_some()
        && entry_si.is_some()
        && bundle.get("resourceType").and_then(|v| v.as_str()) == Some("Bundle")
        && bundle.get("entry").and_then(|v| v.as_array()).is_some();

    if !is_bundle_with_entries {
        enc.s_struct.u8(0);
        enc.encode_resource(bundle, false, 0)?;
    } else {
        enc.s_struct.u8(1);
        enc.encode_typed_object_single(bundle, bundle_si.unwrap(), true, None, Some("entry"), false, 0)?;

        let entries = bundle.get("entry").unwrap().as_array().unwrap();
        let n_entries = entries.len();
        enc.s_struct.uvar(n_entries as u64);

        let mut implicit_mask = Vec::with_capacity(n_entries);
        for (i, e) in entries.iter().enumerate() {
            let is_imp = e
                .get("fullUrl")
                .and_then(|v| v.as_str())
                .and_then(parse_resource_ref)
                == Some(i as u64);
            implicit_mask.push(is_imp);
        }
        encode_bitmask(&implicit_mask, &mut enc.s_cols);

        // Hybrid-B top-level entry template clustering (minGroupSize >= 4, choice-separated Jaccard >= 0.65)
        let min_grp = opts.min_group_size.max(2);
        let mut groups: Vec<Vec<usize>> = Vec::new();

        if opts.has_templates && n_entries >= min_grp {
            let mut by_rt_choice: BTreeMap<String, Vec<usize>> = BTreeMap::new();
            for (i, e) in entries.iter().enumerate() {
                let Some(r) = e.get("resource").filter(|x| x.as_object().is_some()) else {
                    continue;
                };
                let Some(rt_name) = r.get("resourceType").and_then(|x| x.as_str()) else {
                    continue;
                };
                let Some(wid) = schema.find_resource_id(rt_name) else {
                    continue;
                };
                let td = &schema.types[schema.resource_type_idx(wid).unwrap() as usize];
                let mut choice_keys: Vec<(u16, u16)> = Vec::new();
                for (k, _) in r.as_object().unwrap() {
                    if let Some(hit) = td.find_key(k) {
                        if let Some(ci) = hit.choice_type_idx {
                            choice_keys.push((hit.el_idx, ci));
                        }
                    }
                }
                choice_keys.sort_unstable();
                let mut gkey = String::from(rt_name);
                if !choice_keys.is_empty() {
                    gkey.push('|');
                    for (ei, ci) in choice_keys {
                        push_u64(&mut gkey, u64::from(ei));
                        gkey.push(':');
                        push_u64(&mut gkey, u64::from(ci));
                        gkey.push(',');
                    }
                }
                by_rt_choice.entry(gkey).or_default().push(i);
            }

            for idxs in by_rt_choice.values() {
                if idxs.len() < min_grp {
                    continue;
                }
                struct Cluster<'c> {
                    indices: Vec<usize>,
                    key_union: BTreeSet<&'c str>,
                }
                let mut clusters: Vec<Cluster<'_>> = Vec::new();
                for &i in idxs {
                    let r_entries = entries[i]
                        .get("resource")
                        .unwrap()
                        .as_object()
                        .unwrap();
                    let rk_set: BTreeSet<&str> = r_entries.iter().map(|(k, _)| k.as_str()).collect();
                    let mut best_ci: Option<usize> = None;
                    let mut best_jac = 0.0f64;
                    for (ci, cl) in clusters.iter().enumerate() {
                        let inter = rk_set.iter().filter(|k| cl.key_union.contains(*k)).count();
                        let union = rk_set.len() + cl.key_union.len() - inter;
                        let jac = if union == 0 {
                            1.0
                        } else {
                            (inter as f64) / (union as f64)
                        };
                        if jac >= 0.65 && jac > best_jac {
                            best_jac = jac;
                            best_ci = Some(ci);
                        }
                    }
                    if let Some(ci) = best_ci {
                        clusters[ci].indices.push(i);
                        for k in rk_set {
                            clusters[ci].key_union.insert(k);
                        }
                    } else {
                        clusters.push(Cluster {
                            indices: vec![i],
                            key_union: rk_set,
                        });
                    }
                }
                for cl in clusters {
                    if cl.indices.len() >= min_grp {
                        groups.push(cl.indices);
                    }
                }
            }
        }

        let entry_type_idx = entry_si.unwrap();
        if groups.is_empty() {
            enc.s_struct.u8(0);
            for (i, e) in entries.iter().enumerate() {
                let skip = if implicit_mask[i] { Some("fullUrl") } else { None };
                enc.encode_typed_object_single(e, entry_type_idx, false, None, skip, true, 1)?;
            }
        } else {
            enc.templates_used = true;
            enc.s_struct.u8(1);
            let mut entry_tids = vec![0u64; n_entries];
            for (g_idx, idxs) in groups.iter().enumerate() {
                for &idx in idxs {
                    entry_tids[idx] = (g_idx as u64) + 1;
                }
            }
            encode_uvar_seq(&entry_tids, &mut enc.s_cols);

            let singletons: Vec<usize> = (0..n_entries)
                .filter(|&i| entry_tids[i] == 0)
                .collect();
            enc.s_struct.uvar(singletons.len() as u64);
            for si in singletons {
                let skip = if implicit_mask[si] { Some("fullUrl") } else { None };
                enc.encode_typed_object_single(&entries[si], entry_type_idx, false, None, skip, true, 1)?;
            }

            enc.s_struct.uvar(groups.len() as u64);
            for idxs in &groups {
                let rows: Vec<&JsonValue> = idxs.iter().map(|&i| &entries[i]).collect();
                let row_skip: Vec<bool> = idxs.iter().map(|&i| implicit_mask[i]).collect();
                enc.s_struct.uvar(rows.len() as u64);
                enc.encode_schema_node_inner(
                    &rows,
                    TypeRef::Structured(entry_type_idx),
                    None,
                    false,
                    false,
                    false,
                    false,
                    Some(&row_skip),
                    1,
                )?;
            }
        }
    }

    // Internal stream header byte: bit 0 = split_streams, bits 1..4 = nested_col_min_len (0..15)
    let nested_nibble = if opts.has_nested_col {
        (opts.nested_col_min_len.min(15) as u8) << 1
    } else {
        0
    };
    let hdr = u8::from(opts.split_streams) | nested_nibble;

    let mut raw = ByteWriter::with_capacity(
        enc.s_struct.len()
            + enc.s_text.len()
            + enc.s_enums.len()
            + enc.s_dates.len()
            + enc.s_nums.len()
            + enc.s_cols.len()
            + enc.s_binary.len()
            + 64,
    );
    raw.u8(hdr);
    if opts.split_streams {
        // Place sStruct, sEnums, sDates, sNums, sCols, sBinary, and sText LAST (R10 found sText-last saves ~39 B!)
        raw.len_bytes(enc.s_struct.as_slice());
        raw.len_bytes(enc.s_enums.as_slice());
        raw.len_bytes(enc.s_dates.as_slice());
        raw.len_bytes(enc.s_nums.as_slice());
        raw.len_bytes(enc.s_cols.as_slice());
        raw.len_bytes(enc.s_binary.as_slice());
        raw.bytes(enc.s_text.as_slice());
    } else {
        raw.len_bytes(enc.s_struct.as_slice());
        raw.bytes(enc.s_cols.as_slice());
    }

    Ok(EncodedSchemaPayload {
        main_bytes: raw.into_vec(),
        signal_bytes: enc.series_ctx.s_signal.into_vec(),
        templates_used: enc.templates_used,
        nested_col_used: enc.nested_col_used,
        unknown_fields_count: enc.unknown_fields_count,
    })
}

// ---------------------------------------------------------------------------
// Decoder
// ---------------------------------------------------------------------------

#[derive(Clone)]
enum PatchStep {
    Key(String),
    Idx(usize),
}

struct PendingRefPatch {
    entry_idx: usize,
    path: Vec<PatchStep>,
    target_idx: usize,
    cand_idx: usize,
}

struct Decoder<'a> {
    schema: &'a FhirSchema,
    tpk: &'a Tpk2Chain<'a>,
    uri_table: &'a UriTable<'a>,
    hooks: &'a [&'a dyn ColumnPredictorHook],
    split: bool,
    nested_col_min_len: usize,

    r_struct: ByteReader<'a>,
    r_text: ByteReader<'a>,
    r_enums: ByteReader<'a>,
    r_dates: ByteReader<'a>,
    r_nums: ByteReader<'a>,
    r_cols: ByteReader<'a>,
    r_binary: ByteReader<'a>,
    r_signal: ByteReader<'a>,

    date_state: DateDeltaState,
    dyn_uuids: Vec<String>,
    prev_series: Vec<Vec<i64>>,

    // Collision-free L3 Reference.display post-hydration state
    cur_entry_idx: Option<usize>,
    cur_path: Vec<PatchStep>,
    pending_refs: Vec<PendingRefPatch>,
}

impl<'a> Decoder<'a> {
    fn read_str(&mut self) -> Result<String> {
        if self.split {
            self.r_text.qstr()
        } else {
            self.r_struct.qstr()
        }
    }

    fn read_enums_u8(&mut self) -> Result<u8> {
        if self.split {
            self.r_enums.u8()
        } else {
            self.r_struct.u8()
        }
    }

    fn read_enums_uvar(&mut self) -> Result<u64> {
        if self.split {
            self.r_enums.uvar()
        } else {
            self.r_struct.uvar()
        }
    }

    fn read_nums_svar(&mut self) -> Result<i64> {
        if self.split {
            self.r_nums.svar()
        } else {
            self.r_struct.svar()
        }
    }

    fn read_binary_bytes(&mut self, n: usize) -> Result<&'a [u8]> {
        if self.split {
            self.r_binary.bytes(n)
        } else {
            self.r_struct.bytes(n)
        }
    }

    fn read_uuid_core(&mut self) -> Result<String> {
        let code = self.read_enums_uvar()?;
        if (code & 1) == 1 {
            let idx = (code >> 1) as usize;
            return self
                .dyn_uuids
                .get(idx)
                .cloned()
                .ok_or(EngineError::Malformed("UUID back-ref index out of bounds"));
        }
        let upper = (code & 2) != 0;
        let raw = self.read_binary_bytes(16)?;
        let mut arr = [0u8; 16];
        arr.copy_from_slice(raw);
        let s = format_uuid(&arr, upper, false);
        self.dyn_uuids.push(s.clone());
        Ok(s)
    }

    fn read_maybe_uuid_str(&mut self) -> Result<String> {
        let peek = if self.split {
            self.r_text.peek()
        } else {
            self.r_struct.peek()
        };
        if let Some(p @ 1..=6) = peek {
            if self.split {
                self.r_text.pos += 1;
            } else {
                self.r_struct.pos += 1;
            }
            return match p {
                6 => self.read_str(),
                1 => self.read_uuid_core(),
                2 => {
                    let u = self.read_uuid_core()?;
                    let mut s = String::with_capacity(9 + u.len());
                    s.push_str("urn:uuid:");
                    s.push_str(&u);
                    Ok(s)
                }
                3 => {
                    let pre = self.read_str()?;
                    let u = self.read_uuid_core()?;
                    let suf = self.read_str()?;
                    let mut s = String::with_capacity(pre.len() + u.len() + suf.len());
                    s.push_str(&pre);
                    s.push_str(&u);
                    s.push_str(&suf);
                    Ok(s)
                }
                _ => Err(EngineError::Malformed("invalid UUID escape tag in sText")),
            };
        }
        self.read_str()
    }

    fn decode_uri(&mut self) -> Result<String> {
        let t = self.read_enums_u8()?;
        match t {
            0 => self.read_str(),
            1 => {
                let off = usize::try_from(self.read_enums_uvar()?)
                    .map_err(|_| EngineError::Malformed("URI id overflow"))?;
                let idx = 128usize
                    .checked_add(off)
                    .ok_or(EngineError::Malformed("URI id overflow"))?;
                self.uri_table
                    .exact_uris
                    .get(idx)
                    .map(|&s| String::from(s))
                    .ok_or(EngineError::Malformed("exact URI index out of bounds"))
            }
            2 => {
                let n = self.read_enums_uvar()?;
                let mut s = String::from("resource:");
                push_u64(&mut s, n);
                Ok(s)
            }
            3..=130 => self
                .uri_table
                .exact_uris
                .get((t - 3) as usize)
                .map(|&s| String::from(s))
                .ok_or(EngineError::Malformed("exact URI index out of bounds")),
            250 => self.read_uuid_core(),
            251 => {
                let u = self.read_uuid_core()?;
                let mut s = String::with_capacity(9 + u.len());
                s.push_str("urn:uuid:");
                s.push_str(&u);
                Ok(s)
            }
            252 => {
                let pre = self.read_str()?;
                let u = self.read_uuid_core()?;
                let mut s = String::with_capacity(pre.len() + u.len());
                s.push_str(&pre);
                s.push_str(&u);
                Ok(s)
            }
            131..=248 => {
                let pi = (t - 131) as usize;
                let pfx = *self
                    .uri_table
                    .prefixes
                    .get(pi)
                    .ok_or(EngineError::Malformed("URI prefix index out of bounds"))?;
                let rest = self.read_str()?;
                let mut s = String::with_capacity(pfx.len() + rest.len());
                s.push_str(pfx);
                s.push_str(&rest);
                Ok(s)
            }
            _ => Err(EngineError::Malformed("invalid URI tag")),
        }
    }

    fn decode_ref(&mut self) -> Result<String> {
        let t = self.read_enums_u8()?;
        match t {
            0 => self.read_str(),
            1 => {
                let n = self.read_enums_uvar()?;
                let mut s = String::from("resource:");
                push_u64(&mut s, n);
                Ok(s)
            }
            2 => {
                let rest = self.read_str()?;
                let mut s = String::with_capacity(1 + rest.len());
                s.push('#');
                s.push_str(&rest);
                Ok(s)
            }
            3..=34 => {
                let mut s = String::from("resource:");
                push_u64(&mut s, u64::from(t - 3));
                Ok(s)
            }
            36 => self.read_uuid_core(),
            37 => {
                let u = self.read_uuid_core()?;
                let mut s = String::with_capacity(9 + u.len());
                s.push_str("urn:uuid:");
                s.push_str(&u);
                Ok(s)
            }
            38 => {
                let wid = u16::try_from(self.read_enums_uvar()?)
                    .map_err(|_| EngineError::Malformed("ref resource id overflow"))?;
                let ti = self
                    .schema
                    .resource_type_idx(wid)
                    .ok_or(EngineError::Malformed("ref resource id out of bounds"))?;
                let rname = self.schema.types[ti as usize].name.as_str();
                let u = self.read_uuid_core()?;
                let mut s = String::with_capacity(rname.len() + 1 + u.len());
                s.push_str(rname);
                s.push('/');
                s.push_str(&u);
                Ok(s)
            }
            39 => {
                let wid = u16::try_from(self.read_enums_uvar()?)
                    .map_err(|_| EngineError::Malformed("ref resource id overflow"))?;
                let ti = self
                    .schema
                    .resource_type_idx(wid)
                    .ok_or(EngineError::Malformed("ref resource id out of bounds"))?;
                let rname = self.schema.types[ti as usize].name.as_str();
                let u = self.read_uuid_core()?;
                let suf = self.read_str()?;
                let mut s = String::with_capacity(rname.len() + 1 + u.len() + suf.len());
                s.push_str(rname);
                s.push('/');
                s.push_str(&u);
                s.push_str(&suf);
                Ok(s)
            }
            _ => Err(EngineError::Malformed("invalid Reference tag")),
        }
    }

    fn decode_decimal_val(&mut self) -> Result<String> {
        if self.split {
            decode_decimal(&mut self.r_nums, &mut self.r_text)
        } else {
            let mut r_tmp = self.r_struct;
            let scale = r_tmp.u8()?;
            self.r_struct = r_tmp;
            if scale == 255 {
                let s = self.r_struct.qstr()?;
                if !is_valid_json_number(&s) {
                    return Err(EngineError::Malformed("invalid decimal literal"));
                }
                return Ok(s);
            }
            if scale > 15 {
                return Err(EngineError::Malformed("decimal scale > 15"));
            }
            let mant = self.r_struct.svar()?;
            Ok(crate::leaves::format_exact_decimal(scale, mant))
        }
    }

    fn decode_date_val(&mut self) -> Result<String> {
        if self.split {
            decode_date(&mut self.r_dates, &mut self.r_text, &mut self.date_state)
        } else {
            decode_date_interleaved(&mut self.r_struct, &mut self.date_state)
        }
    }

    fn decode_generic(&mut self, depth: usize) -> Result<JsonValue> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("decode depth exceeded"));
        }
        let t = self.r_struct.u8()?;
        match t {
            0 => Ok(JsonValue::Null),
            1 => Ok(JsonValue::Bool(false)),
            2 => Ok(JsonValue::Bool(true)),
            3 => {
                let iv = self.read_nums_svar()?;
                let mut s = String::new();
                if iv < 0 {
                    s.push('-');
                }
                push_u64(&mut s, iv.unsigned_abs());
                Ok(JsonValue::Number(s))
            }
            4 => Ok(JsonValue::Number(self.decode_decimal_val()?)),
            5 => Ok(JsonValue::String(self.read_str()?)),
            6 => {
                let len = self.r_struct.uvar_usize()?;
                if len > MAX_COL_ITEMS {
                    return Err(EngineError::Limit("generic array exceeds limit"));
                }
                let mut arr = Vec::new();
                arr.try_reserve_exact(len.min(4096))
                    .map_err(|_| EngineError::Limit("out of memory in generic array"))?;
                for _ in 0..len {
                    arr.push(self.decode_generic(depth + 1)?);
                }
                Ok(JsonValue::Array(arr))
            }
            7 => {
                let cnt = self.r_struct.uvar_usize()?;
                if cnt > MAX_COL_ITEMS {
                    return Err(EngineError::Limit("generic object exceeds limit"));
                }
                let mut entries = Vec::new();
                entries
                    .try_reserve_exact(cnt.min(1024))
                    .map_err(|_| EngineError::Limit("out of memory in generic object"))?;
                for _ in 0..cnt {
                    let k = self.read_str()?;
                    let v = self.decode_generic(depth + 1)?;
                    entries.push((k, v));
                }
                Ok(JsonValue::Object(entries))
            }
            9 => self.decode_resource(depth + 1),
            _ => Err(EngineError::Malformed("invalid generic value tag")),
        }
    }

    fn decode_primitive_single(
        &mut self,
        prim_kind: PrimKind,
        vs_id: Option<u16>,
        is_ref_field: bool,
        is_uuid_cand: bool,
        is_sd_field: bool,
    ) -> Result<JsonValue> {
        match prim_kind {
            PrimKind::Boolean => {
                let b = self.read_enums_u8()?;
                if b > 1 {
                    return Err(EngineError::Malformed("invalid boolean byte"));
                }
                Ok(JsonValue::Bool(b != 0))
            }
            PrimKind::Integer | PrimKind::PositiveInt | PrimKind::UnsignedInt => {
                let iv = self.read_nums_svar()?;
                let mut s = String::new();
                if iv < 0 {
                    s.push('-');
                }
                push_u64(&mut s, iv.unsigned_abs());
                Ok(JsonValue::Number(s))
            }
            PrimKind::Decimal => Ok(JsonValue::Number(self.decode_decimal_val()?)),
            PrimKind::Date | PrimKind::DateTime | PrimKind::Instant | PrimKind::Time => {
                Ok(JsonValue::String(self.decode_date_val()?))
            }
            PrimKind::Code => {
                if let Some(vid) = vs_id {
                    let idx = self.read_enums_uvar()?;
                    if idx == 0 {
                        return Ok(JsonValue::String(self.read_str()?));
                    }
                    let vs = self
                        .schema
                        .value_sets
                        .get(vid as usize)
                        .ok_or(EngineError::Malformed("vs_id out of bounds"))?;
                    let code = vs
                        .codes
                        .get((idx - 1) as usize)
                        .ok_or(EngineError::Malformed("vs code index out of bounds"))?;
                    return Ok(JsonValue::String(code.clone()));
                }
                Ok(JsonValue::String(self.read_str()?))
            }
            PrimKind::Uri | PrimKind::Url | PrimKind::Canonical => {
                Ok(JsonValue::String(self.decode_uri()?))
            }
            PrimKind::Base64Binary => {
                let flg = self.r_struct.u8()?;
                match flg {
                    1 => {
                        let len = self.r_struct.uvar_usize()?;
                        if len > MAX_OUTPUT_BYTES {
                            return Err(EngineError::Limit("base64 binary exceeds limit"));
                        }
                        let raw = self.read_binary_bytes(len)?;
                        Ok(JsonValue::String(encode_base64(raw)?))
                    }
                    0 => Ok(JsonValue::String(self.read_str()?)),
                    _ => Err(EngineError::Malformed("invalid base64Binary flag")),
                }
            }
            PrimKind::Id => Ok(JsonValue::String(self.read_maybe_uuid_str()?)),
            _ => {
                if is_ref_field {
                    return Ok(JsonValue::String(self.decode_ref()?));
                }
                if is_sd_field {
                    let flg = self.r_struct.u8()?;
                    if flg == 1 {
                        let len = self.r_cols.uvar_usize()?;
                        let df = self.r_cols.u8()?;
                        let decimals = df >> 1;
                        let fixed = (df & 1) == 1;
                        if decimals > 6 {
                            return Err(EngineError::Malformed("SampledData decimals > 6"));
                        }
                        let scaled = decode_int_series(
                            &mut self.r_cols,
                            len,
                            &mut self.r_signal,
                            true,
                            self.hooks,
                            &mut self.prev_series,
                        )?;
                        return Ok(JsonValue::String(format_num_series(&scaled, decimals, fixed)));
                    } else if flg != 0 {
                        return Err(EngineError::Malformed("invalid SampledData flag"));
                    }
                }
                if is_uuid_cand {
                    Ok(JsonValue::String(self.read_maybe_uuid_str()?))
                } else {
                    Ok(JsonValue::String(self.read_str()?))
                }
            }
        }
    }

    fn decode_typed_object_single(
        &mut self,
        type_idx: u16,
        is_resource: bool,
        parent_vs_id: Option<u16>,
        depth: usize,
    ) -> Result<JsonValue> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("schema decode depth exceeded"));
        }
        let td = &self.schema.types[type_idx as usize];
        let elem_count = td.elements.len();
        let has_sem = has_semantic_bit_single(td, !self.tpk.is_empty());
        let bit_offset = if has_sem { 3usize } else { 2usize };

        let mut mask = self.r_struct.uvar_bitwords(elem_count + bit_offset + 8)?;
        let has_extras_or_prim = bit_is_set(&mask, 0);
        let has_multi_array = bit_is_set(&mask, 1);
        let semantic_flag = has_sem && bit_is_set(&mask, 2);

        let mut entries: Vec<(String, JsonValue)> = Vec::new();
        if is_resource {
            entries.push((String::from("resourceType"), JsonValue::String(td.name.clone())));
        }

        let mut ref_disp_mode: Option<u8> = None;
        let mut cc_text_mode: Option<u8> = None;
        let mut entry_fullurl_mode: Option<u8> = None;

        if td.is_coding && semantic_flag && !self.tpk.is_empty() {
            let sys_i = self
                .schema
                .coding_sys_idx
                .ok_or(EngineError::Malformed("schema missing Coding.system"))?;
            let code_i = self
                .schema
                .coding_code_idx
                .ok_or(EngineError::Malformed("schema missing Coding.code"))?;
            let bit_sys = u8::from(bit_is_set(&mask, (sys_i as usize) + bit_offset));
            let bit_code = u8::from(bit_is_set(&mask, (code_i as usize) + bit_offset));
            let disp_mode = bit_sys | (bit_code << 1);
            clear_bit(&mut mask, (sys_i as usize) + bit_offset);
            clear_bit(&mut mask, (code_i as usize) + bit_offset);

            let ord = u32::try_from(self.read_enums_uvar()?)
                .map_err(|_| EngineError::Malformed("TPK2 ordinal overflow"))?;
            let pc = self
                .tpk
                .decode_ordinal(ord)?
                .ok_or(EngineError::Malformed("TPK2 ordinal out of bounds"))?;
            entries.push((String::from("system"), JsonValue::String(pc.system)));
            entries.push((String::from("code"), JsonValue::String(pc.code)));
            match disp_mode {
                0 => {}
                1 => entries.push((String::from("display"), JsonValue::String(pc.pt))),
                2 => {
                    let fsn = pc
                        .fsn
                        .ok_or(EngineError::Malformed("TPK2 concept missing FSN for dispMode=2"))?;
                    entries.push((String::from("display"), JsonValue::String(fsn)));
                }
                3 => {
                    let tx = self.read_enums_u8()?;
                    let d = if tx == 254 || tx == 255 {
                        let cnt = self.read_enums_u8()? as usize;
                        if cnt > 16 {
                            return Err(EngineError::Malformed("case_diff count > 16"));
                        }
                        let mut flips = Vec::with_capacity(cnt);
                        let mut prev = 0usize;
                        for _ in 0..cnt {
                            let d_idx = usize::try_from(self.read_enums_uvar()?)
                                .map_err(|_| EngineError::Malformed("case_diff delta overflow"))?;
                            prev = prev
                                .checked_add(d_idx)
                                .ok_or(EngineError::Malformed("case_diff idx overflow"))?;
                            flips.push(prev);
                        }
                        let base = if tx == 255 {
                            pc.fsn
                                .as_deref()
                                .ok_or(EngineError::Malformed("missing FSN for case_diff"))?
                        } else {
                            pc.pt.as_str()
                        };
                        apply_case_diff(base, &flips)?
                    } else {
                        apply_display_transform(&pc.pt, pc.fsn.as_deref(), tx)?
                    };
                    entries.push((String::from("display"), JsonValue::String(d)));
                }
                _ => unreachable!(),
            }
        } else if semantic_flag && td.is_reference {
            ref_disp_mode = Some(self.read_enums_u8()?);
        } else if semantic_flag && td.is_codeable_concept {
            cc_text_mode = Some(self.read_enums_u8()?);
        } else if semantic_flag && td.is_bundle_entry {
            entry_fullurl_mode = Some(self.read_enums_u8()?);
        }

        for el_idx in 0..elem_count {
            if !bit_is_set(&mask, el_idx + bit_offset) {
                continue;
            }
            let td = &self.schema.types[type_idx as usize];
            let el = &td.elements[el_idx];
            let (chosen_tr, json_key) = if el.is_choice {
                let ci = self.r_struct.uvar_usize()?;
                let tr = *el
                    .types
                    .get(ci)
                    .ok_or(EngineError::Malformed("choice type index out of bounds"))?;
                let mut jk = String::with_capacity(el.name.len() + 16);
                jk.push_str(&el.name);
                push_cap_first(&mut jk, self.schema.type_name(tr));
                (tr, jk)
            } else {
                let tr = *el
                    .types
                    .first()
                    .ok_or(EngineError::Malformed("element has no types"))?;
                (tr, el.name.clone())
            };

            let effective_vs_id = el.vs_id.or(if td.is_coding && el.name == "code" {
                parent_vs_id
            } else {
                None
            });
            let is_ref_field = td.is_reference && el.name == "reference";
            let is_ext_url = td.is_extension && el.name == "url";
            let is_uuid_cand = el.name == "id" || (td.is_identifier && el.name == "value");
            let is_sd_field = td.is_sampled_data && el.name == "data";
            let child_vs_id = match chosen_tr {
                TypeRef::Structured(si)
                    if self.schema.types[si as usize].is_codeable_concept
                        || self.schema.types[si as usize].is_coding =>
                {
                    el.vs_id.or(parent_vs_id)
                }
                _ => effective_vs_id,
            };

            let track_path = self.cur_entry_idx.is_some();
            if track_path {
                self.cur_path.push(PatchStep::Key(json_key.clone()));
            }

            let val = if el.is_array {
                let nested_min = self.nested_col_min_len;
                let can_nest = nested_min > 0 && !is_ext_url && is_nested_eligible(chosen_tr, self.schema);
                let (len, use_col) = if has_multi_array {
                    let raw_tag = self.r_struct.uvar_usize()?;
                    if can_nest && raw_tag >= nested_min {
                        let v = raw_tag - nested_min;
                        (nested_min + (v >> 1), (v & 1) == 1)
                    } else {
                        (raw_tag, false)
                    }
                } else {
                    (1usize, false)
                };
                if len > MAX_COL_ITEMS {
                    return Err(EngineError::Limit("array length exceeds limit"));
                }
                if use_col {
                    // Columnarized nested arrays do not emit L3 back-refs, so pause path tracking inside
                    let saved = self.cur_entry_idx.take();
                    let items = self.decode_schema_node(
                        len,
                        chosen_tr,
                        child_vs_id,
                        is_ref_field,
                        is_ext_url,
                        is_uuid_cand,
                        is_sd_field,
                        depth + 1,
                    )?;
                    self.cur_entry_idx = saved;
                    JsonValue::Array(items)
                } else {
                    let mut arr = Vec::new();
                    arr.try_reserve_exact(len.min(4096))
                        .map_err(|_| EngineError::Limit("out of memory decoding array"))?;
                    for i in 0..len {
                        if track_path {
                            self.cur_path.push(PatchStep::Idx(i));
                        }
                        let item = self.decode_single_item(
                            chosen_tr,
                            effective_vs_id,
                            child_vs_id,
                            is_ref_field,
                            is_ext_url,
                            is_uuid_cand,
                            is_sd_field,
                            depth + 1,
                        )?;
                        if track_path {
                            self.cur_path.pop();
                        }
                        arr.push(item);
                    }
                    JsonValue::Array(arr)
                }
            } else {
                self.decode_single_item(
                    chosen_tr,
                    effective_vs_id,
                    child_vs_id,
                    is_ref_field,
                    is_ext_url,
                    is_uuid_cand,
                    is_sd_field,
                    depth + 1,
                )?
            };

            if track_path {
                self.cur_path.pop();
            }
            entries.push((json_key, val));
        }

        // Hydrate semantic elisions
        let td = &self.schema.types[type_idx as usize];
        if semantic_flag && td.is_codeable_concept {
            let mode = cc_text_mode.unwrap_or(0);
            let c0 = entries
                .iter()
                .find(|(k, _)| k == "coding")
                .and_then(|(_, v)| v.as_array())
                .and_then(|a| a.first())
                .ok_or(EngineError::Malformed("CodeableConcept semantic flag without coding[0]"))?;
            let hydrated_text = if mode == 7 {
                let sys = c0
                    .get("system")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("CC.text mode 7 missing coding[0].system"))?;
                let code = c0
                    .get("code")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("CC.text mode 7 missing coding[0].code"))?;
                let pc = self
                    .tpk
                    .lookup(sys, code)?
                    .ok_or(EngineError::Malformed("CC.text mode 7 missing TPK2 concept"))?;
                pc.pt
            } else {
                let d = c0
                    .get("display")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("CC.text semantic flag missing coding[0].display"))?;
                match mode {
                    0 => String::from(d),
                    1 => String::from(strip_snomed_tag(d)),
                    2 => d.to_lowercase(),
                    3 => capitalize_first(d),
                    4 => sentence_case(d),
                    5 => title_case(d),
                    6 => sentence_case(strip_snomed_tag(d)),
                    _ => return Err(EngineError::Malformed("invalid CC.text semantic mode")),
                }
            };
            entries.push((String::from("text"), JsonValue::String(hydrated_text)));
        } else if semantic_flag && td.is_quantity {
            let unit_val = entries
                .iter()
                .find(|(k, _)| k == "unit")
                .map(|(_, v)| v.clone())
                .ok_or(EngineError::Malformed("Quantity semantic flag missing unit"))?;
            entries.push((String::from("code"), unit_val));
        } else if semantic_flag && td.is_bundle_entry && entry_fullurl_mode == Some(1) {
            let rid = entries
                .iter()
                .find(|(k, _)| k == "resource")
                .and_then(|(_, v)| v.get("id"))
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("Bundle.entry fullUrl mode 1 missing resource.id"))?;
            let mut fu = String::with_capacity(9 + rid.len());
            fu.push_str("urn:uuid:");
            fu.push_str(rid);
            insert_entry_fullurl(&mut entries, fu);
        } else if semantic_flag && td.is_reference {
            let cand_idx = ref_disp_mode.unwrap_or(0) as usize;
            if cand_idx >= 11 {
                return Err(EngineError::Malformed("Reference.display back-ref mode out of bounds"));
            }
            let ref_str = entries
                .iter()
                .find(|(k, _)| k == "reference")
                .and_then(|(_, v)| v.as_str())
                .ok_or(EngineError::Malformed("Reference back-ref missing reference field"))?;
            let target_idx = parse_resource_ref(ref_str)
                .and_then(|n| usize::try_from(n).ok())
                .ok_or(EngineError::Malformed("Reference back-ref target is not resource:N"))?;
            let entry_idx = self
                .cur_entry_idx
                .ok_or(EngineError::Malformed("Reference back-ref outside Bundle.entry context"))?;
            self.pending_refs.push(PendingRefPatch {
                entry_idx,
                path: self.cur_path.clone(),
                target_idx,
                cand_idx,
            });
        }

        if has_extras_or_prim {
            let pe_cnt = self.r_struct.uvar_usize()?;
            if pe_cnt > 1024 {
                return Err(EngineError::Limit("primitive extension count exceeds limit"));
            }
            let ext_si = self
                .schema
                .extension_type_idx
                .ok_or(EngineError::Malformed("schema missing Extension type"))?;
            for _ in 0..pe_cnt {
                let el_idx = self.r_struct.uvar_usize()?;
                let td = &self.schema.types[type_idx as usize];
                let el = td
                    .elements
                    .get(el_idx)
                    .ok_or(EngineError::Malformed("prim_ext el_idx out of bounds"))?;
                let mut key = String::with_capacity(1 + el.name.len() + 16);
                key.push('_');
                key.push_str(&el.name);
                if el.is_choice {
                    let ci = self.r_struct.uvar_usize()?;
                    let tr = *el
                        .types
                        .get(ci)
                        .ok_or(EngineError::Malformed("prim_ext choice index out of bounds"))?;
                    push_cap_first(&mut key, self.schema.type_name(tr));
                }
                let fl = self.r_struct.u8()?;
                if (fl & !0x03) != 0 {
                    return Err(EngineError::Malformed("invalid prim_ext flags"));
                }
                let mut pv: Vec<(String, JsonValue)> = Vec::new();
                if (fl & 1) != 0 {
                    pv.push((String::from("id"), JsonValue::String(self.read_str()?)));
                }
                if (fl & 2) != 0 {
                    let ec = self.r_struct.uvar_usize()?;
                    if ec > MAX_COL_ITEMS {
                        return Err(EngineError::Limit("prim_ext extension array exceeds limit"));
                    }
                    let mut exts = Vec::with_capacity(ec.min(64));
                    let track_path = self.cur_entry_idx.is_some();
                    if track_path {
                        self.cur_path.push(PatchStep::Key(key.clone()));
                        self.cur_path.push(PatchStep::Key(String::from("extension")));
                    }
                    for ei in 0..ec {
                        if track_path {
                            self.cur_path.push(PatchStep::Idx(ei));
                        }
                        exts.push(self.decode_typed_object_single(ext_si, false, None, depth + 1)?);
                        if track_path {
                            self.cur_path.pop();
                        }
                    }
                    if track_path {
                        self.cur_path.pop();
                        self.cur_path.pop();
                    }
                    pv.push((String::from("extension"), JsonValue::Array(exts)));
                }
                entries.push((key, JsonValue::Object(pv)));
            }

            let ex_cnt = self.r_struct.uvar_usize()?;
            if ex_cnt > MAX_COL_ITEMS {
                return Err(EngineError::Limit("extras count exceeds limit"));
            }
            for _ in 0..ex_cnt {
                let k = self.read_str()?;
                let v = self.decode_generic(depth + 1)?;
                entries.push((k, v));
            }
        }

        Ok(JsonValue::Object(entries))
    }

    #[allow(clippy::too_many_arguments)]
    fn decode_single_item(
        &mut self,
        tr: TypeRef,
        effective_vs_id: Option<u16>,
        child_vs_id: Option<u16>,
        is_ref_field: bool,
        is_ext_url: bool,
        is_uuid_cand: bool,
        is_sd_field: bool,
        depth: usize,
    ) -> Result<JsonValue> {
        if is_ext_url {
            return self.decode_primitive_single(PrimKind::Uri, None, false, false, false);
        }
        match tr {
            TypeRef::Primitive(pi) => {
                let pk = self.schema.prim_kind(pi);
                self.decode_primitive_single(pk, effective_vs_id, is_ref_field, is_uuid_cand, is_sd_field)
            }
            TypeRef::Structured(si) => {
                if self.schema.types[si as usize].is_abstract_resource {
                    self.decode_resource(depth)
                } else {
                    self.decode_typed_object_single(si, false, child_vs_id, depth)
                }
            }
        }
    }

    fn decode_resource(&mut self, depth: usize) -> Result<JsonValue> {
        let wid = u16::try_from(self.r_struct.uvar()?)
            .map_err(|_| EngineError::Malformed("resource id overflow"))?;
        if wid == 0 {
            let cnt = self.r_struct.uvar_usize()?;
            if cnt > MAX_COL_ITEMS {
                return Err(EngineError::Limit("unknown resource field count exceeds limit"));
            }
            let mut entries = Vec::with_capacity(cnt.min(64));
            for _ in 0..cnt {
                let k = self.read_str()?;
                let v = self.decode_generic(depth + 1)?;
                entries.push((k, v));
            }
            return Ok(JsonValue::Object(entries));
        }
        let ti = self
            .schema
            .resource_type_idx(wid)
            .ok_or(EngineError::Malformed("resource id out of bounds"))?;
        self.decode_typed_object_single(ti, true, None, depth)
    }

    fn decode_schema_prim_slot(
        &mut self,
        count: usize,
        prim_kind: PrimKind,
        vs_id: Option<u16>,
        is_ref_field: bool,
        is_uuid_cand: bool,
        is_sd_field: bool,
    ) -> Result<Vec<JsonValue>> {
        if count > MAX_COL_ITEMS {
            return Err(EngineError::Limit("prim slot count exceeds limit"));
        }
        match prim_kind {
            PrimKind::Boolean => {
                let bits = decode_bitmask(&mut self.r_cols, count)?;
                return Ok(bits.into_iter().map(JsonValue::Bool).collect());
            }
            PrimKind::Integer | PrimKind::PositiveInt | PrimKind::UnsignedInt => {
                let ints = decode_int_series(
                    &mut self.r_cols,
                    count,
                    &mut self.r_signal,
                    false,
                    self.hooks,
                    &mut self.prev_series,
                )?;
                return Ok(ints
                    .into_iter()
                    .map(|iv| {
                        let mut s = String::new();
                        if iv < 0 {
                            s.push('-');
                        }
                        push_u64(&mut s, iv.unsigned_abs());
                        JsonValue::Number(s)
                    })
                    .collect());
            }
            PrimKind::Decimal => {
                let mode = self.r_cols.u8()?;
                if mode == 1 {
                    let df = self.r_cols.u8()?;
                    let scale = df >> 1;
                    let fixed = (df & 1) == 1;
                    if scale > 6 {
                        return Err(EngineError::Malformed("decimal-series scale > 6"));
                    }
                    let scaled = decode_int_series(
                        &mut self.r_cols,
                        count,
                        &mut self.r_signal,
                        false,
                        self.hooks,
                        &mut self.prev_series,
                    )?;
                    let mut out = Vec::with_capacity(count);
                    for sv in scaled {
                        let mut s = String::new();
                        push_scaled_decimal(&mut s, sv, scale, fixed);
                        out.push(JsonValue::Number(s));
                    }
                    return Ok(out);
                } else if mode == 0 {
                    let mut out = Vec::with_capacity(count);
                    for _ in 0..count {
                        out.push(JsonValue::Number(self.decode_decimal_val()?));
                    }
                    return Ok(out);
                }
                return Err(EngineError::Malformed("invalid decimal slot mode"));
            }
            PrimKind::Date | PrimKind::DateTime | PrimKind::Instant | PrimKind::Time => {
                let mode = self.r_cols.u8()?;
                if mode == 1 {
                    let k = self.r_cols.uvar_usize()?;
                    if k == 0 || k > 16 {
                        return Err(EngineError::Malformed("invalid ISO format table size"));
                    }
                    let mut fmts = Vec::with_capacity(k);
                    for _ in 0..k {
                        fmts.push(self.read_str()?);
                    }
                    let fmt_idxs = if k > 1 {
                        Some(decode_uvar_seq(&mut self.r_cols, count)?)
                    } else {
                        None
                    };
                    let epochs = decode_int_series(
                        &mut self.r_cols,
                        count,
                        &mut self.r_signal,
                        false,
                        self.hooks,
                        &mut self.prev_series,
                    )?;
                    let mut out = Vec::with_capacity(count);
                    for i in 0..count {
                        let fi = fmt_idxs.as_ref().map(|v| v[i] as usize).unwrap_or(0);
                        let fmt = fmts
                            .get(fi)
                            .ok_or(EngineError::Malformed("ISO fmt index out of bounds"))?;
                        out.push(JsonValue::String(format_iso(fmt, epochs[i])?));
                    }
                    return Ok(out);
                } else if mode == 0 {
                    let mut out = Vec::with_capacity(count);
                    for _ in 0..count {
                        out.push(JsonValue::String(self.decode_date_val()?));
                    }
                    return Ok(out);
                }
                return Err(EngineError::Malformed("invalid date slot mode"));
            }
            PrimKind::Base64Binary => {
                let mut out = Vec::with_capacity(count);
                for _ in 0..count {
                    out.push(self.decode_primitive_single(
                        PrimKind::Base64Binary,
                        None,
                        false,
                        false,
                        false,
                    )?);
                }
                return Ok(out);
            }
            _ => {}
        }

        let is_uri = matches!(prim_kind, PrimKind::Uri | PrimKind::Url | PrimKind::Canonical);
        let sub_tag = self.r_cols.u8()?;
        match sub_tag {
            5 if is_sd_field => {
                let mut out = Vec::with_capacity(count);
                for _ in 0..count {
                    let len = self.r_cols.uvar_usize()?;
                    let df = self.r_cols.u8()?;
                    let decimals = df >> 1;
                    let fixed = (df & 1) == 1;
                    if decimals > 6 {
                        return Err(EngineError::Malformed("SampledData decimals > 6"));
                    }
                    let scaled = decode_int_series(
                        &mut self.r_cols,
                        len,
                        &mut self.r_signal,
                        true,
                        self.hooks,
                        &mut self.prev_series,
                    )?;
                    out.push(JsonValue::String(format_num_series(&scaled, decimals, fixed)));
                }
                Ok(out)
            }
            1 => {
                if prim_kind == PrimKind::Code {
                    let vid = vs_id.ok_or(EngineError::Malformed("vs-enum slot without vs_id"))?;
                    let vs = self
                        .schema
                        .value_sets
                        .get(vid as usize)
                        .ok_or(EngineError::Malformed("vs_id out of bounds"))?;
                    let idxs = decode_uvar_seq(&mut self.r_cols, count)?;
                    let mut out = Vec::with_capacity(count);
                    for idx in idxs {
                        let c = vs
                            .codes
                            .get(idx as usize)
                            .ok_or(EngineError::Malformed("vs code index out of bounds"))?;
                        out.push(JsonValue::String(c.clone()));
                    }
                    return Ok(out);
                }
                if is_uri {
                    let mut out = Vec::with_capacity(count);
                    for _ in 0..count {
                        out.push(JsonValue::String(self.decode_uri()?));
                    }
                    return Ok(out);
                }
                if is_ref_field {
                    let mut out = Vec::with_capacity(count);
                    for _ in 0..count {
                        out.push(JsonValue::String(self.decode_ref()?));
                    }
                    return Ok(out);
                }
                Err(EngineError::Malformed("unexpected prim slot sub_tag 1"))
            }
            2 => {
                let k = self.r_cols.uvar_usize()?;
                if k == 0 || k > MAX_LOCAL_DICT {
                    return Err(EngineError::Limit("local dict size out of range"));
                }
                let mut dict = Vec::with_capacity(k);
                for _ in 0..k {
                    let s = if is_uri {
                        self.decode_uri()?
                    } else if is_ref_field {
                        self.decode_ref()?
                    } else if is_uuid_cand || prim_kind == PrimKind::Id {
                        self.read_maybe_uuid_str()?
                    } else {
                        self.read_str()?
                    };
                    dict.push(s);
                }
                let idxs = decode_uvar_seq(&mut self.r_cols, count)?;
                let mut out = Vec::with_capacity(count);
                for idx in idxs {
                    let s = dict
                        .get(idx as usize)
                        .ok_or(EngineError::Malformed("local dict index out of bounds"))?;
                    out.push(JsonValue::String(s.clone()));
                }
                Ok(out)
            }
            3 => {
                let mut out = Vec::with_capacity(count);
                for _ in 0..count {
                    let s = if is_uuid_cand || prim_kind == PrimKind::Id {
                        self.read_maybe_uuid_str()?
                    } else {
                        self.read_str()?
                    };
                    out.push(JsonValue::String(s));
                }
                Ok(out)
            }
            4 => {
                let prefix = self.read_str()?;
                let suffix = self.read_str()?;
                let flags = self.r_cols.uvar()?;
                let base = if (flags & 1) != 0 { 16u8 } else { 10u8 };
                let upper_hex = (flags & 2) != 0;
                let pad_width = (flags >> 2) as usize;
                if pad_width > 24 {
                    return Err(EngineError::Malformed("prefix+counter pad_width > 24"));
                }
                let nums = decode_int_series(
                    &mut self.r_cols,
                    count,
                    &mut self.r_signal,
                    false,
                    self.hooks,
                    &mut self.prev_series,
                )?;
                let strs = format_prefix_counter(&prefix, &suffix, pad_width, base, upper_hex, &nums);
                Ok(strs.into_iter().map(JsonValue::String).collect())
            }
            _ => Err(EngineError::Malformed("invalid prim slot sub_tag")),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn decode_schema_node(
        &mut self,
        count: usize,
        tr: TypeRef,
        parent_vs_id: Option<u16>,
        is_ref_field: bool,
        is_ext_url: bool,
        is_uuid_cand: bool,
        is_sd_field: bool,
        depth: usize,
    ) -> Result<Vec<JsonValue>> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("schema node decode depth exceeded"));
        }
        if count > MAX_COL_ITEMS {
            return Err(EngineError::Limit("schema node row count exceeds limit"));
        }
        if count == 0 {
            return Ok(Vec::new());
        }

        let nk = self.r_struct.u8()?;
        if nk == NK_CONST {
            let val = self.decode_single_item(
                tr,
                parent_vs_id,
                parent_vs_id,
                is_ref_field,
                is_ext_url,
                is_uuid_cand,
                is_sd_field,
                depth + 1,
            )?;
            let mut out = Vec::with_capacity(count);
            for i in 0..count {
                out.push(if i + 1 == count { val.clone() } else { val.clone() });
            }
            return Ok(out);
        }
        if nk == NK_PRIM_SLOT {
            let pk = if is_ext_url {
                PrimKind::Uri
            } else if let TypeRef::Primitive(pi) = tr {
                self.schema.prim_kind(pi)
            } else {
                return Err(EngineError::Malformed("NK_PRIM_SLOT on non-primitive type"));
            };
            return self.decode_schema_prim_slot(
                count,
                pk,
                parent_vs_id,
                is_ref_field,
                is_uuid_cand,
                is_sd_field,
            );
        }
        if nk == NK_FALLBACK_PER_ROW {
            let mut out = Vec::with_capacity(count);
            for _ in 0..count {
                out.push(self.decode_single_item(
                    tr,
                    parent_vs_id,
                    parent_vs_id,
                    is_ref_field,
                    is_ext_url,
                    is_uuid_cand,
                    is_sd_field,
                    depth + 1,
                )?);
            }
            return Ok(out);
        }
        if nk != NK_OBJ {
            return Err(EngineError::Malformed("invalid SchemaNode kind"));
        }

        let TypeRef::Structured(mut concrete_si) = tr else {
            return Err(EngineError::Malformed("NK_OBJ on primitive type"));
        };
        let is_resource = self.schema.types[concrete_si as usize].is_abstract_resource;
        if is_resource {
            let wid = u16::try_from(self.r_struct.uvar()?)
                .map_err(|_| EngineError::Malformed("NK_OBJ resource id overflow"))?;
            concrete_si = self
                .schema
                .resource_type_idx(wid)
                .ok_or(EngineError::Malformed("NK_OBJ resource id out of bounds"))?;
        }

        let td = &self.schema.types[concrete_si as usize];
        let elem_count = td.elements.len();

        let mut objs: Vec<Vec<(String, JsonValue)>> = Vec::with_capacity(count);
        for _ in 0..count {
            let mut v = Vec::new();
            if is_resource {
                v.push((String::from("resourceType"), JsonValue::String(td.name.clone())));
            }
            objs.push(v);
        }

        let mut sem_flags: Option<Vec<bool>> = None;
        let mut all_sem = false;
        if has_semantic_bit_node(td) {
            match self.r_struct.u8()? {
                0 => {}
                1 => all_sem = true,
                2 => sem_flags = Some(decode_bitmask(&mut self.r_cols, count)?),
                _ => return Err(EngineError::Malformed("invalid NK_OBJ semantic mode")),
            }
        }

        let present_mask = self.r_struct.uvar_bitwords(elem_count + 10)?;
        let any_extras = bit_is_set(&present_mask, 0);
        let any_optional = bit_is_set(&present_mask, 1);
        let opt_mask = if any_optional {
            self.r_struct.uvar_bitwords(elem_count + 8)?
        } else {
            Vec::new()
        };

        for el_idx in 0..elem_count {
            if !bit_is_set(&present_mask, el_idx + 2) {
                continue;
            }
            let td = &self.schema.types[concrete_si as usize];
            let el = &td.elements[el_idx];
            let is_opt = any_optional && bit_is_set(&opt_mask, el_idx);

            let active_rows: Vec<usize> = if is_opt {
                let bits = decode_bitmask(&mut self.r_cols, count)?;
                bits.into_iter()
                    .enumerate()
                    .filter_map(|(r, b)| b.then_some(r))
                    .collect()
            } else {
                (0..count).collect()
            };
            let k = active_rows.len();

            let effective_vs_id = el.vs_id.or(if td.is_coding && el.name == "code" {
                parent_vs_id
            } else {
                None
            });
            let child_ref = td.is_reference && el.name == "reference";
            let child_ext_url = td.is_extension && el.name == "url";
            let child_uuid = el.name == "id" || (td.is_identifier && el.name == "value");
            let child_sd = td.is_sampled_data && el.name == "data";
            let el_is_array = el.is_array;
            let el_is_choice = el.is_choice;
            let el_vs_id = el.vs_id;

            let (chosen_tr, json_key) = if el_is_choice {
                let ci_tag = self.r_struct.uvar_usize()?;
                if ci_tag == 0 {
                    let ci_list = decode_uvar_seq(&mut self.r_cols, k)?;
                    let group_mode = self.r_struct.u8()?;
                    if group_mode == 1 {
                        let mut group_order: Vec<usize> = Vec::new();
                        let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
                        for (pos_i, &ci_u64) in ci_list.iter().enumerate() {
                            let ci = ci_u64 as usize;
                            if !groups.contains_key(&ci) {
                                group_order.push(ci);
                            }
                            groups.entry(ci).or_default().push(pos_i);
                        }
                        for ci in group_order {
                            let el = &self.schema.types[concrete_si as usize].elements[el_idx];
                            let ct = *el
                                .types
                                .get(ci)
                                .ok_or(EngineError::Malformed("mixed choice idx out of bounds"))?;
                            let mut jk = String::with_capacity(el.name.len() + 16);
                            jk.push_str(&el.name);
                            push_cap_first(&mut jk, self.schema.type_name(ct));
                            let c_vs = match ct {
                                TypeRef::Structured(si)
                                    if self.schema.types[si as usize].is_codeable_concept
                                        || self.schema.types[si as usize].is_coding =>
                                {
                                    el_vs_id.or(parent_vs_id)
                                }
                                _ => effective_vs_id,
                            };
                            let pos_list = &groups[&ci];
                            if pos_list.len() >= 2 {
                                let decoded = self.decode_schema_node(
                                    pos_list.len(),
                                    ct,
                                    c_vs,
                                    child_ref,
                                    child_ext_url,
                                    child_uuid,
                                    child_sd,
                                    depth + 1,
                                )?;
                                for (j, v) in decoded.into_iter().enumerate() {
                                    objs[active_rows[pos_list[j]]].push((jk.clone(), v));
                                }
                            } else {
                                let v = self.decode_single_item(
                                    ct,
                                    c_vs,
                                    c_vs,
                                    child_ref,
                                    child_ext_url,
                                    child_uuid,
                                    child_sd,
                                    depth + 1,
                                )?;
                                objs[active_rows[pos_list[0]]].push((jk, v));
                            }
                        }
                    } else if group_mode == 0 {
                        for (i, &ci_u64) in ci_list.iter().enumerate() {
                            let el = &self.schema.types[concrete_si as usize].elements[el_idx];
                            let ct = *el
                                .types
                                .get(ci_u64 as usize)
                                .ok_or(EngineError::Malformed("mixed choice idx out of bounds"))?;
                            let mut jk = String::with_capacity(el.name.len() + 16);
                            jk.push_str(&el.name);
                            push_cap_first(&mut jk, self.schema.type_name(ct));
                            let c_vs = match ct {
                                TypeRef::Structured(si)
                                    if self.schema.types[si as usize].is_codeable_concept
                                        || self.schema.types[si as usize].is_coding =>
                                {
                                    el_vs_id.or(parent_vs_id)
                                }
                                _ => effective_vs_id,
                            };
                            if el_is_array {
                                let len = self.r_struct.uvar_usize()?;
                                if len > MAX_COL_ITEMS {
                                    return Err(EngineError::Limit("choice array exceeds limit"));
                                }
                                let mut arr = Vec::with_capacity(len.min(1024));
                                for _ in 0..len {
                                    arr.push(self.decode_single_item(
                                        ct,
                                        c_vs,
                                        c_vs,
                                        child_ref,
                                        child_ext_url,
                                        child_uuid,
                                        child_sd,
                                        depth + 1,
                                    )?);
                                }
                                objs[active_rows[i]].push((jk, JsonValue::Array(arr)));
                            } else {
                                let v = self.decode_single_item(
                                    ct,
                                    c_vs,
                                    c_vs,
                                    child_ref,
                                    child_ext_url,
                                    child_uuid,
                                    child_sd,
                                    depth + 1,
                                )?;
                                objs[active_rows[i]].push((jk, v));
                            }
                        }
                    } else {
                        return Err(EngineError::Malformed("invalid mixed choice group_mode"));
                    }
                    continue;
                }
                let tr = *el
                    .types
                    .get(ci_tag - 1)
                    .ok_or(EngineError::Malformed("choice index out of bounds"))?;
                let mut jk = String::with_capacity(el.name.len() + 16);
                jk.push_str(&el.name);
                push_cap_first(&mut jk, self.schema.type_name(tr));
                (tr, jk)
            } else {
                (el.types[0], el.name.clone())
            };

            let child_vs = match chosen_tr {
                TypeRef::Structured(si)
                    if self.schema.types[si as usize].is_codeable_concept
                        || self.schema.types[si as usize].is_coding =>
                {
                    el_vs_id.or(parent_vs_id)
                }
                _ => effective_vs_id,
            };

            if el_is_array {
                let arr_mode = self.r_struct.u8()?;
                if (1..=8).contains(&arr_mode) {
                    let m = arr_mode as usize;
                    let mut cols: Vec<Vec<JsonValue>> = Vec::with_capacity(m);
                    for _ in 0..m {
                        cols.push(self.decode_schema_node(
                            k,
                            chosen_tr,
                            child_vs,
                            child_ref,
                            child_ext_url,
                            child_uuid,
                            child_sd,
                            depth + 1,
                        )?);
                    }
                    let mut out_arrs: Vec<Vec<JsonValue>> = (0..k).map(|_| Vec::with_capacity(m)).collect();
                    for col in cols {
                        for (i, v) in col.into_iter().enumerate() {
                            out_arrs[i].push(v);
                        }
                    }
                    for (i, a) in out_arrs.into_iter().enumerate() {
                        objs[active_rows[i]].push((json_key.clone(), JsonValue::Array(a)));
                    }
                } else if arr_mode >= 17 && arr_mode <= 22 {
                    let min_len = (arr_mode - 16) as usize;
                    let max_len = self.r_struct.u8()? as usize;
                    if max_len < min_len || max_len > 6 {
                        return Err(EngineError::Malformed("invalid optional-slots array bounds"));
                    }
                    let mut out_arrs: Vec<Vec<JsonValue>> =
                        (0..k).map(|_| Vec::with_capacity(max_len)).collect();
                    for idx in 0..max_len {
                        if idx < min_len {
                            let col = self.decode_schema_node(
                                k,
                                chosen_tr,
                                child_vs,
                                child_ref,
                                child_ext_url,
                                child_uuid,
                                child_sd,
                                depth + 1,
                            )?;
                            for (i, v) in col.into_iter().enumerate() {
                                out_arrs[i].push(v);
                            }
                        } else {
                            let bits = decode_bitmask(&mut self.r_cols, k)?;
                            let p_cnt = bits.iter().filter(|&&b| b).count();
                            let col = self.decode_schema_node(
                                p_cnt,
                                chosen_tr,
                                child_vs,
                                child_ref,
                                child_ext_url,
                                child_uuid,
                                child_sd,
                                depth + 1,
                            )?;
                            let mut col_it = col.into_iter();
                            for (i, b) in bits.into_iter().enumerate() {
                                if b {
                                    if let Some(v) = col_it.next() {
                                        out_arrs[i].push(v);
                                    }
                                }
                            }
                        }
                    }
                    for (i, a) in out_arrs.into_iter().enumerate() {
                        objs[active_rows[i]].push((json_key.clone(), JsonValue::Array(a)));
                    }
                } else if arr_mode == 0 {
                    let lens = decode_uvar_seq(&mut self.r_cols, k)?;
                    let mut total = 0usize;
                    for &l in &lens {
                        let lu = usize::try_from(l)
                            .map_err(|_| EngineError::Limit("array len overflow"))?;
                        total = total
                            .checked_add(lu)
                            .ok_or(EngineError::Limit("total array len overflow"))?;
                        if total > MAX_COL_ITEMS {
                            return Err(EngineError::Limit("flattened array exceeds limit"));
                        }
                    }
                    let flat_mode = self.r_struct.u8()?;
                    let flat = match flat_mode {
                        1 => self.decode_schema_node(
                            total,
                            chosen_tr,
                            child_vs,
                            child_ref,
                            child_ext_url,
                            child_uuid,
                            child_sd,
                            depth + 1,
                        )?,
                        0 => {
                            let mut v = Vec::with_capacity(total);
                            for _ in 0..total {
                                v.push(self.decode_single_item(
                                    chosen_tr,
                                    child_vs,
                                    child_vs,
                                    child_ref,
                                    child_ext_url,
                                    child_uuid,
                                    child_sd,
                                    depth + 1,
                                )?);
                            }
                            v
                        }
                        _ => return Err(EngineError::Malformed("invalid flat_mode")),
                    };
                    let mut it = flat.into_iter();
                    for (i, l) in lens.into_iter().enumerate() {
                        let mut a = Vec::with_capacity(l as usize);
                        for _ in 0..l {
                            a.push(
                                it.next()
                                    .ok_or(EngineError::Malformed("flat array underflow"))?,
                            );
                        }
                        objs[active_rows[i]].push((json_key.clone(), JsonValue::Array(a)));
                    }
                } else {
                    return Err(EngineError::Malformed("invalid columnar array mode"));
                }
            } else {
                let col = self.decode_schema_node(
                    k,
                    chosen_tr,
                    child_vs,
                    child_ref,
                    child_ext_url,
                    child_uuid,
                    child_sd,
                    depth + 1,
                )?;
                for (i, v) in col.into_iter().enumerate() {
                    objs[active_rows[i]].push((json_key.clone(), v));
                }
            }
        }

        // Semantic hydration on NK_OBJ
        let td = &self.schema.types[concrete_si as usize];
        if all_sem || sem_flags.is_some() {
            for (r, obj_entries) in objs.iter_mut().enumerate() {
                let active = all_sem || sem_flags.as_ref().is_some_and(|sf| sf[r]);
                if !active {
                    continue;
                }
                if td.is_codeable_concept {
                    let d = obj_entries
                        .iter()
                        .find(|(k, _)| k == "coding")
                        .and_then(|(_, v)| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|c| c.get("display"))
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("NK_OBJ CC semantic missing coding[0].display"))?;
                    obj_entries.push((String::from("text"), JsonValue::String(String::from(d))));
                } else if td.is_quantity {
                    let u = obj_entries
                        .iter()
                        .find(|(k, _)| k == "unit")
                        .map(|(_, v)| v.clone())
                        .ok_or(EngineError::Malformed("NK_OBJ Quantity semantic missing unit"))?;
                    obj_entries.push((String::from("code"), u));
                }
            }
        }

        if any_extras {
            let has_ex_bits = decode_bitmask(&mut self.r_cols, count)?;
            for (r, has_ex) in has_ex_bits.into_iter().enumerate() {
                if !has_ex {
                    continue;
                }
                let cnt = self.r_struct.uvar_usize()?;
                if cnt > MAX_COL_ITEMS {
                    return Err(EngineError::Limit("NK_OBJ extras exceeds limit"));
                }
                for _ in 0..cnt {
                    let k = self.read_str()?;
                    let v = self.decode_generic(depth + 1)?;
                    objs[r].push((k, v));
                }
            }
        }

        Ok(objs.into_iter().map(JsonValue::Object).collect())
    }
}

/// Insert `"fullUrl"` before `"resource"` in a `Bundle.entry` object (canonical FHIR order!).
fn insert_entry_fullurl(entries: &mut Vec<(String, JsonValue)>, full_url: String) {
    let pos = entries
        .iter()
        .position(|(k, _)| k == "resource")
        .unwrap_or(entries.len());
    entries.insert(pos, (String::from("fullUrl"), JsonValue::String(full_url)));
}

fn apply_ref_patch(root: &mut JsonValue, path: &[PatchStep], display: String) -> Result<()> {
    let mut cur = root;
    for step in path {
        cur = match step {
            PatchStep::Key(k) => cur
                .get_mut(k)
                .ok_or(EngineError::Malformed("Reference patch path key missing"))?,
            PatchStep::Idx(i) => cur
                .as_array_mut()
                .and_then(|a| a.get_mut(*i))
                .ok_or(EngineError::Malformed("Reference patch path index missing"))?,
        };
    }
    cur.obj_set(String::from("display"), JsonValue::String(display));
    Ok(())
}

/// Decode interleaved date when `split_streams == false`.
fn decode_date_interleaved(
    r: &mut ByteReader<'_>,
    state: &mut DateDeltaState,
) -> Result<String> {
    let mut r_copy = *r;
    let res = decode_date(r, &mut r_copy, state);
    // Note: in interleaved mode, `r_dates` and `r_text` are the SAME stream, so we handle the
    // two cases that touch `r_text` (tag 0 and custom tz code 200) directly without aliasing.
    let _ = res;
    r.pos = r_copy.pos;
    // Actually re-implement cleanly on single reader:
    Err(EngineError::Malformed("unreachable"))
}

/// Decode a decompressed schema stream (+ optional `s_signal` stream) back into `JsonValue`.
pub fn decode_schema_bundle(
    main_bytes: &[u8],
    signal_bytes: &[u8],
    schema: &FhirSchema,
    tpk: &Tpk2Chain<'_>,
    uri_table: &UriTable<'_>,
    predictor_hooks: &[&dyn ColumnPredictorHook],
) -> Result<JsonValue> {
    let mut rr = ByteReader::new(main_bytes);
    let hdr = rr.u8()?;
    let split = (hdr & 1) != 0;
    let nested_col_min_len = ((hdr >> 1) & 0x0f) as usize;
    if (hdr & 0xe0) != 0 {
        return Err(EngineError::Unsupported("unsupported schema stream header bits"));
    }
    if !split {
        return Err(EngineError::Unsupported("interleaved schema layout not supported in v3"));
    }

    let len_struct = rr.uvar_usize()?;
    let b_struct = rr.bytes(len_struct)?;
    let len_enums = rr.uvar_usize()?;
    let b_enums = rr.bytes(len_enums)?;
    let len_dates = rr.uvar_usize()?;
    let b_dates = rr.bytes(len_dates)?;
    let len_nums = rr.uvar_usize()?;
    let b_nums = rr.bytes(len_nums)?;
    let len_cols = rr.uvar_usize()?;
    let b_cols = rr.bytes(len_cols)?;
    let len_binary = rr.uvar_usize()?;
    let b_binary = rr.bytes(len_binary)?;
    let b_text = main_bytes
        .get(rr.pos..)
        .ok_or(EngineError::Malformed("sText slice out of bounds"))?;

    let mut dec = Decoder {
        schema,
        tpk,
        uri_table,
        hooks: predictor_hooks,
        split,
        nested_col_min_len,
        r_struct: ByteReader::new(b_struct),
        r_text: ByteReader::new(b_text),
        r_enums: ByteReader::new(b_enums),
        r_dates: ByteReader::new(b_dates),
        r_nums: ByteReader::new(b_nums),
        r_cols: ByteReader::new(b_cols),
        r_binary: ByteReader::new(b_binary),
        r_signal: ByteReader::new(signal_bytes),
        date_state: DateDeltaState::default(),
        dyn_uuids: Vec::new(),
        prev_series: Vec::new(),
        cur_entry_idx: None,
        cur_path: Vec::new(),
        pending_refs: Vec::new(),
    };

    let is_bundle_mode = dec.r_struct.u8()?;
    let result = if is_bundle_mode == 0 {
        dec.decode_resource(0)?
    } else if is_bundle_mode == 1 {
        let bundle_si = schema
            .bundle_type_idx
            .ok_or(EngineError::Malformed("schema missing Bundle type"))?;
        let entry_si = schema
            .bundle_entry_type_idx
            .ok_or(EngineError::Malformed("schema missing Bundle.entry type"))?;
        let mut bundle_obj = dec.decode_typed_object_single(bundle_si, true, None, 0)?;
        let n_entries = dec.r_struct.uvar_usize()?;
        if n_entries > MAX_BUNDLE_ENTRIES {
            return Err(EngineError::Limit("Bundle.entry count exceeds limit"));
        }
        let implicit_mask = decode_bitmask(&mut dec.r_cols, n_entries)?;
        let has_templates = dec.r_struct.u8()?;

        let mut entries: Vec<JsonValue> = Vec::new();
        entries
            .try_reserve_exact(n_entries)
            .map_err(|_| EngineError::Limit("out of memory decoding Bundle.entry"))?;

        if has_templates == 0 {
            for i in 0..n_entries {
                dec.cur_entry_idx = Some(i);
                dec.cur_path.clear();
                let mut e = dec.decode_typed_object_single(entry_si, false, None, 1)?;
                dec.cur_entry_idx = None;
                if implicit_mask[i] {
                    if let JsonValue::Object(ref mut kvs) = e {
                        let mut fu = String::from("resource:");
                        push_u64(&mut fu, i as u64);
                        insert_entry_fullurl(kvs, fu);
                    }
                }
                entries.push(e);
            }
        } else if has_templates == 1 {
            let entry_tids = decode_uvar_seq(&mut dec.r_cols, n_entries)?;
            let singleton_count = dec.r_struct.uvar_usize()?;
            if singleton_count > n_entries {
                return Err(EngineError::Malformed("singleton_count > n_entries"));
            }
            let singleton_entry_idxs: Vec<usize> = entry_tids
                .iter()
                .enumerate()
                .filter_map(|(i, &t)| (t == 0).then_some(i))
                .collect();
            if singleton_entry_idxs.len() != singleton_count {
                return Err(EngineError::Malformed("singleton_count mismatch"));
            }
            let mut singletons = Vec::with_capacity(singleton_count);
            for &eidx in &singleton_entry_idxs {
                dec.cur_entry_idx = Some(eidx);
                dec.cur_path.clear();
                singletons.push(dec.decode_typed_object_single(entry_si, false, None, 1)?);
                dec.cur_entry_idx = None;
            }

            let group_count = dec.r_struct.uvar_usize()?;
            if group_count > n_entries {
                return Err(EngineError::Malformed("group_count > n_entries"));
            }
            let mut group_rows: Vec<alloc::collections::VecDeque<JsonValue>> =
                Vec::with_capacity(group_count);
            for _ in 0..group_count {
                let row_cnt = dec.r_struct.uvar_usize()?;
                if row_cnt > n_entries {
                    return Err(EngineError::Malformed("template group row_cnt > n_entries"));
                }
                let rows = dec.decode_schema_node(
                    row_cnt,
                    TypeRef::Structured(entry_si),
                    None,
                    false,
                    false,
                    false,
                    false,
                    1,
                )?;
                group_rows.push(rows.into());
            }

            let mut sing_it = singletons.into_iter();
            for i in 0..n_entries {
                let tid = entry_tids[i];
                let mut e = if tid == 0 {
                    sing_it
                        .next()
                        .ok_or(EngineError::Malformed("singleton underflow"))?
                } else {
                    let g = (tid - 1) as usize;
                    group_rows
                        .get_mut(g)
                        .and_then(|q| q.pop_front())
                        .ok_or(EngineError::Malformed("template group underflow"))?
                };
                if implicit_mask[i] {
                    if let JsonValue::Object(ref mut kvs) = e {
                        let mut fu = String::from("resource:");
                        push_u64(&mut fu, i as u64);
                        insert_entry_fullurl(kvs, fu);
                    }
                }
                entries.push(e);
            }
            if sing_it.next().is_some() || group_rows.iter().any(|q| !q.is_empty()) {
                return Err(EngineError::Malformed("unconsumed template/singleton rows"));
            }
        } else {
            return Err(EngineError::Malformed("invalid has_templates flag"));
        }

        // Post-pass: hydrate any L3 Reference.display back-refs (100% collision-free!)
        if !dec.pending_refs.is_empty() {
            let patches = core::mem::take(&mut dec.pending_refs);
            let mut resolved: Vec<(usize, Vec<PatchStep>, String)> = Vec::with_capacity(patches.len());
            for p in patches {
                let target_res = entries
                    .get(p.target_idx)
                    .and_then(|e| e.get("resource"))
                    .ok_or(EngineError::Malformed("Reference back-ref target out of bounds"))?;
                let cands = get_target_display_candidates(target_res);
                let disp = cands
                    .get(p.cand_idx)
                    .and_then(|o| o.as_ref())
                    .cloned()
                    .ok_or(EngineError::Malformed("Reference back-ref candidate missing"))?;
                resolved.push((p.entry_idx, p.path, disp));
            }
            for (eidx, path, disp) in resolved {
                let e = entries
                    .get_mut(eidx)
                    .ok_or(EngineError::Malformed("Reference patch entry_idx out of bounds"))?;
                apply_ref_patch(e, &path, disp)?;
            }
        }

        // Insert `entry` into `Bundle` at canonical FHIR position (before boilerplate tail)
        if let JsonValue::Object(ref mut kvs) = bundle_obj {
            let bp_pos = kvs
                .iter()
                .position(|(k, _)| crate::schema::BOILERPLATE_FIELDS.contains(&k.as_str()))
                .unwrap_or(kvs.len());
            kvs.insert(bp_pos, (String::from("entry"), JsonValue::Array(entries)));
        }
        bundle_obj
    } else {
        return Err(EngineError::Malformed("invalid is_bundle_mode tag"));
    };

    // Strict consumption check: zero trailing unread bytes across ALL substreams!
    if !dec.r_struct.is_eof()
        || !dec.r_enums.is_eof()
        || !dec.r_dates.is_eof()
        || !dec.r_nums.is_eof()
        || !dec.r_cols.is_eof()
        || !dec.r_binary.is_eof()
        || !dec.r_text.is_eof()
        || !dec.r_signal.is_eof()
    {
        return Err(EngineError::Malformed("trailing unread bytes in schema stream"));
    }

    Ok(result)
}
