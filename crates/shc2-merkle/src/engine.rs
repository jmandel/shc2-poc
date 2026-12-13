//! Unified, 100% domain-agnostic single-coder Merkle FHIR codec (`SPEC.md` §4–§6).
//!
//! Card wire format (`SH2` v1): single 32-bit range-coded stream combining Dremel columnar
//! structure (`dremel.rs`), numeric/spatial/calendar predictors (`numeric.rs`), and
//! Pass-1-warmed Order-0..5 PPMD (`text_ppm.rs`) with optional public-lexicon `StaticTextModel`.
//! **Zero Brotli on card payloads.**

use crate::cbor::{cbor_to_json, decode_cbor, json_to_cbor, to_cbor_bytes, CborVal};
use crate::dremel::extract_generic_date;
#[cfg(feature = "encode")]
use crate::dremel::{compute_topo_korder, primary_code_key, should_subgroup};
use crate::merkle::{
    hex_encode, MerkleStore, NeighborPredictor, ResolvedManifest, SeriesPredictorSpec, SeriesRef, Sha256Hash,
};
use crate::numeric::{
    code_calendar_grid, code_date, code_int_series, code_spatial_bool_matrix, code_spatial_int_matrix,
    code_timestamp_series, exact_i64, fmt_dec, format_iso_date, parse_dec, parse_iso_date, series_safe, CalSharedState,
    ParsedIsoDate,
};
#[cfg(feature = "encode")]
use crate::range::RangeEncoder;
use crate::range::{ctx_hash, AdaptiveModel, BitModel, HierKt, IntModel, RangeDecoder, Wire};
use crate::predict::PredIndex;
use crate::table::TableIndex;
use crate::text_ppm::TextPpm;
#[cfg(feature = "encode")]
use crate::view::view_strip;
use crate::view::{
    canon_eq, col_enum_domain, view_reconstruct, ColData, CompanionRecord,
    IndexedTableData, ViewObj, ViewStripResult,
};
#[cfg(feature = "encode")]
use crate::vocab::classify_display;
use crate::vocab::{reconstruct_display, DisplayTransform, FoldSpec, SNOMED_TAGS};
use crate::{Error, Result};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub const CARD_MAGIC: &[u8; 3] = b"SH2";

/// The Coding members the fast path rebuilds; the rest of a Coding is its residual.
pub(crate) const CODING_FAST_MEMBERS: &[&str] = &["system", "code", "display", "version"];

/// Upper bound on the items (array elements, string bytes, pool entries) one card may declare.
pub const CARD_ITEM_BUDGET: usize = 1 << 21;

/// Copied strings and member names are byte buffers. Track their memory separately
/// so a repeated long system URI does not consume one structural item per byte.
const CARD_COPY_BYTES: usize = 1 << 23;

pub const CARD_TEXT_BASE: usize = 1 << 16;

/// Most literal text (bytes) a card whose range-coded stream has `stream_len` bytes may carry:
/// `2^16 + 256 * stream_len` (no real text compresses 256:1 under the PPM coder).
pub fn card_text_budget(stream_len: usize) -> usize { CARD_TEXT_BASE.saturating_add(stream_len.saturating_mul(256)) }

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardBreakdown {
    pub header_bytes: usize,
    pub arith_bytes: usize,
    pub text_bytes: usize,
    pub raw_bytes: usize,
    pub total_bytes: usize,
    pub prediction_hits: usize,
    pub prediction_misses: usize,
    /// Ideal model costs, already included in the arithmetic stream.
    pub prediction_bits: f64,
    pub escape_bits: f64,
    #[cfg(feature = "encode")]
    pub costs: Vec<crate::cost::Cost>,
}

const BASE_FRAME: u8 = 0x04;
const MANIFEST_FRAME: u8 = 0xf7;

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
    pub manifest_hash: Option<String>,
    pub header_bytes: usize,
    pub arith_len: usize,
    pub text_len: usize,
    pub raw_len: usize,
}

impl CardHeaderInfo {
    pub fn to_json_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("magic".into(), Value::String(self.magic.clone()));
        m.insert("version".into(), Value::Number(self.version.into()));
        m.insert("frameFlags".into(), Value::Number(self.frame_flags.into()));
        m.insert("hashMode".into(), Value::Number(self.hash_mode.into()));
        m.insert("hashModeName".into(), Value::String(self.hash_mode_name.into()));
        m.insert("payloadCodec".into(), Value::Number(self.payload_codec.into()));
        m.insert("manifestHash".into(), self.manifest_hash.as_ref().map_or(Value::Null, |s| Value::String(s.clone())));
        m.insert("headerBytes".into(), Value::Number(self.header_bytes.into()));
        m.insert("arithLen".into(), Value::Number(self.arith_len.into()));
        m.insert("textLen".into(), Value::Number(self.text_len.into()));
        m.insert("rawLen".into(), Value::Number(self.raw_len.into()));
        Value::Object(m)
    }
}

/// Inspection and decoding share one parser, including unsupported-mode checks.
struct Frame<'a> {
    manifest: Option<Sha256Hash>,
    stream: &'a [u8],
}

fn parse_frame(card: &[u8]) -> Result<Frame<'_>> {
    if card.len() < 9 || &card[..3] != CARD_MAGIC {
        return Err(Error::Format("bad SH2 magic or truncated card".into()));
    }
    let (manifest, stream) = match card[3] {
        BASE_FRAME => {
            if card[4] != 0 { return Err(Error::Format("invalid Base marker".into())); }
            (None, &card[5..])
        }
        MANIFEST_FRAME => {
            let Some((hash, stream)) = card[4..].split_first_chunk::<32>() else {
                return Err(Error::Format("truncated manifest digest".into()));
            };
            (Some(*hash), stream)
        }
        _ => return Err(Error::Format("unsupported SH2 frame".into())),
    };
    if stream.len() < 4 { return Err(Error::Format("truncated SH2 range stream".into())); }
    Ok(Frame { manifest, stream })
}

/// Inspect an SH2 header without loading any Pack.
pub fn inspect_card_header(card: &[u8]) -> Result<CardHeaderInfo> {
    let Frame { manifest, stream } = parse_frame(card)?;
    let frame_flags = card[3];
    let hash_mode_name = if manifest.is_some() { "full32" } else { "none0" };
    let manifest_hash = manifest.map(|h| hex_encode(&h));
    let arith_len = stream.len();
    let header_bytes = card.len() - arith_len;
    Ok(CardHeaderInfo {
        magic: "SH2".into(),
        version: 1,
        frame_flags,
        hash_mode: frame_flags & 3,
        hash_mode_name,
        payload_codec: 1,
        manifest_hash,
        header_bytes,
        arith_len,
        text_len: 0,
        raw_len: 0,
    })
}

pub(crate) struct CachedManifest {
    pub(crate) resolved: ResolvedManifest,
    table_idx: TableIndex,
    /// Code-system alias URI → system URI (SPEC §3.3), for view and table matching.
    aliases: BTreeMap<String, String>,
    /// The view's predictions, by member context (SPEC §3.6.8).
    pred_idx: PredIndex,
}

impl CachedManifest {
    fn from_resolved(resolved: ResolvedManifest) -> Self {
        let table_idx = TableIndex::compile(&resolved.table_rules, &resolved.tables);
        let aliases = resolved.vocab.alias_idx.iter().map(|(a, &(si, _))| (a.clone(), resolved.vocab.systems[si].uri.clone())).collect();
        let pred_idx = PredIndex::compile(resolved.view.as_ref());
        Self { resolved, table_idx, aliases, pred_idx }
    }
}

pub struct MerkleEngine {
    pub store: MerkleStore,
    a0_baseline: Option<Sha256Hash>,
    cache: BTreeMap<Sha256Hash, Arc<CachedManifest>>,
}

impl MerkleEngine {
    pub fn new(store: MerkleStore) -> Self {
        Self { store, a0_baseline: None, cache: BTreeMap::new() }
    }
    pub fn set_a0_baseline(&mut self, hash: Sha256Hash) { self.a0_baseline = Some(hash); }
    pub fn clear_cache(&mut self) { self.cache.clear(); }

    pub(crate) fn resolve_cached(&mut self, hash: Option<Sha256Hash>) -> Result<Arc<CachedManifest>> {
        let h = hash.or(self.a0_baseline)
            .ok_or_else(|| Error::NotFound("Base manifest is not configured".into()))?;
        if let Some(m) = self.cache.get(&h) { return Ok(Arc::clone(m)); }
        let cm = Arc::new(CachedManifest::from_resolved(self.store.resolve_manifest(h)?));
        self.cache.insert(h, Arc::clone(&cm));
        Ok(cm)
    }

    #[cfg(feature = "encode")]
    pub fn encode_card(&mut self, doc: &Value, manifest_hash: Option<Sha256Hash>) -> Result<Vec<u8>> {
        Ok(self.encode_card_with_breakdown(doc, manifest_hash)?.0)
    }

    #[cfg(feature = "encode")]
    pub fn encode_card_with_breakdown(
        &mut self,
        doc: &Value,
        manifest_hash: Option<Sha256Hash>,
    ) -> Result<(Vec<u8>, CardBreakdown)> {
        let cached = self.resolve_cached(manifest_hash)?;
        let (stream, mut stats, _) = encode_stream(&cached, doc)?;
        let mut out = Vec::with_capacity(36 + stream.len());
        out.extend_from_slice(CARD_MAGIC);
        match manifest_hash {
            Some(hash) => { out.push(MANIFEST_FRAME); out.extend_from_slice(&hash); }
            None => out.extend_from_slice(&[BASE_FRAME, 0]),
        }
        stats.header_bytes = out.len();
        out.extend_from_slice(&stream);
        stats.total_bytes = out.len();
        Ok((out, stats))
    }

    /// Encodes `doc` and returns the encoder's Pass-1 view and its finalized document, next to the
    /// decoder's Pass-1 view and decoded document. The single-code-path design makes the two views
    /// identical by construction; tests use this to show it.
    #[cfg(all(test, feature = "encode"))]
    pub(crate) fn encode_decode_views(&mut self, doc: &Value, manifest_hash: Option<Sha256Hash>) -> Result<(Value, Value, Value, Value)> {
        let cached = self.resolve_cached(manifest_hash)?;
        let (stream, _, enc_side) = encode_stream(&cached, doc)?;
        let (enc_view, enc_doc) = enc_side;
        let (dec_view, dec_doc) = decode_stream(&cached, &stream)?;
        Ok((enc_view, enc_doc, dec_view, dec_doc))
    }

    pub fn decode_card(&mut self, card: &[u8]) -> Result<Value> {
        let Frame { manifest, stream } = parse_frame(card)?;
        let cached = self.resolve_cached(manifest)?;
        Ok(decode_stream(&cached, stream)?.1)
    }
}

/// Encoder: runs Pass 1 and Pass 2 over `doc`. Returns the stream, the (arith, text, raw) byte
/// split and (in tests) the encoder's Pass-1 view and its finalized document.
#[cfg(feature = "encode")]
#[allow(clippy::type_complexity)]
fn encode_stream(cached: &CachedManifest, doc: &Value) -> Result<(Vec<u8>, CardBreakdown, (Value, Value))> {
    let _aliases = crate::path::AliasScope::new(cached.aliases.clone());
    let mut st = State::new(cached);
    let mut enc = RangeEncoder::new();
    enc.ledger = Some(Box::new(crate::cost::Ledger::new()));
    let view = {
        let mut w = Wire::Enc(&mut enc);
        let view = code_pass1(&mut st, &mut w, cached, Some(doc))?;
        let b0 = match &w { Wire::Enc(e) => e.byte_len(), Wire::Dec(_) => 0 };
        let b1 = code_pass2(&mut st, &mut w, cached, usize::MAX)?;
        let b2 = match &w { Wire::Enc(e) => e.byte_len(), Wire::Dec(_) => 0 };
        st.stats.arith_bytes = b0;
        st.stats.text_bytes = b1.saturating_sub(b0);
        st.stats.raw_bytes = b2.saturating_sub(b1);
        view
    };
    // A repeat or prediction can expand one small slot into many copies. Enforce
    // the decoder's expansion budgets before releasing the stream, in every build.
    let before = if cfg!(test) { pass1_view_value(&view) } else { Value::Null };
    let filled = resolve_slots(view, &st, cached)?;
    let after = if cfg!(test) { reconstruct(filled, cached)? } else { Value::Null };
    st.stats.costs = enc.ledger.take().unwrap().finish(enc.byte_len() + 4);
    let stream = enc.finish();
    // The decoder accepts at most `card_text_budget(stream length)` bytes of literal text.
    if st.text_pool.iter().map(String::len).sum::<usize>() > card_text_budget(stream.len()) {
        return Err(Error::Format("card too large: literal text exceeds the card text budget".into()));
    }
    // Attribute the four termination bytes to the last section emitting bytes.
    if st.stats.raw_bytes > 0 { st.stats.raw_bytes += 4; }
    else if st.stats.text_bytes > 0 { st.stats.text_bytes += 4; }
    else { st.stats.arith_bytes += 4; }
    Ok((stream, st.stats, (before, after)))
}

/// Decoder: the same Pass 1 and Pass 2 over the stream, then `finalize`. Returns the Pass-1 view
/// (as a value, for tests) and the decoded document.
fn decode_stream(cached: &CachedManifest, stream: &[u8]) -> Result<(Value, Value)> {
    let _aliases = crate::path::AliasScope::new(cached.aliases.clone());
    let mut dec = RangeDecoder::new(stream)?;
    let mut st = State::new(cached);
    let view = {
        let mut w = Wire::Dec(&mut dec);
        let view = code_pass1(&mut st, &mut w, cached, None)?;
        w.check_input()?;
        code_pass2(&mut st, &mut w, cached, card_text_budget(stream.len()))?;
        view
    };
    dec.finish()?;
    let v = if cfg!(test) { pass1_view_value(&view) } else { Value::Null };
    Ok((v, reconstruct(resolve_slots(view, &st, cached)?, cached)?))
}

/// What Pass 1 leaves behind: the card's Pass-1 view. Strings coded as literal text and values
/// coded as raw CBOR are slots (`text_slot`, `raw_slot`, `raw_members_slot`) until Pass 2 fills
/// the pools; everything else is final.
pub(crate) struct Pass1View {
    is_env: bool,
    shlink: Option<Value>,
    env_extra: Option<Map<String, Value>>,
    /// Bundle entry members other than a string `fullUrl` and `resource`, per entry (SPEC §4.5).
    entry_extras: Option<Vec<Map<String, Value>>>,
    strip: Option<ViewStripResult>,
    working: Value,
}

fn pass1_view_value(v: &Pass1View) -> Value {
    serde_json::json!({
        "is_env": v.is_env,
        "shlink": v.shlink,
        "env_extra": v.env_extra,
        "entry_extras": v.entry_extras,
        "strip": v.strip.as_ref().map(|s| serde_json::to_value(s).unwrap_or(Value::Null)),
        "working": v.working,
    })
}

