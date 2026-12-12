//! Unified, 100% domain-agnostic single-coder Merkle FHIR codec (`SPEC.md` §4–§6).
//!
//! Card wire format (`SH2` v1): single 32-bit range-coded stream combining Dremel columnar
//! structure (`dremel.rs`), numeric/spatial/calendar predictors (`numeric.rs`), and
//! Pass-1-warmed Order-0..5 PPMD (`text_ppm.rs`) with optional public-lexicon `StaticTextModel`.
//! **Zero Brotli on card payloads.**

use crate::cbor::{cbor_to_json, decode_cbor, CborVal};
#[cfg(feature = "encode")]
use crate::cbor::{json_to_cbor, to_cbor_bytes};
use crate::dremel::{compute_topo_korder, extract_generic_date, primary_code_key, should_subgroup};
use crate::merkle::{
    hex_encode, MerkleStore, NeighborPredictor, ResolvedManifest, Sha256Hash,
};
use crate::numeric::{
    code_calendar_grid, code_int_series, code_spatial_bool_matrix, code_spatial_int_matrix,
    code_timestamp_series, format_iso_date, parse_iso_date, CalSharedState, ParsedIsoDate,
};
#[cfg(feature = "encode")]
use crate::range::RangeEncoder;
use crate::range::{ctx_hash, AdaptiveModel, BitModel, HierKt, IntModel, RangeDecoder, Wire};
use crate::schema::CompiledSchema;
use crate::table::TableIndex;
use crate::text_ppm::TextPpm;
#[cfg(feature = "encode")]
use crate::view::view_strip_as;
use crate::view::{
    canon_eq, col_enum_domain, view_reconstruct, ColData, CompanionRecord,
    IndexedLayerData, IndexedTableData, ViewProfile, ViewStripResult,
};
#[cfg(feature = "encode")]
use crate::vocab::classify_display;
use crate::vocab::{reconstruct_display, CompiledVocab, DisplayTransform, SNOMED_TAGS};
use crate::{Error, Result};
use serde_json::{Map, Number, Value};
use std::collections::BTreeMap;
use std::sync::Arc;