/// Pass 1, one function for both directions. `input` is `Some(doc)` on the encoder and `None` on
/// the decoder; every decision below is coded on the wire and every value is rebuilt from what
/// was coded, so both sides end with the same `Pass1View`.
#[cfg_attr(not(feature = "encode"), allow(unused_variables))]
fn code_pass1(st: &mut State<'_>, w: &mut Wire<'_, '_>, cached: &CachedManifest, input: Option<&Value>) -> Result<Pass1View> {
    let env_in = input.and_then(Value::as_object).filter(|m| m.get("bundle").is_some_and(Value::is_object) && !m.contains_key("resourceType"));
    let is_env = w.bit(env_in.is_some(), 16000);
    let (mut shlink, mut env_extra) = (None, None);
    let mut inner = if is_env {
        let sh_in = env_in.and_then(|m| m.get("shlink")).cloned();
        if w.bit(sh_in.is_some(), 56000) {
            let mut sv = sh_in.unwrap_or(Value::Null);
            st.code_shlink(w, &mut sv);
            shlink = Some(sv);
        }
        let ex_in: Map<String, Value> = env_in.map(|m| m.iter()
            .filter(|(k, _)| *k != "bundle" && *k != "shlink")
            .map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
        if w.bit(!ex_in.is_empty(), 63000) {
            let mut em = Map::new();
            st.code_raw_members(w, &mut em, ex_in);
            env_extra = Some(em);
        }
        env_in.and_then(|m| m.get("bundle")).cloned().unwrap_or(Value::Null)
    } else {
        input.cloned().unwrap_or(Value::Null)
    };
    // Protect literal control sequences from all late substitutions, including deferred URLs.
    if w.is_enc() {
        local_ids(&mut inner, false)?;
        quote_controls(&mut inner, true);
    }
    let entry_extras = st.code_entry_extras(w, &mut inner)?;
    // The view's structural strip data (SPEC §3.6.10) when the card codes the view; there is no
    // profile number: the manifest names one view.
    let strip = match cached.resolved.view.as_ref() {
        Some(view) => {
            #[cfg(feature = "encode")]
            let strip_in = if w.is_enc() { Some(view_strip(&inner, view, &cached.resolved.tables)) } else { None };
            #[cfg(not(feature = "encode"))]
            let strip_in: Option<ViewStripResult> = None;
            let mut s = strip_in.unwrap_or_default();
            inner = std::mem::take(&mut s.stripped_doc);
            w.trace("Bundle.entry", "structural view", |w| st.code_view_strip(w, &mut s, view))?;
            Some(s)
        }
        None => None,
    };
    st.code_root(w, &mut inner)?;
    if st.corrupt { return Err(Error::Format("corrupt card: declared sizes exceed the card item budget".into())); }
    Ok(Pass1View { is_env, shlink, env_extra, entry_extras, strip, working: inner })
}

/// Pass 2: the literal-text pool (PPM, warmed with Pass-1 strings) and the raw-CBOR pool, coded
/// in slot order. Returns the encoder's byte position after the text pool.
fn code_pass2(st: &mut State<'_>, w: &mut Wire<'_, '_>, cached: &CachedManifest, text_cap: usize) -> Result<usize> {
    // The mutable byte model belongs to the card. Retaining two warmed copies
    // for every installed manifest inflated the reader even on cards without text.
    if st.text_pos == 0 && st.raw_pos == 0 {
        return Ok(match w { #[cfg(feature = "encode")] Wire::Enc(e) => e.byte_len(), _ => 0 });
    }
    let mut ppm = TextPpm::new();
    for p in &cached.resolved.schema.obj.url_prefixes {
        ppm.warmup_lines(p.as_bytes(), 1);
    }
    let sm = cached.resolved.text_model.as_deref();
    for c in &cached.resolved.prior.text_dict_chunks { ppm.warmup_lines(c.as_bytes(), 1); }
    if !st.pass1_warmup.is_empty() {
        ppm.warmup_lines(&st.pass1_warmup, 2);
    }
    st.text_pool.resize(st.text_pos, String::new());
    #[cfg(feature = "encode")]
    let paths = match &mut *w {
        Wire::Enc(e) => e.ledger.as_mut().map(|l| std::mem::take(&mut l.slots)).unwrap_or_default(),
        _ => Vec::new(),
    };
    let mut text_left = text_cap;
    for i in 0..st.text_pool.len() {
        let mut s = std::mem::take(&mut st.text_pool[i]);
        #[cfg(feature = "encode")]
        let path = paths.get(i).map_or("", String::as_str);
        #[cfg(not(feature = "encode"))]
        let path = "";
        w.trace(path, "literal text", |w| ppm.code_str_bounded(w, sm, &mut s, text_left.min(st.budget)))?;
        if s.len() > text_left { st.corrupt = true; }
        text_left = text_left.saturating_sub(s.len());
        st.count(s.len() as u64);
        if st.corrupt { return Err(Error::Format("corrupt card: text pool exceeds the card item budget".into())); }
        st.text_pool[i] = s;
    }
    let b1 = match &*w { #[cfg(feature = "encode")] Wire::Enc(e) => e.byte_len(), _ => 0 };
    if st.raw_pos > 0 {
        let mut raw_cbor = if w.is_enc() {
            to_cbor_bytes(&CborVal::Array(st.raw_items.iter().map(json_to_cbor).collect()))?
        } else { Vec::new() };
        let mut rim = IntModel::new();
        let rlen = { let n_ = w.u64(&mut rim, raw_cbor.len() as u64, 0); st.count(n_) };
        w.trace("", "raw", |w| ppm.code_bytes(w, sm, &mut raw_cbor, rlen))?;
        if !w.is_enc() {
            let CborVal::Array(a) = decode_cbor(&raw_cbor)? else { return Err(Error::Format("sRaw must be array".into())); };
            st.raw_items = a.iter().map(cbor_to_json).collect::<Result<Vec<_>>>()?;
        }
        if st.raw_items.len() != st.raw_pos { return Err(Error::Format("sRaw item count mismatch".into())); }
    }
    if st.corrupt { return Err(Error::Format("corrupt card: declared sizes exceed the card item budget".into())); }
    Ok(b1)
}

/// Both directions resolve slots exactly once using the same size accounting.
fn resolve_slots(view: Pass1View, st: &State<'_>, cached: &CachedManifest) -> Result<Pass1View> {
    let pools = Pools::new(&st.text_pool, &st.raw_items, CARD_ITEM_BUDGET);
    let Pass1View { is_env, mut shlink, mut env_extra, mut entry_extras, mut strip, mut working } = view;
    subst_val(&mut working, &pools);
    for m in entry_extras.iter_mut().flatten() { subst_map(m, &pools); }
    if let Some(sh) = shlink.as_mut() { subst_val(sh, &pools); }
    if let Some(ex) = env_extra.as_mut() { subst_map(ex, &pools); }
    if let Some(sp) = strip.as_mut() { subst_strip(sp, &pools); }
    if pools.overflow.get() { return Err(Error::Format("corrupt card: filled slots exceed the card item budget".into())); }
    if let Some(oe) = &st.order_elision {
        apply_order_elision(&mut working, oe, &cached.resolved);
    }
    // Prediction slots (SPEC §3.6.8): entry positions and role identities of the coded Bundle.
    if !st.pidx.is_empty() { crate::predict::fill_bundle_slots(&mut working, &pools)?; }
    if st.deferred_ids.iter().any(Option::is_some) {
        // Resolve entry identities before substituting them into fullUrls and references.
        let es = working.get("entry").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
        let deferred: Vec<String> = st.deferred_ids.iter().enumerate().map(|(i, b)| {
            let res = es.get(i).and_then(|e| e.get("resource"));
            let field = |k: &str| res.and_then(|r| r.get(k)).and_then(Value::as_str).unwrap_or("").to_owned();
            match b {
                None => String::new(),
                Some(DeferredIdentity::TypeId { base }) => {
                    let base = subst_slots_str(base, &pools).unwrap_or_else(|| base.clone());
                    format!("{base}{}/{}", field("resourceType"), field("id"))
                }
                Some(DeferredIdentity::Uuid) => format!("urn:uuid:{}", field("id")),
            }
        }).collect();
        if pools.overflow.get() { return Err(Error::Format("corrupt card: deferred bases exceed the card item budget".into())); }
        let dpools = Pools::new(&[], &[], CARD_ITEM_BUDGET).with_deferred(&deferred);
        subst_val(&mut working, &dpools);
        for m in entry_extras.iter_mut().flatten() { subst_map(m, &dpools); }
        if let Some(sp) = strip.as_mut() { subst_strip(sp, &dpools); }
        if dpools.overflow.get() { return Err(Error::Format("corrupt card: filled slots exceed the card item budget".into())); }
    }
    Ok(Pass1View { is_env, shlink, env_extra, entry_extras, strip, working })
}

/// Only explicit local addresses in the outer Bundle imply an id. Run outside
/// the Pack view so even a reordered or filtered entry uses its own final URL.
fn local_ids(bundle: &mut Value, restore: bool) -> Result<()> {
    if bundle["resourceType"] != "Bundle" { return Ok(()); }
    let Some(entries) = bundle.get_mut("entry").and_then(Value::as_array_mut) else { return Ok(()); };
    for (i, entry) in entries.iter_mut().enumerate() {
        let Some(url) = entry["fullUrl"].as_str() else { continue; };
        let Some((scheme, n)) = url.split_once(':') else { continue; };
        if !scheme.eq_ignore_ascii_case("resource") { continue; }
        if scheme != "resource" || !(1..=64).contains(&n.len()) || !n.bytes().all(|b| b.is_ascii_digit())
            || (n.len() > 1 && n.starts_with('0')) {
            return Err(Error::Format(format!("entry[{i}].fullUrl must use resource:<canonical decimal id>")));
        }
        let id = Value::String(n.to_owned());
        let resource = entry.get_mut("resource").and_then(Value::as_object_mut)
            .ok_or_else(|| Error::Format(format!("entry[{i}] requires a resource for its local address")))?;
        if restore {
            if resource.insert("id".into(), id).is_some() {
                return Err(Error::Format(format!("entry[{i}] redundantly encodes a local resource.id")));
            }
        } else if resource.remove("id") != Some(id) {
            return Err(Error::Format(format!("entry[{i}].resource.id must match the resource: suffix")));
        }
    }
    Ok(())
}

/// Rebuild the structural view and envelope only when the final document is needed.
fn reconstruct(view: Pass1View, cached: &CachedManifest) -> Result<Value> {
    let Pass1View { is_env, shlink, env_extra, entry_extras, strip, working } = view;
    let mut inner = if let Some(mut s) = strip {
        s.stripped_doc = working;
        match cached.resolved.view.as_ref() { Some(v) => view_reconstruct(&s, v, &cached.resolved.tables), None => s.stripped_doc }
    } else { working };
    if let (Some(ex), Some(es)) = (entry_extras, inner.get_mut("entry").and_then(Value::as_array_mut)) {
        for (e, m) in es.iter_mut().zip(ex) {
            if let Some(em) = e.as_object_mut() { em.extend(m); }
        }
    }
    quote_controls(&mut inner, false);
    local_ids(&mut inner, true)?;
    Ok(if is_env {
        let mut om = env_extra.unwrap_or_default();
        om.insert("bundle".into(), inner);
        if let Some(sh) = shlink { om.insert("shlink".into(), sh); }
        Value::Object(om)
    } else { inner })
}

/// Canonical Order, applied after the pools are filled (SPEC §4.5): the resources were coded
/// cohort by cohort; sort them by `mode` (the predicted order), apply the coded permutation, and
/// put resource `i` into entry `i` (whose fullUrl and other members were coded in entry order).
fn apply_order_elision(working: &mut Value, oe: &OrderElision, resolved: &ResolvedManifest) {
    let Some(entries) = working.get_mut("entry").and_then(Value::as_array_mut) else { return; };
    let n = entries.len();
    if n != oe.keys.len() { return; }
    let mut res: Vec<Value> = entries.iter_mut().map(|e| e.as_object_mut().and_then(|m| m.remove("resource")).unwrap_or(Value::Null)).collect();
    let pred = {
        let items: Vec<(usize, usize, &Value)> = oe.keys.iter().zip(&res).map(|(&(g, s), r)| (g, s, r)).collect();
        order_mode_index(resolved, &items, oe.mode)
    };
    for (i, e) in entries.iter_mut().enumerate() {
        let p = oe.perm.as_ref().map_or(i, |pm| pm.get(i).copied().unwrap_or(i));
        let j = pred.get(p).copied().unwrap_or(i);
        let r = res.get_mut(j).map(std::mem::take).unwrap_or(Value::Null);
        if let Some(m) = e.as_object_mut() { m.insert("resource".into(), r); }
    }
}

// ---------------------------------------------------------------------------
// Symmetric Codec State (`code_*` handles BOTH encode & decode via `Wire`)
// ---------------------------------------------------------------------------

/// Canonical Order Elision recorded in Pass 1 and applied by `finalize`.
#[derive(Clone)]
pub(crate) struct OrderElision {
    mode: u8,
    keys: Vec<(usize, usize)>,
    /// `None`: the entries are in the predicted order; else entry `i` holds predicted item `perm[i]`.
    perm: Option<Vec<usize>>,
}

/// A fullUrl reconstructed after the entry's own resource has been decoded.
#[derive(Clone)]
enum DeferredIdentity {
    TypeId { base: String },
    Uuid,
}

/// The coder state both directions hold. Every model, cache and predictor in here is updated only
/// from values in the Pass-1 view (what has been coded so far) and from the pieces; the encoder's
/// input is consulted only to choose which symbol to send. `text_pool` / `raw_items` are the
/// encoder's literal pools (filled as slots are handed out) and the decoder's (filled in Pass 2).
#[derive(Clone)]
pub(crate) struct State<'a> {
    pub(crate) resolved: &'a ResolvedManifest,
    pub(crate) tidx: &'a TableIndex,
    /// The Pack's predictions by member context (empty without the view).
    pub(crate) pidx: &'a PredIndex,
    /// The prediction context the next column group inherits: resource type and the path of member
    /// names from the resource to its objects (set by the enclosing column while it codes).
    pub(crate) pred_ctx: Option<(String, String)>,
    /// The context of the column being coded, until its choice types are known.
    pub(crate) pred_parent: Option<(String, String)>,
    /// Member context, resolved candidate count, previous row's symbol.
    pub(crate) pred_models: BTreeMap<(usize, usize, usize), crate::predict::PredictionModel>,
    #[cfg(feature = "encode")]
    pub(crate) stats: CardBreakdown,
    /// Column-group depth of the card Bundle's entry resources while they are coded.
    pub(crate) entry_rows_depth: Option<usize>,
    /// Resource types of the card Bundle's entries (coded before any resource).
    pub(crate) entry_types: BTreeSet<String>,
    /// Entry metadata stays outside the JSON object, even for unrecognized member names.
    pub(crate) entry_indices: Vec<usize>,
    pub(crate) enc_ids: crate::predict::EntryIds,
    pub(crate) pres_kt: HierKt,
    pub(crate) im: IntModel,
    pub(crate) bools: BTreeMap<u64, [BitModel; 4]>,
    pub(crate) enums: BTreeMap<u64, AdaptiveModel>,
    pub(crate) choice_models: BTreeMap<u64, AdaptiveModel>,
    pub(crate) key_mask_mtf: BTreeMap<usize, (BitModel, Vec<u128>)>,
    pub(crate) disp_m: AdaptiveModel,
    pub(crate) ver_m: AdaptiveModel,
    /// "This Coding / URI uses an alias of its system" and, per system, which alias.
    pub(crate) alias_m: BitModel,
    pub(crate) alias_k_m: Vec<(usize, AdaptiveModel)>,
    /// "This fast-path Coding has residual members".
    pub(crate) coding_resid_m: BitModel,
    pub(crate) fold_case_m: AdaptiveModel,
    pub(crate) fold_ws_m: BitModel,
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
    /// Per entry: its fullUrl, or `resource:{i}` when it has none (SPEC §4.5).
    pub(crate) bundle_refs: Vec<String>,
    /// Per entry: the `Type/id` tail of an absolute `http(s)` fullUrl (a tail slot when the
    /// fullUrl view holds a text slot).
    pub(crate) bundle_tails: Vec<Option<String>>,
    /// The view holds a slot for each deferred fullUrl (SPEC §4.5 kinds 4 and 5).
    deferred_ids: Vec<Option<DeferredIdentity>>,
    /// Encoder only: the input fullUrl each deferred identity slot stands for.
    pub(crate) deferred_actual: Vec<String>,
    pub(crate) last_ref: Option<usize>,
    pub(crate) ref_form_m: BitModel,
    pub(crate) perm_id_m: BitModel,
    pub(crate) date_sorted_m: BitModel,
    pub(crate) uuid_v4_m: BitModel,
    pub(crate) cal: CalSharedState,
    /// Integer series of earlier Quantity columns, with the series key of each (SPEC §3.4).
    pub(crate) mcol_hist: Vec<(Option<String>, Vec<i64>)>,
    pub(crate) sampled_hist: Vec<(u8, Option<String>, Vec<i64>)>,
    /// Series keys handed to the next column group, one per object (rows that map one to one).
    pub(crate) row_keys: Option<Vec<Option<String>>>,
    /// The series key of what is being coded now (`None`: no key).
    pub(crate) cur_key: Option<String>,
    pub(crate) arr_len1_m: BTreeMap<u64, BitModel>,
    pub(crate) boilerplate_m: BTreeMap<u64, BitModel>,
    pub(crate) recent_sys: Vec<usize>,
    pub(crate) recent_sys_hit: BitModel,
    pub(crate) recent_codes: BTreeMap<usize, Vec<(u16, u32)>>,
    pub(crate) recent_code_hit: BitModel,
    pub(crate) recent_uris: Vec<usize>,
    pub(crate) recent_uri_hit: BitModel,
    pub(crate) order_elision: Option<OrderElision>,
    /// True while a table-rule residual is coded (table rules are not consulted inside it).
    pub(crate) in_table_residual: bool,
    /// Per resource type and previous outcome: "every object carries this resourceType".
    pub(crate) rt_all_m: BTreeMap<(String, bool), BitModel>,
    pub(crate) rt_each_m: BitModel,
    pub(crate) rt_last: BTreeMap<String, bool>,
    /// Set for the next object only: a patch object (mode 1 / 2 of `code_typed_patch`), which by
    /// definition has no `resourceType`, so its flag is not coded (a stray one is an extra member).
    pub(crate) patch_no_rt: bool,
    /// Patch value kinds (SPEC §3.7.4 "Coding patches"): typed, and for a primitive member.
    pub(crate) patch_kind_m: AdaptiveModel,
    pub(crate) patch_kind_prim_m: AdaptiveModel,
    pub(crate) patch_fold_m: AdaptiveModel,
    pub(crate) patch_seq_m: AdaptiveModel,
    /// Per patch-object part (`$set`, `$d`, `$arr`, `$seq`, other members): present.
    pub(crate) patch_part_m: [BitModel; 5],
    /// Member names in patches, per schema type.
    pub(crate) patch_name_m: BTreeMap<usize, AdaptiveModel>,
    /// Table-rule residuals coded so far, most recent first (at most 16).
    pub(crate) table_resid_seen: Vec<Value>,
    pub(crate) table_resid_hit: BitModel,
    pub(crate) table_resid_mtf: AdaptiveModel,
    /// Items a card may still allocate from decoded counts (`count`); exhausting it marks the card corrupt.
    pub(crate) budget: usize,
    copy_bytes_left: usize,
    pub(crate) corrupt: bool,
    pub(crate) depth: usize,
}

impl<'a> State<'a> {
    fn new(cached: &'a CachedManifest) -> Self {
        let CachedManifest { resolved, table_idx: tidx, pred_idx: pidx, .. } = cached;
        let mut pres_kt = HierKt::new(Some(BitModel::from_p0(54000, 32)));
        for (k, &p0) in &resolved.prior.presence_p0 {
            pres_kt.seed_local(ctx_hash(k), BitModel::from_p0(p0, 32));
        }
        Self {
            resolved, tidx, pidx, pred_ctx: None, pred_parent: None, pred_models: BTreeMap::new(), entry_rows_depth: None,
            #[cfg(feature = "encode")]
            stats: CardBreakdown::default(),
            entry_types: BTreeSet::new(), entry_indices: Vec::new(), enc_ids: BTreeMap::new(),
            pres_kt, im: IntModel::new(),
            bools: BTreeMap::new(), enums: BTreeMap::new(),
            choice_models: BTreeMap::new(), key_mask_mtf: BTreeMap::new(),
            disp_m: AdaptiveModel::from_weights(&[200, 300, 20, 20, 10, 30, 10, 5, 25, 6], 8),
            ver_m: AdaptiveModel::from_weights(&[500, 16, 4], 8),
            alias_m: BitModel::from_p0(64000, 32), alias_k_m: Vec::new(),
            coding_resid_m: BitModel::from_p0(60000, 32),
            fold_case_m: AdaptiveModel::from_weights(&[4, 8, 4, 4, 2], 16),
            fold_ws_m: BitModel::from_p0(56000, 32),
            rt_m: AdaptiveModel::uniform(resolved.schema.resource_names.len() + 1, 8),
            text_pool: Vec::new(), text_pos: 0,
            seen_texts: Vec::new(), text_repeat_hit: BitModel::from_p0(48000, 32),
            text_mtf_m: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            seen_vocab_displays: Vec::new(), vocab_disp_hit: BitModel::from_p0(60000, 32),
            vocab_disp_mtf_m: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            uri_mode_m: AdaptiveModel::from_weights(&[200, 30, 120, 100, 80, 20], 8),
            seen_dyn_uris: Vec::new(), dyn_uri_mtf_m: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            recent_uri_prefixes: Vec::new(), uri_pfx_mtf_m: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            cc_text_mode_m: AdaptiveModel::from_weights(&[200, 220, 16, 12, 8, 4], 8),
            pass1_warmup: Vec::with_capacity(512),
            raw_items: Vec::new(), raw_pos: 0, bundle_refs: Vec::new(), bundle_tails: Vec::new(),
            deferred_ids: Vec::new(), deferred_actual: Vec::new(),
            ref_form_m: BitModel::from_p0(32768, 32), perm_id_m: BitModel::from_p0(40000, 32), date_sorted_m: BitModel::from_p0(62000, 32), uuid_v4_m: BitModel::from_p0(16000, 32),
            last_ref: None, cal: CalSharedState::new(), mcol_hist: Vec::new(),
            sampled_hist: Vec::new(), row_keys: None, cur_key: None,
            arr_len1_m: BTreeMap::new(), boilerplate_m: BTreeMap::new(),
            recent_sys: Vec::new(), recent_sys_hit: BitModel::from_p0(8000, 32),
            recent_codes: BTreeMap::new(), recent_code_hit: BitModel::from_p0(24000, 32),
            recent_uris: Vec::new(), recent_uri_hit: BitModel::from_p0(16000, 32),
            order_elision: None,
            in_table_residual: false,
            rt_all_m: BTreeMap::new(), rt_each_m: BitModel::from_p0(4000, 32), rt_last: BTreeMap::new(), patch_no_rt: false,
            patch_kind_m: AdaptiveModel::from_weights(&[4, 8, 16, 2, 2], 16),
            patch_kind_prim_m: AdaptiveModel::from_weights(&[8, 4], 16),
            patch_fold_m: AdaptiveModel::uniform(3, 16),
            patch_seq_m: AdaptiveModel::from_weights(&[8, 4, 2], 16),
            patch_part_m: [BitModel::from_p0(60000, 32), BitModel::from_p0(48000, 32), BitModel::from_p0(48000, 32), BitModel::from_p0(60000, 32), BitModel::from_p0(32768, 32)],
            patch_name_m: BTreeMap::new(),
            table_resid_seen: Vec::new(), table_resid_hit: BitModel::from_p0(32768, 32),
            table_resid_mtf: AdaptiveModel::from_weights(&[40, 24, 16, 12, 12, 8, 6, 4, 2], 4),
            budget: CARD_ITEM_BUDGET, copy_bytes_left: CARD_COPY_BYTES, corrupt: false, depth: 0,
        }
    }

    /// A count read from the wire (array lengths, item counts, byte lengths). Every count draws on
    /// one per-card budget, so a malformed card cannot make the decoder allocate without bound;
    /// past the budget the count reads as 0 and the card is reported corrupt. The encoder runs
    /// the same check, so it refuses a card the decoder would reject.
    pub(crate) fn count(&mut self, n: u64) -> usize {
        match usize::try_from(n) {
            Ok(n) if n <= self.budget => { self.budget -= n; n }
            _ => { self.corrupt = true; self.budget = 0; 0 }
        }
    }

    /// Charges `copies` copies of an already-coded value to the budget: values shared by
    /// reference on the wire (all-equal columns, dictionaries, repeated patches, table rows) must
    /// not let a small card expand without bound.
    pub(crate) fn charge_copy(&mut self, v: &Value, copies: usize) -> bool {
        if copies > 0 {
            let mut bytes = 0;
            let nodes = copy_nodes(v, &mut bytes);
            self.count(nodes.saturating_mul(copies) as u64);
            match self.copy_bytes_left.checked_sub(bytes.saturating_mul(copies)) {
                Some(left) => self.copy_bytes_left = left,
                None => self.corrupt = true,
            }
        }
        !self.corrupt
    }

    #[inline]
    fn push_warmup(&mut self, s: &str) {
        if !s.is_empty() && self.pass1_warmup.len() < 32_768 {
            self.pass1_warmup.extend_from_slice(s.as_bytes());
            self.pass1_warmup.push(b'\n');
        }
    }

    /// Encoder only: the final text of a Pass-1 view string (slots filled from the text pool
    /// coded so far).
    pub(crate) fn resolve_str<'s>(&self, v: &'s str) -> std::borrow::Cow<'s, str> {
        if !v.as_bytes().contains(&0x1F) { return std::borrow::Cow::Borrowed(v); }
        let pools = Pools::new(&self.text_pool, &self.raw_items, usize::MAX).with_deferred(&self.deferred_actual);
        std::borrow::Cow::Owned(subst_slots_str(v, &pools).unwrap_or_else(|| v.to_owned()))
    }

    /// Encoder only: does the Pass-1 view string `view` stand for the input string `real`?
    pub(crate) fn view_eq(&self, view: &str, real: &str) -> bool {
        if !view.as_bytes().contains(&0x1F) { return view == real; }
        self.resolve_str(view) == real
    }

    /// Encoder only: the final value of a Pass-1 view value.
    pub(crate) fn resolve_val(&self, v: &Value) -> Value {
        let mut out = v.clone();
        subst_val(&mut out, &Pools::new(&self.text_pool, &self.raw_items, usize::MAX).with_deferred(&self.deferred_actual));
        out
    }

    /// A literal string. Cheap paths first (a repeat of an earlier literal, an
    /// earlier vocabulary display, UUID bytes); otherwise the string goes to the Pass-2 text pool and the view
    /// holds its slot.
    pub(crate) fn code_text(&mut self, w: &mut Wire<'_, '_>, s: &mut String) {
        if !self.seen_texts.is_empty() {
            let rpos = if w.is_enc() { self.seen_texts.iter().position(|x| self.view_eq(x, s)) } else { None };
            if w.bm(&mut self.text_repeat_hit, rpos.is_some()) {
                let p = w.trace("", "repeated text", |w| code_mtf_idx(w, &mut self.text_mtf_m, rpos.unwrap_or(0), self.seen_texts.len()));
                let hit = self.seen_texts.remove(p);
                self.seen_texts.insert(0, hit.clone());
                *s = hit;
                return;
            }
        }
        if !self.seen_vocab_displays.is_empty() {
            let vpos = if w.is_enc() { self.seen_vocab_displays.iter().position(|x| x == s) } else { None };
            if w.bm(&mut self.vocab_disp_hit, vpos.is_some()) {
                let p = w.trace("", "repeated display", |w| code_mtf_idx(w, &mut self.vocab_disp_mtf_m, vpos.unwrap_or(0), self.seen_vocab_displays.len()));
                let hit = self.seen_vocab_displays.remove(p);
                self.seen_vocab_displays.insert(0, hit.clone());
                *s = hit;
                return;
            }
        }
        let urn = s.strip_prefix("urn:uuid:");
        let uuid = if w.is_enc() { parse_uuid16(urn.unwrap_or(s)) } else { None };
        if w.bit(uuid.is_some(), 64000) {
            let prefixed = w.bit(urn.is_some(), 32768);
            *s = format_uuid16(&w.trace("", "UUID", |w| self.code_uuid16(w, uuid.unwrap_or_default())), prefixed);
        } else {
            #[cfg(feature = "encode")]
            if let Wire::Enc(e) = w {
                if let Some(l) = &mut e.ledger { l.remember(); }
            }
            if w.is_enc() { self.text_pool.push(std::mem::take(s)); }
            *s = text_slot(self.text_pos);
            self.text_pos += 1;
        }
        if self.seen_texts.len() >= 256 { self.seen_texts.pop(); }
        self.seen_texts.insert(0, s.clone());
    }

    /// The 16 bytes of a UUID (SPEC §4.2 `code_text`): one adaptive bit "RFC 9562 version 4
    /// layout" (version nibble `4`, variant bits `10`), then the bytes uniformly, without the fixed
    /// bits when the layout bit is set — 122 bits for a random UUID.
    fn code_uuid16(&mut self, w: &mut Wire<'_, '_>, mut bytes: [u8; 16]) -> [u8; 16] {
        let v4 = w.bm(&mut self.uuid_v4_m, bytes[6] >> 4 == 4 && bytes[8] >> 6 == 2);
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = match (v4, i) {
                (true, 6) => 0x40 | w.uniform(u32::from(*b & 0x0F), 16) as u8,
                (true, 8) => 0x80 | w.uniform(u32::from(*b & 0x3F), 64) as u8,
                _ => w.uniform(u32::from(*b), 256) as u8,
            };
        }
        bytes
    }

    /// Any JSON value, as one item of the Pass-2 raw-CBOR pool; the view holds its slot.
    pub(crate) fn code_raw(&mut self, w: &mut Wire<'_, '_>, v: &mut Value) {
        if w.is_enc() { self.raw_items.push(std::mem::take(v)); }
        *v = Value::String(raw_slot(self.raw_pos));
        self.raw_pos += 1;
    }

    /// Extra object members, as one raw-CBOR object; the view holds a slot member that `finalize`
    /// replaces by those members.
    pub(crate) fn code_raw_members(&mut self, w: &mut Wire<'_, '_>, obj: &mut Map<String, Value>, extras: Map<String, Value>) {
        if w.is_enc() { self.raw_items.push(Value::Object(extras)); }
        obj.insert(raw_members_slot(self.raw_pos), Value::Null);
        self.raw_pos += 1;
    }

    pub(crate) fn enum_m(&mut self, path: &str, codes: &[String]) -> &mut AdaptiveModel {
        self.enums.entry(ctx_hash(path)).or_insert_with(|| {
            if let Some(wm) = self.resolved.prior.enum_weights.get(path) {
                let mut ws: Vec<u16> = codes.iter().map(|c| wm.get(c).copied().unwrap_or(1).max(1)).collect();
                ws.push(1);
                return AdaptiveModel::from_weights(&ws, 8);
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
        self.bools.entry(ctx_hash(path)).or_default()
    }

    fn find_np(&self, name: &str, len: usize) -> Option<NeighborPredictor> {
        self.resolved.prior.neighbor_predictors.iter()
            .find(|p| p.matrix_name.as_deref() == Some(name) && (p.length == 0 || p.length == len))
            .or_else(|| self.resolved.prior.neighbor_predictors.iter().find(|p| p.matrix_name.is_none() && p.length == len))
            .cloned()
    }

    /// A date/time string: any FHIR precision and offset through `code_date`; anything else as text.
    pub(crate) fn code_single_date(&mut self, w: &mut Wire<'_, '_>, val: &mut Value) {
        let p_opt = if w.is_enc() { val.as_str().and_then(parse_iso_date) } else { None };
        if w.bit(p_opt.is_some(), 4096) {
            let mut p = p_opt.unwrap_or_default();
            code_date(w, &mut p, &mut self.cal, &mut self.im);
            *val = Value::String(format_iso_date(&p));
        } else {
            let mut s = match std::mem::take(val) { Value::String(s) => s, _ => String::new() };
            self.code_text(w, &mut s);
            *val = Value::String(s);
        }
    }

    pub(crate) fn code_compact_val(&mut self, w: &mut Wire<'_, '_>, val: &mut Value) {
        let parse_res_ref = |v: &Value| -> Option<u64> {
            let m = v.as_object()?;
            if m.len() == 1 { m.get("reference")?.as_str()?.strip_prefix("resource:")?.parse().ok().filter(|n: &u64| *n <= i64::MAX as u64 && format!("resource:{n}") == m["reference"].as_str().unwrap_or("")) } else { None }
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
                *val = serde_json::json!({"reference": format!("resource:{n}")});
            }
            1 => {
                let mut ns = parse_ref_arr(val).unwrap_or_default();
                let len = { let n_ = w.u64(&mut self.im, ns.len() as u64, 0); self.count(n_) };
                ns.resize(len, 0);
                for x in &mut ns { *x = w.u64(&mut self.im, *x, 0); }
                *val = Value::Array(ns.into_iter().map(|n| serde_json::json!({"reference": format!("resource:{n}")})).collect());
            }
            2 => {
                let mut p = val.as_str().and_then(parse_iso_date).unwrap_or_default();
                code_date(w, &mut p, &mut self.cal, &mut self.im);
                *val = Value::String(format_iso_date(&p));
            }
            3 => {
                let mut s = match std::mem::take(val) { Value::String(s) => s, _ => String::new() };
                self.code_text(w, &mut s);
                *val = Value::String(s);
            }
            _ => self.code_raw(w, val),
        }
    }

    fn code_view_strip(&mut self, w: &mut Wire<'_, '_>, strip: &mut ViewStripResult, prof: &ViewObj) -> Result<()> {
        // fullUrl form: 0 = as carried, 1 = all `resource:{i}`, 2 = none (positional identity).
        strip.full_url_mode = if w.bit(strip.full_url_mode != 0, 32768) {
            if w.bit(strip.full_url_mode == 2, 32768) { 2 } else { 1 }
        } else { 0 };
        if w.bit(!strip.section_flags.is_empty(), 48000) {
            let n = { let n_ = w.u64(&mut self.im, strip.section_flags.len() as u64, 0); self.count(n_) };
            strip.section_flags.resize(n, (0, 0));
            let mut prev = -1i64;
            for i in 0..n {
                let d = w.int(&mut self.im, strip.section_flags[i].0 as i64 - prev - 1, 0);
                prev = prev + 1 + d;
                strip.section_flags[i].0 = prev as usize;
                strip.section_flags[i].1 = w.uniform(strip.section_flags[i].1 as u32, 16) as u8;
            }
        } else {
            strip.section_flags.clear();
        }
        // One optional adjacency prediction per definition, in Pack order.
        let records = std::mem::take(&mut strip.companion_records);
        let mut next = records.into_iter().peekable();
        for cv_idx in 0..prof.companion_views.len() {
            let rec = next.next_if(|r| r.cv_idx == cv_idx);
            if w.bit(rec.is_some(), 32768) {
                let before = w.bit(rec.is_some_and(|r| r.before), 32768);
                strip.companion_records.push(CompanionRecord { cv_idx, before });
            }
        }

        // Unified IndexedTable coding
        let tables_in = std::mem::take(&mut strip.table_data);
        for it_def in &prof.indexed_tables {
            let klen = it_def.keys.len();
            let it_pos = tables_in.iter().position(|t| t.id == it_def.id);
            if !w.bit(it_pos.is_some(), 32768) { continue; }
            let td_in = it_pos.map(|p| tables_in[p].clone()).unwrap_or_default();
            let mut td = IndexedTableData { id: it_def.id.clone(), ..Default::default() };
            for sf in &it_def.shared_fields {
                let v_in = td_in.shared.get(&sf.name).cloned();
                if w.bit(v_in.is_some(), 16000) {
                    let mut v = v_in.unwrap_or(Value::Null);
                    self.code_compact_val(w, &mut v);
                    td.shared.insert(sf.name.clone(), v);
                }
            }
            for ldef in &it_def.layers {
                let lpos = td_in.layers.iter().position(|l| l.id == ldef.id);
                if !w.bit(lpos.is_some(), 32768) { continue; }
                let sites = ldef.sites.max(1);
                let mut ld = lpos.map(|p| td_in.layers[p].clone()).unwrap_or_default();
                ld.id = ldef.id.clone();
                let n_rows = if !ldef.sparse {
                    // Presence bit per key, then extra rows (repeated keys) with their key indexes.
                    let mut head: Vec<bool> = ld.present.iter().copied().take(klen).collect();
                    code_bool_vec(w, &mut head, klen);
                    let nx = { let n_ = w.u64(&mut self.im, ld.row_keys.len() as u64, 0); self.count(n_) };
                    ld.row_keys.resize(nx, 0);
                    for rk in &mut ld.row_keys { *rk = w.uniform(*rk as u32, klen.max(1) as u32) as usize; }
                    head.extend(std::iter::repeat_n(true, nx));
                    ld.present = head;
                    klen + nx
                } else {
                    let n = { let n_ = w.u64(&mut self.im, ld.row_keys.len() as u64, 0); self.count(n_) };
                    ld.row_keys.resize(n, 0);
                    for rk in &mut ld.row_keys { *rk = w.uniform(*rk as u32, klen.max(1) as u32) as usize; }
                    ld.present.clear();
                    n
                };
                let cols_in = std::mem::take(&mut ld.cols);
                ld.cols = ldef.columns.iter().enumerate().map(|(ci, c)| {
                    let d_in = cols_in.get(ci).map(|x| x.1.clone());
                    let d = match c.kind.as_str() {
                        "enum" => match d_in { Some(ColData::Enum(v)) => ColData::Enum(v), _ => ColData::Enum(vec![0; n_rows]) },
                        "int_matrix" => match d_in { Some(d @ ColData::IntMatrix { .. }) => d, _ => ColData::IntMatrix { vals: vec![0; n_rows * sites], col_present: if c.optional { Some(vec![false; n_rows]) } else { None } } },
                        "bool_matrix" => match d_in { Some(d @ ColData::BoolMatrix { .. }) => d, _ => ColData::BoolMatrix { vals: vec![false; n_rows * sites], col_present: if c.optional { Some(vec![false; n_rows]) } else { None } } },
                        "int_scalar" => match d_in { Some(ColData::IntScalar(v)) => ColData::IntScalar(v), _ => ColData::IntScalar(Vec::new()) },
                        _ => match d_in { Some(ColData::BitMask(v)) => ColData::BitMask(v), _ => ColData::BitMask(vec![0; n_rows]) },
                    };
                    (c.name.clone(), d)
                }).collect();
                let mut imap: BTreeMap<String, Vec<i64>> = BTreeMap::new();
                for (ci, cdef) in ldef.columns.iter().enumerate() {
                    let Some((_, cdata)) = ld.cols.get_mut(ci) else { continue; };
                    match cdata {
                        ColData::Enum(vals) => {
                            vals.resize(n_rows, 0);
                            let dom_len = col_enum_domain(cdef, &self.resolved.tables).len().max(1);
                            let mut am = AdaptiveModel::uniform(dom_len, 8);
                            for i in 0..n_rows {
                                vals[i] = if ldef.sparse || ld.present[i] { w.sym(&mut am, vals[i] as usize) as u16 } else { 0 };
                            }
                        }
                        ColData::IntMatrix { vals, col_present } => {
                            code_opt_col_present(w, col_present, n_rows, ldef.sparse, &ld.present);
                            let tot = n_rows * sites;
                            let np = self.find_np(&cdef.name, tot);
                            let pres_opt = if !ldef.sparse { Some((ld.present.as_slice(), sites)) } else { None };
                            vals.resize(tot, 0);
                            code_spatial_int_matrix(w, &mut self.im, vals, tot, np.as_ref(), pres_opt);
                            imap.insert(cdef.name.clone(), vals.clone());
                        }
                        ColData::BoolMatrix { vals, col_present } => {
                            code_opt_col_present(w, col_present, n_rows, ldef.sparse, &ld.present);
                            let tot = n_rows * sites;
                            let np = self.find_np(&cdef.name, tot);
                            let paired = np.as_ref().and_then(|p| p.cond_col_ge.as_ref()).and_then(|c| imap.get(&c.matrix).map(|v| (v.as_slice(), c.threshold)));
                            let pres_opt = if !ldef.sparse { Some((ld.present.as_slice(), sites)) } else { None };
                            vals.resize(tot, false);
                            code_spatial_bool_matrix(w, vals, tot, np.as_ref(), paired, pres_opt);
                        }
                        ColData::IntScalar(sc_list) => {
                            if w.bit(!sc_list.is_empty(), 56000) {
                                let n = { let n_ = w.u64(&mut self.im, sc_list.len() as u64, 0); self.count(n_) };
                                sc_list.resize(n, (0, Value::Null));
                                let all_int = w.bit(sc_list.iter().all(|(_, v)| exact_i64(v).is_some()), 8000);
                                let mut sim = IntModel::new();
                                for i in 0..n {
                                    sc_list[i].0 = w.uniform(sc_list[i].0 as u32, n_rows.max(1) as u32) as usize;
                                    if all_int || w.bit(exact_i64(&sc_list[i].1).is_some(), 8000) {
                                        let iv = w.int(&mut sim, exact_i64(&sc_list[i].1).unwrap_or(0), 0);
                                        sc_list[i].1 = Value::Number(iv.into());
                                    } else {
                                        self.code_raw(w, &mut sc_list[i].1);
                                    }
                                }
                            } else {
                                sc_list.clear();
                            }
                        }
                        ColData::BitMask(masks) => {
                            masks.resize(n_rows, 0);
                            let nbits = cdef.mask_bits() as usize;
                            let mut bm = vec![BitModel::default(); nbits];
                            for i in 0..n_rows {
                                let mut m = 0u32;
                                if ldef.sparse || ld.present[i] {
                                    for b in 0..nbits { if w.bm(&mut bm[b], ((masks[i] >> b) & 1) != 0) { m |= 1 << b; } }
                                }
                                masks[i] = m;
                            }
                        }
                    }
                }
                let lrt = ldef.selector.resource_type.as_deref();
                if w.bit(!ld.common.is_null(), 56000) { w.trace("", "common patch", |w| self.code_typed_patch(w, &mut ld.common, lrt))?; } else { ld.common = Value::Null; }
                self.code_idx_patches(w, &mut ld.patches, n_rows.max(1), lrt)?;
                td.layers.push(ld);
            }
            strip.table_data.push(td);
        }

        if w.bit(!strip.stripped_positions.is_empty(), 32768) {
            let mut runs: Vec<(u8, usize, usize, usize)> = Vec::new();
            for &(tag, sub, pos) in &strip.stripped_positions {
                if let Some(last) = runs.last_mut().filter(|r| r.0 == tag && r.1 == sub && r.2 + r.3 == pos) {
                    last.3 += 1;
                } else { runs.push((tag, sub, pos, 1)); }
            }
            let nr = { let n_ = w.u64(&mut self.im, runs.len() as u64, 0); self.count(n_) };
            runs.resize(nr, (0, 0, 0, 0));
            let mut prev = 0i64;
            for r in &mut runs {
                r.0 = w.uniform(r.0 as u32, 4) as u8;
                r.1 = w.u64(&mut self.im, r.1 as u64, 1) as usize;
                let d = w.int(&mut self.im, r.2 as i64 - prev, 2);
                prev += d;
                r.2 = prev as usize;
                r.3 = { let n_ = w.u64(&mut self.im, r.3 as u64, 1); self.count(n_) };
                prev += r.3 as i64;
            }
            strip.stripped_positions.clear();
            for (tag, sub, start, len) in runs {
                for off in 0..len { strip.stripped_positions.push((tag, sub, start + off)); }
            }
        } else {
            strip.stripped_positions.clear();
        }
        Ok(())
    }

    /// A patch (SPEC §3.7.4 "Coding patches") whose target has schema type `target_rt`: a bit
    /// "entry wrapper" (`{"resource": X}`, X then coded as a patch value of the type), else the
    /// patch value itself. Without a known type the patch is raw CBOR.
    pub(crate) fn code_typed_patch(&mut self, w: &mut Wire<'_, '_>, val: &mut Value, target_rt: Option<&str>) -> Result<()> {
        let Some(tidx) = target_rt.and_then(|rt| self.resolved.schema.type_by_name.get(rt).copied()) else {
            self.code_raw(w, val);
            return Ok(());
        };
        let wrapped = val.as_object().is_some_and(|m| m.len() == 1 && m.get("resource").is_some_and(Value::is_object));
        if w.bit(wrapped, 32768) {
            let mut rv = match std::mem::take(val) { Value::Object(mut m) => m.remove("resource").unwrap_or(Value::Null), _ => Value::Null };
            self.code_pv(w, &mut rv, Some(tidx))?;
            let mut outer = Map::new();
            outer.insert("resource".into(), rv);
            *val = Value::Object(outer);
        } else {
            self.code_pv(w, val, Some(tidx))?;
        }
        Ok(())
    }

    /// One patch value for a target of schema type `ty` (`None`: a primitive). Kind: `0` raw CBOR;
    /// `1` an object of the type (no sentinel anywhere); `2` a patch object (`code_patch_obj`);
    /// `3` `{"$fold": k}`; `4` an array of objects of the type. Without a type only `0` and `3`.
    fn code_pv(&mut self, w: &mut Wire<'_, '_>, v: &mut Value, ty: Option<usize>) -> Result<()> {
        let fold_in = v.as_object().filter(|m| m.len() == 1).and_then(|m| m.get("$fold")).and_then(exact_i64).filter(|k| (1..=3).contains(k));
        let kind_in = if fold_in.is_some() { 3 } else if ty.is_none() { 0 } else {
            match &*v {
                Value::Object(_) => if crate::view::is_patchy(v) { 2 } else { 1 },
                Value::Array(a) if !a.is_empty() && a.iter().all(Value::is_object) => 4,
                _ => 0,
            }
        };
        let kind = match ty {
            Some(_) => w.sym(&mut self.patch_kind_m, kind_in),
            None => if w.sym(&mut self.patch_kind_prim_m, usize::from(kind_in == 3)) == 1 { 3 } else { 0 },
        };
        match (kind, ty) {
            (1, Some(t)) => {
                let mut o = match std::mem::take(v) { Value::Object(o) => o, _ => Map::new() };
                self.patch_no_rt = true;
                self.code_single_obj(w, &mut o, t)?;
                *v = Value::Object(o);
            }
            (2, Some(t)) => {
                let mut o = match std::mem::take(v) { Value::Object(o) => o, _ => Map::new() };
                self.code_patch_obj(w, &mut o, t)?;
                *v = Value::Object(o);
            }
            (3, _) => {
                let k = w.sym(&mut self.patch_fold_m, fold_in.unwrap_or(1) as usize - 1);
                let mut o = Map::new();
                o.insert("$fold".into(), Value::Number((k as u64 + 1).into()));
                *v = Value::Object(o);
            }
            (4, Some(t)) => {
                let mut items: Vec<Value> = match std::mem::take(v) { Value::Array(a) => a, _ => Vec::new() };
                let n = { let n_ = w.u64(&mut self.im, items.len() as u64, 0); self.count(n_) };
                items.resize(n, Value::Null);
                for it in &mut items {
                    let mut o = match std::mem::take(it) { Value::Object(o) => o, _ => Map::new() };
                    self.patch_no_rt = true;
                    self.code_single_obj(w, &mut o, t)?;
                    *it = Value::Object(o);
                }
                *v = Value::Array(items);
            }
            _ => self.code_raw(w, v),
        }
        Ok(())
    }

    /// The JSON member names of schema type `tidx`, in schema order (a choice element by each of
    /// its types' names).
    fn member_names(&self, tidx: usize) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(t) = self.resolved.schema.obj.types.get(tidx) {
            for e in &t.elements {
                for ti in 0..e.types.len().max(1) { out.push(crate::dremel::elem_jname(e, ti)); }
            }
        }
        out
    }

    /// The complex schema type of member `name` of type `tidx` (`None`: primitive or unknown).
    fn member_type(&self, tidx: usize, name: &str) -> Option<usize> {
        let sch = &self.resolved.schema;
        let &(ei, cti) = sch.field_lookup.get(tidx)?.get(name)?;
        let tn = sch.obj.types[tidx].elements[ei].types.get(cti.unwrap_or(0))?;
        sch.type_by_name.get(tn).copied().filter(|&st| !sch.is_primitive(&sch.obj.types[st].name))
    }

    /// A patch object (kind 2 of `code_pv`, SPEC §3.7.4) for type `tidx`: presence bits for `$set`,
    /// `$d`, `$arr`, `$seq`; `$set` as a patch value of the type; `$d` as a count and member names
    /// (text; raw unless all strings); `$arr` as `[index, element patch value]` items; `$seq` items
    /// as a tag (copy / patched copy / literal) with the index and patch value; then the members
    /// that are themselves patches (count; each the member's index among the type's member names,
    /// or the escape and its text, and its patch value of the member's type); then the other
    /// members as one object of the type (no `resourceType` flag), so a changed field costs what it
    /// costs in a resource.
    fn code_patch_obj(&mut self, w: &mut Wire<'_, '_>, m: &mut Map<String, Value>, tidx: usize) -> Result<()> {
        let mut set = m.remove("$set");
        let mut dels = m.remove("$d");
        let mut arr = m.remove("$arr");
        let mut seq = m.remove("$seq");
        let mut nested: Vec<(String, Value)> = Vec::new();
        if w.is_enc() {
            let ks: Vec<String> = m.iter().filter(|(_, v)| crate::view::is_patchy(v)).map(|(k, _)| k.clone()).collect();
            for k in ks { let v = m.remove(&k).unwrap_or(Value::Null); nested.push((k, v)); }
        }
        let mut out = Map::new();
        if w.bm(&mut self.patch_part_m[0], set.is_some()) {
            let mut v = set.take().unwrap_or(Value::Null);
            self.code_pv(w, &mut v, Some(tidx))?;
            out.insert("$set".into(), v);
        }
        if w.bm(&mut self.patch_part_m[1], dels.is_some()) {
            let mut v = dels.take().unwrap_or(Value::Null);
            let names_in: Option<Vec<String>> = v.as_array().and_then(|a| a.iter().map(|x| x.as_str().map(ToOwned::to_owned)).collect());
            if w.bit(names_in.is_some(), 4096) {
                let mut names = names_in.unwrap_or_default();
                let n = { let n_ = w.u64(&mut self.im, names.len() as u64, 0); self.count(n_) };
                names.resize(n, String::new());
                for nm in &mut names { self.code_member_name(w, nm, tidx); }
                v = Value::Array(names.into_iter().map(Value::String).collect());
            } else { self.code_raw(w, &mut v); }
            out.insert("$d".into(), v);
        }
        if w.bm(&mut self.patch_part_m[2], arr.is_some()) {
            let mut v = arr.take().unwrap_or(Value::Null);
            let items_in: Option<Vec<(u64, Value)>> = v.as_array().and_then(|a| a.iter().map(|it| {
                let p = it.as_array().filter(|p| p.len() == 2)?;
                Some((exact_i64(&p[0]).filter(|&i| i >= 0)? as u64, p[1].clone()))
            }).collect());
            if w.bit(items_in.is_some(), 4096) {
                let mut items = items_in.unwrap_or_default();
                let n = { let n_ = w.u64(&mut self.im, items.len() as u64, 0); self.count(n_) };
                items.resize(n, (0, Value::Null));
                for (i, ev) in &mut items {
                    *i = w.u64(&mut self.im, *i, 1);
                    self.code_pv(w, ev, Some(tidx))?;
                }
                v = Value::Array(items.into_iter().map(|(i, ev)| Value::Array(vec![Value::Number(i.into()), ev])).collect());
            } else { self.code_raw(w, &mut v); }
            out.insert("$arr".into(), v);
        }
        if w.bm(&mut self.patch_part_m[3], seq.is_some()) {
            let mut v = seq.take().unwrap_or(Value::Null);
            if w.bit(v.is_array(), 4096) {
                let mut items: Vec<Value> = match std::mem::take(&mut v) { Value::Array(a) => a, _ => Vec::new() };
                let n = { let n_ = w.u64(&mut self.im, items.len() as u64, 0); self.count(n_) };
                items.resize(n, Value::Null);
                for it in &mut items {
                    let idx = |x: &Value| exact_i64(x).filter(|&i| i >= 0).map(|i| i as u64);
                    let tag_in = if idx(it).is_some() { 0 } else if it.as_array().is_some_and(|p| p.len() == 2 && idx(&p[0]).is_some()) { 1 } else { 2 };
                    match w.sym(&mut self.patch_seq_m, tag_in) {
                        0 => { let i = w.u64(&mut self.im, idx(it).unwrap_or(0), 1); *it = Value::Number(i.into()); }
                        1 => {
                            let (i_in, mut sub) = match std::mem::take(it) { Value::Array(mut p) if p.len() == 2 => { let s = p.pop().unwrap_or(Value::Null); (idx(&p[0]).unwrap_or(0), s) } _ => (0, Value::Null) };
                            let i = w.u64(&mut self.im, i_in, 1);
                            self.code_pv(w, &mut sub, Some(tidx))?;
                            *it = Value::Array(vec![Value::Number(i.into()), sub]);
                        }
                        _ => self.code_pv(w, it, Some(tidx))?,
                    }
                }
                v = Value::Array(items);
            } else { self.code_raw(w, &mut v); }
            out.insert("$seq".into(), v);
        }
        let k = { let n_ = w.u64(&mut self.im, nested.len() as u64, 0); self.count(n_) };
        nested.resize(k, (String::new(), Value::Null));
        for (name, v) in &mut nested {
            self.code_member_name(w, name, tidx);
            let st = self.member_type(tidx, name);
            self.code_pv(w, v, st)?;
        }
        let mut plain = std::mem::take(m);
        if w.bm(&mut self.patch_part_m[4], !plain.is_empty()) {
            self.patch_no_rt = true;
            self.code_single_obj(w, &mut plain, tidx)?;
        }
        out.extend(plain);
        out.extend(nested);
        *m = out;
        Ok(())
    }

    /// A member name of type `tidx`: its index among the type's member names (adaptive model per
    /// type, uniform start), the last index meaning "another name", coded as text.
    fn code_member_name(&mut self, w: &mut Wire<'_, '_>, name: &mut String, tidx: usize) {
        let names = self.member_names(tidx);
        let i_in = names.iter().position(|n| n == name).unwrap_or(names.len());
        let am = self.patch_name_m.entry(tidx).or_insert_with(|| AdaptiveModel::uniform(names.len() + 1, 16));
        let i = w.sym(am, i_in);
        match names.get(i) { Some(n) => *name = n.clone(), None => self.code_text(w, name) }
    }

    fn code_idx_patches(&mut self, w: &mut Wire<'_, '_>, patches: &mut Vec<(usize, Value)>, lim: usize, target_rt: Option<&str>) -> Result<()> {
        if !w.bit(!patches.is_empty(), 58000) { patches.clear(); return Ok(()); }
        let n = { let n_ = w.u64(&mut self.im, patches.len() as u64, 0); self.count(n_) };
        if n > lim { return Err(Error::Format("too many slot patches".into())); }
        patches.resize(n, (0, Value::Null));
        if self.patch_columns(w, patches, lim)? { return Ok(()); }
        let mut seen: Vec<Value> = Vec::new();
        for i in 0..n {
            patches[i].0 = w.uniform(patches[i].0 as u32, lim.max(1) as u32) as usize;
            let dup = if w.is_enc() { seen.iter().position(|u| canon_eq(&self.resolve_val(u), &patches[i].1)) } else { None };
            if !seen.is_empty() && w.bit(dup.is_some(), 32768) {
                let di = w.uniform(dup.unwrap_or(0) as u32, seen.len() as u32) as usize;
                if !self.charge_copy(&seen[di], 1) { return Ok(()); }
                patches[i].1 = seen[di].clone();
            } else {
                w.trace("", "patch", |w| self.code_typed_patch(w, &mut patches[i].1, target_rt))?;
                seen.push(patches[i].1.clone());
            }
        }
        Ok(())
    }

    fn code_shlink(&mut self, w: &mut Wire<'_, '_>, val: &mut Value) {
        if !w.bit(val.is_object(), 4096) { self.code_raw(w, val); return; }
        let src = match std::mem::take(val) { Value::Object(m) => m, _ => Map::new() };
        let mut m = Map::new();
        for k in ["url", "flag", "label"] {
            let s_in = src.get(k).and_then(Value::as_str);
            if w.bit(s_in.is_some(), 32768) {
                let mut s = s_in.unwrap_or("").to_owned();
                if k == "url" { self.code_uri(w, &mut s); } else { self.code_text(w, &mut s); }
                m.insert(k.into(), Value::String(s));
            }
        }
        let key_in = src.get("key").and_then(Value::as_str);
        if w.bit(key_in.is_some(), 16000) {
            let mut s = key_in.unwrap_or("").to_owned();
            let b32 = if w.is_enc() { decode_b64url32(&s) } else { None };
            if w.bit(b32.is_some(), 16000) {
                let mut bytes = b32.unwrap_or([0u8; 32]);
                for b in &mut bytes { *b = w.uniform(*b as u32, 256) as u8; }
                s = encode_b64url32(&bytes);
            } else { self.code_text(w, &mut s); }
            m.insert("key".into(), Value::String(s));
        }
        let exp_in = src.get("exp").and_then(exact_i64);
        if w.bit(exp_in.is_some(), 32768) {
            let v = w.int(&mut self.im, exp_in.unwrap_or(0), 2);
            m.insert("exp".into(), Value::Number(v.into()));
        }
        let ex: Map<String, Value> = src.iter().filter(|(k, v)| match k.as_str() {
            "url" | "flag" | "label" | "key" => !v.is_string(),
            "exp" => exact_i64(v).is_none(),
            _ => true,
        }).map(|(k, v)| (k.clone(), v.clone())).collect();
        if w.bit(!ex.is_empty(), 63000) {
            self.code_raw_members(w, &mut m, ex);
        }
        *val = Value::Object(m);
    }

    /// Bundle entry members other than a string `fullUrl` and `resource` (`search`, `request`,
    /// `response`, `link`, unknown members), lifted off the entries before the view profile and
    /// the entry coder see them, and coded per entry index through the schema's `Bundle.entry`
    /// type (SPEC §4.5). `finalize` puts them back after the view is rebuilt.
    fn code_entry_extras(&mut self, w: &mut Wire<'_, '_>, doc: &mut Value) -> Result<Option<Vec<Map<String, Value>>>> {
        let mut extras: Vec<Map<String, Value>> = Vec::new();
        if w.is_enc() && doc.get("resourceType").and_then(Value::as_str) == Some("Bundle") {
            if let Some(es) = doc.get_mut("entry").and_then(Value::as_array_mut).filter(|es| es.iter().all(Value::is_object)) {
                for e in es.iter_mut() {
                    let em = e.as_object_mut().expect("checked");
                    let keys: Vec<String> = em.iter().filter(|(k, v)| !(*k == "fullUrl" && v.is_string()) && *k != "resource").map(|(k, _)| k.clone()).collect();
                    extras.push(keys.into_iter().filter_map(|k| em.remove(&k).map(|v| (k, v))).collect());
                }
            }
        }
        if !w.bit(extras.iter().any(|m| !m.is_empty()), 60000) {
            // Nothing to lift: put back what was taken (empty maps only), so the entries are unchanged.
            return Ok(None);
        }
        let n = { let n_ = w.u64(&mut self.im, extras.len() as u64, 0); self.count(n_) };
        extras.resize(n, Map::new());
        match self.resolved.schema.type_by_name.get("Bundle.entry").copied() {
            Some(eti) => self.code_column_group(w, "Bundle.entry", eti, &mut extras, &["fullUrl", "resource"])?,
            None => for m in &mut extras {
                let src = std::mem::take(m);
                if w.bit(!src.is_empty(), 50000) { self.code_raw_members(w, m, src); }
            },
        }
        Ok(Some(extras))
    }

    fn code_root(&mut self, w: &mut Wire<'_, '_>, doc: &mut Value) -> Result<()> {
        let is_bundle = doc.as_object().is_some_and(|m| m.get("resourceType").and_then(Value::as_str) == Some("Bundle")
            && m.get("entry").and_then(Value::as_array).is_some_and(|es| es.iter().all(Value::is_object)));
        if w.bit(is_bundle, 16000) { return self.code_bundle(w, doc); }
        let known_rt = doc.as_object().and_then(|m| m.get("resourceType")).and_then(Value::as_str).and_then(|rt| self.resolved.schema.resource_idx.get(rt).copied());
        if w.bit(known_rt.is_some(), 16000) {
            let ridx = w.sym(&mut self.rt_m, known_rt.unwrap_or(0));
            let rt_name = self.resolved.schema.resource_names.get(ridx).ok_or_else(|| Error::Format("bad root rt".into()))?.clone();
            let tidx = self.resolved.schema.type_by_name[&rt_name];
            let mut m = match std::mem::take(doc) { Value::Object(m) => m, _ => Map::new() };
            self.code_single_obj(w, &mut m, tidx)?;
            *doc = Value::Object(m);
        } else { self.code_raw(w, doc); }
        Ok(())
    }

    fn code_bundle(&mut self, w: &mut Wire<'_, '_>, doc: &mut Value) -> Result<()> {
        let mut hmap = match std::mem::take(doc) { Value::Object(m) => m, _ => Map::new() };
        let entries: Vec<Value> = match hmap.remove("entry") { Some(Value::Array(a)) => a, _ => Vec::new() };
        if w.bit(self.resolved.schema.type_by_name.contains_key("Bundle"), 4096) {
            let bti = self.resolved.schema.type_by_name["Bundle"];
            self.code_single_obj(w, &mut hmap, bti)?;
        } else {
            let header_in = std::mem::take(&mut hmap);
            self.code_raw_members(w, &mut hmap, header_in);
        }
        let n = { let n_ = w.u64(&mut self.im, entries.len() as u64, 0); self.count(n_) };
        if n == 0 {
            hmap.insert("entry".into(), Value::Array(Vec::new()));
            *doc = Value::Object(hmap);
            return Ok(());
        }

        // 1. fullUrls, in entry order (SPEC §4.5). An entry without one *is* `resource:{i}`: that
        //    is its identity for reference folding.
        let full_urls = w.trace("Bundle.entry.fullUrl", "reference", |w| self.code_full_urls(w, &entries, n));
        self.bundle_refs = (0..n).map(|i| full_urls[i].clone().unwrap_or_else(|| format!("resource:{i}"))).collect();
        self.bundle_tails = self.bundle_refs.iter().map(|u| {
            if u.as_bytes().contains(&0x1F) { Some(format!("\x1F\x05{u}\x1F\x06")) } else { extract_http_tail(u) }
        }).collect();

        if w.is_enc() && !self.pidx.is_empty() {
            self.enc_ids = crate::predict::entry_ids(&entries);
        }

        // 2. Resources. When every entry holds a resource of a known type, the resources are coded
        //    cohort by cohort in an order the encoder picks, then the entry order is coded as a
        //    sort mode (the predicted order) and a permutation from it (Canonical Order).
        #[cfg(feature = "encode")]
        let plan = if w.is_enc() && entries.iter().all(|e| {
            e.get("resource").and_then(|r| r.get("resourceType")).and_then(Value::as_str)
                .is_some_and(|rt| self.resolved.schema.resource_idx.contains_key(rt))
        }) { Some(self.plan_canonical(&entries)) } else { None };
        #[cfg(not(feature = "encode"))]
        let plan: Option<EntryPlan> = None;
        let resources = self.code_resources(w, &entries, n, plan)?;
        let out_es = resources.into_iter().enumerate().map(|(i, r)| {
            let mut em = Map::new();
            if let Some(u) = full_urls.get(i).cloned().flatten() { em.insert("fullUrl".into(), Value::String(u)); }
            if let Some(r) = r { em.insert("resource".into(), r); }
            Value::Object(em)
        }).collect();
        hmap.insert("entry".into(), Value::Array(out_es));
        *doc = Value::Object(hmap);
        Ok(())
    }

    /// The resources: Canonical Order (`plan`, §4.5) or each entry's type in order.
    fn code_resources(&mut self, w: &mut Wire<'_, '_>, entries: &[Value], n: usize, plan: Option<EntryPlan>) -> Result<Vec<Option<Value>>> {
        if w.bit(plan.is_some(), 2000) {
            Ok(self.code_ordered_resources(w, entries, n, plan)?.into_iter().map(Some).collect())
        } else {
            self.code_resources_in_order(w, entries, n)
        }
    }

    /// The fullUrl column. `url_mode`: 0 = no entry has one, 1 = entry `i` has `resource:{i}`,
    /// 2 = per entry one symbol: absent, `resource:{i}`, `resource:{k}` (k − i coded), or any other
    /// string (`code_uri`). A non-string fullUrl is an entry extra.
    fn code_full_urls(&mut self, w: &mut Wire<'_, '_>, entries: &[Value], n: usize) -> Vec<Option<String>> {
        let urls_in: Vec<Option<String>> = if w.is_enc() {
            entries.iter().map(|e| e.get("fullUrl").and_then(Value::as_str).map(ToOwned::to_owned)).collect()
        } else { vec![None; n] };
        let res_idx = |u: &str| -> Option<i64> {
            u.strip_prefix("resource:").and_then(|d| d.parse::<i64>().ok().filter(|x| *x >= 0 && x.to_string() == d))
        };
        let mode_in = if urls_in.iter().all(Option::is_none) { 0 }
            else if urls_in.iter().enumerate().all(|(i, u)| u.as_deref().and_then(res_idx) == Some(i as i64)) { 1 }
            else { 2 };
        let mut out: Vec<Option<String>> = vec![None; n];
        // Deferred identities belong to the card's own Bundle (the first coded), not to a Bundle
        // nested in a resource.
        let top = self.deferred_ids.is_empty();
        if top { self.deferred_ids = vec![None; n]; self.deferred_actual = vec![String::new(); n]; }
        match w.uniform(mode_in, 3) {
            0 => {}
            1 => for (i, slot) in out.iter_mut().enumerate() { *slot = Some(format!("resource:{i}")); },
            _ => {
                let mut kind_m = [AdaptiveModel::from_weights(&[8, 8, 2, 8, 8, 1], 16), AdaptiveModel::from_weights(&[8, 8, 2, 8, 8, 1], 16)];
                let mut prev = 0usize;
                // The last `resource:{k}` number, so `k` is coded as a gap from it.
                let mut last_k = -1i64;
                for (i, slot) in out.iter_mut().enumerate() {
                    let u_in = urls_in.get(i).cloned().flatten();
                    // Kind 4: `{base}{resourceType}/{id}` of this entry's own resource.
                    let base_in = u_in.as_deref().filter(|_| top).and_then(|u| {
                        let r = entries.get(i)?.get("resource")?;
                        let tail = format!("{}/{}", r.get("resourceType")?.as_str()?, r.get("id")?.as_str()?);
                        u.strip_suffix(tail.as_str()).map(ToOwned::to_owned)
                    });
                    let k_in = match u_in.as_deref() {
                        None => 0,
                        Some(u) => match res_idx(u) {
                            Some(k) if k == i as i64 => 1,
                            Some(_) => 2,
                            None if base_in.is_some() => 4,
                            None if top && u.strip_prefix("urn:uuid:").is_some_and(|id|
                                entries[i]["resource"]["id"].as_str() == Some(id) && parse_uuid16(id).is_some()
                            ) => 5,
                            None => 3,
                        },
                    };
                    let kind = w.sym(&mut kind_m[prev], k_in);
                    prev = usize::from(kind >= 3);
                    *slot = match kind {
                        0 => None,
                        1 => { last_k = i as i64; Some(format!("resource:{i}")) }
                        2 => {
                            let d = w.int(&mut self.im, u_in.as_deref().and_then(res_idx).unwrap_or(0) - last_k - 1, 0);
                            last_k = last_k.saturating_add(d).saturating_add(1).max(0);
                            Some(format!("resource:{last_k}"))
                        }
                        3 => {
                            let mut s = u_in.unwrap_or_default();
                            self.code_uri(w, &mut s);
                            Some(s)
                        }
                        _ => {
                            let identity = if kind == 4 {
                                let mut base = base_in.unwrap_or_default();
                                self.code_uri(w, &mut base);
                                DeferredIdentity::TypeId { base }
                            } else {
                                DeferredIdentity::Uuid
                            };
                            if top {
                                self.deferred_ids[i] = Some(identity);
                                if let Some(u) = u_in { self.deferred_actual[i] = u; }
                            }
                            Some(deferred_slot(i))
                        }
                    };
                }
            }
        }
        out
    }

    /// Resources of entries that are not all of known types: the type of each entry in order, then
    /// each type's cohort (first appearance order), then the rest as raw values.
    fn code_resources_in_order(&mut self, w: &mut Wire<'_, '_>, entries: &[Value], n: usize) -> Result<Vec<Option<Value>>> {
        let n_known = self.resolved.schema.resource_names.len();
        let mut rts: Vec<Option<String>> = Vec::with_capacity(n);
        for i in 0..n {
            let idx_in = entries.get(i).and_then(|e| e.get("resource")).and_then(Value::as_object).and_then(|r| r.get("resourceType")).and_then(Value::as_str)
                .and_then(|rt| self.resolved.schema.resource_idx.get(rt).copied()).unwrap_or(n_known);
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
        let resources_in: Vec<Option<Value>> = entries.iter().map(|e| e.get("resource").cloned()).collect();
        let mut resources: Vec<Option<Value>> = vec![None; n];
        self.entry_types = order.iter().cloned().collect();
        for rt_name in order {
            let idxs = &groups[&rt_name];
            let tidx = self.resolved.schema.type_by_name[&rt_name];
            let mut objs: Vec<Map<String, Value>> = idxs.iter()
                .map(|&i| resources_in.get(i).cloned().flatten().and_then(|v| match v { Value::Object(m) => Some(m), _ => None }).unwrap_or_default())
                .collect();
            if w.is_enc() { self.entry_indices.clone_from(idxs); }
            self.entry_rows_depth = Some(self.depth + 1);
            let r = self.code_cohort(w, &rt_name, tidx, &mut objs, None, None);
            self.entry_rows_depth = None;
            r?;
            for (&oi, m) in idxs.iter().zip(objs) {
                resources[oi] = Some(Value::Object(m));
            }
        }
        for i in raw_is {
            let r_in = resources_in.get(i).cloned().flatten();
            if w.bit(r_in.is_some(), 60000) {
                let mut v = r_in.unwrap_or(Value::Null);
                self.code_raw(w, &mut v);
                resources[i] = Some(v);
            }
        }
        Ok(resources)
    }

    /// Canonical Order (SPEC §4.5): the resources as cohorts (type, count, then the cohort, sub-cohort
    /// major), in an arrangement the encoder chooses; then `order_mode` (the sort that predicts the
    /// entry order from the decoded resources) and the permutation from that prediction to the
    /// entry order. Returns the resources in coded order; `finalize` applies mode and permutation.
    fn code_ordered_resources(&mut self, w: &mut Wire<'_, '_>, entries: &[Value], n: usize, plan: Option<EntryPlan>) -> Result<Vec<Value>> {
        let groups_in: Vec<(String, Vec<usize>, Option<Vec<String>>)> = plan.as_ref().map(|p| p.groups.clone()).unwrap_or_default();
        let n_grp = { let n_ = w.u64(&mut self.im, groups_in.len() as u64, 0); self.count(n_) };
        let mut flat: Vec<(usize, usize, Value)> = Vec::with_capacity(n);
        let mut specs: Vec<(String, usize)> = Vec::with_capacity(n_grp);
        for g in 0..n_grp {
            let ridx_in = groups_in.get(g).map_or(0, |(rt, _, _)| self.resolved.schema.resource_idx[rt]);
            let ridx = w.sym(&mut self.rt_m, ridx_in);
            let rt_name = self.resolved.schema.resource_names.get(ridx).ok_or_else(|| Error::Format("bad cohort rt".into()))?.clone();
            let cnt_in = groups_in.get(g).map_or(0, |(_, idxs, _)| idxs.len());
            let cnt = { let n_ = w.u64(&mut self.im, cnt_in as u64, 0); self.count(n_) };
            specs.push((rt_name, cnt));
        }
        if specs.iter().map(|x| x.1).sum::<usize>() != n { self.corrupt = true; return Ok(Vec::new()); }
        self.entry_types = specs.iter().map(|x| x.0.clone()).collect();
        for (gi, (rt_name, cnt)) in specs.into_iter().enumerate() {
            let tidx = self.resolved.schema.type_by_name[&rt_name];
            let mut objs: Vec<Map<String, Value>> = match groups_in.get(gi) {
                Some((_, idxs, _)) if w.is_enc() => {
                    self.entry_indices.clone_from(idxs);
                    idxs.iter().map(|&i| entries[i]["resource"].as_object().cloned().unwrap_or_default()).collect()
                }
                _ => vec![Map::new(); cnt],
            };
            let mut sub_ids: Vec<usize> = Vec::new();
            let pref_ko = groups_in.get(gi).and_then(|g| g.2.as_deref());
            self.entry_rows_depth = Some(self.depth + 1);
            let r = self.code_cohort(w, &rt_name, tidx, &mut objs, Some(&mut sub_ids), pref_ko);
            self.entry_rows_depth = None;
            r?;
            for (k, m) in objs.into_iter().enumerate() {
                flat.push((gi, sub_ids.get(k).copied().unwrap_or(0), Value::Object(m)));
            }
        }
        let (mode_in, perm_in) = plan.map(|p| (p.mode, p.perm)).unwrap_or((1, Vec::new()));
        let order_mode = w.uniform(u32::from(mode_in.saturating_sub(1)), 6) as u8 + 1;
        let identity = w.bm(&mut self.perm_id_m, perm_in.iter().enumerate().all(|(i, &p)| i == p));
        let perm = if identity { None } else {
            let mut p = perm_in;
            w.trace("Bundle.entry", "resource permutation", |w| code_permutation(w, &mut p, flat.len()));
            Some(p)
        };
        self.order_elision = Some(OrderElision { mode: order_mode, keys: flat.iter().map(|(g, s, _)| (*g, *s)).collect(), perm });
        Ok(flat.into_iter().map(|(_, _, r)| r).collect())
    }

    /// Encoder: how to arrange the cohorts. Types in order of first appearance; sub-cohorts in
    /// same-day precedence order with conditioning cohorts (`cond_on_cohort` targets) first; within
    /// a type, the entries in input order, or sorted by date when their dates are out of order.
    #[cfg(feature = "encode")]
    fn plan_entry_order(&self, entries: &[Value]) -> EntryPlan {
        let schema = &self.resolved.schema;
        let mut order: Vec<String> = Vec::new();
        let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for (i, e) in entries.iter().enumerate() {
            let rt = e["resource"]["resourceType"].as_str().unwrap_or("").to_owned();
            if !groups.contains_key(&rt) { order.push(rt.clone()); }
            groups.entry(rt).or_default().push(i);
        }
        let cond_targets: Vec<&str> = self.resolved.prior.calendar_grid.as_ref()
            .map(|cg| cg.cohort_priors.values().filter_map(|p| p.cond_on_cohort.as_deref()).collect()).unwrap_or_default();
        // Encode channels used by other channels first. A timestamp sort must
        // not make a Pack's linear predictors unavailable to dependent rows.
        let inputs: BTreeSet<&str> = self.resolved.prior.series_predictors.iter()
            .flat_map(|spec| spec.terms.iter())
            .filter_map(|(r, _)| match r { SeriesRef::Key(k) => Some(k.as_str()), _ => None })
            .collect();
        let mut out = Vec::with_capacity(order.len());
        for rt in order {
            let mut idxs = groups.remove(&rt).unwrap_or_default();
            let tidx = schema.type_by_name[&rt];
            // Within a type: input order unless the dates are out of order; then sorted by date
            // (stable), so date columns stay regular and the permutation carries the order.
            let dkey = |i: usize| extract_generic_date(schema, &entries[i]["resource"]).map(date_sort_key);
            let dates: Vec<Option<(i64, String)>> = idxs.iter().map(|&i| dkey(i)).collect();
            if dates.iter().all(Option::is_some) && dates.windows(2).any(|d| d[1] < d[0]) {
                idxs.sort_by_key(|&i| dkey(i));
            }
            if !inputs.is_empty() {
                idxs.sort_by_cached_key(|&i| entries[i]["resource"].as_object().is_none_or(|o| {
                    !inputs.contains(primary_code_key(&self.resolved.vocab, o).as_str())
                }));
            }
            let objs: Vec<Map<String, Value>> = idxs.iter().map(|&i| entries[i]["resource"].as_object().cloned().unwrap_or_default()).collect();
            let ko = if should_subgroup(schema, &self.resolved.vocab, tidx, &objs) {
                let mut ko = compute_topo_korder(schema, &self.resolved.vocab, &objs, &idxs, entries);
                ko.sort_by_key(|k| (!inputs.contains(k.as_str()), !cond_targets.contains(&k.as_str())));
                Some(ko)
            } else { None };
            out.push((rt, idxs, ko));
        }
        EntryPlan { groups: out, mode: 1, perm: Vec::new() }
    }

    /// Encoder: a Canonical Order plan: arrangement, the cheapest sort mode and its permutation.
    #[cfg(feature = "encode")]
    fn plan_canonical(&self, entries: &[Value]) -> EntryPlan {
        let mut plan = self.plan_entry_order(entries);
        // The coded order: per type, sub-cohort major (stable), as `code_cohort` returns it.
        let mut coded_from: Vec<usize> = Vec::with_capacity(entries.len());
        let mut coded: Vec<(usize, usize, Value)> = Vec::with_capacity(entries.len());
        for (gi, (_, idxs, ko)) in plan.groups.iter().enumerate() {
            let sub = |i: usize| ko.as_ref().map_or(0, |ko| {
                let k = entries[i]["resource"].as_object().map(|o| primary_code_key(&self.resolved.vocab, o)).unwrap_or_default();
                ko.iter().position(|x| *x == k).unwrap_or(0)
            });
            let mut order: Vec<(usize, usize)> = idxs.iter().map(|&i| (sub(i), i)).collect();
            order.sort_by_key(|x| x.0);
            for (sg, i) in order { coded_from.push(i); coded.push((gi, sg, entries[i]["resource"].clone())); }
        }
        let (mode, perm) = best_order_mode(self.resolved, &coded, &coded_from);
        plan.mode = mode;
        plan.perm = perm;
        plan
    }

    /// A date column (`np >= 4`) as a calendar grid or a timestamp series. `ckey` is the cohort's
    /// calendar key, derived from the Pass-1 view (`State::cal_cohort_key`), never from the input.
    pub(crate) fn try_code_cal_col(&mut self, w: &mut Wire<'_, '_>, vals: &mut [Value], tname: &str, ckey: Option<&str>) -> Option<Vec<i32>> {
        let cg = self.resolved.prior.calendar_grid.as_ref();
        let mut parsed: Vec<ParsedIsoDate> = Vec::new();
        let cprior = ckey.and_then(|k| cg.and_then(|c| c.cohort_priors.get(k)))
            .or_else(|| cg.and_then(|c| c.cohort_priors.get(tname)))
            .cloned();
        let cond = cprior.as_ref().and_then(|p| p.cond_on_cohort.as_ref())
            .and_then(|k| self.cal.active_by_key.get(k)).cloned();
        // The column is coded in sorted order (by day, then time); `perm_in[i]` is the sorted position
        // of the column's value `i` (SPEC §6: date columns and the permutation).
        let mut perm_in: Vec<usize> = Vec::new();
        #[cfg(feature = "encode")]
        let mode_in: u8 = if w.is_enc() {
            if let Some(mut ps) = vals.iter().map(|v| v.as_str().and_then(parse_iso_date).filter(|p| p.date_prec == 2)).collect::<Option<Vec<_>>>() {
                let mut order: Vec<usize> = (0..ps.len()).collect();
                order.sort_by_key(|&i| utc_seconds(&ps[i]));
                perm_in = vec![0; ps.len()];
                for (j, &i) in order.iter().enumerate() { perm_in[i] = j; }
                ps = order.iter().map(|&i| ps[i].clone()).collect();
                let max_s = cg.map_or(3650, |c| c.max_span_days as i32);
                let can_grid = cg.is_some_and(|c| c.enabled)
                    && ps.windows(2).all(|x| x[1].day_ord >= x[0].day_ord)
                    && (ps.last().unwrap().day_ord - ps[0].day_ord) <= max_s;
                // Epoch packing has no room for a leap second (`:60`); the grid codes it.
                let can_ts = ps.iter().all(|p| p.has_time && p.has_sec == ps[0].has_sec && p.sec < 60);
                let m = match (can_grid, can_ts) {
                    (true, true) => {
                        let mut e_ts = RangeEncoder::new();
                        let (mut im_ts, mut cal_ts, mut p_ts) = (self.im.clone(), self.cal.clone(), ps.clone());
                        code_timestamp_series(&mut Wire::Enc(&mut e_ts), &mut im_ts, &mut p_ts, vals.len(), &mut cal_ts);
                        let c_ts = e_ts.finish().len();
                        let mut e_cg = RangeEncoder::new();
                        let (mut im_cg, mut cal_cg, mut p_cg) = (self.im.clone(), self.cal.clone(), ps.clone());
                        code_calendar_grid(&mut Wire::Enc(&mut e_cg), &mut im_cg, &mut p_cg, vals.len(), cprior.as_ref(), cond.as_ref(), &mut cal_cg);
                        if c_ts < e_cg.finish().len() { 2 } else { 1 }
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
        let sorted = w.bm(&mut self.date_sorted_m, perm_in.iter().enumerate().all(|(i, &p)| i == p));
        let perm = if sorted { None } else {
            w.trace("", "calendar permutation", |w| code_permutation(w, &mut perm_in, vals.len()));
            Some(perm_in)
        };
        let use_ts = w.bit(mode_in == 2, 48000);
        let (d_min, active) = if use_ts {
            code_timestamp_series(w, &mut self.im, &mut parsed, vals.len(), &mut self.cal)
        } else {
            code_calendar_grid(w, &mut self.im, &mut parsed, vals.len(), cprior.as_ref(), cond.as_ref(), &mut self.cal)
        };
        if self.cal.base_day.is_none() && vals.len() >= 4 { self.cal.base_day = Some(d_min); }
        let store_key = ckey.filter(|k| !k.is_empty()).unwrap_or(tname);
        if !active.is_empty() { self.cal.active_by_key.insert(store_key.to_owned(), (d_min, active)); }
        parsed.resize(vals.len(), ParsedIsoDate::default());
        let at = |i: usize| perm.as_ref().map_or(i, |p| p.get(i).copied().unwrap_or(i));
        let day_ords: Vec<i32> = (0..vals.len()).map(|i| parsed[at(i)].day_ord).collect();
        for (i, slot) in vals.iter_mut().enumerate() { *slot = Value::String(format_iso_date(&parsed[at(i)])); }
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
        for (slot, &num) in vals.iter_mut().zip(&nums) {
            let s = if pad == 0 { format!("{pfx}{num}{sfx}") } else { format!("{pfx}{num:0pad$}{sfx}") };
            *slot = Value::String(s);
        }
        true
    }

    pub(crate) fn try_code_sampled_data(&mut self, w: &mut Wire<'_, '_>, s: &mut String) -> bool {
        #[allow(unused_mut)]
        let (mut n, mut fmt_mode, mut max_sc, mut specials_in, mut svec) =
            (0usize, 0u32, 0u8, Vec::<(usize, u8)>::new(), Vec::<i64>::new());
        #[cfg(feature = "encode")]
        let ok_in = w.is_enc() && parse_sampled_data(s).map(|(cnt, fm, ms, sp, sv)| {
            n = cnt; fmt_mode = fm; max_sc = ms; specials_in = sp; svec = sv; true
        }).unwrap_or(false);
        #[cfg(not(feature = "encode"))]
        let ok_in = false;
        if !w.bit(ok_in, 16000) { return false; }
        n = { let n_ = w.u64(&mut self.im, n as u64, 0); self.count(n_) };
        fmt_mode = w.uniform(fmt_mode, 3);
        max_sc = if fmt_mode > 0 { w.uniform(max_sc.saturating_sub(1) as u32, 4) as u8 + 1 } else { 0 };
        let mut specials: Vec<(usize, u8)> = Vec::new();
        if w.bit(!specials_in.is_empty(), 62000) {
            let ns = { let n_ = w.u64(&mut self.im, specials_in.len() as u64, 0); self.count(n_) };
            let mut prev_pos = 0usize;
            for i in 0..ns {
                let (p_in, k_in) = specials_in.get(i).copied().unwrap_or((prev_pos, 0));
                let delta = w.u64(&mut self.im, (p_in - prev_pos) as u64, 0) as usize;
                let pos = prev_pos + delta;
                let kind = w.uniform(k_in as u32, 3) as u8;
                specials.push((pos, kind));
                prev_pos = pos + 1;
            }
        }
        let num_len = n.saturating_sub(specials.len());
        let scaled_sibs: Vec<(Option<&str>, Vec<i64>)> = self.sampled_hist.iter()
            .filter(|(sc, _, v)| v.len() == num_len && *sc <= max_sc)
            .map(|(sc, k, v)| {
                let v = if *sc == max_sc { v.clone() }
                else { let mul = 10i64.pow((max_sc - *sc) as u32); v.iter().map(|&x| x.saturating_mul(mul)).collect() };
                (k.as_deref(), v)
            }).collect();
        let sibs: Vec<&[i64]> = scaled_sibs.iter().map(|x| x.1.as_slice()).collect();
        let specs = resolve_series_keys(&self.resolved.prior.series_predictors, &scaled_sibs.iter().map(|x| x.0).collect::<Vec<_>>());
        code_int_series(w, &mut self.im, &mut svec, num_len, &specs, &sibs);
        *s = format_sampled_data(n, fmt_mode, max_sc, &specials, &svec);
        if self.sampled_hist.len() < 32 { self.sampled_hist.push((max_sc, self.cur_key.clone(), svec)); }
        true
    }

    /// A column of Quantity-like objects sharing everything but `value`: the shared members once,
    /// the values as one scaled integer series, then how each value's decimal text is written.
    pub(crate) fn try_code_qty_col(&mut self, w: &mut Wire<'_, '_>, vals: &mut [Value], qty_type: &str) -> Result<bool> {
        let (mut meta, mut scales_in, mut svec, mut max_sc) = (Map::new(), Vec::new(), Vec::new(), 0u8);
        let ok_in = if w.is_enc() {
            if let Some(fm) = vals[0].as_object() {
                meta = fm.clone();
                meta.remove("value");
                let mut ok = true;
                let mut raw_nums = Vec::with_capacity(vals.len());
                for v in vals.iter() {
                    let Some(om) = v.as_object() else { ok = false; break; };
                    let mut mc = om.clone();
                    mc.remove("value");
                    if !canon_eq(&Value::Object(mc), &Value::Object(meta.clone())) { ok = false; break; }
                    if let Some(p) = om.get("value").and_then(parse_dec) { raw_nums.push(p); } else { ok = false; break; }
                }
                max_sc = raw_nums.iter().map(|x| x.1).max().unwrap_or(0);
                if ok && max_sc <= 4 {
                    if let Some(sv) = raw_nums.iter().map(|&(m, s)| m.checked_mul(10i64.pow((max_sc - s) as u32))).collect::<Option<Vec<_>>>().filter(|sv| series_safe(sv)) {
                        svec = sv;
                        scales_in = raw_nums.iter().map(|x| x.1).collect();
                        true
                    } else { false }
                } else { false }
            } else { false }
        } else { false };
        if !w.bit(ok_in, 32768) { return Ok(false); }
        if let Some(&qi) = self.resolved.schema.type_by_name.get(qty_type).or_else(|| self.resolved.schema.type_by_name.get("Quantity")) {
            self.code_single_obj(w, &mut meta, qi)?;
        } else {
            let meta_in = std::mem::take(&mut meta);
            self.code_raw_members(w, &mut meta, meta_in);
        }
        max_sc = w.uniform(max_sc as u32, 5) as u8;
        let np = vals.len();
        let sibs: Vec<&[i64]> = self.mcol_hist.iter().map(|x| x.1.as_slice()).collect();
        let specs = resolve_series_keys(&self.resolved.prior.series_predictors, &self.mcol_hist.iter().map(|x| x.0.as_deref()).collect::<Vec<_>>());
        w.trace("", "quantity residuals", |w| code_int_series(w, &mut self.im, &mut svec, np, &specs, &sibs));
        // Each value's scale: 0 = all the same (coded once), 1 = shortest form, 2 = shortest form
        // with at least one fraction digit, 3 = coded per value.
        let fmt_mode_in = if !w.is_enc() { 0 }
            else if scales_in.iter().all(|&x| x == scales_in[0]) { 0u32 }
            else if svec.iter().zip(&scales_in).all(|(&sv, &s)| shortest_dec(sv, max_sc, 0).1 == s) { 1 }
            else if svec.iter().zip(&scales_in).all(|(&sv, &s)| shortest_dec(sv, max_sc, 1).1 == s) { 2 }
            else { 3 };
        let fmt_mode = w.uniform(fmt_mode_in, 4);
        let scales: Vec<u8> = match fmt_mode {
            0 => { let s0 = w.uniform(scales_in.first().copied().unwrap_or(0) as u32, 5) as u8; vec![s0; np] }
            1 | 2 => svec.iter().map(|&sv| shortest_dec(sv, max_sc, (fmt_mode - 1) as u8).1).collect(),
            _ => (0..np).map(|i| w.uniform(scales_in.get(i).copied().unwrap_or(0) as u32, 5) as u8).collect(),
        };
        if !self.charge_copy(&Value::Object(meta.clone()), np) { return Ok(true); }
        for i in 0..np {
            let s = scales[i].min(max_sc);
            let mut m = meta.clone();
            m.insert("value".into(), fmt_dec(svec[i] / 10i64.pow((max_sc - s) as u32), s));
            vals[i] = Value::Object(m);
        }
        self.mcol_hist.push((self.cur_key.clone(), svec));
        Ok(true)
    }

    /// The Coding fast path (SPEC §3.3): system (or an alias of it) and code from the vocabulary,
    /// the display as a transform of the preferred term, the version, then any other members
    /// (`userSelected`, `id`, `extension`, unknown members) as a residual coded through the
    /// schema's `Coding` type. Returns `false` (nothing coded but the miss bit) when the system or
    /// code is not in the vocabulary.
    pub(crate) fn try_code_coding(&mut self, w: &mut Wire<'_, '_>, obj: &mut Map<String, Value>) -> Result<bool> {
        let hit = if w.is_enc()
            && (!obj.contains_key("display") || obj["display"].is_string())
            && (!obj.contains_key("version") || obj["version"].is_string())
        {
            obj.get("system").and_then(Value::as_str).and_then(|sys| {
                let (sidx, alias) = self.resolved.vocab.resolve_system(sys)?;
                let code = obj.get("code").and_then(Value::as_str)?;
                let (seg, ord, _) = self.resolved.vocab.systems[sidx].lookup(code)?;
                Some((sidx, seg, ord, code.to_owned(), alias))
            })
        } else { None };
        if !w.bit(hit.is_some(), 16000) { return Ok(false); }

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
        let resolved = self.resolved;
        let Some(csys) = resolved.vocab.systems.get(sidx) else { self.corrupt = true; return Ok(true); };
        let alias = self.code_sys_alias(w, sidx, hit.as_ref().and_then(|x| x.4));

        let (mut seg_i, mut ord) = hit.as_ref().map_or((0, 0), |x| (x.1, x.2));
        let code_s = hit.as_ref().map(|x| x.3.as_str()).unwrap_or("");
        let mut repeated = false;

        let rcodes = self.recent_codes.entry(sidx).or_default();
        if !rcodes.is_empty() {
            let rpos = if w.is_enc() { rcodes.iter().position(|&x| x == (seg_i, ord)) } else { None };
            if w.bm(&mut self.recent_code_hit, rpos.is_some()) {
                let p = w.uniform(rpos.unwrap_or(0) as u32, rcodes.len() as u32) as usize;
                let pair = rcodes.remove(p);
                rcodes.insert(0, pair);
                (seg_i, ord) = pair;
                repeated = true;
            }
        }
        if !repeated {
            let preferred = csys.weighted_lookup.get(code_s).copied();
            if !csys.weighted.is_empty() && csys.weighted.len() <= 32768
                && w.bit(preferred.is_some(), 16000)
            {
                let weights: Vec<_> = csys.weighted.iter().map(|x| x.2).collect();
                let idx = w.sym(&mut AdaptiveModel::from_weights(&weights, 0), preferred.unwrap_or(0));
                (seg_i, ord, _) = csys.weighted[idx];
            } else {
                seg_i = w.uniform(seg_i as u32, csys.segments.len() as u32) as u16;
                ord = w.uniform(ord, csys.segments.get(seg_i as usize).map_or(0, |s| s.concepts.len()) as u32);
            }
        }
        let rcodes = self.recent_codes.entry(sidx).or_default();
        if rcodes.first() != Some(&(seg_i, ord)) {
            if let Some(p) = rcodes.iter().position(|&x| x == (seg_i, ord)) { rcodes.remove(p); }
            else if rcodes.len() >= 64 { rcodes.pop(); }
            rcodes.insert(0, (seg_i, ord));
        }

        let Some(concept) = csys.get(seg_i, ord).cloned() else { self.corrupt = true; return Ok(true); };
        let sys_uri = match alias { Some(k) => csys.aliases[k].clone(), None => csys.uri.clone() };
        #[cfg(feature = "encode")]
        let tf_in = if w.is_enc() { classify_display(obj.get("display").and_then(Value::as_str), &concept.pt, concept.fsn.as_deref()) } else { DisplayTransform::Absent };
        #[cfg(not(feature = "encode"))]
        let tf_in = DisplayTransform::Absent;
        let mode_in = match &tf_in {
            DisplayTransform::Absent => 0, DisplayTransform::ExactPt => 1, DisplayTransform::LowerPt => 2,
            DisplayTransform::CapFirstPt => 3, DisplayTransform::LowerFirstPt => 4, DisplayTransform::ExactFsn => 5,
            DisplayTransform::SnomedTag(_) => 6, DisplayTransform::CaseFlip(_) => 7, DisplayTransform::Literal => 8,
            DisplayTransform::Folded(_) => 9,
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
                fl.resize(n, 0);
                for x in &mut fl { *x = w.uniform(*x as u32, 256) as u8; }
                (DisplayTransform::CaseFlip(fl), None)
            }
            9 => {
                let f_in = match tf_in { DisplayTransform::Folded(f) => f, _ => FoldSpec::default() };
                (DisplayTransform::Folded(self.code_fold_spec(w, f_in, &concept.pt)), None)
            }
            _ => {
                let mut s = obj.get("display").and_then(Value::as_str).unwrap_or("").to_owned();
                self.code_text(w, &mut s);
                (DisplayTransform::Literal, Some(s))
            }
        };
        let seg_ver = self.resolved.vocab.systems[sidx].segment_version(seg_i).map(ToOwned::to_owned);
        let ver_in = if w.is_enc() { obj.get("version").and_then(Value::as_str).map(ToOwned::to_owned) } else { None };
        let vmode_in = match ver_in.as_deref() {
            None => 0usize,
            Some(v) if seg_ver.as_deref() == Some(v) => 1,
            Some(_) => 2,
        };
        let vmode = w.sym(&mut self.ver_m, vmode_in);
        let rebuilt_ver: Option<String> = match vmode {
            0 => None,
            1 => seg_ver,
            _ => { let mut vs = ver_in.unwrap_or_default(); self.code_text(w, &mut vs); Some(vs) }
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
        // Residual members: everything but the four members the fast path rebuilt.
        let resid_in: Map<String, Value> = if w.is_enc() {
            std::mem::take(obj).into_iter().filter(|(k, _)| !matches!(k.as_str(), "system" | "code" | "display" | "version")).collect()
        } else { Map::new() };
        obj.clear();
        if w.bm(&mut self.coding_resid_m, !resid_in.is_empty()) {
            let mut r = resid_in;
            match self.resolved.schema.type_by_name.get("Coding").copied() {
                Some(ct) => self.code_column_group(w, "Coding", ct, std::slice::from_mut(&mut r), CODING_FAST_MEMBERS)?,
                None => { let src = std::mem::take(&mut r); self.code_raw_members(w, &mut r, src); }
            }
            obj.extend(r);
        }
        obj.insert("system".into(), Value::String(sys_uri));
        obj.insert("code".into(), Value::String(concept.code));
        if let Some(d) = rebuilt_disp { obj.insert("display".into(), Value::String(d)); }
        if let Some(v) = rebuilt_ver { obj.insert("version".into(), Value::String(v)); }
        Ok(true)
    }

    /// Which spelling of system `sidx` a Coding or URI used: `None` = its URI, `Some(k)` = alias
    /// `k` (SPEC §3.3). Coded only for a system that has aliases.
    pub(crate) fn code_sys_alias(&mut self, w: &mut Wire<'_, '_>, sidx: usize, alias_in: Option<usize>) -> Option<usize> {
        let n = self.resolved.vocab.systems.get(sidx).map_or(0, |s| s.aliases.len());
        if n == 0 || !w.bm(&mut self.alias_m, alias_in.is_some()) { return None; }
        let p = match self.alias_k_m.iter().position(|x| x.0 == sidx) {
            Some(p) => p,
            None => { self.alias_k_m.push((sidx, AdaptiveModel::uniform(n, 16))); self.alias_k_m.len() - 1 }
        };
        let m = &mut self.alias_k_m[p].1;
        Some(w.sym(m, alias_in.unwrap_or(0).min(n - 1)))
    }

    /// Display mode 9: the case operation, then the whitespace (the term's own, or explicit runs).
    fn code_fold_spec(&mut self, w: &mut Wire<'_, '_>, f_in: FoldSpec, pt: &str) -> FoldSpec {
        let case_op = w.sym(&mut self.fold_case_m, f_in.case_op as usize) as u8;
        let mut flips = Vec::new();
        if case_op == 4 {
            let n = pt.chars().filter(|c| !c.is_whitespace()).count();
            let mut fm = [BitModel::default(); 2];
            let mut prev = 0usize;
            for i in 0..n {
                let b = w.bm(&mut fm[prev], f_in.flips.get(i).copied().unwrap_or(false));
                prev = usize::from(b);
                flips.push(b);
            }
        }
        let ws = if w.bm(&mut self.fold_ws_m, f_in.ws.is_some()) {
            let (mut lead, seps_in, mut trail) = f_in.ws.unwrap_or_default();
            let n_seps = pt.split_whitespace().count().saturating_sub(1);
            self.code_text(w, &mut lead);
            let mut seps = Vec::with_capacity(n_seps);
            for i in 0..n_seps {
                let mut sp = seps_in.get(i).cloned().unwrap_or_default();
                self.code_text(w, &mut sp);
                seps.push(sp);
            }
            self.code_text(w, &mut trail);
            Some((lead, seps, trail))
        } else { None };
        FoldSpec { case_op, flips, ws }
    }

    /// `CodeableConcept.text`, predicted from the view's `coding[0].display`: the encoder picks a
    /// mode only when the decoder's reconstruction from the view resolves to the input text.
    pub(crate) fn code_cc_text(&mut self, w: &mut Wire<'_, '_>, val: &mut Value, parent_obj: &Map<String, Value>) {
        if !w.bit(val.is_string(), 1024) { self.code_raw(w, val); return; }
        // The display of the consulting coding: the first coding with a display whose system|code
        // the vocabulary knows, else the first coding with a display.
        let with_disp: Vec<&Value> = parent_obj.get("coding").and_then(Value::as_array)
            .map_or_else(Vec::new, |a| a.iter().filter(|c| c.get("display").is_some_and(Value::is_string)).collect());
        let vocab = &self.resolved.vocab;
        let d0 = with_disp.iter()
            .find(|c| vocab.knows(c.get("system").and_then(Value::as_str).unwrap_or(""), c.get("code").and_then(Value::as_str).unwrap_or("")))
            .or_else(|| with_disp.first())
            .and_then(|c| c.get("display")).and_then(Value::as_str).map(ToOwned::to_owned);
        if let Some(disp) = d0 {
            let mode_in = if w.is_enc() {
                let s = val.as_str().unwrap_or("");
                (1..=5).find(|&m| self.resolve_str(&cc_text_from_display(&disp, m)) == s).unwrap_or(0)
            } else { 0 };
            let mode = w.sym(&mut self.cc_text_mode_m, mode_in);
            if (1..=5).contains(&mode) {
                *val = Value::String(cc_text_from_display(&disp, mode));
                return;
            }
        }
        let mut s = match std::mem::take(val) { Value::String(s) => s, _ => String::new() };
        self.code_text(w, &mut s);
        *val = Value::String(s);
    }

    pub(crate) fn code_uri(&mut self, w: &mut Wire<'_, '_>, s: &mut String) {
        // An exact URI, or an alias of a system (coded as the system's URI and the alias).
        let vocab = &self.resolved.vocab;
        let (exact, alias_in) = if w.is_enc() {
            match vocab.exact_uri_idx.get(s.as_str()) {
                Some(&i) => (Some(i), None),
                None => vocab.alias_idx.get(s.as_str())
                    .and_then(|&(si, k)| vocab.exact_uri_idx.get(&vocab.systems[si].uri).map(|&i| (Some(i), Some(k))))
                    .unwrap_or((None, None)),
            }
        } else { (None, None) };
        let uuid16 = if w.is_enc() && exact.is_none() { s.strip_prefix("urn:uuid:").and_then(parse_uuid16) } else { None };
        let dyn_pos = if w.is_enc() && exact.is_none() && uuid16.is_none() {
            self.seen_dyn_uris.iter().position(|x| self.view_eq(x, s))
        } else { None };
        let split = if w.is_enc() && exact.is_none() && uuid16.is_none() && dyn_pos.is_none() {
            split_uri_prefix(s).map(|(p, l)| (p.to_owned(), l.to_owned()))
        } else { None };
        let pfx_pos = split.as_ref().and_then(|(p, _)| self.recent_uri_prefixes.iter().position(|x| self.view_eq(x, p)));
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
                let u = self.resolved.vocab.exact_uris.get(i).cloned().unwrap_or_default();
                self.push_warmup(&u);
                let alias = match self.resolved.vocab.system_idx.get(&u).copied() {
                    Some(si) => self.code_sys_alias(w, si, alias_in).map(|k| (si, k)),
                    None => None,
                };
                *s = match alias { Some((si, k)) => self.resolved.vocab.systems[si].aliases[k].clone(), None => u };
            }
            1 => {
                *s = format_uuid16(&self.code_uuid16(w, uuid16.unwrap_or_default()), true);
            }
            2 if self.seen_dyn_uris.is_empty() => { self.corrupt = true; s.clear(); }
            3 if self.recent_uri_prefixes.is_empty() => { self.corrupt = true; s.clear(); }
            2 => {
                let p = code_mtf_idx(w, &mut self.dyn_uri_mtf_m, dyn_pos.unwrap_or(0), self.seen_dyn_uris.len().max(1));
                let hit = self.seen_dyn_uris.remove(p);
                self.seen_dyn_uris.insert(0, hit.clone());
                *s = hit;
            }
            3 => {
                let p = code_mtf_idx(w, &mut self.uri_pfx_mtf_m, pfx_pos.unwrap_or(0), self.recent_uri_prefixes.len().max(1));
                let pfx = self.recent_uri_prefixes.remove(p);
                self.recent_uri_prefixes.insert(0, pfx.clone());
                let mut leaf = split.map(|(_, l)| l).unwrap_or_default();
                self.code_text(w, &mut leaf);
                *s = format!("{pfx}{leaf}");
                if self.seen_dyn_uris.len() >= 64 { self.seen_dyn_uris.pop(); }
                self.seen_dyn_uris.insert(0, s.clone());
            }
            4 => {
                let (mut uri_pfx, mut leaf) = split.unwrap_or_default();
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
                    if w.bit(uri_pfx.len() > sp.len(), 32768) {
                        let mut mid = uri_pfx.get(sp.len()..).unwrap_or("").to_owned();
                        self.code_text(w, &mut mid);
                        uri_pfx = format!("{sp}{mid}");
                    } else { uri_pfx = sp; }
                } else {
                    self.code_text(w, &mut uri_pfx);
                }
                if self.recent_uri_prefixes.len() >= 32 { self.recent_uri_prefixes.pop(); }
                self.recent_uri_prefixes.insert(0, uri_pfx.clone());
                self.code_text(w, &mut leaf);
                *s = format!("{uri_pfx}{leaf}");
                if self.seen_dyn_uris.len() >= 64 { self.seen_dyn_uris.pop(); }
                self.seen_dyn_uris.insert(0, s.clone());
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
    cp.resize(n_rows, false);
    let all_t = (0..n_rows).all(|i| (!sparse && !row_present[i]) || cp[i]);
    if w.bit(all_t, 24000) {
        for i in 0..n_rows { cp[i] = sparse || row_present[i]; }
    } else {
        let mut bm = BitModel::default();
        for i in 0..n_rows {
            cp[i] = if sparse || row_present[i] { w.bm(&mut bm, cp[i]) } else { false };
        }
    }
}

/// `series_predictors` with each keyed term resolved to the position of the newest sibling series
/// whose key it names (`keys[i]` is sibling `i`'s key); a key no sibling has becomes a position out
/// of range, which contributes 0 (SPEC §3.4).
fn resolve_series_keys(specs: &[SeriesPredictorSpec], keys: &[Option<&str>]) -> Vec<SeriesPredictorSpec> {
    specs.iter().map(|sp| {
        let mut sp = sp.clone();
        for (r, _) in &mut sp.terms {
            if let SeriesRef::Key(k) = r {
                let pos = keys.iter().rposition(|x| *x == Some(k.as_str())).map_or(i32::MAX, |p| p as i32);
                *r = SeriesRef::Pos(pos);
            }
        }
        sp
    }).collect()
}

/// The items not yet taken of `0..n`, with rank and select in O(log n) (Fenwick tree).
struct Avail { tree: Vec<u32>, n: usize }

impl Avail {
    fn new(n: usize) -> Self {
        let mut tree = vec![0u32; n + 1];
        for i in 1..=n {
            tree[i] += 1;
            let j = i + (i & i.wrapping_neg());
            if j <= n { tree[j] += tree[i]; }
        }
        Self { tree, n }
    }
    fn take(&mut self, item: usize) {
        let mut i = item + 1;
        while i <= self.n { self.tree[i] -= 1; i += i & i.wrapping_neg(); }
    }
    /// Items not yet taken that are `< item`.
    fn rank(&self, item: usize) -> usize {
        let (mut i, mut s) = (item.min(self.n), 0u32);
        while i > 0 { s += self.tree[i]; i -= i & i.wrapping_neg(); }
        s as usize
    }
    /// The `k`-th item not yet taken (0-based).
    fn select(&self, mut k: usize) -> usize {
        let (mut pos, mut step) = (0usize, self.n.next_power_of_two());
        while step > 0 {
            let nxt = pos + step;
            if nxt <= self.n && (self.tree[nxt] as usize) <= k { pos = nxt; k -= self.tree[nxt] as usize; }
            step >>= 1;
        }
        pos.min(self.n.saturating_sub(1))
    }
}

/// A permutation of `0..n` (SPEC §4.5): position `i` takes item `perm[i]` of the predicted order.
/// An unstructured permutation uses uniform remaining ranks. Otherwise
/// one reverse bit maps item j to n − 1 − j when set. Each
/// position codes the rank `r` of its item among the items not yet taken, as a class (`0`, `1`,
/// `2`, `3`, or a distant run) with the previous class as context: an order close to
/// the predicted one (or to its reverse) costs a fraction of a bit per position, a random one about
/// `log2(n!)`.
pub(crate) fn code_permutation(w: &mut Wire<'_, '_>, perm: &mut Vec<usize>, n: usize) {
    perm.resize(n, 0);
    #[cfg(feature = "encode")]
    let (rev_in, random_in) = if w.is_enc() {
        let (cost, reversed) = permutation_plan(perm);
        (reversed, cost >= 0.0)
    } else { (false, false) };
    #[cfg(not(feature = "encode"))]
    let (rev_in, random_in) = (false, false);
    let random = n >= 16 && w.bit(random_in, 56000);
    let rev = !random && w.bit(rev_in, 56000);
    let mut av = Avail::new(n);
    let mut cls_m = [AdaptiveModel::from_weights(&[16, 4, 2, 1, 4], 24), AdaptiveModel::from_weights(&[4, 16, 2, 1, 4], 24), AdaptiveModel::from_weights(&[4, 4, 4, 2, 8], 24)];
    let mut prev = 0usize;
    let mut cursor = 0;
    let mut continuation = AdaptiveModel::from_weights(&[2, 1, 8], 8);
    for i in 0..n {
        let left = n - i;
        let it_in = if rev { n - 1 - perm[i].min(n - 1) } else { perm[i] };
        let r_in = if w.is_enc() { av.rank(it_in) } else { 0 };
        let r = if random {
            w.uniform(r_in as u32, left as u32) as usize
        } else if left == 1 { 0 } else {
            let c = w.sym(&mut cls_m[prev], r_in.min(4));
            prev = c.min(2);
            if c < 4 { c } else {
                // Last distant run resumes at its unconsumed head, or one
                // step later for alternating interleaves. Arbitrary falls
                // back to the full tail rank.
                let jump = if cursor >= 4 && cursor < left {
                    w.sym(&mut continuation, r_in.checked_sub(cursor).unwrap_or(2).min(2))
                } else { 2 };
                if jump < 2 { cursor + jump }
                else { 4 + w.uniform(r_in.saturating_sub(4) as u32, left.saturating_sub(4).max(1) as u32) as usize }
            }
        };
        cursor = next_cursor(cursor, r);
        let item = av.select(r.min(left - 1));
        av.take(item);
        perm[i] = if rev { n - 1 - item } else { item };
    }
}

/// Position among the remaining items at which the last distant run
/// can continue. Taking a lower item moves that position down by one.
fn next_cursor(cursor: usize, rank: usize) -> usize {
    if rank >= 4 { rank } else { cursor.saturating_sub(1) }
}

/// Encoder estimate relative to uniform ranks. Compare both directions
/// using one rank pass. Reverse rank is left - 1 - forward rank.
#[cfg(feature = "encode")]
fn permutation_plan(perm: &[usize]) -> (f64, bool) {
    let mut av = Avail::new(perm.len());
    let mut bits = [1.0; 2];
    let mut cursor = [0usize; 2];
    for (i, &item) in perm.iter().enumerate() {
        let left = perm.len() - i;
        if left == 1 { break; }
        let rank = av.rank(item);
        av.take(item);
        let random_cost = (left as f64).log2();
        for (d, r) in [rank, left - 1 - rank].into_iter().enumerate() {
            bits[d] += match r {
                0 => 0.2,
                1..=3 => 3.0,
                _ if cursor[d] >= 4 && (cursor[d]..=cursor[d] + 1).contains(&r) => 0.5,
                _ => 2.0 + random_cost,
            } - random_cost;
            cursor[d] = next_cursor(cursor[d], r);
        }
    }
    let reversed = bits[1] < bits[0];
    (bits[usize::from(reversed)], reversed)
}

/// Encoder: seconds since the epoch day 0 in UTC for a full date/time (offsets subtracted).
#[cfg(feature = "encode")]
fn utc_seconds(p: &ParsedIsoDate) -> i64 {
    let off = if p.tz > crate::numeric::TZ_NEG0 { i64::from(p.tz) } else { 0 };
    (i64::from(p.day_ord) * 1440 + i64::from(p.minute_of_day) - off) * 60 + i64::from(p.sec)
}

/// Encoder: the sort mode whose predicted order needs the cheapest permutation to the entry order,
/// and that permutation. `coded` are the resources in coded order and `coded_from[j]` the entry
/// index of coded item `j`.
#[cfg(feature = "encode")]
fn best_order_mode(resolved: &ResolvedManifest, coded: &[(usize, usize, Value)], coded_from: &[usize]) -> (u8, Vec<usize>) {
    let has_es = entry_sort_of(resolved).is_some();
    let items: Vec<(usize, usize, &Value)> = coded.iter().map(|(g, s, r)| (*g, *s, r)).collect();
    let mut best: Option<(f64, u8, Vec<usize>)> = None;
    for mode in [1u8, 2, 3, 4, 5, 6] {
        if matches!(mode, 2..=4) && !has_es { continue; }
        let pred = order_mode_index(resolved, &items, mode);
        // perm[i] = position in the predicted order of the item that entry `i` holds.
        let mut perm = vec![0usize; pred.len()];
        for (p, &j) in pred.iter().enumerate() {
            if let Some(&e) = coded_from.get(j) { if e < perm.len() { perm[e] = p; } }
        }
        if perm.iter().enumerate().all(|(i, &p)| i == p) { return (mode, perm); }
        let cost = permutation_plan(&perm).0;
        if best.as_ref().map_or(true, |b| cost < b.0) { best = Some((cost, mode, perm)); }
    }
    best.map(|(_, m, p)| (m, p)).unwrap_or((1, Vec::new()))
}

/// The view's `entrySort` when the card codes the view.
fn entry_sort_of(resolved: &ResolvedManifest) -> Option<&crate::view::EntrySortDef> {
    resolved.view.as_ref().and_then(|v| v.entry_sort.as_ref())
}

/// The predicted entry order of Canonical Order mode `mode` (1..=6, SPEC §4.5): the indices of
/// `(group, sub-cohort, resource)` items in coded order, stably sorted by the mode's key. Run by the
/// encoder on its input and by `finalize` on the filled resources.
fn order_mode_index(resolved: &ResolvedManifest, items: &[(usize, usize, &Value)], mode: u8) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..items.len()).collect();
    match mode {
        2..=4 => {
            let Some(es) = entry_sort_of(resolved) else { return idx; };
            let rank_tbl = es.rank_table.as_deref().and_then(|k| resolved.tables.get(k));
            idx.sort_by_cached_key(|&i| {
                let (gi, sg, r) = items[i];
                let rt = r.get("resourceType").and_then(Value::as_str).unwrap_or("");
                let bucket = es.rt_buckets.get(rt).copied().unwrap_or(99);
                // Rank and date as the view defines them (§3.6.3): the first primary coding the
                // rank table holds, and the first `datePaths` string.
                let rank = crate::view::entry_rank(r, rank_tbl);
                let raw_date = crate::view::entry_date(r, es);
                let date_pfx = es.date_prefix_len.map_or(raw_date, |n| raw_date.get(..raw_date.len().min(n)).unwrap_or(raw_date)).to_owned();
                let tbc = es.time_before_code_types.iter().any(|x| x == rt);
                match mode {
                    2 => {
                        let dk = if tbc { raw_date.to_owned() } else { date_pfx };
                        (bucket, rank, dk, gi, sg)
                    }
                    3 => (bucket, 0i64, date_pfx, rank as usize, (gi << 16) | sg),
                    _ => (bucket, 0i64, raw_date.to_owned(), rank as usize, (gi << 16) | sg),
                }
            });
        }
        5 | 6 => {
            let mut gcounts: BTreeMap<usize, usize> = BTreeMap::new();
            for (gi, _, _) in items { *gcounts.entry(*gi).or_insert(0) += 1; }
            idx.sort_by_cached_key(|&i| {
                let (gi, sg, r) = items[i];
                if gcounts.get(&gi).copied().unwrap_or(0) < 4 {
                    return (0u8, String::new(), gi, sg);
                }
                match extract_generic_date(&resolved.schema, r) {
                    None => (0u8, String::new(), gi, sg),
                    Some(s) => {
                        let dk = if mode == 5 { s.get(..s.len().min(10)).unwrap_or(s).to_owned() } else { s.to_owned() };
                        (1u8, dk, gi, sg)
                    }
                }
            });
        }
        _ => {}
    }
    idx
}

/// Encoder: a sort key for a date/time string (instant when it parses, the text otherwise).
#[cfg(feature = "encode")]
fn date_sort_key(s: &str) -> (i64, String) {
    match parse_iso_date(s) {
        Some(p) => (utc_seconds(&p), s.to_owned()),
        None => (i64::MAX, s.to_owned()),
    }
}

/// Encoder: the cohort arrangement chosen for Canonical Order: per type (first appearance order)
/// the entry indices in coded order and the sub-cohort key order; the sort mode and permutation.
/// (The decoder passes `None` where the encoder passes its plan.)
#[derive(Clone)]
struct EntryPlan { groups: Vec<(String, Vec<usize>, Option<Vec<String>>)>, mode: u8, perm: Vec<usize> }

fn code_bool_vec(w: &mut Wire<'_, '_>, bits: &mut Vec<bool>, len: usize) {
    bits.resize(len, false);
    if w.bit(bits.iter().all(|&b| b), 24000) { bits.fill(true); }
    else { let mut bm = BitModel::default(); for b in bits.iter_mut() { *b = w.bm(&mut bm, *b); } }
}

pub(crate) fn code_mtf_idx(w: &mut Wire<'_, '_>, m: &mut AdaptiveModel, pos_in: usize, len: usize) -> usize {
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

fn extract_http_tail(u: &str) -> Option<String> {
    let rest = u.strip_prefix("http://").or_else(|| u.strip_prefix("https://"))?;
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() >= 3 {
        Some(format!("{}/{}", parts[parts.len() - 2], parts[parts.len() - 1]))
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Escape U+001F with a zero byte, which is never a slot tag. Do this once, before
// compression, and undo it after *all* substitutions, including those in copied values.
fn quote_controls(v: &mut Value, encode: bool) {
    let quote = |s: &mut String| {
        if s.as_bytes().contains(&0x1f) {
            *s = if encode { s.replace('\x1f', "\x1f\0") } else { s.replace("\x1f\0", "\x1f") };
        }
    };
    match v {
        Value::String(s) => quote(s),
        Value::Array(a) => for x in a { quote_controls(x, encode); },
        Value::Object(m) => {
            if m.keys().any(|k| k.as_bytes().contains(&0x1f)) {
                for (mut k, v) in std::mem::take(m) {
                    quote(&mut k);
                    m.insert(k, v);
                }
            }
            for x in m.values_mut() { quote_controls(x, encode); }
        }
        _ => {}
    }
}

// Pass-1 view slots. Pack strings never contain U+001F (SPEC §3), and literal text and raw values
// only enter the view as slots, so every U+001F in a Pass-1 view belongs to a slot.
// ---------------------------------------------------------------------------

/// The `i`-th literal of the text pool.
pub(crate) fn text_slot(i: usize) -> String { format!("\x1F\x02{i}\x1F\x03") }
/// The identity of entry `i` whose fullUrl is `{base}{resourceType}/{id}` (SPEC §4.5 kind 4),
/// known once the resource is decoded.
pub(crate) fn deferred_slot(i: usize) -> String { format!("\x1F\x09{i}\x1F\x03") }
/// A whole value: the `i`-th item of the raw pool.
pub(crate) fn raw_slot(i: usize) -> String { format!("\x1F\x07{i}\x1F\x03") }
/// An object member whose name stands for the members of the `i`-th raw item (an object).
pub(crate) fn raw_members_slot(i: usize) -> String { format!("\x1F\x08{i}\x1F\x03") }

fn parse_slot(s: &str, tag: u8) -> Option<usize> {
    let b = s.as_bytes();
    if b.len() < 5 || b[0] != 0x1F || b[1] != tag || b[b.len() - 2] != 0x1F || b[b.len() - 1] != 0x03 { return None; }
    let d = &s[2..s.len() - 2];
    if d.is_empty() || !d.bytes().all(|c| c.is_ascii_digit()) { return None; }
    d.parse().ok()
}

/// `CodeableConcept.text` predicted from a display view: 1 = equal, 2 = lower case, 3 = first
/// letter upper, 4 = first letter lower, 5 = upper case. A display that is exactly one text slot
/// gets a case-operator slot, applied when the slot is filled.
fn cc_text_from_display(disp: &str, mode: usize) -> String {
    if mode == 1 { disp.to_owned() } else { apply_case_or_slot(disp, mode) }
}

/// The text and raw pools a Pass-1 view's slots refer to.
pub(crate) struct Pools<'p> {
    pub(crate) texts: &'p [String],
    pub(crate) raws: &'p [Value],
    /// Deferred entry identities (SPEC §4.5 kind 4), once known; empty leaves their slots as is.
    pub(crate) deferred: &'p [String],
    /// Output a substitution may still add (bytes / value weight); a slot that would exceed it
    /// is left unfilled and `overflow` is set (a corrupt card).
    left: std::cell::Cell<usize>,
    overflow: std::cell::Cell<bool>,
}

impl<'p> Pools<'p> {
    pub(crate) fn new(texts: &'p [String], raws: &'p [Value], budget: usize) -> Self {
        Self { texts, raws, deferred: &[], left: std::cell::Cell::new(budget), overflow: std::cell::Cell::new(false) }
    }
    pub(crate) fn with_deferred(mut self, deferred: &'p [String]) -> Self { self.deferred = deferred; self }
    pub(crate) fn take(&self, n: usize) -> bool {
        if n <= self.left.get() { self.left.set(self.left.get() - n); true } else { self.overflow.set(true); self.left.set(0); false }
    }
}

fn subst_slots_str(s: &str, pools: &Pools<'_>) -> Option<String> {
    if !s.as_bytes().contains(&0x1F) { return None; }
    let pool = pools.texts;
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
                let inner = subst_slots_str(inner_raw, pools).unwrap_or_else(|| inner_raw.to_owned());
                if inner.contains("\x1F\x09") {
                    // A deferred identity not yet known: the tail is taken once it is.
                    out.push_str("\x1F\x05"); out.push_str(&inner); out.push_str("\x1F\x06");
                } else if let Some(tail) = extract_http_tail(&inner) { out.push_str(&tail); }
                else { out.push_str(&inner); }
                i = end + 2;
                continue;
            }
        }
        if bytes[i] == 0x1F && i + 2 < bytes.len() && bytes[i + 1] == 0x09 && !pools.deferred.is_empty() {
            if let Some(rel_end) = bytes[i + 2..].iter().position(|&b| b == 0x1F) {
                let end = i + 2 + rel_end;
                if bytes.get(end + 1) == Some(&0x03) {
                    if let Some(rep) = std::str::from_utf8(&bytes[i + 2..end]).ok().and_then(|d| d.parse::<usize>().ok()).and_then(|k| pools.deferred.get(k)) {
                        if pools.take(rep.len()) { out.push_str(rep); }
                        i = end + 2;
                        continue;
                    }
                }
            }
        }
        if bytes[i] == 0x1F && i + 2 < bytes.len() && (bytes[i + 1] == 0x02 || bytes[i + 1] == 0x04) {
            if let Some(rel_end) = bytes[i + 2..].iter().position(|&b| b == 0x1F) {
                let end = i + 2 + rel_end;
                if bytes.get(end + 1) == Some(&0x03) {
                    if bytes[i + 1] == 0x02 {
                        if let Ok(idx) = std::str::from_utf8(&bytes[i + 2..end]).unwrap_or("").parse::<usize>() {
                            if let Some(rep) = pool.get(idx) { if pools.take(rep.len()) { out.push_str(rep); } i = end + 2; continue; }
                        }
                    } else if i + 3 < end {
                        let op = bytes[i + 2] as char;
                        if let Ok(idx) = std::str::from_utf8(&bytes[i + 3..end]).unwrap_or("").parse::<usize>() {
                            if let Some(rep) = pool.get(idx).filter(|r| pools.take(r.len())) {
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

/// Fills every slot of a Pass-1 view value: a string that is a raw slot becomes that raw value,
/// text slots inside strings and member names become their literals, and a raw-members slot
/// member is replaced by the members of its raw object.
fn subst_val(v: &mut Value, pools: &Pools<'_>) {
    match v {
        Value::String(s) => {
            if let Some(i) = parse_slot(s, 0x07) {
                *v = pools.raws.get(i).filter(|r| pools.take(value_weight(r))).cloned().unwrap_or(Value::Null);
            } else if let Some(rep) = subst_slots_str(s, pools) {
                *s = rep;
            }
        }
        Value::Array(a) => { for item in a { subst_val(item, pools); } }
        Value::Object(m) => { subst_map(m, pools); }
        _ => {}
    }
}

fn subst_map(m: &mut Map<String, Value>, pools: &Pools<'_>) {
    if m.keys().any(|k| k.as_bytes().contains(&0x1F)) {
        let old = std::mem::take(m);
        for (mut k, mut v) in old {
            if let Some(i) = parse_slot(&k, 0x08) {
                if let Some(Value::Object(extra)) = pools.raws.get(i).filter(|r| pools.take(value_weight(r))) {
                    for (ek, ev) in extra { m.insert(ek.clone(), ev.clone()); }
                }
                continue;
            }
            if let Some(rk) = subst_slots_str(&k, pools) { k = rk; }
            subst_val(&mut v, pools);
            m.insert(k, v);
        }
    } else {
        for v in m.values_mut() { subst_val(v, pools); }
    }
}

fn subst_strip(sp: &mut ViewStripResult, pools: &Pools<'_>) {
    for td in &mut sp.table_data {
        for v in td.shared.values_mut() { subst_val(v, pools); }
        for lay in &mut td.layers {
            subst_val(&mut lay.common, pools);
            for (_, v) in &mut lay.patches { subst_val(v, pools); }
            for (_, col) in &mut lay.cols {
                if let ColData::IntScalar(pairs) = col { for (_, v) in pairs { subst_val(v, pools); } }
            }
        }
    }
}

/// Count structure and byte payloads separately before copying a shared value.
fn copy_nodes(v: &Value, bytes: &mut usize) -> usize {
    match v {
        Value::String(s) => *bytes += s.len(),
        Value::Number(n) => *bytes += n.as_str().len(),
        Value::Array(a) => return 1 + a.iter().map(|x| copy_nodes(x, bytes)).sum::<usize>(),
        Value::Object(m) => return 1 + m.iter().map(|(k, x)| {
            *bytes += k.len();
            copy_nodes(x, bytes)
        }).sum::<usize>(),
        _ => {}
    }
    1
}

/// A raw pool substitution draws both costs from the substitution budget.
fn value_weight(v: &Value) -> usize {
    let mut bytes = 0;
    copy_nodes(v, &mut bytes) + bytes
}

/// The shortest decimal text for `sv / 10^max_sc` with at least `min_frac` fraction digits.
fn shortest_dec(sv: i64, max_sc: u8, min_frac: u8) -> (i64, u8) {
    let (mut m, mut s) = (sv, max_sc);
    while s > min_frac && m % 10 == 0 { m /= 10; s -= 1; }
    (m, s)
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
        nums.push(mid.parse::<i64>().ok().filter(|x| series_safe(&[*x]))?);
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
    if !series_safe(&svec) { return None; }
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

/// Only the canonical lowercase spelling can be regenerated byte for byte.
fn parse_uuid16(s: &str) -> Option<[u8; 16]> {
    if s.len() != 36 { return None; }
    let nib = |c: u8| match c { b'0'..=b'9' => Some(c - b'0'), b'a'..=b'f' => Some(c - b'a' + 10), _ => None };
    let mut input = s.bytes();
    let mut out = [0; 16];
    for (i, octet) in out.iter_mut().enumerate() {
        if matches!(i, 4 | 6 | 8 | 10) && input.next()? != b'-' { return None; }
        *octet = (nib(input.next()?)? << 4) | nib(input.next()?)?;
    }
    Some(out)
}

fn format_uuid16(bytes: &[u8; 16], prefixed: bool) -> String {
    const H: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(45);
    if prefixed { s.push_str("urn:uuid:"); }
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
        IndexedLayerDef, IndexedTableDef, KeyExtractDef, Selector, SharedFieldDef,
        TableColDef, ViewObj,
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
    fn uuid_spellings() {
        let id = "339e655e-6f2b-4344-9231-b3f84d76e5f1";
        let bytes = parse_uuid16(id).unwrap();
        assert_eq!(format_uuid16(&bytes, false), id);
        assert_eq!(format_uuid16(&bytes, true), format!("urn:uuid:{id}"));
        for invalid in [id.to_uppercase(), id.replace('-', "_"), id.replacen('3', "-", 1), id[1..].to_owned()] {
            assert!(parse_uuid16(&invalid).is_none());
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
        let m = store.put_manifest(&ManifestObj {
            id: "flat-test".into(),
            schema: Some(hex_encode(&sh)),
            vocab: vec![hex_encode(&v_base), hex_encode(&v_delta)],
            ..Default::default()
        }).unwrap();
        let res = store.resolve_manifest(m).unwrap();
        assert_eq!(res.manifest_id, "flat-test");
        let loinc = res.vocab.system("http://loinc.org").unwrap();
        assert_eq!(loinc.segments.len(), 2);
        assert_eq!(loinc.segment_version(1), Some("2.80"));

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
        let card = eng.encode_card(&doc, Some(m)).unwrap();
        let rt = eng.decode_card(&card).unwrap();
        assert!(canon_eq(&doc, &rt), "Coding.version round-trip mismatch");
    }

    #[test]
    fn numeric_series_spatial_and_daily_set_roundtrip() {
        let sib = vec![10i64, 20, 30, 40, 50, 60];
        let tgt = vec![20i64, 41, 60, 79, 100, 121];
        let specs = vec![SeriesPredictorSpec { name: "2x".into(), terms: vec![(0.into(), 2)], divisor: 1, rounding: "trunc_zero".into() }];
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
    fn inspection_and_decoding_reject_unknown_frames() {
        let mut eng = MerkleEngine::new(MerkleStore::new_memory());
        assert!(matches!(eng.encode_card(&Value::Null, None), Err(Error::NotFound(_))));
        let base = [b'S', b'H', b'2', BASE_FRAME, 0, 0, 0, 0, 0];
        assert_eq!(inspect_card_header(&base).unwrap().header_bytes, 5);
        assert!(matches!(eng.decode_card(&base), Err(Error::NotFound(_))));
        for mode in 0..=255 {
            if matches!(mode, BASE_FRAME | MANIFEST_FRAME) { continue; }
            let mut card = [0; 40];
            card[..3].copy_from_slice(CARD_MAGIC);
            card[3] = mode;
            assert!(inspect_card_header(&card).is_err());
            assert!(eng.decode_card(&card).is_err());
        }
    }

    #[test]
    fn sampled_data_checks_the_scaled_integer_range() {
        // An integer smaller than 2^50 may exceed the bound once
        // aligned with its fractional neighbors. Keep it as literal text.
        assert!(parse_sampled_data("1000000000000 0.0001 2 3").is_none());
        assert!(parse_sampled_data("100000 0.0001 2 3").is_some());
    }

    #[test]
    fn order_continuations_and_uniform_rank_escape() {
        let n = 1024;
        for source in [
            (0..n).rev().collect::<Vec<_>>(),
            (0..n).step_by(2).chain((1..n).step_by(2)).collect(),
            (n / 2..n).chain(0..n / 2).collect(),
            (0..n).map(|i| (i * 677) % n).collect(),
        ] {
            let mut enc = RangeEncoder::new();
            code_permutation(&mut Wire::Enc(&mut enc), &mut source.clone(), n);
            let data = enc.finish();
            if permutation_plan(&source).0 >= 0.0 {
                assert!(data.len() <= 1102); // log2(1024!) ≈ 8769 bits + header and flush
            } else {
                assert!(data.len() < 32);
            }
            let mut dec = RangeDecoder::new(&data).unwrap();
            let mut decoded = Vec::new();
            code_permutation(&mut Wire::Dec(&mut dec), &mut decoded, n);
            assert_eq!(source, decoded);
            assert!(!dec.overran());
        }
    }

    #[test]
    fn series_inputs_precede_dependents_without_reordering_the_bundle() {
        let mut store = MerkleStore::new_memory();
        let sh = store.put_schema(&sample_schema()).unwrap();
        let ph = store.put_prior(&PriorObj {
            id: "cross-channel".into(),
            series_predictors: vec![SeriesPredictorSpec {
                name: "copy".into(), terms: vec![(SeriesRef::Key("urn:test|source".into()), 1)],
                divisor: 1, rounding: "trunc_zero".into(),
            }], ..Default::default()
        }).unwrap();
        let mh = store.put_manifest(&ManifestObj {
            id: "test".into(), schema: Some(hex_encode(&sh)), prior: vec![hex_encode(&ph)], ..Default::default()
        }).unwrap();
        let mut engine = MerkleEngine::new(store);
        let entries: Vec<Value> = ["derived", "source"].iter().enumerate().map(|(i, code)| serde_json::json!({
            "resource":{"resourceType":"Observation","effectiveDateTime":format!("2026-07-12T00:00:00.{i}Z"),
                "code":{"coding":[{"system":"urn:test","code":code}]}}
        })).collect();
        let cached = engine.resolve_cached(Some(mh)).unwrap();
        let plan = State::new(&cached).plan_canonical(&entries);
        assert_eq!(plan.groups[0].1, vec![1, 0]);
        let doc = serde_json::json!({"bundle":{"resourceType":"Bundle","entry":entries}});
        let bytes = engine.encode_card(&doc, Some(mh)).unwrap();
        assert_eq!(engine.decode_card(&bytes).unwrap(), doc);
    }

    #[test]
    fn column_patches_preserve_nested_variations_and_bound_expansion() {
        let mut store = MerkleStore::new_memory();
        let sh = store.put_schema(&sample_schema()).unwrap();
        let mh = store.put_manifest(&ManifestObj {
            id: "patch".into(), schema: Some(hex_encode(&sh)), ..Default::default()
        }).unwrap();
        let mut eng = MerkleEngine::new(store);
        let cached = eng.resolve_cached(Some(mh)).unwrap();
        let mut source = State::new(&cached);
        let mut patches: Vec<_> = (0..8).map(|i| (i * 2, serde_json::json!({
            "new": [{"code": format!("local-{}", (b'a'+i as u8) as char), "common": {"reference":"resource:18446744073709551615"},
                     "measure": crate::json_text::parse_json_exact(&format!("0.{i}00")).unwrap()}]
        }))).collect();
        let original = patches.clone();
        let mut enc = RangeEncoder::new();
        assert!(source.patch_columns(&mut Wire::Enc(&mut enc), &mut patches, 16).unwrap());
        code_pass2(&mut source, &mut Wire::Enc(&mut enc), &cached, usize::MAX).unwrap();
        let bytes = enc.finish();
        assert_eq!(crate::hex_encode(&bytes), include_str!("../../../spec/fhir-codec/columns.hex").trim());
        for budget in [7, CARD_ITEM_BUDGET] {
            let mut dest = State::new(&cached);
            dest.budget = budget;
            let mut dec = RangeDecoder::new(&bytes).unwrap();
            let mut out = vec![(0, Value::Null); 8];
            let ok = dest.patch_columns(&mut Wire::Dec(&mut dec), &mut out, 16);
            if budget == 7 { assert!(ok.is_err()); continue; }
            assert!(ok.unwrap() && !dec.overran());
            code_pass2(&mut dest, &mut Wire::Dec(&mut dec), &cached, usize::MAX).unwrap();
            assert!(!dec.overran());
            for ((i, value), (j, expected)) in out.iter().zip(&original) {
                assert_eq!(i, j);
                assert!(canon_eq(&dest.resolve_val(value), expected));
            }
        }
    }

    #[test]
    fn long_series_charge_structure_and_copied_bytes_independently() {
        // Repeated coded concepts can expand into several MiB in a two-week series.
        let mut store = MerkleStore::new_memory();
        let sh = store.put_schema(&sample_schema()).unwrap();
        let mh = store.put_manifest(&ManifestObj {
            id: "series".into(), schema: Some(hex_encode(&sh)), ..Default::default()
        }).unwrap();
        let mut eng = MerkleEngine::new(store);
        let cached = eng.resolve_cached(Some(mh)).unwrap();
        let mut state = State::new(&cached);
        let coding = serde_json::json!({"system": "https://example.org", "display": "a".repeat(350)});
        let concept = serde_json::json!({"coding": [coding, coding]});
        assert!(state.charge_copy(&concept, 8042));
        assert_eq!(state.budget, CARD_ITEM_BUDGET - 8 * 8042);
        assert!(!state.charge_copy(&concept, 8042));
        let mut state = State::new(&cached);
        assert!(!state.charge_copy(&Value::Null, CARD_ITEM_BUDGET + 1));
    }

    #[test]
    fn encoder_checks_expansion_and_raw_pool_depth() {
        let mut store = MerkleStore::new_memory();
        let sh = store.put_schema(&sample_schema()).unwrap();
        let mh = store.put_manifest(&ManifestObj {
            id: "bounds".into(), schema: Some(hex_encode(&sh)), ..Default::default()
        }).unwrap();
        let mut eng = MerkleEngine::new(store);
        // A single short pool entry repeated by an all-equal column exceeds
        // the filled slot budget while the pool itself remains well below it.
        let entry = serde_json::json!({"resource":{"resourceType":"Observation","id":"a".repeat(8193)}});
        let doc = serde_json::json!({"resourceType":"Bundle","entry":vec![entry;256]});
        let err = eng.encode_card(&doc, Some(mh)).unwrap_err();
        assert!(err.to_string().contains("filled slots"), "{err}");

        // A depth-128 JSON number can need both a pool wrapper and CBOR tag 280.
        let text = format!("{}5.50{}", "[".repeat(128), "]".repeat(128));
        let doc = crate::json_text::parse_json_exact(&text).unwrap();
        let wire = eng.encode_card(&doc, Some(mh)).unwrap();
        assert_eq!(crate::json_text::to_json_exact(&eng.decode_card(&wire).unwrap()), text);
        let deeper = Value::Array(vec![doc]);
        assert!(eng.encode_card(&deeper, Some(mh)).is_err());
    }

    #[test]
    fn prediction_hits_escape_and_late_bindings() {
        use crate::json_text::{parse_json_exact, to_json_exact};
        use crate::view::{Prediction, RoleDef};
        use serde_json::json;

        let mut schema = sample_schema();
        schema.types.push(FhirTypeDef {
            name: "DiagnosticReport".into(), kind: TYPE_KIND_RESOURCE,
            elements: vec![FhirElemDef {
                name: "result".into(), flags: ELEM_FLAG_IS_ARRAY,
                types: vec!["Reference".into()], vs_idx: None,
            }],
        });
        let mut store = MerkleStore::new_memory();
        let sh = store.put_schema(&schema).unwrap();
        let view = ViewObj {
            id: "predictions".into(),
            roles: BTreeMap::from([("patient".into(), RoleDef { resource_type: "Patient".into() })]),
            predictions: vec![
                Prediction::new("Observation", "subject", json!({"$ref":"patient"})),
                Prediction::new("Observation", "id", json!({"$entryIndexStr":true})),
                Prediction::new("Observation", "valueQuantity", json!({"value":5.5})),
                Prediction::new("Observation", "status", json!({"$copySelf":"valueString"})),
                Prediction::new("DiagnosticReport", "result", json!({"$allEntriesOfType":"Observation"})),
            ],
            ..Default::default()
        };
        let vh = store.put_view(&view).unwrap();
        let mh = store.put_manifest(&ManifestObj {
            id: "test".into(), schema: Some(hex_encode(&sh)), view: vec![hex_encode(&vh)],
            ..Default::default()
        }).unwrap();
        let mut eng = MerkleEngine::new(store);
        let doc = parse_json_exact(r#"{"resourceType":"Bundle","type":"collection","entry":[
            {"resource":{"resourceType":"DiagnosticReport","result":[{"reference":"resource:1"},{"reference":"https://test.example/Observation/3"}]}},
            {"resource":{"resourceType":"Observation","id":"1","valueQuantity":{"value":5.50},"subject":{"reference":"https://test.example/Patient/a"},
                "\u001f\fentry":"literal","extension":[{"url":"x","valueString":"x\u001f\nPatient\u001f\u0003"}],
                "opaque":["\u001f\u000b\u001f\u0003","\u001f\rObservation\u001f\u0003","x\u001f\t2\u001f\u0003",
                    "\u001f\u00070\u001f\u0003","\u001f\u0000","\u001f#1E2",1E2,1e+2,-0,0.00]}},
            {"fullUrl":"https://test.example/Patient/a","resource":{"resourceType":"Patient","id":"a"}},
            {"fullUrl":"https://test.example/Observation/3","resource":{"resourceType":"Observation","id":"3","status":"final","valueString":"final"}}
        ]}"#).unwrap();
        let (card, stats) = eng.encode_card_with_breakdown(&doc, Some(mh)).unwrap();
        let total: f64 = stats.costs.iter().map(|c| c.bits).sum();
        assert!((total - 8.0 * (card.len() - stats.header_bytes) as f64).abs() < 1e-6);
        for kind in ["literal text", "prediction hit", "prediction escape", "framing and rounding"] {
            assert!(stats.costs.iter().any(|c| c.kind == kind && c.bits > 0.0), "{stats:?}");
        }
        assert_eq!(stats.prediction_hits, 5, "{stats:?}");
        // Both 5.50 and a different choice type escape the 5.5 candidate.
        assert_eq!(stats.prediction_misses, 2);
        assert!((stats.escape_bits - 5f64.log2() - (21f64 / 17.0).log2()).abs() < 1e-8);
        assert_eq!(stats.header_bytes + stats.arith_bytes + stats.text_bytes + stats.raw_bytes, card.len());
        assert_eq!(to_json_exact(&eng.decode_card(&card).unwrap()), to_json_exact(&doc));
    }

    #[test]
    fn full_engine_open_world_lossless() {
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
        }).unwrap();
        let mh = store.put_manifest(&ManifestObj {
            id: "m1".into(), schema: Some(hex_encode(&sh)), text_model: Some(hex_encode(&tmh)),
            vocab: vec![hex_encode(&vh)], prior: vec![hex_encode(&ph)],
            table: vec![hex_encode(&th)], view: vec![hex_encode(&wh)],
            ..Default::default()
        }).unwrap();

        let doc = serde_json::json!({
            "resourceType": "Bundle", "type": "collection", "timestamp": "2026-01-05T08:00:00Z",
            "unknownBundleField": [1, 1.0, {"nested": true}],
            "entry": [
                {"fullUrl": "resource:0", "resource": {"resourceType": "Patient", "id": "0", "active": true}},
                {"fullUrl": "resource:1", "resource": {"resourceType": "Observation", "id": "1", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}], "text": "body temperature"}, "effectiveDateTime": "2026-01-01T07:00:00Z", "valueQuantity": {"value": 36.5, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}}},
                {"fullUrl": "resource:2", "resource": {"resourceType": "Observation", "id": "2", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "body temperature"}]}, "effectiveDateTime": "2026-01-02T07:05:00Z", "valueQuantity": {"value": 36.6, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}}},
                {"fullUrl": "resource:3", "resource": {"resourceType": "Observation", "id": "3", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}]}, "effectiveDateTime": "2026-01-03T07:02:00Z", "valueQuantity": {"value": 36.7, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}}},
                {"fullUrl": "resource:4", "resource": {"resourceType": "Observation", "id": "4", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8310-5", "display": "Body temperature"}]}, "effectiveDateTime": "2026-01-04T07:01:00Z", "valueQuantity": {"value": 36.8, "unit": "Cel", "system": "http://unitsofmeasure.org", "code": "Cel"}}},
                {"fullUrl": "resource:5", "resource": {"resourceType": "Observation", "id": "5", "status": "final", "subject": {"reference": "resource:0"}, "code": {"coding": [{"system": "http://loinc.org", "code": "8867-4", "display": "Heart rate"}]}, "valueString": "ok"}},
                {"fullUrl": "resource:6", "resource": {"resourceType": "CustomUnknownResource", "id": "6", "x": 1, "y": 1.0}}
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
            for m_opt in [None, Some(mh)] {
                let card = eng.encode_card(d, m_opt).unwrap();
                let hdr = inspect_card_header(&card).unwrap();
                assert_eq!(hdr.payload_codec, 1);
                let rt = eng.decode_card(&card).unwrap();
                assert!(canon_eq(d, &rt), "roundtrip mismatch for {m_opt:?}:\nexpected={d}\ngot={rt}");
            }
        }
        // Mixed addressing with a gap, two large decimal suffixes, an absent URL,
        // and an independent contained id. No conversion through a JS number.
        let mut mixed = serde_json::json!({"resourceType":"Bundle","type":"collection","entry":[
            {"fullUrl":"resource:7","resource":{"resourceType":"Patient","id":"7"}},
            {"fullUrl":"resource:9223372036854775807","resource":{"resourceType":"Patient","id":"9223372036854775807"}},
            {"fullUrl":"resource:2","resource":{"resourceType":"Patient","id":"2"}},
            {"fullUrl":format!("resource:{}", "9".repeat(64)), "resource":{"resourceType":"Patient","id":"9".repeat(64)}},
            {"resource":{"resourceType":"Patient","id":"p","contained":[{"resourceType":"Device","id":"d"}]}},
            {"fullUrl":"urn:example:patient","resource":{"resourceType":"Patient","active":true}}
        ]});
        let bytes = eng.encode_card(&mixed, None).unwrap();
        assert_eq!(eng.decode_card(&bytes).unwrap(), mixed);
        assert!(local_ids(&mut mixed.clone(), true).is_err());
        for bad in ["resource:07", "resource:-7", "RESOURCE:7", "resource:", "resource:7a", &format!("resource:{}", "1".repeat(65))] {
            mixed["entry"][0]["fullUrl"] = bad.into();
            assert!(eng.encode_card(&mixed, None).is_err());
        }
        mixed["entry"][0]["fullUrl"] = "resource:7".into();
        for bad in [Value::from(7), Value::from("0"), Value::Null] {
            mixed["entry"][0]["resource"]["id"] = bad;
            assert!(eng.encode_card(&mixed, None).is_err());
        }
        mixed["entry"][0]["resource"].as_object_mut().unwrap().remove("id");
        assert!(eng.encode_card(&mixed, None).is_err());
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
        let card_http = eng.encode_card(&http_ref_doc, Some(mh)).unwrap();
        let rt_http = eng.decode_card(&card_http).unwrap();
        assert!(canon_eq(&http_ref_doc, &rt_http), "HTTP fullUrl + relative ref roundtrip mismatch");

        // Deferred identities (SPEC §4.5 kind 4): absolute and relative fullUrls predicted from
        // the entry's own type and id, an absolute reference to one, a fullUrl whose id does not
        // match, and a Bundle nested in a resource with fullUrls of its own.
        let deferred_doc = serde_json::json!({
            "resourceType": "Bundle", "type": "collection",
            "entry": [
                {"fullUrl": "https://ehr.example.org/fhir/Patient/pat-42", "resource": {"resourceType": "Patient", "id": "pat-42"}},
                {"fullUrl": "Observation/obs-1", "resource": {"resourceType": "Observation", "id": "obs-1", "status": "final",
                    "subject": {"reference": "https://ehr.example.org/fhir/Patient/pat-42"}, "hasMember": [{"reference": "Observation/obs-1"}]}},
                {"fullUrl": "https://ehr.example.org/fhir/Observation/other", "resource": {"resourceType": "Observation", "id": "obs-2", "status": "final"}},
                {"fullUrl": "https://ehr.example.org/fhir/Bundle/b1", "resource": {"resourceType": "Bundle", "id": "b1", "type": "collection",
                    "entry": [{"fullUrl": "https://other.example/Patient/q", "resource": {"resourceType": "Patient", "id": "q"}}]}}
            ]
        });
        let card = eng.encode_card(&deferred_doc, Some(mh)).unwrap();
        assert!(canon_eq(&deferred_doc, &eng.decode_card(&card).unwrap()), "deferred identity round trip");
        // Bare and prefixed UUIDs, a folded reference, a repeated ID, and unrelated identifiers.
        let id = "339e655e-6f2b-4344-9231-b3f84d76e5f1";
        let urn = format!("urn:uuid:{id}");
        let uuids = serde_json::json!({
            "resourceType":"Bundle", "type":"collection", "entry":[
                {"fullUrl": urn, "resource": {"resourceType":"Patient", "id":id}},
                {"fullUrl":"urn:uuid:426aa002-9a22-11e6-9f33-a24fc0d9649c",
                 "resource":{"resourceType":"Observation","id":id,"subject":{"reference":urn},"valueString":urn}},
                {"fullUrl":"urn:uuid:-39e655e-6f2b-4344-9231-b3f84d76e5f1",
                 "resource":{"resourceType":"Patient","id":id.to_uppercase()}}
            ]
        });
        let card = eng.encode_card(&uuids, Some(mh)).unwrap();
        assert!(canon_eq(&uuids, &eng.decode_card(&card).unwrap()), "UUID identity round trip");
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
        let card = eng.encode_card(&tricky, Some(mh)).unwrap();
        let rt = eng.decode_card(&card).unwrap();
        assert!(canon_eq(&tricky, &rt), "tricky roundtrip mismatch");
    }
}