pub const CARD_MAGIC: &[u8; 3] = b"SH2";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CardBreakdown {
    pub header_bytes: usize,
    pub arith_bytes: usize,
    pub text_bytes: usize,
    pub raw_bytes: usize,
    pub total_bytes: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum HashMode { None0 = 0, Alias1 = 1, Prefix16 = 2, Full32 = 3 }

impl HashMode {
    pub fn from_bits(b: u8) -> Self {
        match b & 0x03 { 0 => Self::None0, 1 => Self::Alias1, 2 => Self::Prefix16, _ => Self::Full32 }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AblationConfig {
    pub use_vocab_zipf: bool,
    pub use_prior: bool,
    pub use_table: bool,
    pub use_view: bool,
    pub hash_mode: HashMode,
}

impl AblationConfig {
    pub fn a0_flat() -> Self { Self { use_vocab_zipf: false, use_prior: false, use_table: false, use_view: false, hash_mode: HashMode::None0 } }
    pub fn a1_vocab(hash_mode: HashMode) -> Self { Self { use_vocab_zipf: true, use_prior: false, use_table: false, use_view: false, hash_mode } }
    pub fn a2_prior(hash_mode: HashMode) -> Self { Self { use_vocab_zipf: true, use_prior: true, use_table: false, use_view: false, hash_mode } }
    pub fn a3_table(hash_mode: HashMode) -> Self { Self { use_vocab_zipf: true, use_prior: true, use_table: true, use_view: false, hash_mode } }
    pub fn a4_full() -> Self { Self::a4_with_mode(HashMode::Full32) }
    pub fn a4_with_mode(hash_mode: HashMode) -> Self { Self { use_vocab_zipf: true, use_prior: true, use_table: true, use_view: true, hash_mode } }

    #[cfg(feature = "encode")]
    fn to_flags(&self, codec: u8) -> u8 {
        ((self.hash_mode as u8) & 3) | ((codec & 3) << 2)
            | (u8::from(self.use_view) << 4) | (u8::from(self.use_table) << 5)
            | (u8::from(self.use_prior) << 6) | (u8::from(self.use_vocab_zipf) << 7)
    }
    pub fn from_flags(f: u8) -> (Self, u8) {
        (Self {
            hash_mode: HashMode::from_bits(f & 3),
            use_view: (f & 16) != 0, use_table: (f & 32) != 0,
            use_prior: (f & 64) != 0, use_vocab_zipf: (f & 128) != 0,
        }, (f >> 2) & 3)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(target_arch = "wasm32"), derive(serde::Serialize))]
#[cfg_attr(not(target_arch = "wasm32"), serde(rename_all = "camelCase"))]
pub struct CardHeaderFlags {
    pub use_view: bool,
    pub use_table: bool,
    pub use_prior: bool,
    pub use_vocab_zipf: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(target_arch = "wasm32"), derive(serde::Serialize))]
#[cfg_attr(not(target_arch = "wasm32"), serde(rename_all = "camelCase"))]
pub struct CardHeaderInfo {
    pub magic: String,
    pub version: u8,
    pub frame_flags: u8,
    pub hash_mode: u8,
    pub hash_mode_name: &'static str,
    pub payload_codec: u8,
    pub flags: CardHeaderFlags,
    pub manifest_hash: Option<String>,
    pub manifest_prefix16: Option<String>,
    pub manifest_alias: Option<u8>,
    pub header_bytes: usize,
    pub arith_len: usize,
    pub text_len: usize,
    pub raw_len: usize,
}

impl CardHeaderInfo {
    pub fn to_json_value(&self) -> Value {
        let mut fl = Map::new();
        fl.insert("useView".into(), Value::Bool(self.flags.use_view));
        fl.insert("useTable".into(), Value::Bool(self.flags.use_table));
        fl.insert("usePrior".into(), Value::Bool(self.flags.use_prior));
        fl.insert("useVocabZipf".into(), Value::Bool(self.flags.use_vocab_zipf));
        let mut m = Map::new();
        m.insert("magic".into(), Value::String(self.magic.clone()));
        m.insert("version".into(), Value::Number(self.version.into()));
        m.insert("frameFlags".into(), Value::Number(self.frame_flags.into()));
        m.insert("hashMode".into(), Value::Number(self.hash_mode.into()));
        m.insert("hashModeName".into(), Value::String(self.hash_mode_name.into()));
        m.insert("payloadCodec".into(), Value::Number(self.payload_codec.into()));
        m.insert("flags".into(), Value::Object(fl));
        m.insert("manifestHash".into(), self.manifest_hash.as_ref().map_or(Value::Null, |s| Value::String(s.clone())));
        m.insert("manifestPrefix16".into(), self.manifest_prefix16.as_ref().map_or(Value::Null, |s| Value::String(s.clone())));
        m.insert("manifestAlias".into(), self.manifest_alias.map_or(Value::Null, |a| Value::Number(a.into())));
        m.insert("headerBytes".into(), Value::Number(self.header_bytes.into()));
        m.insert("arithLen".into(), Value::Number(self.arith_len.into()));
        m.insert("textLen".into(), Value::Number(self.text_len.into()));
        m.insert("rawLen".into(), Value::Number(self.raw_len.into()));
        Value::Object(m)
    }
}

/// Inspect the `SH2` single-stream card header without requiring any packs in the store.
pub fn inspect_card_header(card: &[u8]) -> Result<CardHeaderInfo> {
    if card.len() < 9 || &card[..3] != CARD_MAGIC {
        return Err(Error::Format("bad SH2 magic or truncated card".into()));
    }
    let frame_flags = card[3];
    let (cfg, payload_codec) = AblationConfig::from_flags(frame_flags);
    if payload_codec > 1 {
        return Err(Error::Format(format!("unsupported SH2 payload_codec {payload_codec}")));
    }
    let mut pos = 4usize;
    let (hash_mode_name, manifest_hash, manifest_prefix16, manifest_alias) = match cfg.hash_mode {
        HashMode::None0 => {
            if card.get(pos) != Some(&0) { return Err(Error::Format("bad None0 byte".into())); }
            pos += 1;
            ("none0", None, None, None)
        }
        HashMode::Alias1 => {
            let a = *card.get(pos).ok_or_else(|| Error::Format("EOF alias".into()))?;
            pos += 1;
            ("alias1", None, None, Some(a))
        }
        HashMode::Prefix16 => {
            if pos + 16 > card.len() { return Err(Error::Format("EOF prefix16".into())); }
            let h = hex_encode(&card[pos..pos + 16]);
            pos += 16;
            ("prefix16", None, Some(h), None)
        }
        HashMode::Full32 => {
            if pos + 32 > card.len() { return Err(Error::Format("EOF hash32".into())); }
            let h = hex_encode(&card[pos..pos + 32]);
            pos += 32;
            ("full32", Some(h), None, None)
        }
    };
    let header_bytes = pos;
    let arith_len = card.len().saturating_sub(header_bytes);
    if arith_len < 4 {
        return Err(Error::Format("truncated SH2 range stream (< 4 bytes)".into()));
    }
    Ok(CardHeaderInfo {
        magic: "SH2".into(),
        version: 1,
        frame_flags,
        hash_mode: cfg.hash_mode as u8,
        hash_mode_name,
        payload_codec,
        flags: CardHeaderFlags {
            use_view: cfg.use_view,
            use_table: cfg.use_table,
            use_prior: cfg.use_prior,
            use_vocab_zipf: cfg.use_vocab_zipf,
        },
        manifest_hash,
        manifest_prefix16,
        manifest_alias,
        header_bytes,
        arith_len,
        text_len: 0,
        raw_len: 0,
    })
}

struct CachedManifest {
    resolved: ResolvedManifest,
    table_idx: TableIndex,
    prior_ppm_no_prior: TextPpm,
    prior_ppm_with_prior: TextPpm,
}

impl CachedManifest {
    fn from_resolved(resolved: ResolvedManifest) -> Self {
        let table_idx = TableIndex::compile(&resolved.table_rules, &resolved.tables);
        let mut prior_ppm_no_prior = TextPpm::new();
        for p in &resolved.schema.obj.url_prefixes {
            prior_ppm_no_prior.warmup_lines(p.as_bytes(), 1);
        }
        let mut prior_ppm_with_prior = prior_ppm_no_prior.clone();
        for c in &resolved.prior.text_dict_chunks {
            prior_ppm_with_prior.warmup_lines(c.as_bytes(), 1);
        }
        Self { resolved, table_idx, prior_ppm_no_prior, prior_ppm_with_prior }
    }
}

pub struct MerkleEngine {
    pub store: MerkleStore,
    a0_baseline: Option<Sha256Hash>,
    cache: BTreeMap<Sha256Hash, Arc<CachedManifest>>,
    empty_cache: Arc<CachedManifest>,
}

impl MerkleEngine {
    pub fn new(store: MerkleStore) -> Self {
        let empty = Arc::new(CachedManifest::from_resolved(ResolvedManifest {
            root_hash: [0; 32], manifest_id: String::new(), schema: CompiledSchema::default(),
            vocab: CompiledVocab::default(), prior: Default::default(), tables: BTreeMap::new(),
            table_rules: Vec::new(), view_profiles: Vec::new(), text_model: None,
        }));
        Self { store, a0_baseline: None, cache: BTreeMap::new(), empty_cache: empty }
    }
    pub fn set_a0_baseline(&mut self, hash: Sha256Hash) { self.a0_baseline = Some(hash); }
    pub fn clear_cache(&mut self) { self.cache.clear(); }

    fn resolve_cached(&mut self, hash: Option<Sha256Hash>) -> Result<Arc<CachedManifest>> {
        let Some(h) = hash.or(self.a0_baseline) else { return Ok(Arc::clone(&self.empty_cache)); };
        if let Some(m) = self.cache.get(&h) { return Ok(Arc::clone(m)); }
        let cm = Arc::new(CachedManifest::from_resolved(self.store.resolve_manifest(h)?));
        self.cache.insert(h, Arc::clone(&cm));
        Ok(cm)
    }

    #[cfg(feature = "encode")]
    pub fn encode_card(&mut self, doc: &Value, manifest_hash: Option<Sha256Hash>, cfg: &AblationConfig) -> Result<Vec<u8>> {
        Ok(self.encode_card_with_breakdown(doc, manifest_hash, cfg)?.0)
    }

    #[cfg(feature = "encode")]
    /// Encoder search (SPEC §3.6.1, informative): the profile `match` selects, then every other
    /// view profile and no profile, then the best of those without table rules; the smallest card
    /// is kept (ties keep the earlier), so a Pack's view or tables never make a card bigger than
    /// coding it without them.
    pub fn encode_card_with_breakdown(
        &mut self,
        doc: &Value,
        manifest_hash: Option<Sha256Hash>,
        cfg: &AblationConfig,
    ) -> Result<(Vec<u8>, CardBreakdown)> {
        let cached = self.resolve_cached(manifest_hash)?;
        let profiles = &cached.resolved.view_profiles;
        let mut cands: Vec<usize> = Vec::new();
        if cfg.use_view && !profiles.is_empty() {
            let inner = doc.get("bundle").filter(|_| doc.get("resourceType").is_none()).unwrap_or(doc);
            cands.push(crate::view::select_profile(inner, profiles).map_or(0, |p| p + 1));
            for p in 0..=profiles.len() { if !cands.contains(&p) { cands.push(p); } }
        } else { cands.push(0); }
        let mut best: Option<(Vec<u8>, CardBreakdown, usize)> = None;
        for pnum in cands {
            let r = self.encode_card_once(doc, manifest_hash, cfg, pnum)?;
            if best.as_ref().is_none_or(|b| r.0.len() < b.0.len()) { best = Some((r.0, r.1, pnum)); }
        }
        let (mut card, mut bd, pnum) = best.unwrap();
        if cfg.use_table {
            let no_table = AblationConfig { use_table: false, ..*cfg };
            let r = self.encode_card_once(doc, manifest_hash, &no_table, pnum)?;
            if r.0.len() < card.len() { card = r.0; bd = r.1; }
        }
        Ok((card, bd))
    }

    #[cfg(feature = "encode")]
    fn encode_card_once(
        &mut self,
        doc: &Value,
        manifest_hash: Option<Sha256Hash>,
        cfg: &AblationConfig,
        pnum: usize,
    ) -> Result<(Vec<u8>, CardBreakdown)> {
        let cached = self.resolve_cached(manifest_hash)?;
        let empty_tidx = TableIndex::default();
        let tidx = if cfg.use_table { &cached.table_idx } else { &empty_tidx };
        let mut st = State::new(&cached.resolved, tidx, *cfg, false, Vec::new(), Vec::new());
        let mut enc = RangeEncoder::new();
        let sm = cached.resolved.text_model.as_deref();
        let codec = u8::from(sm.is_some());
        let arith_bytes: usize;
        let text_bytes: usize;
        let raw_bytes: usize;
        {
            let mut w = Wire::Enc(&mut enc);
            w.bit(doc_has_ctrl_1f(doc), 65000);
            let is_env = doc.as_object().is_some_and(|m| m.get("bundle").is_some_and(Value::is_object) && !m.contains_key("resourceType"));
            w.bit(is_env, 16000);
            let inner_doc = if is_env {
                let om = doc.as_object().unwrap();
                let mut shlink = om.get("shlink").cloned();
                if w.bit(shlink.is_some(), 56000) {
                    let mut sv = shlink.take().unwrap();
                    st.code_shlink(&mut w, &mut sv);
                }
                let mut env_ex: Map<String, Value> = om.iter()
                    .filter(|(k, _)| *k != "bundle" && *k != "shlink")
                    .map(|(k, v)| (k.clone(), v.clone())).collect();
                if w.bit(!env_ex.is_empty(), 63000) {
                    let mut v = Value::Object(std::mem::take(&mut env_ex));
                    st.code_raw(&mut w, &mut v);
                }
                &om["bundle"]
            } else { doc };

            let mut working = if cfg.use_view && !cached.resolved.view_profiles.is_empty() {
                let mut strip = view_strip_as(inner_doc, &cached.resolved.view_profiles, &cached.resolved.tables, pnum);
                let pi = w.uniform(strip.profile_idx as u32, (cached.resolved.view_profiles.len() + 1) as u32) as usize;
                st.active_profile_idx = pi;
                if pi > 0 { st.code_view_strip(&mut w, &mut strip, &cached.resolved.view_profiles[pi - 1])?; }
                strip.stripped_doc
            } else { inner_doc.clone() };
            st.code_root(&mut w, &mut working)?;

            let b0 = match &w { Wire::Enc(e) => e.byte_len(), Wire::Dec(_) => 0 };
            arith_bytes = b0;
            let mut ppm = if cfg.use_prior { cached.prior_ppm_with_prior.clone() } else { cached.prior_ppm_no_prior.clone() };
            if !st.pass1_warmup.is_empty() {
                ppm.warmup_lines(&st.pass1_warmup, 2);
            }
            for s in &mut st.text_pool {
                ppm.code_str(&mut w, sm, s)?;
            }
            let b1 = match &w { Wire::Enc(e) => e.byte_len(), Wire::Dec(_) => 0 };
            text_bytes = b1.saturating_sub(b0);
            if !st.raw_items.is_empty() {
                let mut raw_cbor = to_cbor_bytes(&CborVal::Array(st.raw_items.iter().map(json_to_cbor).collect()))?;
                let mut rim = IntModel::new();
                let rlen = w.u64(&mut rim, raw_cbor.len() as u64, 0) as usize;
                ppm.code_bytes(&mut w, sm, &mut raw_cbor, rlen);
            }
            let b2 = match &w { Wire::Enc(e) => e.byte_len(), Wire::Dec(_) => 0 };
            raw_bytes = b2.saturating_sub(b1);
        }
        let stream = enc.finish();

        let mut out = Vec::with_capacity(40 + stream.len());
        out.extend_from_slice(CARD_MAGIC);
        out.push(cfg.to_flags(codec));
        match cfg.hash_mode {
            HashMode::None0 => out.push(0),
            HashMode::Alias1 => {
                let h = manifest_hash.ok_or_else(|| Error::Format("Alias1 requires manifest_hash".into()))?;
                out.push(self.store.alias_for(&h).ok_or_else(|| Error::NotFound(format!("no alias for {}", hex_encode(&h))))?);
            }
            HashMode::Prefix16 => out.extend_from_slice(&manifest_hash.ok_or_else(|| Error::Format("Prefix16 requires hash".into()))?[..16]),
            HashMode::Full32 => out.extend_from_slice(&manifest_hash.ok_or_else(|| Error::Format("Full32 requires hash".into()))?),
        }
        let header_bytes = out.len();
        out.extend_from_slice(&stream);
        let flush_rem = stream.len().saturating_sub(arith_bytes + text_bytes + raw_bytes);
        let bd = CardBreakdown {
            header_bytes,
            arith_bytes: arith_bytes + if text_bytes == 0 { flush_rem } else { 0 },
            text_bytes: text_bytes + if text_bytes > 0 { flush_rem } else { 0 },
            raw_bytes,
            total_bytes: out.len(),
        };
        Ok((out, bd))
    }

    pub fn decode_card(&mut self, card: &[u8]) -> Result<Value> {
        if card.len() < 9 || &card[..3] != CARD_MAGIC {
            return Err(Error::Format("bad SH2 magic".into()));
        }
        let (cfg, codec) = AblationConfig::from_flags(card[3]);
        if codec > 1 {
            return Err(Error::Format(format!("unsupported SH2 payload_codec {codec}")));
        }
        let mut pos = 4;
        let mhash = match cfg.hash_mode {
            HashMode::None0 => { if card.get(pos) != Some(&0) { return Err(Error::Format("bad None0 byte".into())); } pos += 1; None }
            HashMode::Alias1 => {
                let a = *card.get(pos).ok_or_else(|| Error::Format("EOF alias".into()))?;
                pos += 1;
                Some(self.store.resolve_alias(a).ok_or_else(|| Error::NotFound(format!("unknown alias {a}")))?)
            }
            HashMode::Prefix16 => {
                if pos + 16 > card.len() { return Err(Error::Format("EOF prefix16".into())); }
                let p: [u8; 16] = card[pos..pos + 16].try_into().unwrap();
                pos += 16;
                Some(self.store.resolve_prefix16(&p)?)
            }
            HashMode::Full32 => {
                if pos + 32 > card.len() { return Err(Error::Format("EOF hash32".into())); }
                let h: [u8; 32] = card[pos..pos + 32].try_into().unwrap();
                pos += 32;
                Some(h)
            }
        };

        let cached = self.resolve_cached(mhash)?;
        let empty_tidx = TableIndex::default();
        let tidx = if cfg.use_table { &cached.table_idx } else { &empty_tidx };
        let stream = &card[pos..];
        let mut dec = RangeDecoder::new(stream)?;
        let mut st = State::new(&cached.resolved, tidx, cfg, true, Vec::new(), Vec::new());

        let (has_ctrl, is_env, mut env_shlink, mut env_extra, mut strip_opt, mut working) = {
            let mut w = Wire::Dec(&mut dec);
            let has_ctrl = w.bit(false, 65000);
            let (is_env, env_shlink, env_extra, strip_opt, working) = decode_pass1(&mut st, &mut w, &cached, cfg)?;
            (has_ctrl, is_env, env_shlink, env_extra, strip_opt, working)
        };

        // Pass 2: PPMD decode sText & optional sRaw directly from the same RangeDecoder!
        let mut ppm = if cfg.use_prior { cached.prior_ppm_with_prior.clone() } else { cached.prior_ppm_no_prior.clone() };
        if !st.pass1_warmup.is_empty() {
            ppm.warmup_lines(&st.pass1_warmup, 2);
        }
        let sm = if codec == 1 { cached.resolved.text_model.as_deref() } else { None };
        let n_texts = st.text_pos;
        let n_raw = st.raw_pos;
        let mut decoded_texts = Vec::with_capacity(n_texts);
        {
            let mut w = Wire::Dec(&mut dec);
            for _ in 0..n_texts {
                let mut s = String::new();
                ppm.code_str(&mut w, sm, &mut s)?;
                decoded_texts.push(s);
            }
        }
        let raw_items = if n_raw > 0 {
            let mut w = Wire::Dec(&mut dec);
            let mut rim = IntModel::new();
            let rlen = w.u64(&mut rim, 0, 0) as usize;
            let mut raw_bytes = Vec::new();
            ppm.code_bytes(&mut w, sm, &mut raw_bytes, rlen);
            let CborVal::Array(a) = decode_cbor(&raw_bytes)? else { return Err(Error::Format("sRaw must be array".into())); };
            a.iter().map(cbor_to_json).collect::<Result<Vec<_>>>()?
        } else { Vec::new() };
        if dec.read_past_end() { return Err(Error::Format("card stream truncated or malformed".into())); }

        if has_ctrl || n_raw > 0 {
            // Exact fallback for rare cards containing `\x1F` or `sRaw`: re-run Pass 1 with materialized pools
            let mut dec2 = RangeDecoder::new(stream)?;
            let mut st2 = State::new(&cached.resolved, tidx, cfg, false, decoded_texts, raw_items);
            let mut w2 = Wire::Dec(&mut dec2);
            let _ = w2.bit(false, 65000);
            let (ie, sh, ex, sp, wk) = decode_pass1(&mut st2, &mut w2, &cached, cfg)?;
            return Ok(finalize_decoded(ie, sh, ex, sp, wk, &cached));
        }

        // Fast path (~97% of cards): substitute deferred text slots in-place before view_reconstruct
        if !decoded_texts.is_empty() {
            subst_slots_val(&mut working, &decoded_texts);
            if let Some(ref mut sh) = env_shlink { subst_slots_val(sh, &decoded_texts); }
            if let Some(ref mut ex) = env_extra { subst_slots_map(ex, &decoded_texts); }
            if let Some(ref mut sp) = strip_opt { subst_slots_strip(sp, &decoded_texts); }
        }
        Ok(finalize_decoded(is_env, env_shlink, env_extra, strip_opt, working, &cached))
    }
}

fn decode_pass1(
    st: &mut State<'_>,
    w: &mut Wire<'_, '_>,
    cached: &CachedManifest,
    cfg: AblationConfig,
) -> Result<(bool, Option<Value>, Option<Map<String, Value>>, Option<ViewStripResult>, Value)> {
    let is_env = w.bit(false, 16000);
    let mut env_shlink: Option<Value> = None;
    let mut env_extra: Option<Map<String, Value>> = None;
    if is_env {
        if w.bit(false, 56000) {
            let mut sv = Value::Null;
            st.code_shlink(w, &mut sv);
            env_shlink = Some(sv);
        }
        if w.bit(false, 63000) {
            let mut v = Value::Null;
            st.code_raw(w, &mut v);
            if let Value::Object(m) = v { env_extra = Some(m); }
        }
    }
    let strip_opt = if cfg.use_view && !cached.resolved.view_profiles.is_empty() {
        let pi = w.uniform(0, (cached.resolved.view_profiles.len() + 1) as u32) as usize;
        st.active_profile_idx = pi;
        if pi > 0 {
            let mut s = ViewStripResult { profile_idx: pi, ..Default::default() };
            st.code_view_strip(w, &mut s, &cached.resolved.view_profiles[pi - 1])?;
            Some(s)
        } else { None }
    } else { None };
    let mut working = Value::Null;
    st.code_root(w, &mut working)?;
    Ok((is_env, env_shlink, env_extra, strip_opt, working))
}

fn finalize_decoded(
    is_env: bool,
    env_shlink: Option<Value>,
    env_extra: Option<Map<String, Value>>,
    mut strip_opt: Option<ViewStripResult>,
    working: Value,
    cached: &CachedManifest,
) -> Value {
    let inner = if let Some(mut s) = strip_opt.take() {
        s.stripped_doc = working;
        view_reconstruct(&s, &cached.resolved.view_profiles, &cached.resolved.tables)
    } else { working };

    if is_env {
        let mut om = env_extra.unwrap_or_default();
        om.insert("bundle".into(), inner);
        if let Some(sh) = env_shlink { om.insert("shlink".into(), sh); }
        Value::Object(om)
    } else { inner }
}

// ---------------------------------------------------------------------------
// Symmetric Codec State (`code_*` handles BOTH encode & decode via `Wire`)
// ---------------------------------------------------------------------------

pub(crate) struct State<'a> {
    pub(crate) resolved: &'a ResolvedManifest,
    pub(crate) tidx: &'a TableIndex,
    pub(crate) cfg: AblationConfig,
    pub(crate) defer_text: bool,
    pub(crate) active_profile_idx: usize,
    pub(crate) pres_kt: HierKt,
    pub(crate) im: IntModel,
    pub(crate) bools: BTreeMap<u64, [BitModel; 4]>,
    pub(crate) enums: BTreeMap<u64, AdaptiveModel>,
    pub(crate) choice_models: BTreeMap<u64, AdaptiveModel>,
    pub(crate) key_mask_mtf: BTreeMap<usize, (BitModel, Vec<u128>)>,
    pub(crate) disp_m: AdaptiveModel,
    pub(crate) ver_m: AdaptiveModel,
    pub(crate) rt_m: AdaptiveModel,
    pub(crate) text_pool: Vec<String>,
    pub(crate) text_pos: usize,
    pub(crate) seen_texts: Vec<String>,
    pub(crate) text_repeat_hit: BitModel,
    pub(crate) text_mtf_m: AdaptiveModel,
    pub(crate) seen_vocab_displays: Vec<String>,
    pub(crate) vocab_disp_hit: BitModel,
    pub(crate) vocab_disp_mtf_m: AdaptiveModel,
    pub(crate) uri_mode_m: AdaptiveModel,
    pub(crate) seen_dyn_uris: Vec<String>,
    pub(crate) dyn_uri_mtf_m: AdaptiveModel,
    pub(crate) recent_uri_prefixes: Vec<String>,
    pub(crate) uri_pfx_mtf_m: AdaptiveModel,
    pub(crate) cc_text_mode_m: AdaptiveModel,
    pub(crate) pass1_warmup: Vec<u8>,
    pub(crate) raw_items: Vec<Value>,
    pub(crate) raw_pos: usize,
    pub(crate) bundle_refs: Vec<String>,
    pub(crate) last_ref: Option<usize>,
    pub(crate) last_day: i32,
    pub(crate) cal: CalSharedState,
    pub(crate) mcol_hist: Vec<Vec<i64>>,
    pub(crate) sampled_hist: Vec<(u8, Vec<i64>)>,
    pub(crate) arr_len1_m: BTreeMap<u64, BitModel>,
    pub(crate) boilerplate_m: BTreeMap<u64, BitModel>,
    pub(crate) recent_sys: Vec<usize>,
    pub(crate) recent_sys_hit: BitModel,
    pub(crate) recent_codes: BTreeMap<usize, Vec<(u16, u32)>>,
    pub(crate) recent_code_hit: BitModel,
    pub(crate) recent_uris: Vec<usize>,
    pub(crate) recent_uri_hit: BitModel,
    /// True while a table-rule residual is coded (table rules are not consulted inside it).
    pub(crate) in_table_residual: bool,
}

impl<'a> State<'a> {
    fn new(
        resolved: &'a ResolvedManifest,
        tidx: &'a TableIndex,
        cfg: AblationConfig,
        defer_text: bool,
        text_pool: Vec<String>,
        raw_items: Vec<Value>,
    ) -> Self {
        let mut pres_kt = HierKt::new(Some(BitModel::from_p0(54000, 32)));
        if cfg.use_prior {
            for (k, &p0) in &resolved.prior.presence_p0 {
                pres_kt.seed_local(ctx_hash(k), BitModel::from_p0(p0, 32));
            }
        }
        Self {
            resolved, tidx, cfg, defer_text, active_profile_idx: 0, pres_kt, im: IntModel::new(),
            bools: BTreeMap::new(), enums: BTreeMap::new(),
            choice_models: BTreeMap::new(), key_mask_mtf: BTreeMap::new(),
            disp_m: AdaptiveModel::from_weights(&[200, 300, 20, 20, 10, 30, 10, 5, 25], 8),
            ver_m: AdaptiveModel::from_weights(&[500, 16, 4], 8),
            rt_m: AdaptiveModel::uniform(resolved.schema.resource_names.len() + 1, 8),
            text_pool, text_pos: 0,
            seen_texts: Vec::new(), text_repeat_hit: BitModel::from_p0(48000, 32),
            text_mtf_m: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            seen_vocab_displays: Vec::new(), vocab_disp_hit: BitModel::from_p0(60000, 32),
            vocab_disp_mtf_m: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            uri_mode_m: AdaptiveModel::from_weights(&[200, 30, 120, 100, 80, 20], 8),
            seen_dyn_uris: Vec::new(), dyn_uri_mtf_m: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            recent_uri_prefixes: Vec::new(), uri_pfx_mtf_m: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            cc_text_mode_m: AdaptiveModel::from_weights(&[200, 220, 16, 12, 8, 4], 8),
            pass1_warmup: Vec::with_capacity(512),
            raw_items, raw_pos: 0, bundle_refs: Vec::new(),
            last_ref: None, last_day: 19723, cal: CalSharedState::new(), mcol_hist: Vec::new(),
            sampled_hist: Vec::new(),
            arr_len1_m: BTreeMap::new(), boilerplate_m: BTreeMap::new(),
            recent_sys: Vec::new(), recent_sys_hit: BitModel::from_p0(8000, 32),
            recent_codes: BTreeMap::new(), recent_code_hit: BitModel::from_p0(24000, 32),
            recent_uris: Vec::new(), recent_uri_hit: BitModel::from_p0(16000, 32),
            in_table_residual: false,
        }
    }

    #[inline]
    fn push_warmup(&mut self, s: &str) {
        if !s.is_empty() && self.pass1_warmup.len() < 32_768 {
            self.pass1_warmup.extend_from_slice(s.as_bytes());
            self.pass1_warmup.push(b'\n');
        }
    }

    pub(crate) fn code_text(&mut self, w: &mut Wire<'_, '_>, s: &mut String) {
        let uuid16 = if w.is_enc() { parse_urn_uuid16(s) } else { None };
        if w.bit(uuid16.is_some(), 64000) {
            let mut bytes = uuid16.unwrap_or([0u8; 16]);
            for b in &mut bytes { *b = w.uniform(*b as u32, 256) as u8; }
            if !w.is_enc() { *s = format_urn_uuid16(&bytes); }
            return;
        }
        if !self.seen_texts.is_empty() {
            let rpos = if w.is_enc() { self.seen_texts.iter().position(|x| x == s) } else { None };
            if w.bm(&mut self.text_repeat_hit, rpos.is_some()) {
                let p = code_mtf_idx(w, &mut self.text_mtf_m, rpos.unwrap_or(0), self.seen_texts.len());
                let hit = self.seen_texts.remove(p);
                self.seen_texts.insert(0, hit.clone());
                if !w.is_enc() { *s = hit; }
                return;
            }
        }
        if !self.seen_vocab_displays.is_empty() {
            let vpos = if w.is_enc() { self.seen_vocab_displays.iter().position(|x| x == s) } else { None };
            if w.bm(&mut self.vocab_disp_hit, vpos.is_some()) {
                let p = code_mtf_idx(w, &mut self.vocab_disp_mtf_m, vpos.unwrap_or(0), self.seen_vocab_displays.len());
                let hit = self.seen_vocab_displays.remove(p);
                self.seen_vocab_displays.insert(0, hit.clone());
                if !w.is_enc() { *s = hit; }
                return;
            }
        }
        if w.is_enc() {
            self.text_pool.push(s.clone());
        } else if self.defer_text {
            *s = format!("\x1F\x02{}\x1F\x03", self.text_pos);
            self.text_pos += 1;
        } else {
            *s = self.text_pool.get(self.text_pos).cloned().unwrap_or_default();
            self.text_pos += 1;
        }
        if self.seen_texts.len() >= 256 { self.seen_texts.pop(); }
        self.seen_texts.insert(0, s.clone());
    }

    pub(crate) fn code_raw(&mut self, w: &mut Wire<'_, '_>, v: &mut Value) {
        if w.is_enc() { self.raw_items.push(v.clone()); }
        else { *v = self.raw_items.get(self.raw_pos).cloned().unwrap_or(Value::Null); self.raw_pos += 1; }
    }

    pub(crate) fn enum_m(&mut self, path: &str, codes: &[String]) -> &mut AdaptiveModel {
        let (use_p, prior) = (self.cfg.use_prior, &self.resolved.prior);
        self.enums.entry(ctx_hash(path)).or_insert_with(|| {
            if use_p {
                if let Some(wm) = prior.enum_weights.get(path) {
                    let mut ws: Vec<u16> = codes.iter().map(|c| wm.get(c).copied().unwrap_or(1).max(1)).collect();
                    ws.push(1);
                    return AdaptiveModel::from_weights(&ws, 8);
                }
            }
            AdaptiveModel::uniform(codes.len() + 1, 8)
        })
    }

    pub(crate) fn choice_m(&mut self, path: &str, n_ct: usize) -> &mut AdaptiveModel {
        let n = n_ct.max(1);
        let inc = if n > 8 { 16 } else { 8 };
        self.choice_models.entry(ctx_hash(path)).or_insert_with(|| AdaptiveModel::uniform(n, inc))
    }

    pub(crate) fn bool_m(&mut self, path: &str) -> &mut [BitModel; 4] {
        let (use_p, prior) = (self.cfg.use_prior, &self.resolved.prior);
        self.bools.entry(ctx_hash(path)).or_insert_with(|| {
            let mut m = [BitModel::default(); 4];
            if use_p {
                if let Some(mk) = prior.markov_2level.get(path) {
                    for (s, &[c0, c1]) in mk {
                        if s.len() == 2 {
                            m[(usize::from(s.as_bytes()[0] == b'1') << 1) | usize::from(s.as_bytes()[1] == b'1')] = BitModel::from_counts(c0, c1);
                        }
                    }
                }
            }
            m
        })
    }

    fn find_np(&self, name: &str, len: usize) -> Option<NeighborPredictor> {
        if !self.cfg.use_prior { return None; }
        self.resolved.prior.neighbor_predictors.iter()
            .find(|p| p.matrix_name.as_deref() == Some(name) && (p.length == 0 || p.length == len))
            .or_else(|| self.resolved.prior.neighbor_predictors.iter().find(|p| p.matrix_name.is_none() && p.length == len))
            .cloned()
    }

    pub(crate) fn code_single_date(&mut self, w: &mut Wire<'_, '_>, val: &mut Value) {
        let p_opt = if w.is_enc() { val.as_str().and_then(parse_iso_date) } else { None };
        if w.bit(p_opt.is_some(), 4096) {
            let mut p = p_opt.unwrap_or_default();
            let d = self.last_day + w.int(&mut self.im, (p.day_ord - self.last_day) as i64, 2) as i32;
            self.last_day = d;
            p.day_ord = d;
            p.has_time = w.bit(p.has_time, 32768);
            if p.has_time {
                p.minute_of_day = w.uniform(p.minute_of_day as u32, 1440) as u16;
                p.has_sec = w.bit(p.has_sec, 32768);
                if p.has_sec {
                    p.sec = if w.bit(p.sec == 0, 8000) { 0 } else { w.uniform(p.sec as u32, 60) as u8 };
                }
                if w.bit(!p.frac.is_empty(), 60000) { self.code_text(w, &mut p.frac); }
                if w.bit(p.tz == "Z", 16000) { p.tz = "Z".to_owned(); } else { self.code_text(w, &mut p.tz); }
            }
            if !w.is_enc() { *val = Value::String(format_iso_date(&p)); }
        } else {
            let mut s = val.as_str().unwrap_or("").to_owned();
            self.code_text(w, &mut s);
            if !w.is_enc() { *val = Value::String(s); }
        }
    }

    fn code_compact_val(&mut self, w: &mut Wire<'_, '_>, val: &mut Value) {
        let parse_res_ref = |v: &Value| -> Option<u64> {
            let m = v.as_object()?;
            if m.len() == 1 { m.get("reference")?.as_str()?.strip_prefix("resource:")?.parse().ok() } else { None }
        };
        let parse_ref_arr = |v: &Value| -> Option<Vec<u64>> {
            v.as_array()?.iter().map(parse_res_ref).collect()
        };
        let mode_in = if parse_res_ref(val).is_some() { 0u32 }
            else if parse_ref_arr(val).is_some() { 1 }
            else if val.as_str().and_then(parse_iso_date).is_some() { 2 }
            else if val.is_string() { 3 }
            else { 4 };
        match w.uniform(mode_in, 5) {
            0 => {
                let n = w.u64(&mut self.im, parse_res_ref(val).unwrap_or(0), 0);
                if !w.is_enc() { *val = serde_json::json!({"reference": format!("resource:{n}")}); }
            }
            1 => {
                let mut ns = parse_ref_arr(val).unwrap_or_default();
                let len = w.u64(&mut self.im, ns.len() as u64, 0) as usize;
                if !w.is_enc() { ns.resize(len, 0); }
                for x in &mut ns { *x = w.u64(&mut self.im, *x, 0); }
                if !w.is_enc() {
                    *val = Value::Array(ns.into_iter().map(|n| serde_json::json!({"reference": format!("resource:{n}")})).collect());
                }
            }
            2 => {
                let mut p = val.as_str().and_then(parse_iso_date).unwrap_or_default();
                let d = self.last_day + w.int(&mut self.im, (p.day_ord - self.last_day) as i64, 2) as i32;
                self.last_day = d;
                p.day_ord = d;
                p.has_time = w.bit(p.has_time, 32768);
                if p.has_time {
                    p.minute_of_day = w.uniform(p.minute_of_day as u32, 1440) as u16;
                    p.has_sec = w.bit(p.has_sec, 32768);
                    if p.has_sec { p.sec = w.uniform(p.sec as u32, 60) as u8; }
                    if w.bit(!p.frac.is_empty(), 60000) { self.code_text(w, &mut p.frac); }
                    self.code_text(w, &mut p.tz);
                }
                if !w.is_enc() { *val = Value::String(format_iso_date(&p)); }
            }
            3 => {
                let mut s = val.as_str().unwrap_or("").to_owned();
                self.code_text(w, &mut s);
                if !w.is_enc() { *val = Value::String(s); }
            }
            _ => self.code_raw(w, val),
        }
    }

    fn code_view_strip(&mut self, w: &mut Wire<'_, '_>, strip: &mut ViewStripResult, prof: &ViewProfile) -> Result<()> {
        // fullUrl form: 0 = as carried, 1 = all `resource:{i}`, 2 = none (positional identity).
        if w.bit(strip.full_url_mode != 0, 32768) {
            strip.full_url_mode = if w.bit(strip.full_url_mode == 2, 32768) { 2 } else { 1 };
        } else { strip.full_url_mode = 0; }
        if w.bit(!strip.bundle_default_diffs.is_null(), 56000) {
            self.code_typed_patch(w, &mut strip.bundle_default_diffs, Some("Bundle"))?;
        }
        if w.bit(!strip.section_flags.is_empty(), 48000) {
            let n = w.u64(&mut self.im, strip.section_flags.len() as u64, 0) as usize;
            if !w.is_enc() { strip.section_flags.resize(n, (0, 0)); }
            let mut prev = -1i64;
            for i in 0..n {
                let d = w.int(&mut self.im, strip.section_flags[i].0 as i64 - prev - 1, 0);
                prev = prev + 1 + d;
                strip.section_flags[i].0 = prev as usize;
                strip.section_flags[i].1 = w.uniform(strip.section_flags[i].1 as u32, 16) as u8;
            }
        }
        if !prof.companion_views.is_empty() && w.bit(!strip.companion_records.is_empty(), 32768) {
            let n = w.u64(&mut self.im, strip.companion_records.len() as u64, 0) as usize;
            if !w.is_enc() { strip.companion_records.resize(n, CompanionRecord::default()); }
            for rec in &mut strip.companion_records {
                rec.cv_idx = w.uniform(rec.cv_idx as u32, prof.companion_views.len() as u32) as usize;
                rec.mode = w.uniform(rec.mode as u32, 3) as u8;
                if rec.mode == 2 {
                    let pn = w.u64(&mut self.im, rec.pairs.len() as u64, 0) as usize;
                    if !w.is_enc() { rec.pairs.resize(pn, (0, 0, None)); }
                    let (mut pti, mut psi) = (-1i64, -1i64);
                    let any_fu = w.bit(rec.pairs.iter().any(|x| x.2.is_some()), 60000);
                    for (ti, si, fu) in &mut rec.pairs {
                        let dti = w.int(&mut self.im, *ti as i64 - pti - 1, 0);
                        pti = pti + 1 + dti;
                        *ti = pti as usize;
                        let dsi = w.int(&mut self.im, *si as i64 - psi - 1, 0);
                        psi = psi + 1 + dsi;
                        *si = psi as usize;
                        if any_fu && w.bit(fu.is_some(), 32768) {
                            let mut s = fu.clone().unwrap_or_default();
                            self.code_uri(w, &mut s);
                            if !w.is_enc() { *fu = Some(s); }
                        }
                    }
                }
            }
        }
        if w.bit(!strip.entry_perm.is_empty(), 56000) {
            let n = w.u64(&mut self.im, strip.entry_perm.len() as u64, 0) as usize;
            if !w.is_enc() { strip.entry_perm.resize(n, 0); }
            for i in 0..n { strip.entry_perm[i] = w.uniform(strip.entry_perm[i] as u32, n.max(1) as u32) as usize; }
        }

        // Unified IndexedTable coding
        for it_def in &prof.indexed_tables {
            let klen = it_def.keys.len();
            let it_pos = strip.table_data.iter().position(|t| t.id == it_def.id);
            if !w.bit(it_pos.is_some(), 32768) { continue; }
            let mut td = if let Some(p) = it_pos { strip.table_data[p].clone() } else { IndexedTableData { id: it_def.id.clone(), ..Default::default() } };
            for sf in &it_def.shared_fields {
                if w.bit(td.shared.contains_key(&sf.name), 16000) {
                    let mut v = td.shared.get(&sf.name).cloned().unwrap_or(Value::Null);
                    self.code_compact_val(w, &mut v);
                    if !w.is_enc() { td.shared.insert(sf.name.clone(), v); }
                }
            }
            for ldef in &it_def.layers {
                let lpos = td.layers.iter().position(|l| l.id == ldef.id);
                if !w.bit(lpos.is_some(), 32768) { continue; }
                let sites = ldef.sites.max(1);
                let mut ld = if let Some(p) = lpos { td.layers[p].clone() } else { IndexedLayerData { id: ldef.id.clone(), ..Default::default() } };
                let n_rows = if !ldef.sparse {
                    // Presence bit per key, then extra rows (repeated keys) with their key indexes.
                    let mut head: Vec<bool> = ld.present.iter().copied().take(klen).collect();
                    code_bool_vec(w, &mut head, klen);
                    let nx = w.u64(&mut self.im, ld.row_keys.len() as u64, 0) as usize;
                    if !w.is_enc() { ld.row_keys.resize(nx, 0); }
                    for rk in &mut ld.row_keys { *rk = w.uniform(*rk as u32, klen.max(1) as u32) as usize; }
                    head.extend(std::iter::repeat_n(true, nx));
                    ld.present = head;
                    klen + nx
                } else {
                    let n = w.u64(&mut self.im, ld.row_keys.len() as u64, 0) as usize;
                    if !w.is_enc() { ld.row_keys.resize(n, 0); }
                    for rk in &mut ld.row_keys { *rk = w.uniform(*rk as u32, klen.max(1) as u32) as usize; }
                    n
                };
                if !w.is_enc() {
                    ld.cols = ldef.columns.iter().map(|c| {
                        let d = match c.kind.as_str() {
                            "enum" => ColData::Enum(vec![0; n_rows]),
                            "int_matrix" => ColData::IntMatrix { vals: vec![0; n_rows * sites], col_present: if c.optional { Some(vec![false; n_rows]) } else { None } },
                            "bool_matrix" => ColData::BoolMatrix { vals: vec![false; n_rows * sites], col_present: if c.optional { Some(vec![false; n_rows]) } else { None } },
                            "int_scalar" => ColData::IntScalar(Vec::new()),
                            _ => ColData::BitMask(vec![0; n_rows]),
                        };
                        (c.name.clone(), d)
                    }).collect();
                }
                let mut imap: BTreeMap<String, Vec<i64>> = BTreeMap::new();
                for (ci, cdef) in ldef.columns.iter().enumerate() {
                    let Some((_, cdata)) = ld.cols.get_mut(ci) else { continue; };
                    match cdata {
                        ColData::Enum(vals) => {
                            let dom_len = col_enum_domain(cdef, &self.resolved.tables).len().max(1);
                            let mut am = AdaptiveModel::uniform(dom_len, 8);
                            for i in 0..n_rows {
                                if ldef.sparse || ld.present[i] { vals[i] = w.sym(&mut am, vals[i] as usize) as u16; }
                            }
                        }
                        ColData::IntMatrix { vals, col_present } => {
                            code_opt_col_present(w, col_present, n_rows, ldef.sparse, &ld.present);
                            let tot = n_rows * sites;
                            let np = self.find_np(&cdef.name, tot);
                            let pres_opt = if !ldef.sparse { Some((ld.present.as_slice(), sites)) } else { None };
                            code_spatial_int_matrix(w, &mut self.im, vals, tot, np.as_ref(), pres_opt);
                            imap.insert(cdef.name.clone(), vals.clone());
                        }
                        ColData::BoolMatrix { vals, col_present } => {
                            code_opt_col_present(w, col_present, n_rows, ldef.sparse, &ld.present);
                            let tot = n_rows * sites;
                            let np = self.find_np(&cdef.name, tot);
                            let paired = np.as_ref().and_then(|p| p.cond_col_ge.as_ref()).and_then(|c| imap.get(&c.matrix).map(|v| (v.as_slice(), c.threshold)));
                            let pres_opt = if !ldef.sparse { Some((ld.present.as_slice(), sites)) } else { None };
                            code_spatial_bool_matrix(w, vals, tot, np.as_ref(), paired, pres_opt);
                        }
                        ColData::IntScalar(sc_list) => {
                            if w.bit(!sc_list.is_empty(), 56000) {
                                let n = w.u64(&mut self.im, sc_list.len() as u64, 0) as usize;
                                if !w.is_enc() { sc_list.resize(n, (0, Value::Null)); }
                                let all_int = w.bit(sc_list.iter().all(|(_, v)| v.as_i64().is_some()), 8000);
                                let mut sim = IntModel::new();
                                for i in 0..n {
                                    sc_list[i].0 = w.uniform(sc_list[i].0 as u32, n_rows.max(1) as u32) as usize;
                                    if all_int || w.bit(sc_list[i].1.as_i64().is_some(), 8000) {
                                        let iv = w.int(&mut sim, sc_list[i].1.as_i64().unwrap_or(0), 0);
                                        if !w.is_enc() { sc_list[i].1 = Value::Number(iv.into()); }
                                    } else {
                                        self.code_raw(w, &mut sc_list[i].1);
                                    }
                                }
                            }
                        }
                        ColData::BitMask(masks) => {
                            let nbits = cdef.mask_bits() as usize;
                            let mut bm = vec![BitModel::default(); nbits];
                            for i in 0..n_rows {
                                if ldef.sparse || ld.present[i] {
                                    let mut m = 0u32;
                                    for b in 0..nbits { if w.bm(&mut bm[b], ((masks[i] >> b) & 1) != 0) { m |= 1 << b; } }
                                    masks[i] = m;
                                }
                            }
                        }
                    }
                }
                let lrt = ldef.selector.resource_type.as_deref();
                if w.bit(!ld.common.is_null(), 56000) { self.code_typed_patch(w, &mut ld.common, lrt)?; }
                self.code_idx_patches(w, &mut ld.patches, n_rows.max(1), lrt)?;
                if !w.is_enc() { td.layers.push(ld); }
            }
            if !w.is_enc() { strip.table_data.push(td); }
        }

        if w.bit(!strip.stripped_positions.is_empty(), 32768) {
            let mut runs: Vec<(u8, usize, usize, usize)> = Vec::new();
            if w.is_enc() {
                for &(tag, sub, pos) in &strip.stripped_positions {
                    if let Some(last) = runs.last_mut().filter(|r| r.0 == tag && r.1 == sub && r.2 + r.3 == pos) {
                        last.3 += 1;
                    } else { runs.push((tag, sub, pos, 1)); }
                }
            }
            let nr = w.u64(&mut self.im, runs.len() as u64, 0) as usize;
            if !w.is_enc() { runs.resize(nr, (0, 0, 0, 0)); }
            let mut prev = 0i64;
            for r in &mut runs {
                r.0 = w.uniform(r.0 as u32, 4) as u8;
                r.1 = w.u64(&mut self.im, r.1 as u64, 1) as usize;
                let d = w.int(&mut self.im, r.2 as i64 - prev, 2);
                prev += d;
                r.2 = prev as usize;
                r.3 = w.u64(&mut self.im, r.3 as u64, 1) as usize;
                prev += r.3 as i64;
            }
            if !w.is_enc() {
                strip.stripped_positions.clear();
                for (tag, sub, start, len) in runs {
                    for off in 0..len { strip.stripped_positions.push((tag, sub, start + off)); }
                }
            }
        }
        if w.bit(strip.rule_masks.iter().any(|&m| m != 0), 56000) {
            let n = w.u64(&mut self.im, strip.rule_masks.len() as u64, 0) as usize;
            if !w.is_enc() { strip.rule_masks.resize(n, 0); }
            let mut uniq: Vec<u64> = Vec::new();
            if w.is_enc() {
                for &m in &strip.rule_masks { if !uniq.contains(&m) { uniq.push(m); } }
            }
            let k = w.u64(&mut self.im, uniq.len() as u64, 0) as usize;
            if !w.is_enc() { uniq.resize(k, 0); }
            for u in &mut uniq { *u = w.u64(&mut self.im, *u, 1) & ((1u64 << crate::view::MAX_RULE_SLOTS) - 1); }
            if k == 1 {
                strip.rule_masks.fill(uniq[0]);
            } else if k > 1 {
                let mut same_m = BitModel::from_p0(8000, 32);
                let mut am = AdaptiveModel::uniform(k, 8);
                let mut prev_idx = 0usize;
                for i in 0..n {
                    let idx_in = if w.is_enc() { uniq.iter().position(|&u| u == strip.rule_masks[i]).unwrap_or(0) } else { 0 };
                    let idx = if i > 0 && w.bm(&mut same_m, idx_in == prev_idx) { prev_idx } else { w.sym(&mut am, idx_in) };
                    prev_idx = idx;
                    if !w.is_enc() { strip.rule_masks[i] = uniq[idx]; }
                }
            }
        }
        Ok(())
    }

    pub(crate) fn code_typed_patch(&mut self, w: &mut Wire<'_, '_>, val: &mut Value, target_rt: Option<&str>) -> Result<()> {
        let Some(tidx) = target_rt.and_then(|rt| self.resolved.schema.type_by_name.get(rt).copied()) else {
            self.code_raw(w, val);
            return Ok(());
        };
        let mode_in = if w.is_enc() {
            if let Some(m) = val.as_object() {
                if !has_patch_sentinels(m) && !m.contains_key("resourceType") {
                    if m.len() == 1 && m.get("resource").is_some_and(|r| r.as_object().is_some_and(|rm| !has_patch_sentinels(rm) && !rm.contains_key("resourceType"))) { 2u32 }
                    else if m.keys().all(|k| !k.starts_with('$')) { 1u32 }
                    else { 0u32 }
                } else { 0u32 }
            } else { 0u32 }
        } else { 0u32 };
        match w.uniform(mode_in, 3) {
            1 => {
                let mut m = if w.is_enc() { val.as_object().cloned().unwrap_or_default() } else { Map::new() };
                self.code_single_obj(w, &mut m, tidx)?;
                if !w.is_enc() { *val = Value::Object(m); }
            }
            2 => {
                let mut rm = if w.is_enc() { val.get("resource").and_then(Value::as_object).cloned().unwrap_or_default() } else { Map::new() };
                self.code_single_obj(w, &mut rm, tidx)?;
                if !w.is_enc() {
                    let mut outer = Map::new();
                    outer.insert("resource".into(), Value::Object(rm));
                    *val = Value::Object(outer);
                }
            }
            _ => self.code_raw(w, val),
        }
        Ok(())
    }

    fn code_idx_patches(&mut self, w: &mut Wire<'_, '_>, patches: &mut Vec<(usize, Value)>, lim: usize, target_rt: Option<&str>) -> Result<()> {
        if !w.bit(!patches.is_empty(), 58000) { return Ok(()); }
        let n = w.u64(&mut self.im, patches.len() as u64, 0) as usize;
        if !w.is_enc() { patches.resize(n, (0, Value::Null)); }
        let mut seen: Vec<Value> = Vec::new();
        for i in 0..n {
            patches[i].0 = w.uniform(patches[i].0 as u32, lim.max(1) as u32) as usize;
            let dup = if w.is_enc() { seen.iter().position(|u| canon_eq(u, &patches[i].1)) } else { None };
            if !seen.is_empty() && w.bit(dup.is_some(), 32768) {
                let di = w.uniform(dup.unwrap_or(0) as u32, seen.len() as u32) as usize;
                if !w.is_enc() { patches[i].1 = seen[di].clone(); }
            } else {
                self.code_typed_patch(w, &mut patches[i].1, target_rt)?;
                seen.push(patches[i].1.clone());
            }
        }
        Ok(())
    }

    fn code_shlink(&mut self, w: &mut Wire<'_, '_>, val: &mut Value) {
        if !w.bit(val.is_object(), 4096) { self.code_raw(w, val); return; }
        let mut m = if w.is_enc() { val.as_object().cloned().unwrap_or_default() } else { Map::new() };
        for k in ["url", "flag", "label"] {
            if w.bit(m.get(k).is_some_and(Value::is_string), 32768) {
                let mut s = m.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
                if k == "url" { self.code_uri(w, &mut s); } else { self.code_text(w, &mut s); }
                if !w.is_enc() { m.insert(k.into(), Value::String(s)); }
            }
        }
        if w.bit(m.get("key").is_some_and(Value::is_string), 16000) {
            let mut s = m.get("key").and_then(Value::as_str).unwrap_or("").to_owned();
            let b32 = if w.is_enc() { decode_b64url32(&s) } else { None };
            if w.bit(b32.is_some(), 16000) {
                let mut bytes = b32.unwrap_or([0u8; 32]);
                for b in &mut bytes { *b = w.uniform(*b as u32, 256) as u8; }
                if !w.is_enc() { s = encode_b64url32(&bytes); }
            } else { self.code_text(w, &mut s); }
            if !w.is_enc() { m.insert("key".into(), Value::String(s)); }
        }
        if w.bit(m.get("exp").and_then(Value::as_i64).is_some(), 32768) {
            let v = w.int(&mut self.im, m.get("exp").and_then(Value::as_i64).unwrap_or(0), 2);
            if !w.is_enc() { m.insert("exp".into(), Value::Number(v.into())); }
        }
        let ex: Map<String, Value> = if w.is_enc() {
            m.iter().filter(|(k, v)| match k.as_str() {
                "url" | "flag" | "label" | "key" => !v.is_string(),
                "exp" => v.as_i64().is_none(),
                _ => true,
            }).map(|(k, v)| (k.clone(), v.clone())).collect()
        } else { Map::new() };
        if w.bit(!ex.is_empty(), 63000) {
            let mut v = Value::Object(ex);
            self.code_raw(w, &mut v);
            if !w.is_enc() { if let Value::Object(em) = v { m.extend(em); } }
        }
        if !w.is_enc() { *val = Value::Object(m); }
    }

    fn code_root(&mut self, w: &mut Wire<'_, '_>, doc: &mut Value) -> Result<()> {
        let is_bundle = doc.as_object().is_some_and(|m| m.get("resourceType").and_then(Value::as_str) == Some("Bundle") && m.get("entry").and_then(Value::as_array).is_some());
        if w.bit(is_bundle, 16000) { return self.code_bundle(w, doc); }
        let known_rt = doc.as_object().and_then(|m| m.get("resourceType")).and_then(Value::as_str).and_then(|rt| self.resolved.schema.resource_idx.get(rt).copied());
        if w.bit(known_rt.is_some(), 16000) {
            let ridx = w.sym(&mut self.rt_m, known_rt.unwrap_or(0));
            let rt_name = self.resolved.schema.resource_names.get(ridx).ok_or_else(|| Error::Format("bad root rt".into()))?.clone();
            let tidx = self.resolved.schema.type_by_name[&rt_name];
            let mut m = if w.is_enc() { doc.as_object().cloned().unwrap_or_default() } else { Map::new() };
            self.code_single_obj(w, &mut m, tidx)?;
            if !w.is_enc() { m.insert("resourceType".into(), Value::String(rt_name)); *doc = Value::Object(m); }
        } else { self.code_raw(w, doc); }
        Ok(())
    }

    fn code_bundle(&mut self, w: &mut Wire<'_, '_>, doc: &mut Value) -> Result<()> {
        let mut hmap = if w.is_enc() { doc.as_object().cloned().unwrap_or_default() } else { Map::new() };
        let entries = if w.is_enc() { hmap.remove("entry").and_then(|v| v.as_array().cloned()).unwrap_or_default() } else { Vec::new() };
        if w.bit(self.resolved.schema.type_by_name.contains_key("Bundle"), 4096) {
            let bti = self.resolved.schema.type_by_name["Bundle"];
            self.code_single_obj(w, &mut hmap, bti)?;
            if !w.is_enc() { hmap.insert("resourceType".into(), Value::String("Bundle".into())); }
        } else {
            let mut hv = Value::Object(hmap);
            self.code_raw(w, &mut hv);
            hmap = hv.as_object().cloned().unwrap_or_default();
        }
        let n = w.u64(&mut self.im, entries.len() as u64, 0) as usize;
        if n == 0 {
            if !w.is_enc() { hmap.insert("entry".into(), Value::Array(Vec::new())); *doc = Value::Object(hmap); }
            return Ok(());
        }

        // 1. fullUrl column (`0=none`, `1=resource:0..n-1`, `2=resource:int delta`, `3=general URI`)
        let mut full_urls: Vec<Option<String>> = if w.is_enc() {
            entries.iter().map(|e| e.get("fullUrl").and_then(Value::as_str).map(ToOwned::to_owned)).collect()
        } else { vec![None; n] };
        let res_ints: Option<Vec<i64>> = if w.is_enc() {
            full_urls.iter().map(|u| u.as_deref().and_then(|s| s.strip_prefix("resource:")).and_then(|d| d.parse::<i64>().ok())).collect()
        } else { None };
        let mode_in = if full_urls.iter().all(Option::is_none) { 0 }
            else if res_ints.as_ref().is_some_and(|v| v.iter().enumerate().all(|(i, &x)| x == i as i64)) { 1 }
            else if res_ints.is_some() { 2 }
            else { 3 };
        let url_mode = w.uniform(mode_in, 4);
        match url_mode {
            0 => {}
            1 => if !w.is_enc() { full_urls = (0..n).map(|i| Some(format!("resource:{i}"))).collect(); },
            2 => {
                let mut prev = -1i64;
                let vals = res_ints.unwrap_or_default();
                for i in 0..n {
                    let cur = if w.is_enc() { vals[i] } else { 0 };
                    let d = w.int(&mut self.im, cur - prev - 1, 0);
                    prev = prev + 1 + d;
                    if !w.is_enc() { full_urls[i] = Some(format!("resource:{prev}")); }
                }
            }
            _ => for slot in &mut full_urls {
                if w.bit(slot.is_some(), 32768) {
                    let mut s = slot.clone().unwrap_or_default();
                    self.code_uri(w, &mut s);
                    if !w.is_enc() { *slot = Some(s); }
                }
            },
        }
        for u in full_urls.iter().flatten() {
            self.bundle_refs.push(u.clone());
            if url_mode == 3 {
                let tail_in = if w.is_enc() {
                    extract_http_tail(u).filter(|t| !self.bundle_refs.contains(t))
                } else { None };
                if w.bit(tail_in.is_some(), 48000) {
                    let tail = if let Some(t) = tail_in {
                        t
                    } else if self.defer_text {
                        format!("\x1F\x05{u}\x1F\x06")
                    } else {
                        extract_http_tail(u).unwrap_or_default()
                    };
                    self.bundle_refs.push(tail);
                }
            }
        }

        // 2. Entry extras (keys other than fullUrl/resource)
        let mut exs: Vec<Option<Value>> = if w.is_enc() {
            entries.iter().map(|e| {
                let ex: Map<String, Value> = e.as_object()?.iter().filter(|(k, _)| *k != "fullUrl" && *k != "resource").map(|(k, v)| (k.clone(), v.clone())).collect();
                if ex.is_empty() { None } else { Some(Value::Object(ex)) }
            }).collect()
        } else { vec![None; n] };
        let any_ex = w.bit(exs.iter().any(Option::is_some), 60000);
        if any_ex {
            for slot in &mut exs {
                if w.bit(slot.is_some(), 50000) {
                    let mut v = slot.clone().unwrap_or(Value::Null);
                    self.code_raw(w, &mut v);
                    if !w.is_enc() { *slot = Some(v); }
                }
            }
        }

        // 2b. Canonical Order Elision (verified 100% lossless!)
        let n_known = self.resolved.schema.resource_names.len();
        if n >= 4 && url_mode <= 1 && !any_ex {
            let mut enc_order: Vec<String> = Vec::new();
            let mut enc_groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
            let canon_mode_in: (u8, BTreeMap<String, Vec<String>>) = if w.is_enc() {
                let all_known = entries.iter().all(|e| {
                    e.get("resource").and_then(|r| r.get("resourceType")).and_then(Value::as_str)
                        .is_some_and(|rt| self.resolved.schema.resource_idx.contains_key(rt))
                });
                if all_known {
                    for (i, e) in entries.iter().enumerate() {
                        let rt = e["resource"]["resourceType"].as_str().unwrap().to_owned();
                        if !enc_groups.contains_key(&rt) { enc_order.push(rt.clone()); }
                        enc_groups.entry(rt).or_default().push(i);
                    }
                    let mut enc_sub_orders: BTreeMap<String, Vec<String>> = BTreeMap::new();
                    let mut flat_cand: Vec<(usize, usize, Value)> = Vec::with_capacity(n);
                    for (gi, rt_name) in enc_order.iter().enumerate() {
                        let tidx = self.resolved.schema.type_by_name[rt_name];
                        let idxs = &enc_groups[rt_name];
                        let objs: Vec<Map<String, Value>> = idxs.iter().map(|&i| entries[i]["resource"].as_object().cloned().unwrap_or_default()).collect();
                        if should_subgroup(&self.resolved.schema, tidx, &objs) {
                            let korder = compute_topo_korder(&self.resolved.schema, &objs, idxs, &entries);
                            let mut sub_lists: Vec<Vec<Value>> = vec![Vec::new(); korder.len()];
                            for (o, &oi) in objs.iter().zip(idxs) {
                                let k = primary_code_key(o);
                                let sg = korder.iter().position(|x| x == &k).unwrap_or(0);
                                sub_lists[sg].push(entries[oi]["resource"].clone());
                            }
                            enc_sub_orders.insert(rt_name.clone(), korder);
                            for (sg, list) in sub_lists.into_iter().enumerate() {
                                for r in list { flat_cand.push((gi, sg, r)); }
                            }
                        } else {
                            for &oi in idxs { flat_cand.push((gi, 0, entries[oi]["resource"].clone())); }
                        }
                    }
                    let has_es = self.active_profile_idx > 0
                        && self.resolved.view_profiles.get(self.active_profile_idx - 1).and_then(|p| p.entry_sort.as_ref()).is_some();
                    let mut chosen = 0u8;
                    for cand_mode in [1u8, 2, 3, 4, 5, 6] {
                        if matches!(cand_mode, 2..=4) && !has_es { continue; }
                        let mut test = flat_cand.clone();
                        self.sort_by_order_mode(&mut test, cand_mode);
                        let exact = test.len() == entries.len() && test.iter().enumerate().all(|(i, (_, _, r))| {
                            let mut em = Map::new();
                            if url_mode == 1 { em.insert("fullUrl".into(), Value::String(format!("resource:{i}"))); }
                            em.insert("resource".into(), r.clone());
                            canon_eq(&Value::Object(em), &entries[i])
                        });
                        if exact { chosen = cand_mode; break; }
                    }
                    (chosen, enc_sub_orders)
                } else { (0, BTreeMap::new()) }
            } else { (0, BTreeMap::new()) };

            if w.bit(canon_mode_in.0 > 0, 48000) {
                let (cm_in, enc_sub_orders) = canon_mode_in;
                let order_mode = w.uniform(cm_in.saturating_sub(1) as u32, 6) as u8 + 1;
                let n_grp = w.u64(&mut self.im, enc_order.len() as u64, 0) as usize;
                let mut grp_specs: Vec<(String, usize)> = Vec::with_capacity(n_grp);
                for g in 0..n_grp {
                    let ridx_in = if w.is_enc() { self.resolved.schema.resource_idx[&enc_order[g]] } else { 0 };
                    let ridx = w.sym(&mut self.rt_m, ridx_in);
                    let rt_name = self.resolved.schema.resource_names.get(ridx).ok_or_else(|| Error::Format("bad canon rt".into()))?.clone();
                    let cnt_in = if w.is_enc() { enc_groups[&enc_order[g]].len() } else { 0 };
                    let cnt = w.u64(&mut self.im, cnt_in as u64, 0) as usize;
                    grp_specs.push((rt_name, cnt));
                }
                let mut flat_dec: Vec<(usize, usize, Value)> = Vec::with_capacity(n);
                for (gi, (rt_name, cnt)) in grp_specs.into_iter().enumerate() {
                    let tidx = self.resolved.schema.type_by_name[&rt_name];
                    let mut objs: Vec<Map<String, Value>> = if w.is_enc() {
                        enc_groups[&rt_name].iter().map(|&i| entries[i]["resource"].as_object().cloned().unwrap_or_default()).collect()
                    } else { vec![Map::new(); cnt] };
                    let mut sub_ids: Vec<usize> = Vec::new();
                    let pref_ko = enc_sub_orders.get(&rt_name).map(Vec::as_slice);
                    self.code_cohort(w, &rt_name, tidx, &mut objs, Some(&mut sub_ids), pref_ko)?;
                    if !w.is_enc() {
                        for (k, mut m) in objs.into_iter().enumerate() {
                            m.insert("resourceType".into(), Value::String(rt_name.clone()));
                            flat_dec.push((gi, sub_ids.get(k).copied().unwrap_or(0), Value::Object(m)));
                        }
                    }
                }
                if !w.is_enc() {
                    self.sort_by_order_mode(&mut flat_dec, order_mode);
                    let out_es = flat_dec.into_iter().enumerate().map(|(i, (_, _, r))| {
                        let mut em = Map::new();
                        if url_mode == 1 { em.insert("fullUrl".into(), Value::String(format!("resource:{i}"))); }
                        em.insert("resource".into(), r);
                        Value::Object(em)
                    }).collect();
                    hmap.insert("entry".into(), Value::Array(out_es));
                    *doc = Value::Object(hmap);
                }
                return Ok(());
            }
        }

        // 3. ResourceType sequence + 4. Cohort shredding
        let mut rts: Vec<Option<String>> = Vec::with_capacity(n);
        for i in 0..n {
            let idx_in = if w.is_enc() {
                entries[i].get("resource").and_then(|r| r.get("resourceType")).and_then(Value::as_str)
                    .and_then(|rt| self.resolved.schema.resource_idx.get(rt).copied()).unwrap_or(n_known)
            } else { 0 };
            let ridx = w.sym(&mut self.rt_m, idx_in);
            rts.push(if ridx < n_known { Some(self.resolved.schema.resource_names[ridx].clone()) } else { None });
        }
        let (mut order, mut groups, mut raw_is) = (Vec::new(), BTreeMap::<String, Vec<usize>>::new(), Vec::new());
        for (i, rt) in rts.iter().enumerate() {
            if let Some(name) = rt {
                if !groups.contains_key(name) { order.push(name.clone()); }
                groups.entry(name.clone()).or_default().push(i);
            } else { raw_is.push(i); }
        }
        let mut resources: Vec<Option<Value>> = if w.is_enc() {
            entries.iter().map(|e| e.get("resource").cloned()).collect()
        } else { vec![None; n] };
        for rt_name in order {
            let idxs = &groups[&rt_name];
            let tidx = self.resolved.schema.type_by_name[&rt_name];
            let mut objs: Vec<Map<String, Value>> = if w.is_enc() {
                idxs.iter().map(|&i| resources[i].as_ref().and_then(Value::as_object).cloned().unwrap_or_default()).collect()
            } else { vec![Map::new(); idxs.len()] };
            self.code_cohort(w, &rt_name, tidx, &mut objs, None, None)?;
            if !w.is_enc() {
                for (&oi, mut m) in idxs.iter().zip(objs) {
                    m.insert("resourceType".into(), Value::String(rt_name.clone()));
                    resources[oi] = Some(Value::Object(m));
                }
            }
        }
        for i in raw_is {
            let mut v = resources[i].clone().unwrap_or(Value::Null);
            self.code_raw(w, &mut v);
            if !w.is_enc() && !v.is_null() { resources[i] = Some(v); }
        }
        if !w.is_enc() {
            let out_es = (0..n).map(|i| {
                let mut em = Map::new();
                if let Some(u) = full_urls[i].take() { em.insert("fullUrl".into(), Value::String(u)); }
                if let Some(r) = resources[i].take() { em.insert("resource".into(), r); }
                if let Some(Value::Object(ex)) = exs[i].take() { em.extend(ex); }
                Value::Object(em)
            }).collect();
            hmap.insert("entry".into(), Value::Array(out_es));
            *doc = Value::Object(hmap);
        }
        Ok(())
    }

    fn sort_by_order_mode(&self, items: &mut [(usize, usize, Value)], mode: u8) {
        match mode {
            1 => {}
            2..=4 => {
                if let Some(prof) = self.active_profile_idx.checked_sub(1).and_then(|i| self.resolved.view_profiles.get(i)) {
                    if let Some(es) = &prof.entry_sort {
                        let rank_tbl = es.rank_table.as_deref().and_then(|k| self.resolved.tables.get(k));
                        items.sort_by_key(|(gi, sg, r)| {
                            let rt = r.get("resourceType").and_then(Value::as_str).unwrap_or("");
                            let bucket = es.rt_buckets.get(rt).copied().unwrap_or(99);
                            let rank = crate::view::entry_rank(r, rank_tbl);
                            let raw_date = crate::view::entry_date(r, es);
                            let date_pfx = es.date_prefix_len.map_or(raw_date, |n| &raw_date[..raw_date.len().min(n)]).to_owned();
                            let tbc = es.time_before_code_types.iter().any(|x| x == rt);
                            match mode {
                                2 => {
                                    let dk = if tbc { raw_date.to_owned() } else { date_pfx };
                                    (bucket, rank, dk, *gi, *sg)
                                }
                                3 => (bucket, 0i64, date_pfx, rank as usize, (*gi << 16) | *sg),
                                _ => (bucket, 0i64, raw_date.to_owned(), rank as usize, (*gi << 16) | *sg),
                            }
                        });
                    }
                }
            }
            5 | 6 => {
                let mut gcounts: BTreeMap<usize, usize> = BTreeMap::new();
                for (gi, _, _) in items.iter() { *gcounts.entry(*gi).or_insert(0) += 1; }
                items.sort_by_key(|(gi, sg, r)| {
                    if gcounts.get(gi).copied().unwrap_or(0) < 4 {
                        return (0u8, String::new(), *gi, *sg);
                    }
                    match extract_generic_date(&self.resolved.schema, r) {
                        None => (0u8, String::new(), *gi, *sg),
                        Some(s) => {
                            let dk = if mode == 5 { s[..s.len().min(10)].to_owned() } else { s.to_owned() };
                            (1u8, dk, *gi, *sg)
                        }
                    }
                });
            }
            _ => {}
        }
    }

    pub(crate) fn try_code_cal_col(&mut self, w: &mut Wire<'_, '_>, vals: &mut [Value], tname: &str, ckey: Option<&str>) -> Option<Vec<i32>> {
        let cg = self.resolved.prior.calendar_grid.as_ref();
        let mut parsed: Vec<ParsedIsoDate> = Vec::new();
        let cprior = ckey.and_then(|k| cg.and_then(|c| c.cohort_priors.get(k)))
            .or_else(|| cg.and_then(|c| c.cohort_priors.get(tname)))
            .cloned();
        let cond = cprior.as_ref().and_then(|p| p.cond_on_cohort.as_ref())
            .and_then(|k| self.cal.active_by_key.get(k)).cloned();
        #[cfg(feature = "encode")]
        let mode_in: u8 = if w.is_enc() {
            if let Some(ps) = vals.iter().map(|v| v.as_str().and_then(parse_iso_date)).collect::<Option<Vec<_>>>() {
                let max_s = cg.map_or(3650, |c| c.max_span_days as i32);
                let can_grid = self.cfg.use_prior && cg.is_some_and(|c| c.enabled)
                    && ps.windows(2).all(|x| x[1].day_ord >= x[0].day_ord)
                    && (ps.last().unwrap().day_ord - ps[0].day_ord) <= max_s;
                let can_ts = ps.iter().all(|p| p.has_time && p.has_sec == ps[0].has_sec && p.frac.is_empty());
                let m = match (can_grid, can_ts) {
                    (true, true) => {
                        let mut e_ts = RangeEncoder::new();
                        let (mut im_ts, mut cal_ts, mut p_ts, mut t_ts) = (self.im.clone(), self.cal.clone(), ps.clone(), 0usize);
                        code_timestamp_series(&mut Wire::Enc(&mut e_ts), &mut im_ts, &mut p_ts, vals.len(), &mut cal_ts, |_, s| t_ts += s.len() + 1);
                        let c_ts = e_ts.finish().len() + t_ts;
                        let mut e_cg = RangeEncoder::new();
                        let (mut im_cg, mut cal_cg, mut p_cg, mut t_cg) = (self.im.clone(), self.cal.clone(), ps.clone(), 0usize);
                        code_calendar_grid(&mut Wire::Enc(&mut e_cg), &mut im_cg, &mut p_cg, vals.len(), cprior.as_ref(), cond.as_ref(), &mut cal_cg, |_, s| t_cg += s.len() + 1);
                        if c_ts < e_cg.finish().len() + t_cg { 2 } else { 1 }
                    }
                    (true, false) => 1,
                    (false, true) => 2,
                    (false, false) => 0,
                };
                if m != 0 { parsed = ps; }
                m
            } else { 0 }
        } else { 0 };
        #[cfg(not(feature = "encode"))]
        let mode_in: u8 = 0;

        if !w.bit(mode_in != 0, 32768) { return None; }
        let use_ts = w.bit(mode_in == 2, 48000);
        let (text_pool, text_pos, defer_text) = (&mut self.text_pool, &mut self.text_pos, self.defer_text);
        let emit_txt = |w: &mut Wire<'_, '_>, s: &mut String| {
            if w.is_enc() { text_pool.push(s.clone()); }
            else if defer_text { *s = format!("\x1F\x02{}\x1F\x03", *text_pos); *text_pos += 1; }
            else { *s = text_pool.get(*text_pos).cloned().unwrap_or_default(); *text_pos += 1; }
        };
        let (d_min, active) = if use_ts {
            code_timestamp_series(w, &mut self.im, &mut parsed, vals.len(), &mut self.cal, emit_txt)
        } else {
            code_calendar_grid(w, &mut self.im, &mut parsed, vals.len(), cprior.as_ref(), cond.as_ref(), &mut self.cal, emit_txt)
        };
        if self.cal.base_day.is_none() && vals.len() >= 4 { self.cal.base_day = Some(d_min); }
        let store_key = ckey.filter(|k| !k.is_empty()).unwrap_or(tname);
        if !active.is_empty() { self.cal.active_by_key.insert(store_key.to_owned(), (d_min, active)); }
        let day_ords: Vec<i32> = parsed.iter().map(|p| p.day_ord).collect();
        if !w.is_enc() { for (slot, d) in vals.iter_mut().zip(&parsed) { *slot = Value::String(format_iso_date(d)); } }
        Some(day_ords)
    }

    pub(crate) fn try_code_seq_str_col(&mut self, w: &mut Wire<'_, '_>, vals: &mut [Value]) -> bool {
        let (mut pfx, mut sfx, mut pad, mut nums) = (String::new(), String::new(), 0usize, Vec::new());
        #[cfg(feature = "encode")]
        let ok_in = w.is_enc() && parse_seq_str_col(vals).map(|(p, s, pd, ns)| { pfx = p; sfx = s; pad = pd; nums = ns; true }).unwrap_or(false);
        #[cfg(not(feature = "encode"))]
        let ok_in = false;
        if !w.bit(ok_in, 48000) { return false; }
        self.code_text(w, &mut pfx);
        self.code_text(w, &mut sfx);
        pad = w.uniform(pad as u32, 19) as usize;
        code_int_series(w, &mut self.im, &mut nums, vals.len(), &[], &[]);
        if !w.is_enc() {
            for (slot, &num) in vals.iter_mut().zip(&nums) {
                let s = if pad == 0 { format!("{pfx}{num}{sfx}") } else { format!("{pfx}{num:0pad$}{sfx}") };
                *slot = Value::String(s);
            }
        }
        true
    }

    pub(crate) fn try_code_sampled_data(&mut self, w: &mut Wire<'_, '_>, s: &mut String) -> bool {
        let (mut n, mut fmt_mode, mut max_sc, mut specials, mut svec) =
            (0usize, 0u32, 0u8, Vec::<(usize, u8)>::new(), Vec::<i64>::new());
        #[cfg(feature = "encode")]
        let ok_in = w.is_enc() && parse_sampled_data(s).map(|(cnt, fm, ms, sp, sv)| {
            n = cnt; fmt_mode = fm; max_sc = ms; specials = sp; svec = sv; true
        }).unwrap_or(false);
        #[cfg(not(feature = "encode"))]
        let ok_in = false;
        if !w.bit(ok_in, 16000) { return false; }
        n = w.u64(&mut self.im, n as u64, 0) as usize;
        fmt_mode = w.uniform(fmt_mode, 3);
        max_sc = if fmt_mode > 0 { w.uniform(max_sc.saturating_sub(1) as u32, 4) as u8 + 1 } else { 0 };
        if w.bit(!specials.is_empty(), 62000) {
            let ns = w.u64(&mut self.im, specials.len() as u64, 0) as usize;
            if !w.is_enc() { specials.clear(); specials.reserve(ns); }
            let mut prev_pos = 0usize;
            for i in 0..ns {
                let delta = w.u64(&mut self.im, if w.is_enc() { (specials[i].0 - prev_pos) as u64 } else { 0 }, 0) as usize;
                let pos = prev_pos + delta;
                let kind = w.uniform(if w.is_enc() { specials[i].1 as u32 } else { 0 }, 3) as u8;
                if !w.is_enc() { specials.push((pos, kind)); }
                prev_pos = pos + 1;
            }
        }
        let num_len = n.saturating_sub(specials.len());
        let scaled_sibs: Vec<Vec<i64>> = self.sampled_hist.iter()
            .filter(|(sc, v)| v.len() == num_len && *sc <= max_sc)
            .map(|(sc, v)| {
                if *sc == max_sc { v.clone() }
                else { let mul = 10i64.pow((max_sc - *sc) as u32); v.iter().map(|&x| x.saturating_mul(mul)).collect() }
            }).collect();
        let sibs: Vec<&[i64]> = scaled_sibs.iter().map(Vec::as_slice).collect();
        let specs = if self.cfg.use_prior { self.resolved.prior.series_predictors.as_slice() } else { &[] };
        code_int_series(w, &mut self.im, &mut svec, num_len, specs, &sibs);
        if !w.is_enc() { *s = format_sampled_data(n, fmt_mode, max_sc, &specials, &svec); }
        if self.sampled_hist.len() < 32 { self.sampled_hist.push((max_sc, svec)); }
        true
    }

    pub(crate) fn try_code_qty_col(&mut self, w: &mut Wire<'_, '_>, vals: &mut [Value], qty_type: &str) -> Result<bool> {
        let (mut meta, mut raw_nums, mut svec, mut max_sc) = (Map::new(), Vec::new(), Vec::new(), 0u8);
        let ok_in = if w.is_enc() {
            if let Some(fm) = vals[0].as_object() {
                meta = fm.clone();
                meta.remove("value");
                let mut ok = true;
                for v in vals.iter() {
                    let Some(om) = v.as_object() else { ok = false; break; };
                    let mut mc = om.clone();
                    mc.remove("value");
                    if !canon_eq(&Value::Object(mc), &Value::Object(meta.clone())) { ok = false; break; }
                    if let Some(p) = om.get("value").and_then(parse_num) { raw_nums.push(p); } else { ok = false; break; }
                }
                max_sc = raw_nums.iter().map(|x| x.1).max().unwrap_or(0);
                if ok && max_sc <= 4 {
                    if let Some(sv) = raw_nums.iter().map(|&(m, s, _)| m.checked_mul(10i64.pow((max_sc - s) as u32))).collect::<Option<Vec<_>>>() {
                        if raw_nums.iter().zip(vals.iter()).all(|(&(m, s, f), v)| canon_eq(&fmt_num(m, s, f), &v["value"])) { svec = sv; true } else { false }
                    } else { false }
                } else { false }
            } else { false }
        } else { false };
        if !w.bit(ok_in, 32768) { return Ok(false); }
        if let Some(&qi) = self.resolved.schema.type_by_name.get(qty_type).or_else(|| self.resolved.schema.type_by_name.get("Quantity")) {
            self.code_single_obj(w, &mut meta, qi)?;
        } else {
            let mut mv = Value::Object(meta);
            self.code_raw(w, &mut mv);
            meta = mv.as_object().cloned().unwrap_or_default();
        }
        max_sc = w.uniform(max_sc as u32, 5) as u8;
        let np = vals.len();
        let sibs: Vec<&[i64]> = self.mcol_hist.iter().map(Vec::as_slice).collect();
        let specs = if self.cfg.use_prior { self.resolved.prior.series_predictors.as_slice() } else { &[] };
        code_int_series(w, &mut self.im, &mut svec, np, specs, &sibs);
        let p10 = 10i64.pow(max_sc as u32);
        let mut fmts: Vec<(u8, bool)> = if w.is_enc() { raw_nums.iter().map(|x| (x.1, x.2)).collect() } else { vec![(0, false); np] };
        let fmt_mode_in = if w.is_enc() {
            if fmts.iter().all(|&x| x == fmts[0]) { 0u32 }
            else if vals.iter().zip(&svec).all(|(v, &sv)| {
                let cv = if max_sc == 0 || sv % p10 == 0 { Value::Number((sv / p10).into()) } else { fmt_num(sv, max_sc, true) };
                canon_eq(&cv, &v["value"])
            }) { 1 }
            else if vals.iter().zip(&svec).all(|(v, &sv)| canon_eq(&fmt_num(sv, max_sc, true), &v["value"])) { 2 }
            else { 3 }
        } else { 0 };
        let fmt_mode = w.uniform(fmt_mode_in, 4);
        match fmt_mode {
            0 => { let f0 = (w.uniform(fmts[0].0 as u32, 5) as u8, w.bit(fmts[0].1, 32768)); fmts.fill(f0); }
            1 | 2 => {}
            _ => { for f in &mut fmts { *f = (w.uniform(f.0 as u32, 5) as u8, w.bit(f.1, 32768)); } }
        }
        if !w.is_enc() {
            for i in 0..np {
                let sv = svec[i];
                let num_v = match fmt_mode {
                    1 => if max_sc == 0 || sv % p10 == 0 { Value::Number((sv / p10).into()) } else { fmt_num(sv, max_sc, true) },
                    2 => fmt_num(sv, max_sc, true),
                    _ => { let (s, f) = fmts[i]; fmt_num(sv / 10i64.pow((max_sc - s) as u32), s, f) }
                };
                let mut m = meta.clone();
                m.insert("value".into(), num_v);
                vals[i] = Value::Object(m);
            }
        }
        self.mcol_hist.push(svec);
        Ok(true)
    }

    pub(crate) fn try_code_coding(&mut self, w: &mut Wire<'_, '_>, obj: &mut Map<String, Value>) -> bool {
        let hit = if w.is_enc()
            && obj.keys().all(|k| matches!(k.as_str(), "system" | "code" | "display" | "version"))
            && (!obj.contains_key("display") || obj["display"].is_string())
            && (!obj.contains_key("version") || obj["version"].is_string())
        {
            obj.get("system").and_then(Value::as_str).and_then(|sys| {
                let &sidx = self.resolved.vocab.system_idx.get(sys)?;
                let code = obj.get("code").and_then(Value::as_str)?;
                let (seg, ord, _) = self.resolved.vocab.systems[sidx].lookup(code)?;
                Some((sidx, seg, ord, code.to_owned()))
            })
        } else { None };
        if !w.bit(hit.is_some(), 16000) { return false; }

        let sidx_in = hit.as_ref().map_or(0, |x| x.0);
        let sidx = if !self.recent_sys.is_empty() {
            let rpos = if w.is_enc() { self.recent_sys.iter().position(|&x| x == sidx_in) } else { None };
            if w.bm(&mut self.recent_sys_hit, rpos.is_some()) {
                let p = w.uniform(rpos.unwrap_or(0) as u32, self.recent_sys.len() as u32) as usize;
                let s = self.recent_sys.remove(p);
                self.recent_sys.insert(0, s);
                s
            } else {
                let s = w.uniform(sidx_in as u32, self.resolved.vocab.systems.len() as u32) as usize;
                if self.recent_sys.len() >= 32 { self.recent_sys.pop(); }
                self.recent_sys.insert(0, s);
                s
            }
        } else {
            let s = w.uniform(sidx_in as u32, self.resolved.vocab.systems.len() as u32) as usize;
            self.recent_sys.insert(0, s);
            s
        };

        let csys = &self.resolved.vocab.systems[sidx];
        let (mut seg_i, mut ord) = hit.as_ref().map_or((0, 0), |x| (x.1, x.2));
        let code_s = hit.as_ref().map(|x| x.3.as_str()).unwrap_or("");
        let mut coded_hot = false;

        let rcodes = self.recent_codes.entry(sidx).or_default();
        if !rcodes.is_empty() {
            let rpos = if w.is_enc() { rcodes.iter().position(|&x| x == (seg_i, ord)) } else { None };
            if w.bm(&mut self.recent_code_hit, rpos.is_some()) {
                let p = w.uniform(rpos.unwrap_or(0) as u32, rcodes.len() as u32) as usize;
                let pair = rcodes.remove(p);
                rcodes.insert(0, pair);
                (seg_i, ord) = pair;
                coded_hot = true;
            }
        }
        if !coded_hot && self.cfg.use_vocab_zipf && !csys.hot_tier0.is_empty() {
            let t0 = csys.hot_tier0_lookup.get(code_s).copied();
            if w.bit(t0.is_some(), 16000) {
                let ws: Vec<u16> = csys.hot_tier0.iter().map(|x| x.2).collect();
                let mut am = AdaptiveModel::from_weights(&ws, 0);
                let idx = w.sym(&mut am, t0.unwrap_or(0));
                (seg_i, ord, _) = csys.hot_tier0[idx];
                coded_hot = true;
            }
        }
        if !coded_hot && self.cfg.use_vocab_zipf && !csys.hot_tier1.is_empty() {
            let t1 = csys.hot_tier1_lookup.get(code_s).copied();
            if w.bit(t1.is_some(), 32768) {
                let idx = w.uniform(t1.unwrap_or(0) as u32, csys.hot_tier1.len() as u32) as usize;
                (seg_i, ord) = csys.hot_tier1[idx];
                coded_hot = true;
            }
        }
        if !coded_hot {
            seg_i = w.uniform(seg_i as u32, csys.segments.len() as u32) as u16;
            ord = w.uniform(ord, csys.segments[seg_i as usize].concepts.len() as u32);
        }
        let rcodes = self.recent_codes.entry(sidx).or_default();
        if rcodes.first() != Some(&(seg_i, ord)) {
            if let Some(p) = rcodes.iter().position(|&x| x == (seg_i, ord)) { rcodes.remove(p); }
            else if rcodes.len() >= 64 { rcodes.pop(); }
            rcodes.insert(0, (seg_i, ord));
        }

        let concept = csys.get(seg_i, ord).unwrap().clone();
        #[cfg(feature = "encode")]
        let tf_in = if w.is_enc() { classify_display(obj.get("display").and_then(Value::as_str), &concept.pt, concept.fsn.as_deref()) } else { DisplayTransform::Absent };
        #[cfg(not(feature = "encode"))]
        let tf_in = DisplayTransform::Absent;
        let mode_in = match &tf_in {
            DisplayTransform::Absent => 0, DisplayTransform::ExactPt => 1, DisplayTransform::LowerPt => 2,
            DisplayTransform::CapFirstPt => 3, DisplayTransform::LowerFirstPt => 4, DisplayTransform::ExactFsn => 5,
            DisplayTransform::SnomedTag(_) => 6, DisplayTransform::CaseFlip(_) => 7, DisplayTransform::Literal => 8,
        };
        let mode = w.sym(&mut self.disp_m, mode_in);
        let (tf, lit) = match mode {
            0 => (DisplayTransform::Absent, None), 1 => (DisplayTransform::ExactPt, None),
            2 => (DisplayTransform::LowerPt, None), 3 => (DisplayTransform::CapFirstPt, None),
            4 => (DisplayTransform::LowerFirstPt, None), 5 => (DisplayTransform::ExactFsn, None),
            6 => { let t = match tf_in { DisplayTransform::SnomedTag(x) => x, _ => 0 }; (DisplayTransform::SnomedTag(w.uniform(t as u32, SNOMED_TAGS.len() as u32) as u8), None) }
            7 => {
                let mut fl = match tf_in { DisplayTransform::CaseFlip(v) => v, _ => Vec::new() };
                let n = w.uniform(fl.len() as u32, 9) as usize;
                if !w.is_enc() { fl.resize(n, 0); }
                for x in &mut fl { *x = w.uniform(*x as u32, 256) as u8; }
                (DisplayTransform::CaseFlip(fl), None)
            }
            _ => {
                let mut s = obj.get("display").and_then(Value::as_str).unwrap_or("").to_owned();
                self.code_text(w, &mut s);
                (DisplayTransform::Literal, Some(s))
            }
        };
        let seg_ver = csys.segment_version(seg_i).map(ToOwned::to_owned);
        let ver_in = if w.is_enc() { obj.get("version").and_then(Value::as_str) } else { None };
        let vmode_in = match ver_in {
            None => 0usize,
            Some(v) if seg_ver.as_deref() == Some(v) => 1,
            Some(_) => 2,
        };
        let vmode = w.sym(&mut self.ver_m, vmode_in);
        let rebuilt_ver: Option<String> = match vmode {
            0 => None,
            1 => seg_ver,
            _ => { let mut vs = ver_in.unwrap_or("").to_owned(); self.code_text(w, &mut vs); Some(vs) }
        };

        let rebuilt_disp = reconstruct_display(&tf, &concept.pt, concept.fsn.as_deref(), lit);
        if mode != 8 {
            if let Some(ref d) = rebuilt_disp {
                self.push_warmup(d);
                if let Some(p) = self.seen_vocab_displays.iter().position(|x| x == d) { self.seen_vocab_displays.remove(p); }
                else if self.seen_vocab_displays.len() >= 128 { self.seen_vocab_displays.pop(); }
                self.seen_vocab_displays.insert(0, d.clone());
            } else {
                self.push_warmup(&concept.pt);
            }
        }
        if !w.is_enc() {
            obj.clear();
            obj.insert("system".into(), Value::String(csys.uri.clone()));
            obj.insert("code".into(), Value::String(concept.code));
            if let Some(d) = rebuilt_disp { obj.insert("display".into(), Value::String(d)); }
            if let Some(v) = rebuilt_ver { obj.insert("version".into(), Value::String(v)); }
        }
        true
    }

    pub(crate) fn code_cc_text(&mut self, w: &mut Wire<'_, '_>, val: &mut Value, parent_obj: &Map<String, Value>) {
        if !w.bit(val.is_string(), 1024) { self.code_raw(w, val); return; }
        let d0 = parent_obj.get("coding").and_then(Value::as_array).and_then(|a| a.first())
            .and_then(|c0| c0.get("display")).and_then(Value::as_str);
        if let Some(disp) = d0 {
            let mode_in = if w.is_enc() {
                let s = val.as_str().unwrap_or("");
                if s == disp { 1 }
                else if s == disp.to_lowercase() { 2 }
                else if s == cap_first_str(disp) { 3 }
                else if s == lower_first_str(disp) { 4 }
                else if s == disp.to_uppercase() { 5 }
                else { 0 }
            } else { 0 };
            let mode = w.sym(&mut self.cc_text_mode_m, mode_in);
            if mode == 1 {
                if !w.is_enc() { *val = Value::String(disp.to_owned()); }
                return;
            } else if (2..=5).contains(&mode) {
                if !w.is_enc() { *val = Value::String(apply_case_or_slot(disp, mode)); }
                return;
            }
        }
        let mut s = val.as_str().unwrap_or("").to_owned();
        self.code_text(w, &mut s);
        if !w.is_enc() { *val = Value::String(s); }
    }

    pub(crate) fn code_uri(&mut self, w: &mut Wire<'_, '_>, s: &mut String) {
        let exact = if w.is_enc() { self.resolved.vocab.exact_uri_idx.get(s.as_str()).copied() } else { None };
        let uuid16 = if w.is_enc() && exact.is_none() { parse_urn_uuid16(s) } else { None };
        let dyn_pos = if w.is_enc() && exact.is_none() && uuid16.is_none() {
            self.seen_dyn_uris.iter().position(|x| x == s)
        } else { None };
        let split = if w.is_enc() && exact.is_none() && uuid16.is_none() && dyn_pos.is_none() {
            split_uri_prefix(s)
        } else { None };
        let pfx_pos = split.and_then(|(p, _)| self.recent_uri_prefixes.iter().position(|x| x == p));
        let mode_in = if exact.is_some() { 0 }
            else if uuid16.is_some() { 1 }
            else if dyn_pos.is_some() { 2 }
            else if pfx_pos.is_some() { 3 }
            else if split.is_some() { 4 }
            else { 5 };
        match w.sym(&mut self.uri_mode_m, mode_in) {
            0 => {
                let idx_in = exact.unwrap_or(0);
                let i = if !self.recent_uris.is_empty() {
                    let rpos = if w.is_enc() { self.recent_uris.iter().position(|&x| x == idx_in) } else { None };
                    if w.bm(&mut self.recent_uri_hit, rpos.is_some()) {
                        let p = code_mtf_idx(w, &mut self.dyn_uri_mtf_m, rpos.unwrap_or(0), self.recent_uris.len());
                        let u = self.recent_uris.remove(p);
                        self.recent_uris.insert(0, u);
                        u
                    } else {
                        let u = w.uniform(idx_in as u32, self.resolved.vocab.exact_uris.len().max(1) as u32) as usize;
                        if self.recent_uris.len() >= 32 { self.recent_uris.pop(); }
                        self.recent_uris.insert(0, u);
                        u
                    }
                } else {
                    let u = w.uniform(idx_in as u32, self.resolved.vocab.exact_uris.len().max(1) as u32) as usize;
                    self.recent_uris.insert(0, u);
                    u
                };
                if let Some(u) = self.resolved.vocab.exact_uris.get(i).cloned() {
                    self.push_warmup(&u);
                    if !w.is_enc() { *s = u; }
                }
            }
            1 => {
                let mut bytes = uuid16.unwrap_or([0u8; 16]);
                for b in &mut bytes { *b = w.uniform(*b as u32, 256) as u8; }
                if !w.is_enc() { *s = format_urn_uuid16(&bytes); }
            }
            2 => {
                let p = code_mtf_idx(w, &mut self.dyn_uri_mtf_m, dyn_pos.unwrap_or(0), self.seen_dyn_uris.len().max(1));
                let hit = self.seen_dyn_uris.remove(p);
                self.seen_dyn_uris.insert(0, hit.clone());
                if !w.is_enc() { *s = hit; }
            }
            3 => {
                let p = code_mtf_idx(w, &mut self.uri_pfx_mtf_m, pfx_pos.unwrap_or(0), self.recent_uri_prefixes.len().max(1));
                let pfx = self.recent_uri_prefixes.remove(p);
                self.recent_uri_prefixes.insert(0, pfx.clone());
                let mut leaf = if w.is_enc() { split.map_or_else(String::new, |(_, l)| l.to_owned()) } else { String::new() };
                self.code_text(w, &mut leaf);
                let full = format!("{pfx}{leaf}");
                if !w.is_enc() { *s = full.clone(); }
                if self.seen_dyn_uris.len() >= 64 { self.seen_dyn_uris.pop(); }
                self.seen_dyn_uris.insert(0, if w.is_enc() { s.clone() } else { full });
            }
            4 => {
                let (mut uri_pfx, mut leaf) = if w.is_enc() {
                    let (p, l) = split.unwrap();
                    (p.to_owned(), l.to_owned())
                } else { (String::new(), String::new()) };
                let best_sp = if w.is_enc() {
                    self.resolved.vocab.url_prefixes.iter().enumerate()
                        .filter(|(_, p)| uri_pfx.starts_with(p.as_str()))
                        .max_by_key(|(_, p)| p.len())
                        .map(|(i, _)| i)
                } else { None };
                if w.bit(best_sp.is_some(), 16000) {
                    let pi = w.uniform(best_sp.unwrap_or(0) as u32, self.resolved.vocab.url_prefixes.len().max(1) as u32) as usize;
                    let sp = self.resolved.vocab.url_prefixes.get(pi).cloned().unwrap_or_default();
                    self.push_warmup(&sp);
                    if w.bit(w.is_enc() && uri_pfx.len() > sp.len(), 32768) {
                        let mut mid = if w.is_enc() { uri_pfx[sp.len()..].to_owned() } else { String::new() };
                        self.code_text(w, &mut mid);
                        if !w.is_enc() { uri_pfx = format!("{sp}{mid}"); }
                    } else if !w.is_enc() { uri_pfx = sp; }
                } else {
                    self.code_text(w, &mut uri_pfx);
                }
                if self.recent_uri_prefixes.len() >= 32 { self.recent_uri_prefixes.pop(); }
                self.recent_uri_prefixes.insert(0, uri_pfx.clone());
                self.code_text(w, &mut leaf);
                let full = format!("{uri_pfx}{leaf}");
                if !w.is_enc() { *s = full.clone(); }
                if self.seen_dyn_uris.len() >= 64 { self.seen_dyn_uris.pop(); }
                self.seen_dyn_uris.insert(0, if w.is_enc() { s.clone() } else { full });
            }
            _ => {
                self.code_text(w, s);
                if self.seen_dyn_uris.len() >= 64 { self.seen_dyn_uris.pop(); }
                self.seen_dyn_uris.insert(0, s.clone());
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Generic Helpers (MTF, URI split, Text slots, Numbers, UUID/B64, SampledData)
// ---------------------------------------------------------------------------

fn code_opt_col_present(w: &mut Wire<'_, '_>, col_present: &mut Option<Vec<bool>>, n_rows: usize, sparse: bool, row_present: &[bool]) {
    let Some(cp) = col_present.as_mut() else { return; };
    if !w.is_enc() { cp.resize(n_rows, false); }
    let all_t = (0..n_rows).all(|i| (!sparse && !row_present[i]) || cp[i]);
    if w.bit(all_t, 24000) {
        for i in 0..n_rows { cp[i] = sparse || row_present[i]; }
    } else {
        let mut bm = BitModel::default();
        for i in 0..n_rows {
            if sparse || row_present[i] { cp[i] = w.bm(&mut bm, cp[i]); }
            else if !w.is_enc() { cp[i] = false; }
        }
    }
}

fn code_bool_vec(w: &mut Wire<'_, '_>, bits: &mut Vec<bool>, len: usize) {
    if !w.is_enc() { bits.resize(len, false); }
    if w.bit(bits.iter().all(|&b| b), 24000) { bits.fill(true); }
    else { let mut bm = BitModel::default(); for b in bits.iter_mut() { *b = w.bm(&mut bm, *b); } }
}

fn code_mtf_idx(w: &mut Wire<'_, '_>, m: &mut AdaptiveModel, pos_in: usize, len: usize) -> usize {
    if len <= 1 { return 0; }
    const BASES: [usize; 9] = [0, 1, 2, 3, 4, 8, 16, 32, 64];
    const SPANS: [usize; 9] = [1, 1, 1, 1, 4, 8, 16, 32, 192];
    let b_in = if w.is_enc() {
        if pos_in < 4 { pos_in }
        else if pos_in < 8 { 4 }
        else if pos_in < 16 { 5 }
        else if pos_in < 32 { 6 }
        else if pos_in < 64 { 7 }
        else { 8 }
    } else { 0 };
    let b = w.sym(m, b_in);
    let base = BASES[b];
    let span = SPANS[b].min(len.saturating_sub(base)).max(1);
    let off = w.uniform(pos_in.saturating_sub(base) as u32, span as u32) as usize;
    (base + off).min(len - 1)
}

fn split_uri_prefix(s: &str) -> Option<(&str, &str)> {
    if !(s.starts_with("http://") || s.starts_with("https://") || s.starts_with("urn:")) { return None; }
    let sep = s.rfind(|c| matches!(c, '/' | '#' | ':'))?;
    let cut = sep + 1;
    if cut >= 8 && cut < s.len() { Some((&s[..cut], &s[cut..])) } else { None }
}

fn cap_first_str(s: &str) -> String {
    let mut chs = s.chars();
    match chs.next() { Some(c) => format!("{}{}", c.to_uppercase(), chs.as_str()), None => String::new() }
}

fn lower_first_str(s: &str) -> String {
    let mut chs = s.chars();
    match chs.next() { Some(c) => format!("{}{}", c.to_lowercase(), chs.as_str()), None => String::new() }
}

fn apply_case_or_slot(disp: &str, mode: usize) -> String {
    if let Some(rest) = disp.strip_prefix("\x1F\x02").and_then(|r| r.strip_suffix("\x1F\x03")) {
        if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
            let op = match mode { 2 => 'L', 3 => 'C', 4 => 'l', _ => 'U' };
            return format!("\x1F\x04{op}{rest}\x1F\x03");
        }
    }
    match mode { 2 => disp.to_lowercase(), 3 => cap_first_str(disp), 4 => lower_first_str(disp), _ => disp.to_uppercase() }
}

#[cfg(feature = "encode")]
fn doc_has_ctrl_1f(v: &Value) -> bool {
    match v {
        Value::String(s) => s.as_bytes().contains(&0x1F),
        Value::Array(a) => a.iter().any(doc_has_ctrl_1f),
        Value::Object(m) => m.iter().any(|(k, val)| k.as_bytes().contains(&0x1F) || doc_has_ctrl_1f(val)),
        _ => false,
    }
}

fn extract_http_tail(u: &str) -> Option<String> {
    let rest = u.strip_prefix("http://").or_else(|| u.strip_prefix("https://"))?;
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() >= 3 {
        Some(format!("{}/{}", parts[parts.len() - 2], parts[parts.len() - 1]))
    } else {
        None
    }
}

fn subst_slots_str(s: &str, pool: &[String]) -> Option<String> {
    if !s.as_bytes().contains(&0x1F) { return None; }
    let mut out = String::with_capacity(s.len() + 16);
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == 0x1F && i + 2 < bytes.len() && bytes[i + 1] == 0x05 {
            // Find matching `\x1F\x06` closing the HTTP-tail wrapper (may contain inner `\x1F\x02...\x1F\x03` slots)
            let mut j = i + 2;
            let mut end_opt = None;
            while j + 1 < bytes.len() {
                if bytes[j] == 0x1F && bytes[j + 1] == 0x06 { end_opt = Some(j); break; }
                j += 1;
            }
            if let Some(end) = end_opt {
                let inner_raw = &s[i + 2..end];
                let inner = subst_slots_str(inner_raw, pool).unwrap_or_else(|| inner_raw.to_owned());
                if let Some(tail) = extract_http_tail(&inner) { out.push_str(&tail); }
                else { out.push_str(&inner); }
                i = end + 2;
                continue;
            }
        }
        if bytes[i] == 0x1F && i + 2 < bytes.len() && (bytes[i + 1] == 0x02 || bytes[i + 1] == 0x04) {
            if let Some(rel_end) = bytes[i + 2..].iter().position(|&b| b == 0x1F) {
                let end = i + 2 + rel_end;
                if bytes.get(end + 1) == Some(&0x03) {
                    if bytes[i + 1] == 0x02 {
                        if let Ok(idx) = std::str::from_utf8(&bytes[i + 2..end]).unwrap_or("").parse::<usize>() {
                            if let Some(rep) = pool.get(idx) { out.push_str(rep); i = end + 2; continue; }
                        }
                    } else if i + 3 < end {
                        let op = bytes[i + 2] as char;
                        if let Ok(idx) = std::str::from_utf8(&bytes[i + 3..end]).unwrap_or("").parse::<usize>() {
                            if let Some(rep) = pool.get(idx) {
                                match op {
                                    'L' => out.push_str(&rep.to_lowercase()),
                                    'C' => out.push_str(&cap_first_str(rep)),
                                    'l' => out.push_str(&lower_first_str(rep)),
                                    _ => out.push_str(&rep.to_uppercase()),
                                }
                                i = end + 2; continue;
                            }
                        }
                    }
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    Some(out)
}

fn subst_slots_val(v: &mut Value, pool: &[String]) {
    match v {
        Value::String(s) => { if let Some(rep) = subst_slots_str(s, pool) { *s = rep; } }
        Value::Array(a) => { for item in a { subst_slots_val(item, pool); } }
        Value::Object(m) => { subst_slots_map(m, pool); }
        _ => {}
    }
}

fn subst_slots_map(m: &mut Map<String, Value>, pool: &[String]) {
    if m.keys().any(|k| k.as_bytes().contains(&0x1F)) {
        let old = std::mem::take(m);
        for (mut k, mut v) in old {
            if let Some(rk) = subst_slots_str(&k, pool) { k = rk; }
            subst_slots_val(&mut v, pool);
            m.insert(k, v);
        }
    } else {
        for v in m.values_mut() { subst_slots_val(v, pool); }
    }
}

fn subst_slots_strip(sp: &mut ViewStripResult, pool: &[String]) {
    subst_slots_val(&mut sp.bundle_default_diffs, pool);
    for td in &mut sp.table_data {
        for v in td.shared.values_mut() { subst_slots_val(v, pool); }
        for lay in &mut td.layers {
            subst_slots_val(&mut lay.common, pool);
            for (_, v) in &mut lay.patches { subst_slots_val(v, pool); }
            for (_, col) in &mut lay.cols {
                if let ColData::IntScalar(pairs) = col { for (_, v) in pairs { subst_slots_val(v, pool); } }
            }
        }
    }
    for cr in &mut sp.companion_records {
        for (_, _, opt) in &mut cr.pairs {
            if let Some(ref mut s) = opt {
                if let Some(rep) = subst_slots_str(s, pool) { *s = rep; }
            }
        }
    }
}

fn has_patch_sentinels(m: &Map<String, Value>) -> bool {
    m.keys().any(|k| matches!(k.as_str(), "$set" | "$d" | "$arr"))
}

pub(crate) fn parse_num(v: &Value) -> Option<(i64, u8, bool)> {
    let n = v.as_number()?;
    if let Some(i) = n.as_i64() { return Some((i, 0, false)); }
    let s = n.to_string();
    if s.contains(['e', 'E']) { return None; }
    let (w, f) = s.split_once('.')?;
    if f.len() > 6 { return None; }
    Some((format!("{w}{f}").parse().ok()?, f.len() as u8, true))
}

pub(crate) fn fmt_num(mant: i64, scale: u8, is_f: bool) -> Value {
    if !is_f && scale == 0 { return Value::Number(mant.into()); }
    Number::from_f64(mant as f64 / 10f64.powi(scale as i32)).map(Value::Number).unwrap_or_else(|| Value::Number(0.into()))
}

#[cfg(feature = "encode")]
fn parse_seq_str_col(vals: &[Value]) -> Option<(String, String, usize, Vec<i64>)> {
    let strs: Vec<&str> = vals.iter().map(Value::as_str).collect::<Option<Vec<_>>>()?;
    if strs.len() < 4 { return None; }
    let b0 = strs[0].as_bytes();
    let mut pfx_len = b0.len();
    for s in &strs[1..] {
        let sb = s.as_bytes();
        let lim = pfx_len.min(sb.len());
        let mut i = 0;
        while i < lim && b0[i] == sb[i] { i += 1; }
        pfx_len = i;
    }
    while pfx_len > 0 && b0[pfx_len - 1].is_ascii_digit() { pfx_len -= 1; }
    while pfx_len > 0 && !strs[0].is_char_boundary(pfx_len) { pfx_len -= 1; }

    let mut sfx_len = strs.iter().map(|s| s.len() - pfx_len).min().unwrap_or(0);
    for s in &strs[1..] {
        let sb = s.as_bytes();
        let lim = sfx_len.min(sb.len() - pfx_len);
        let mut i = 0;
        while i < lim && b0[b0.len() - 1 - i] == sb[sb.len() - 1 - i] { i += 1; }
        sfx_len = i;
    }
    while sfx_len > 0 && b0[b0.len() - sfx_len].is_ascii_digit() { sfx_len -= 1; }
    while sfx_len > 0 && !strs[0].is_char_boundary(strs[0].len() - sfx_len) { sfx_len -= 1; }

    let (pfx, sfx) = (&strs[0][..pfx_len], &strs[0][strs[0].len() - sfx_len..]);
    let mut nums = Vec::with_capacity(strs.len());
    let mut any_leading_zero = false;
    let first_mid_len = strs[0].len().checked_sub(pfx_len + sfx_len)?;
    let mut all_same_len = true;
    for s in &strs {
        let end = s.len().checked_sub(sfx_len)?;
        if end <= pfx_len { return None; }
        let mid = &s[pfx_len..end];
        if mid.len() > 18 || !mid.bytes().all(|c| c.is_ascii_digit()) { return None; }
        if mid.len() != first_mid_len { all_same_len = false; }
        if mid.len() > 1 && mid.starts_with('0') { any_leading_zero = true; }
        nums.push(mid.parse::<i64>().ok()?);
    }
    let pad = if any_leading_zero {
        if all_same_len && (1..=18).contains(&first_mid_len) { first_mid_len } else { return None }
    } else { 0 };
    for (s, &num) in strs.iter().zip(&nums) {
        let rebuilt = if pad == 0 { format!("{pfx}{num}{sfx}") } else { format!("{pfx}{num:0pad$}{sfx}") };
        if rebuilt != *s { return None; }
    }
    Some((pfx.to_owned(), sfx.to_owned(), pad, nums))
}

#[cfg(feature = "encode")]
fn parse_sd_token(tok: &str) -> Option<(i64, u8)> {
    if tok.is_empty() || tok.starts_with('+') { return None; }
    if let Some((w, f)) = tok.split_once('.') {
        if w.is_empty() || f.is_empty() || f.len() > 4 || !f.bytes().all(|c| c.is_ascii_digit()) { return None; }
        let (neg, wdigits) = if let Some(rest) = w.strip_prefix('-') { (true, rest) } else { (false, w) };
        if wdigits.is_empty() || !wdigits.bytes().all(|c| c.is_ascii_digit()) { return None; }
        let mag = wdigits.parse::<i64>().ok()?.checked_mul(10i64.pow(f.len() as u32))?.checked_add(f.parse::<i64>().ok()?)?;
        Some((if neg { mag.checked_neg()? } else { mag }, f.len() as u8))
    } else {
        let (neg, digits) = if let Some(rest) = tok.strip_prefix('-') { (true, rest) } else { (false, tok) };
        if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_digit()) { return None; }
        let mag: i64 = digits.parse().ok()?;
        Some((if neg { mag.checked_neg()? } else { mag }, 0))
    }
}

#[cfg(feature = "encode")]
fn parse_sampled_data(s: &str) -> Option<(usize, u32, u8, Vec<(usize, u8)>, Vec<i64>)> {
    if s.len() < 8 { return None; }
    let toks: Vec<&str> = s.split(' ').collect();
    if toks.len() < 4 { return None; }
    let (mut specials, mut raw_nums, mut max_sc) = (Vec::new(), Vec::with_capacity(toks.len()), 0u8);
    for (i, &tok) in toks.iter().enumerate() {
        match tok {
            "E" => specials.push((i, 0u8)),
            "L" => specials.push((i, 1u8)),
            "U" => specials.push((i, 2u8)),
            _ => { let (m, sc) = parse_sd_token(tok)?; max_sc = max_sc.max(sc); raw_nums.push((m, sc)); }
        }
    }
    if raw_nums.len() < 4 { return None; }
    let mut svec = Vec::with_capacity(raw_nums.len());
    for &(m, sc) in &raw_nums { svec.push(m.checked_mul(10i64.pow((max_sc - sc) as u32))?); }
    for &fm in if max_sc == 0 { &[0u32][..] } else { &[1u32, 2u32][..] } {
        if format_sampled_data(toks.len(), fm, max_sc, &specials, &svec) == s {
            return Some((toks.len(), fm, max_sc, specials, svec));
        }
    }
    None
}

fn format_sampled_data(n: usize, fmt_mode: u32, max_sc: u8, specials: &[(usize, u8)], svec: &[i64]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(n * 4);
    let (mut si, mut ni, p10) = (0usize, 0usize, 10u64.pow(max_sc as u32));
    for i in 0..n {
        if i > 0 { out.push(' '); }
        if si < specials.len() && specials[si].0 == i {
            out.push(match specials[si].1 { 0 => 'E', 1 => 'L', _ => 'U' });
            si += 1;
        } else {
            let sv = svec.get(ni).copied().unwrap_or(0);
            ni += 1;
            if fmt_mode == 0 || max_sc == 0 {
                let _ = write!(&mut out, "{sv}");
            } else {
                let abs = sv.unsigned_abs();
                if sv < 0 { out.push('-'); }
                let _ = write!(&mut out, "{}.{:0w$}", abs / p10, abs % p10, w = max_sc as usize);
                if fmt_mode == 2 {
                    while out.ends_with('0') { out.pop(); }
                    if out.ends_with('.') { out.pop(); }
                }
            }
        }
    }
    out
}

fn parse_urn_uuid16(s: &str) -> Option<[u8; 16]> {
    let b = s.strip_prefix("urn:uuid:")?.as_bytes();
    if b.len() != 36 || b[8] != b'-' || b[13] != b'-' || b[18] != b'-' || b[23] != b'-' { return None; }
    let nib = |c: u8| match c { b'0'..=b'9' => Some(c - b'0'), b'a'..=b'f' => Some(c - b'a' + 10), _ => None };
    let (mut out, mut oi, mut i) = ([0u8; 16], 0usize, 0usize);
    while i < 36 {
        if b[i] == b'-' { i += 1; continue; }
        out[oi] = (nib(b[i])? << 4) | nib(b[i + 1])?;
        oi += 1; i += 2;
    }
    if oi == 16 && format_urn_uuid16(&out) == s { Some(out) } else { None }
}

fn format_urn_uuid16(bytes: &[u8; 16]) -> String {
    const H: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(45);
    s.push_str("urn:uuid:");
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(i, 4 | 6 | 8 | 10) { s.push('-'); }
        s.push(H[(b >> 4) as usize] as char);
        s.push(H[(b & 0x0F) as usize] as char);
    }
    s
}

fn decode_b64url32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 43 { return None; }
    let val = |c: u8| match c {
        b'A'..=b'Z' => Some(c - b'A'), b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52), b'-' => Some(62), b'_' => Some(63), _ => None,
    };
    let (mut out, mut acc, mut bits, mut oi) = ([0u8; 32], 0u32, 0u32, 0usize);
    for &c in s.as_bytes() {
        acc = (acc << 6) | val(c)? as u32;
        bits += 6;
        if bits >= 8 { bits -= 8; if oi < 32 { out[oi] = ((acc >> bits) & 0xFF) as u8; oi += 1; } }
    }
    if oi == 32 && encode_b64url32(&out) == s { Some(out) } else { None }
}

fn encode_b64url32(bytes: &[u8; 32]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let (mut out, mut acc, mut bits) = (String::with_capacity(43), 0u32, 0u32);
    for &b in bytes {
        acc = (acc << 8) | b as u32;
        bits += 8;
        while bits >= 6 { bits -= 6; out.push(A[((acc >> bits) & 63) as usize] as char); }
    }
    if bits > 0 { out.push(A[((acc << (6 - bits)) & 63) as usize] as char); }
    out
}

#[cfg(all(test, feature = "encode"))]
mod tests {
    use super::*;
    use crate::text_ppm::StaticTextModel;
    use crate::cbor::{decode_cbor, encode_canonical};
    use crate::merkle::{
        CalendarGridPrior, CohortCalendarPrior, CondColGe, ManifestObj, NeighborPredictor,
        PriorObj, SeriesPredictorSpec, TableObj,
    };
    use crate::numeric::{code_daily_set_row, code_int_series, code_spatial_bool_matrix, code_spatial_int_matrix};
    use crate::schema::{
        FhirElemDef, FhirTypeDef, SchemaObj, ValueSetDef, ELEM_FLAG_IS_ARRAY, ELEM_FLAG_IS_CHOICE,
        TYPE_KIND_COMPLEX, TYPE_KIND_RESOURCE,
    };
    use crate::view::{
        IndexedLayerDef, IndexedTableDef, KeyExtractDef, MatchRule, Selector, SharedFieldDef,
        TableColDef, ViewObj, ViewProfile,
    };
    use crate::vocab::{VocabConcept, VocabObj, VocabSystem};

    fn sample_schema() -> SchemaObj {
        SchemaObj {
            id: "test-r4".into(),
            fhir_version: "R4".into(),
            primitives: vec!["boolean".into(), "code".into(), "dateTime".into(), "decimal".into(), "id".into(), "integer".into(), "string".into(), "uri".into()],
            url_prefixes: vec!["http://hl7.org/fhir/".into()],
            valuesets: vec![
                ValueSetDef { codes: vec!["collection".into(), "document".into()] },
                ValueSetDef { codes: vec!["final".into(), "amended".into(), "preliminary".into()] },
            ],
            types: vec![
                FhirTypeDef { name: "Bundle".into(), kind: TYPE_KIND_RESOURCE, elements: vec![
                    FhirElemDef { name: "type".into(), flags: 0, types: vec!["code".into()], vs_idx: Some(0) },
                    FhirElemDef { name: "timestamp".into(), flags: 0, types: vec!["dateTime".into()], vs_idx: None },
                ]},
                FhirTypeDef { name: "Coding".into(), kind: TYPE_KIND_COMPLEX, elements: vec![
                    FhirElemDef { name: "system".into(), flags: 0, types: vec!["uri".into()], vs_idx: None },
                    FhirElemDef { name: "code".into(), flags: 0, types: vec!["code".into()], vs_idx: None },
                    FhirElemDef { name: "display".into(), flags: 0, types: vec!["string".into()], vs_idx: None },
                ]},
                FhirTypeDef { name: "CodeableConcept".into(), kind: TYPE_KIND_COMPLEX, elements: vec![
                    FhirElemDef { name: "coding".into(), flags: ELEM_FLAG_IS_ARRAY, types: vec!["Coding".into()], vs_idx: None },
                    FhirElemDef { name: "text".into(), flags: 0, types: vec!["string".into()], vs_idx: None },
                ]},
                FhirTypeDef { name: "Quantity".into(), kind: TYPE_KIND_COMPLEX, elements: vec![
                    FhirElemDef { name: "value".into(), flags: 0, types: vec!["decimal".into()], vs_idx: None },
                    FhirElemDef { name: "unit".into(), flags: 0, types: vec!["string".into()], vs_idx: None },
                    FhirElemDef { name: "system".into(), flags: 0, types: vec!["uri".into()], vs_idx: None },
                    FhirElemDef { name: "code".into(), flags: 0, types: vec!["code".into()], vs_idx: None },
                ]},
                FhirTypeDef { name: "Reference".into(), kind: TYPE_KIND_COMPLEX, elements: vec![
                    FhirElemDef { name: "reference".into(), flags: 0, types: vec!["string".into()], vs_idx: None },
                ]},
                FhirTypeDef { name: "Patient".into(), kind: TYPE_KIND_RESOURCE, elements: vec![
                    FhirElemDef { name: "id".into(), flags: 0, types: vec!["id".into()], vs_idx: None },
                    FhirElemDef { name: "active".into(), flags: 0, types: vec!["boolean".into()], vs_idx: None },
                ]},
                FhirTypeDef { name: "Observation".into(), kind: TYPE_KIND_RESOURCE, elements: vec![
                    FhirElemDef { name: "status".into(), flags: 0, types: vec!["code".into()], vs_idx: Some(1) },
                    FhirElemDef { name: "code".into(), flags: 0, types: vec!["CodeableConcept".into()], vs_idx: None },
                    FhirElemDef { name: "subject".into(), flags: 0, types: vec!["Reference".into()], vs_idx: None },
                    FhirElemDef { name: "effective".into(), flags: ELEM_FLAG_IS_CHOICE, types: vec!["dateTime".into(), "string".into()], vs_idx: None },
                    FhirElemDef { name: "value".into(), flags: ELEM_FLAG_IS_CHOICE, types: vec!["Quantity".into(), "boolean".into(), "string".into()], vs_idx: None },
                    FhirElemDef { name: "id".into(), flags: 0, types: vec!["id".into()], vs_idx: None },
                ]},
            ],
        }
    }

    #[test]
    fn canonical_cbor_flat_manifest_and_stacked_versioned_vocab() {
        let a = serde_json::json!({"z": 1, "a": 1.0, "bb": [true, null, -42]});
        let b = serde_json::json!({"bb": [true, null, -42], "a": 1.0, "z": 1});
        let ca = encode_canonical(&a).unwrap();
        let cb = encode_canonical(&b).unwrap();
        assert_eq!(ca, cb);
        assert!(decode_cbor(&ca).is_ok());

        let mut store = MerkleStore::new_memory();
        let sh = store.put_schema(&sample_schema()).unwrap();
        let v_base = store.put_vocab(&VocabObj {
            id: "loinc-base".into(),
            systems: vec![VocabSystem::from_concepts("http://loinc.org", vec![
                VocabConcept { code: "8310-5".into(), pt: "Body temperature".into(), fsn: None },
                VocabConcept { code: "8867-4".into(), pt: "Heart rate".into(), fsn: None },
            ]).with_version(Some("2.78".into()), Some("intl".into()))],
            ..Default::default()
        }).unwrap();
        let v_delta = store.put_vocab(&VocabObj {
            id: "loinc-delta".into(),
            systems: vec![VocabSystem::from_concepts("http://loinc.org", vec![
                VocabConcept { code: "29463-7".into(), pt: "Body weight".into(), fsn: None },
            ]).with_version(Some("2.80".into()), Some("intl".into()))],
            ..Default::default()
        }).unwrap();
        let p_hot = store.put_prior(&PriorObj {
            id: "p-hot".into(),
            hot_ordinals: BTreeMap::from([("http://loinc.org".into(), vec![0, 2])]),
            ..Default::default()
        }).unwrap();
        let m = store.put_manifest(&ManifestObj {
            id: "flat-test".into(),
            schema: Some(hex_encode(&sh)),
            vocab: vec![hex_encode(&v_base), hex_encode(&v_delta)],
            prior: vec![hex_encode(&p_hot)],
            ..Default::default()
        }).unwrap();
        let res = store.resolve_manifest(m).unwrap();
        assert_eq!(res.manifest_id, "flat-test");
        let loinc = res.vocab.system("http://loinc.org").unwrap();
        assert_eq!(loinc.segments.len(), 2);
        assert_eq!(loinc.resolve_global_ordinal(2), Some((1, 0)));
        assert_eq!(loinc.segment_version(1), Some("2.80"));
        assert_eq!(loinc.hot_tier1.len(), 2);

        let mut eng = MerkleEngine::new(store);
        let doc = serde_json::json!({
            "resourceType": "Bundle", "type": "collection",
            "entry": [
                {"resource": {"resourceType": "Observation", "status": "final", "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}]}}},
                {"resource": {"resourceType": "Observation", "status": "final", "code": {"coding": [{"system": "http://loinc.org", "version": "2.78", "code": "8867-4", "display": "Heart rate"}]}}},
                {"resource": {"resourceType": "Observation", "status": "final", "code": {"coding": [{"system": "http://loinc.org", "version": "2.80", "code": "29463-7", "display": "Body weight"}]}}},
                {"resource": {"resourceType": "Observation", "status": "final", "code": {"coding": [{"system": "http://loinc.org", "version": "2.99-custom", "code": "8310-5", "display": "Body temperature"}]}}}
            ]
        });
        let card = eng.encode_card(&doc, Some(m), &AblationConfig::a4_full()).unwrap();
        let rt = eng.decode_card(&card).unwrap();
        assert!(canon_eq(&doc, &rt), "Coding.version round-trip mismatch");
    }

    #[test]
    fn numeric_series_spatial_and_daily_set_roundtrip() {
        let sib = vec![10i64, 20, 30, 40, 50, 60];
        let tgt = vec![20i64, 41, 60, 79, 100, 121];
        let specs = vec![SeriesPredictorSpec { name: "2x".into(), terms: vec![(0, 2)], divisor: 1, rounding: "trunc_zero".into() }];
        let mut enc = RangeEncoder::new();
        let mut im = IntModel::new();
        let (mut v_enc, mut mat_i, mut mat_b, mut ds) = (tgt.clone(), vec![2i64, 2, 3, 4, 4, 3], vec![false, false, false, true, true, false], vec![true, false, true, false, false, true]);
        let np = NeighborPredictor { id: "p".into(), matrix_name: Some("d".into()), length: 6, order_perm: vec![0, 1, 2, 3, 4, 5], reset_indices: vec![0, 3], cond_col_ge: Some(CondColGe { matrix: "d".into(), threshold: 4 }), ..Default::default() };
        {
            let mut w = Wire::Enc(&mut enc);
            code_int_series(&mut w, &mut im, &mut v_enc, tgt.len(), &specs, &[&sib]);
            code_spatial_int_matrix(&mut w, &mut im, &mut mat_i, 6, Some(&np), None);
            code_spatial_bool_matrix(&mut w, &mut mat_b, 6, Some(&np), Some((&mat_i, 4)), None);
            let mut sm = [BitModel::default(); 6];
            code_daily_set_row(&mut w, &mut ds, 6, &mut sm);
        }
        let bytes = enc.finish();
        let mut dec = RangeDecoder::new(&bytes).unwrap();
        let mut im2 = IntModel::new();
        let (mut v_dec, mut mi2, mut mb2, mut ds2) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        {
            let mut w = Wire::Dec(&mut dec);
            code_int_series(&mut w, &mut im2, &mut v_dec, tgt.len(), &specs, &[&sib]);
            code_spatial_int_matrix(&mut w, &mut im2, &mut mi2, 6, Some(&np), None);
            code_spatial_bool_matrix(&mut w, &mut mb2, 6, Some(&np), Some((&mi2, 4)), None);
            let mut sm = [BitModel::default(); 6];
            code_daily_set_row(&mut w, &mut ds2, 6, &mut sm);
        }
        assert_eq!(v_dec, tgt);
        assert_eq!(mi2, mat_i);
        assert_eq!(mb2, mat_b);
        assert_eq!(ds2, ds);
    }

    #[test]
    fn full_engine_ablation_and_open_world_lossless() {
        let mut store = MerkleStore::new_memory();
        let sh = store.put_schema(&sample_schema()).unwrap();
        let mut tm = StaticTextModel::default();
        tm.o0[b'e' as usize] = 40;
        tm.o1_off = vec![0; 257];
        let tmh = store.put_text_model(&tm).unwrap();
        let mut hw = BTreeMap::new();
        hw.insert("8310-5".into(), 1000);
        let vh = store.put_vocab(&VocabObj {
            id: "v1".into(),
            systems: vec![VocabSystem::from_concepts("http://loinc.org", vec![
                VocabConcept { code: "8310-5".into(), pt: "Body temperature".into(), fsn: None },
                VocabConcept { code: "8867-4".into(), pt: "Heart rate".into(), fsn: None },
            ])],
            hot_weights: BTreeMap::from([("http://loinc.org".into(), hw)]),
            ..Default::default()
        }).unwrap();
        let ph = store.put_prior(&PriorObj {
            id: "p1".into(),
            calendar_grid: Some(CalendarGridPrior {
                enabled: true, max_span_days: 365, periodic_lag: 7, periodic_window: 1,
                cohort_priors: BTreeMap::from([("http://loinc.org|8310-5".into(), CohortCalendarPrior { periodic_lag: 7, periodic_window: 1, ..Default::default() })]),
            }),
            ..Default::default()
        }).unwrap();
        let th = store.put_table(&TableObj {
            id: "t1".into(),
            tables: BTreeMap::from([("slots".into(), BTreeMap::from([("1".into(), serde_json::json!({"lbl": "A"})), ("2".into(), serde_json::json!({"lbl": "B"}))]))]),
            ..Default::default()
        }).unwrap();
        let wh = store.put_view(&ViewObj {
            id: "w1".into(),
            profiles: vec![ViewProfile {
                id: "test-prof".into(),
                match_rule: MatchRule { always: true, ..Default::default() },
                indexed_tables: vec![IndexedTableDef {
                    id: "ks".into(), table: "slots".into(), keys: vec!["1".into(), "2".into()],
                    shared_fields: vec![SharedFieldDef { name: "subject".into(), path: "subject".into() }],
                    layers: vec![IndexedLayerDef {
                        id: "c1".into(),
                        selector: Selector { resource_type: Some("Observation".into()), code: Some("8867-4".into()), ..Default::default() },
                        key_extract: KeyExtractDef { path: "id".into() },
                        sparse: false,
                        sites: 0,
                        columns: vec![TableColDef {
                            name: "value".into(),
                            kind: "enum".into(),
                            path: Some("valueString".into()),
                            values: vec!["ok".into(), "high".into()],
                            default_value: Some(Value::String("ok".into())),
                            ..Default::default()
                        }],
                        template: serde_json::json!({"resourceType": "Observation", "id": "{{key}}", "status": "final", "subject": {"$copyVar": "subject"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8867-4", "display": "Heart rate"}]}, "valueString": "{{value}}"}),
                    }],
                }],
                ..Default::default()
            }],
        }).unwrap();
        let mh = store.put_manifest(&ManifestObj {
            id: "m1".into(), schema: Some(hex_encode(&sh)), text_model: Some(hex_encode(&tmh)),
            vocab: vec![hex_encode(&vh)], prior: vec![hex_encode(&ph)],
            table: vec![hex_encode(&th)], view: vec![hex_encode(&wh)],
            ..Default::default()
        }).unwrap();
        store.register_alias(1, mh).unwrap();

        let doc = serde_json::json!({
            "resourceType": "Bundle", "type": "collection", "timestamp": "2026-01-05T08:00:00Z",
            "unknownBundleField": [1, 1.0, {"nested": true}],
            "entry": [
                {"fullUrl": "resource:0", "resource": {"resourceType": "Patient", "id": "p0", "active": true}},
                {"fullUrl": "resource:1", "resource": {"resourceType": "Observation", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}], "text": "body temperature"}, "effectiveDateTime": "2026-01-01T07:00:00Z", "valueQuantity": {"value": 36.5, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}}},
                {"fullUrl": "resource:2", "resource": {"resourceType": "Observation", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "body temperature"}]}, "effectiveDateTime": "2026-01-02T07:05:00Z", "valueQuantity": {"value": 36.6, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}}},
                {"fullUrl": "resource:3", "resource": {"resourceType": "Observation", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}]}, "effectiveDateTime": "2026-01-03T07:02:00Z", "valueQuantity": {"value": 36.7, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}}},
                {"fullUrl": "resource:4", "resource": {"resourceType": "Observation", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}]}, "effectiveDateTime": "2026-01-04T07:01:00Z", "valueQuantity": {"value": 36.8, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}}},
                {"fullUrl": "resource:5", "resource": {"resourceType": "Observation", "id": "1", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8867-4", "display": "Heart rate"}]}, "valueString": "ok"}},
                {"fullUrl": "resource:6", "resource": {"resourceType": "CustomUnknownResource", "x": 1, "y": 1.0}}
            ]
        });

        let mut eng = MerkleEngine::new(store);
        eng.set_a0_baseline(mh);
        let env_doc = serde_json::json!({
            "bundle": doc.clone(),
            "shlink": {
                "url": "https://example.org/shlink/manifest",
                "key": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
                "exp": 1893456000, "flag": "L", "label": "Patient Record"
            }
        });
        for d in [&doc, &env_doc] {
            for (cfg, m_opt) in [
                (AblationConfig::a0_flat(), None),
                (AblationConfig::a1_vocab(HashMode::Full32), Some(mh)),
                (AblationConfig::a2_prior(HashMode::Prefix16), Some(mh)),
                (AblationConfig::a3_table(HashMode::Alias1), Some(mh)),
                (AblationConfig::a4_full(), Some(mh)),
            ] {
                let card = eng.encode_card(d, m_opt, &cfg).unwrap();
                let hdr = inspect_card_header(&card).unwrap();
                assert_eq!(hdr.payload_codec, 1);
                let rt = eng.decode_card(&card).unwrap();
                assert!(canon_eq(d, &rt), "roundtrip mismatch for {cfg:?}:\nexpected={d}\ngot={rt}");
            }
        }
        // Adversarial HTTP fullUrl + relative Type/id ref + control byte `\x1F` + CodeableConcept.text case-fold
        let http_ref_doc = serde_json::json!({
            "resourceType": "Bundle", "type": "collection",
            "entry": [
                {
                    "fullUrl": "https://ehr.example.org/fhir/Patient/pat-42",
                    "resource": { "resourceType": "Patient", "id": "pat-42", "active": true }
                },
                {
                    "fullUrl": "https://ehr.example.org/fhir/Observation/obs-1",
                    "resource": {
                        "resourceType": "Observation", "id": "obs-1", "status": "final",
                        "subject": { "reference": "Patient/pat-42" },
                        "code": {
                            "coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}],
                            "text": "body temperature"
                        }
                    }
                }
            ]
        });
        let card_http = eng.encode_card(&http_ref_doc, Some(mh), &AblationConfig::a4_full()).unwrap();
        let rt_http = eng.decode_card(&card_http).unwrap();
        assert!(canon_eq(&http_ref_doc, &rt_http), "HTTP fullUrl + relative ref roundtrip mismatch");

        let tricky = serde_json::json!({
            "resourceType": "Bundle", "type": "collection",
            "entry": [{
                "fullUrl": "http://example.org/fhir/us/test/Patient/p1",
                "resource": {
                    "resourceType": "Observation", "id": "obs\x1F1", "status": "final",
                    "code": {
                        "coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}],
                        "text": "body temperature"
                    }
                }
            }]
        });
        let card = eng.encode_card(&tricky, Some(mh), &AblationConfig::a4_full()).unwrap();
        let rt = eng.decode_card(&card).unwrap();
        assert!(canon_eq(&tricky, &rt), "tricky roundtrip mismatch");
    }
}
