//! Content-addressed SHA-256 Merkle Object Store (`MKV1`), flat `ManifestObj`, `PriorObj`, `TableObj`,
//! single-hop resolution, and unified pure-Rust Brotli helpers.

use crate::cbor::{cbor_to_json, decode_canonical, decode_cbor, CborVal};
#[cfg(feature = "encode")]
use crate::cbor::{encode_canonical, json_to_cbor, to_cbor_bytes};
use crate::schema::{CompiledSchema, SchemaObj};
use crate::text_ppm::StaticTextModel;
use crate::view::{ViewObj, ViewProfile};
#[cfg(feature = "encode")]
use crate::vocab::encode_ordinal_list;
use crate::vocab::{decode_ordinal_list, CompiledVocab, VocabObj};
use crate::{Error, Result};
#[cfg(feature = "brotli-enc")]
use brotli::enc::{BrotliAlloc, BrotliCompressCustomIoCustomDict, BrotliEncoderParams};
#[cfg(feature = "brotli-enc")]
use brotli::{CustomRead, CustomWrite};
#[cfg(feature = "brotli-dec")]
use brotli_decompressor::{Allocator, BrotliDecompressStream, BrotliResult, BrotliState, SliceWrapper, SliceWrapperMut};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
#[cfg(feature = "fs")]
use std::path::{Path, PathBuf};

pub const MKV1_MAGIC: &[u8; 4] = b"MKV1";
pub const MKV1_VERSION: u8 = 1;
pub const MKV1_HEADER_LEN: usize = 7;
pub const ENCODING_RAW: u8 = 0;
pub const ENCODING_BROTLI: u8 = 1;
pub type Sha256Hash = [u8; 32];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum ObjectKind { Manifest = 1, Schema = 2, Vocab = 3, Prior = 4, Table = 5, View = 6, Dict = 7, TextModel = 8 }

impl ObjectKind {
    pub fn from_u8(b: u8) -> Result<Self> {
        match b {
            1 => Ok(Self::Manifest), 2 => Ok(Self::Schema), 3 => Ok(Self::Vocab),
            4 => Ok(Self::Prior), 5 => Ok(Self::Table), 6 => Ok(Self::View), 7 => Ok(Self::Dict),
            8 => Ok(Self::TextModel),
            _ => Err(Error::Format(format!("unknown MKV1 kind {b}"))),
        }
    }
}

/// Flat, self-contained runtime manifest (`kind = 1`).
///
/// Build-time composition flattens any base layers into explicit ordered SHA-256 hash lists so
/// runtime resolution is strictly single-hop with automatic child-hash cache deduplication.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ManifestObj {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub schema: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub dict: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub text_model: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub vocab: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub prior: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub table: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub view: Vec<String>,
}

fn one_i64() -> i64 { 1 }
fn one_i32() -> i32 { 1 }
fn trunc_zero() -> String { "trunc_zero".to_owned() }
fn max_span_def() -> u32 { 10_000 }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct NumericHint { pub lo: i64, pub hi: i64, #[serde(default = "one_i64")] pub grid: i64 }

/// A `series_predictors` term's sibling (SPEC §3.4): a position among the earlier series
/// (`>= 0` from the oldest, `< 0` from the newest) or the `"{system}|{code}"` key of the series.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum SeriesRef { Pos(i32), Key(String) }

impl From<i32> for SeriesRef { fn from(p: i32) -> Self { Self::Pos(p) } }
impl From<&str> for SeriesRef { fn from(k: &str) -> Self { Self::Key(k.to_owned()) } }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SeriesPredictorSpec {
    pub name: String,
    pub terms: Vec<(SeriesRef, i32)>,
    #[serde(default = "one_i32")] pub divisor: i32,
    #[serde(default = "trunc_zero")] pub rounding: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CohortCalendarPrior {
    #[serde(default)] pub periodic_lag: u16,
    #[serde(default)] pub periodic_window: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub cond_on_cohort: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub kt_init: BTreeMap<String, [u16; 2]>,
    #[serde(default)] pub daily_set_mode: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CalendarGridPrior {
    #[serde(default)] pub enabled: bool,
    #[serde(default = "max_span_def")] pub max_span_days: u32,
    #[serde(default)] pub periodic_lag: u16,
    #[serde(default)] pub periodic_window: u16,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub cohort_priors: BTreeMap<String, CohortCalendarPrior>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CondColGe { pub matrix: String, pub threshold: i64 }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct NeighborPredictor {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub matrix_name: Option<String>,
    #[serde(default)] pub length: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub order_perm: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub reset_indices: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub neighbors: Vec<[usize; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub cond_col_ge: Option<CondColGe>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub kt_init: BTreeMap<String, [u16; 2]>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PriorObj {
    pub id: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub presence_p0: BTreeMap<String, u16>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub enum_weights: BTreeMap<String, BTreeMap<String, u16>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub markov_2level: BTreeMap<String, BTreeMap<String, [u16; 2]>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub numeric_hints: BTreeMap<String, NumericHint>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub series_predictors: Vec<SeriesPredictorSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub calendar_grid: Option<CalendarGridPrior>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub neighbor_predictors: Vec<NeighborPredictor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub text_dict_chunks: Vec<String>,
    /// Compact Tier-1 hot-list stored as delta-uvarint `CborVal::Bytes` per system URI in canonical CBOR.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub hot_ordinals: BTreeMap<String, Vec<u32>>,
}

impl PriorObj {
    #[cfg(feature = "encode")]
    pub fn to_canonical_cbor(&self) -> Result<Vec<u8>> {
        let mut clone_no_ho = self.clone();
        clone_no_ho.hot_ordinals.clear();
        let jv = serde_json::to_value(&clone_no_ho).map_err(|e| Error::Cbor(e.to_string()))?;
        let mut root = match json_to_cbor(&jv) {
            CborVal::Map(m) => m,
            _ => return Err(Error::Cbor("PriorObj must serialize as map".into())),
        };
        if !self.hot_ordinals.is_empty() {
            let hm = self.hot_ordinals.iter()
                .map(|(sys, ords)| (CborVal::Text(sys.clone()), CborVal::Bytes(encode_ordinal_list(ords))))
                .collect();
            root.push((CborVal::Text("hot_ordinals".into()), CborVal::Map(hm)));
        }
        to_cbor_bytes(&CborVal::Map(root))
    }

    pub fn from_canonical_cbor(bytes: &[u8]) -> Result<Self> {
        let CborVal::Map(pairs) = decode_cbor(bytes)? else {
            return Err(Error::Cbor("PriorObj must be CBOR map".into()));
        };
        let mut hot_ordinals: BTreeMap<String, Vec<u32>> = BTreeMap::new();
        let mut rest = Vec::with_capacity(pairs.len());
        for (k, v) in pairs {
            if let CborVal::Text(ref ks) = k {
                if ks == "hot_ordinals" {
                    if let CborVal::Map(hm) = v {
                        for (sk, sv) in hm {
                            if let CborVal::Text(sys) = sk {
                                match sv {
                                    CborVal::Bytes(b) => { hot_ordinals.insert(sys, decode_ordinal_list(&b)?); }
                                    CborVal::Array(a) => {
                                        let ords: Vec<u32> = a.into_iter().filter_map(|x| match x { CborVal::Int(n) => Some(n as u32), _ => None }).collect();
                                        hot_ordinals.insert(sys, ords);
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                    continue;
                }
            }
            rest.push((k, v));
        }
        let jv = cbor_to_json(&CborVal::Map(rest))?;
        let mut obj: PriorObj = serde_json::from_value(jv).map_err(|e| Error::Cbor(e.to_string()))?;
        obj.hot_ordinals = hot_ordinals;
        Ok(obj)
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct TableRule { pub id: String, pub target_type: String, pub table: String, pub key_order: Vec<String>, pub template: Value }

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct TableObj {
    pub id: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub tables: BTreeMap<String, BTreeMap<String, Value>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub table_rules: Vec<TableRule>,
}

#[derive(Clone, Debug)]
pub struct ResolvedManifest {
    pub root_hash: Sha256Hash,
    pub manifest_id: String,
    pub schema: CompiledSchema,
    pub vocab: CompiledVocab,
    pub prior: PriorObj,
    pub tables: BTreeMap<String, BTreeMap<String, Value>>,
    pub table_rules: Vec<TableRule>,
    pub view_profiles: Vec<ViewProfile>,
    pub text_model: Option<std::sync::Arc<StaticTextModel>>,
}

#[derive(Clone, Debug, Default)]
pub struct MerkleStore {
    objects: BTreeMap<Sha256Hash, Vec<u8>>,
    aliases: BTreeMap<u8, Sha256Hash>,
    rev_aliases: BTreeMap<Sha256Hash, u8>,
    #[cfg(feature = "fs")]
    objects_dir: Option<PathBuf>,
}

impl MerkleStore {
    pub fn new_memory() -> Self { Self::default() }

    #[cfg(feature = "fs")]
    pub fn open_dir(dir: impl AsRef<Path>) -> Result<Self> {
        let p = dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&p).map_err(|e| Error::Io(e.to_string()))?;
        Ok(Self { objects: BTreeMap::new(), aliases: BTreeMap::new(), rev_aliases: BTreeMap::new(), objects_dir: Some(p) })
    }

    pub fn register_alias(&mut self, alias: u8, hash: Sha256Hash) -> Result<()> {
        if alias == 0 { return Err(Error::Format("alias 0 reserved for A0".into())); }
        self.aliases.insert(alias, hash);
        self.rev_aliases.insert(hash, alias);
        Ok(())
    }
    pub fn resolve_alias(&self, alias: u8) -> Option<Sha256Hash> { self.aliases.get(&alias).copied() }
    pub fn alias_for(&self, hash: &Sha256Hash) -> Option<u8> { self.rev_aliases.get(hash).copied() }
    pub fn contains(&self, hash: &Sha256Hash) -> bool { self.objects.contains_key(hash) }

    pub fn resolve_prefix16(&mut self, prefix: &[u8; 16]) -> Result<Sha256Hash> {
        for &h in self.objects.keys() { if &h[..16] == prefix { return Ok(h); } }
        #[cfg(feature = "fs")]
        if let Some(dir) = &self.objects_dir {
            let phex = hex_encode(prefix);
            for ent in std::fs::read_dir(dir).map_err(|e| Error::Io(e.to_string()))?.flatten() {
                if let Some(stem) = ent.file_name().to_str().and_then(|n| n.strip_suffix(".bin")) {
                    if stem.len() == 64 && stem.starts_with(&phex) {
                        let h = hex_decode_hash(stem)?;
                        let _ = self.get_raw(&h)?;
                        return Ok(h);
                    }
                }
            }
        }
        Err(Error::NotFound(format!("prefix {} not found", hex_encode(prefix))))
    }

    pub fn put_raw(&mut self, raw: Vec<u8>) -> Result<Sha256Hash> {
        if raw.len() < MKV1_HEADER_LEN || &raw[..4] != MKV1_MAGIC || raw[4] != MKV1_VERSION {
            return Err(Error::Format("invalid MKV1 header".into()));
        }
        let _ = ObjectKind::from_u8(raw[5])?;
        let hash = sha256_bytes(&raw);
        #[cfg(feature = "fs")]
        if let Some(dir) = &self.objects_dir {
            let path = dir.join(format!("{}.bin", hex_encode(&hash)));
            if !path.exists() { std::fs::write(&path, &raw).map_err(|e| Error::Io(e.to_string()))?; }
        }
        self.objects.insert(hash, raw);
        Ok(hash)
    }

    pub fn get_raw(&mut self, hash: &Sha256Hash) -> Result<Vec<u8>> {
        if let Some(b) = self.objects.get(hash) { return Ok(b.clone()); }
        #[cfg(feature = "fs")]
        if let Some(dir) = &self.objects_dir {
            let path = dir.join(format!("{}.bin", hex_encode(hash)));
            if path.exists() {
                let raw = std::fs::read(&path).map_err(|e| Error::Io(e.to_string()))?;
                if &sha256_bytes(&raw) != hash {
                    return Err(Error::Integrity(format!("SHA-256 mismatch for {}", hex_encode(hash))));
                }
                self.objects.insert(*hash, raw.clone());
                return Ok(raw);
            }
        }
        Err(Error::NotFound(format!("object {} not found", hex_encode(hash))))
    }

    pub fn object_size(&mut self, hash: &Sha256Hash) -> Result<usize> { Ok(self.get_raw(hash)?.len()) }
    #[cfg(feature = "encode")]
    pub fn put_manifest(&mut self, obj: &ManifestObj) -> Result<Sha256Hash> { self.put_env(ObjectKind::Manifest, &encode_canonical(obj)?) }
    #[cfg(feature = "encode")]
    pub fn put_schema(&mut self, obj: &SchemaObj) -> Result<Sha256Hash> { self.put_env(ObjectKind::Schema, &encode_canonical(obj)?) }
    #[cfg(feature = "encode")]
    pub fn put_vocab(&mut self, obj: &VocabObj) -> Result<Sha256Hash> { self.put_env(ObjectKind::Vocab, &obj.to_canonical_cbor()?) }
    #[cfg(feature = "encode")]
    pub fn put_prior(&mut self, obj: &PriorObj) -> Result<Sha256Hash> { self.put_env(ObjectKind::Prior, &obj.to_canonical_cbor()?) }
    #[cfg(feature = "encode")]
    pub fn put_table(&mut self, obj: &TableObj) -> Result<Sha256Hash> { self.put_env(ObjectKind::Table, &encode_canonical(obj)?) }
    #[cfg(feature = "encode")]
    pub fn put_view(&mut self, obj: &ViewObj) -> Result<Sha256Hash> { self.put_env(ObjectKind::View, &encode_canonical(obj)?) }
    #[cfg(feature = "encode")]
    pub fn put_dict(&mut self, bytes: &[u8]) -> Result<Sha256Hash> { self.put_env(ObjectKind::Dict, bytes) }
    #[cfg(feature = "encode")]
    pub fn put_text_model(&mut self, tm: &StaticTextModel) -> Result<Sha256Hash> { self.put_env(ObjectKind::TextModel, &tm.to_bytes()) }

    pub fn get_manifest(&mut self, h: &Sha256Hash) -> Result<ManifestObj> { decode_canonical(&self.get_env(h, ObjectKind::Manifest)?) }
    pub fn get_schema(&mut self, h: &Sha256Hash) -> Result<SchemaObj> { decode_canonical(&self.get_env(h, ObjectKind::Schema)?) }
    pub fn get_vocab(&mut self, h: &Sha256Hash) -> Result<VocabObj> { VocabObj::from_canonical_cbor(&self.get_env(h, ObjectKind::Vocab)?) }
    pub fn get_prior(&mut self, h: &Sha256Hash) -> Result<PriorObj> { PriorObj::from_canonical_cbor(&self.get_env(h, ObjectKind::Prior)?) }
    pub fn get_table(&mut self, h: &Sha256Hash) -> Result<TableObj> { decode_canonical(&self.get_env(h, ObjectKind::Table)?) }
    pub fn get_view(&mut self, h: &Sha256Hash) -> Result<ViewObj> { decode_canonical(&self.get_env(h, ObjectKind::View)?) }
    pub fn get_dict(&mut self, h: &Sha256Hash) -> Result<Vec<u8>> { self.get_env(h, ObjectKind::Dict) }
    pub fn get_text_model(&mut self, h: &Sha256Hash) -> Result<StaticTextModel> { StaticTextModel::from_bytes(&self.get_env(h, ObjectKind::TextModel)?) }

    #[cfg(feature = "encode")]
    fn put_env(&mut self, kind: ObjectKind, payload: &[u8]) -> Result<Sha256Hash> {
        #[cfg(feature = "brotli-enc")]
        let (flag, body) = {
            let comp = brotli_compress(payload, &[], if payload.len() <= 256 * 1024 { 9 } else { 5 })?;
            if comp.len() < payload.len() { (ENCODING_BROTLI, comp) } else { (ENCODING_RAW, payload.to_vec()) }
        };
        #[cfg(not(feature = "brotli-enc"))]
        let (flag, body) = (ENCODING_RAW, payload.to_vec());
        let mut raw = Vec::with_capacity(MKV1_HEADER_LEN + body.len());
        raw.extend_from_slice(MKV1_MAGIC);
        raw.extend_from_slice(&[MKV1_VERSION, kind as u8, flag]);
        raw.extend_from_slice(&body);
        self.put_raw(raw)
    }

    fn get_env(&mut self, hash: &Sha256Hash, expected: ObjectKind) -> Result<Vec<u8>> {
        let raw = self.get_raw(hash)?;
        if raw.len() < MKV1_HEADER_LEN || &raw[..4] != MKV1_MAGIC || raw[4] != MKV1_VERSION || ObjectKind::from_u8(raw[5])? != expected {
            return Err(Error::Format(format!("invalid/mismatched MKV1 {:?}", expected)));
        }
        match raw[6] {
            ENCODING_RAW => Ok(raw[MKV1_HEADER_LEN..].to_vec()),
            ENCODING_BROTLI => brotli_decompress(&raw[MKV1_HEADER_LEN..], &[]),
            other => Err(Error::Format(format!("unknown MKV1 encoding {other}"))),
        }
    }

    /// Single-hop resolution of a flat runtime `ManifestObj` (`SPEC.md` §3.1).
    pub fn resolve_manifest(&mut self, root_hash: Sha256Hash) -> Result<ResolvedManifest> {
        let m = self.get_manifest(&root_hash)?;
        let schema_h = match &m.schema { Some(s) => Some(hex_decode_hash(s)?), None => None };
        let tm_h = match &m.text_model { Some(t) => Some(hex_decode_hash(t)?), None => None };
        let mut vocab_seen = BTreeSet::new();
        let mut vocab_h = Vec::with_capacity(m.vocab.len());
        for v in &m.vocab { let h = hex_decode_hash(v)?; if vocab_seen.insert(h) { vocab_h.push(h); } }
        let prior_h: Vec<Sha256Hash> = m.prior.iter().map(|p| hex_decode_hash(p)).collect::<Result<_>>()?;
        let table_h: Vec<Sha256Hash> = m.table.iter().map(|t| hex_decode_hash(t)).collect::<Result<_>>()?;
        let view_h: Vec<Sha256Hash> = m.view.iter().map(|w| hex_decode_hash(w)).collect::<Result<_>>()?;

        let schema = CompiledSchema::compile(match schema_h { Some(h) => self.get_schema(&h)?, None => SchemaObj::default() });
        let mut prior = PriorObj::default();
        for h in &prior_h { merge_prior(&mut prior, self.get_prior(h)?); }
        let vocab_objs: Vec<_> = vocab_h.iter().map(|h| self.get_vocab(h)).collect::<Result<_>>()?;
        let vocab = CompiledVocab::compile(&vocab_objs, &schema.obj.url_prefixes, &prior.hot_ordinals)?;
        let (mut tables, mut rmap, mut rord) = (BTreeMap::new(), BTreeMap::new(), Vec::new());
        for h in &table_h {
            let t = self.get_table(h)?;
            tables.extend(t.tables);
            for r in t.table_rules { if !rmap.contains_key(&r.id) { rord.push(r.id.clone()); } rmap.insert(r.id.clone(), r); }
        }
        let table_rules = rord.into_iter().filter_map(|id| rmap.remove(&id)).collect();
        let (mut pmap, mut pord) = (BTreeMap::<String, ViewProfile>::new(), Vec::new());
        for h in &view_h {
            for p in self.get_view(h)?.profiles {
                if let Some(ex) = pmap.get_mut(&p.id) { ex.merge_from(p); } else { pord.push(p.id.clone()); pmap.insert(p.id.clone(), p); }
            }
        }
        let view_profiles = pord.into_iter().filter_map(|id| pmap.remove(&id)).collect();
        let text_model = match tm_h { Some(h) => Some(std::sync::Arc::new(self.get_text_model(&h)?)), None => None };
        Ok(ResolvedManifest { root_hash, manifest_id: m.id, schema, vocab, prior, tables, table_rules, view_profiles, text_model })
    }
}

fn merge_prior(dst: &mut PriorObj, src: PriorObj) {
    if !src.id.is_empty() { dst.id = src.id; }
    dst.presence_p0.extend(src.presence_p0);
    dst.enum_weights.extend(src.enum_weights);
    dst.markov_2level.extend(src.markov_2level);
    dst.numeric_hints.extend(src.numeric_hints);
    for sp in src.series_predictors { if !dst.series_predictors.iter().any(|x| x.name == sp.name) { dst.series_predictors.push(sp); } }
    if let Some(cg) = src.calendar_grid {
        if let Some(ex) = &mut dst.calendar_grid {
            ex.enabled |= cg.enabled;
            if cg.max_span_days > 0 { ex.max_span_days = cg.max_span_days; }
            if cg.periodic_lag > 0 { ex.periodic_lag = cg.periodic_lag; }
            if cg.periodic_window > 0 { ex.periodic_window = cg.periodic_window; }
            ex.cohort_priors.extend(cg.cohort_priors);
        } else { dst.calendar_grid = Some(cg); }
    }
    for np in src.neighbor_predictors { if !dst.neighbor_predictors.iter().any(|x| x.id == np.id) { dst.neighbor_predictors.push(np); } }
    for c in src.text_dict_chunks { if !dst.text_dict_chunks.contains(&c) { dst.text_dict_chunks.push(c); } }
    for (sys, ords) in src.hot_ordinals {
        let e = dst.hot_ordinals.entry(sys).or_default();
        for o in ords { if !e.contains(&o) { e.push(o); } }
    }
}

pub fn sha256_bytes(data: &[u8]) -> Sha256Hash { Sha256::digest(data).into() }

/// Parse a raw `MKV1` manifest object (`kind = 1`), decompressing Brotli if `encoding = 1`
/// and decoding canonical CBOR into a `ManifestObj`.
pub fn inspect_manifest_bytes(raw: &[u8]) -> Result<ManifestObj> {
    if raw.len() < MKV1_HEADER_LEN || &raw[..4] != MKV1_MAGIC || raw[4] != MKV1_VERSION {
        return Err(Error::Format("invalid MKV1 header".into()));
    }
    if ObjectKind::from_u8(raw[5])? != ObjectKind::Manifest {
        return Err(Error::Format("expected MKV1 manifest object (kind=1)".into()));
    }
    let payload = match raw[6] {
        ENCODING_RAW => raw[MKV1_HEADER_LEN..].to_vec(),
        ENCODING_BROTLI => brotli_decompress(&raw[MKV1_HEADER_LEN..], &[])?,
        other => return Err(Error::Format(format!("unknown MKV1 encoding {other}"))),
    };
    decode_canonical(&payload)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const H: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes { s.push(H[(b >> 4) as usize] as char); s.push(H[(b & 0x0F) as usize] as char); }
    s
}

pub fn hex_decode_hash(s: &str) -> Result<Sha256Hash> {
    let b = s.as_bytes();
    if b.len() != 64 { return Err(Error::Format("expected 64-char hex sha256".into())); }
    let nib = |c: u8| match c {
        b'0'..=b'9' => Ok(c - b'0'), b'a'..=b'f' => Ok(c - b'a' + 10), b'A'..=b'F' => Ok(c - b'A' + 10),
        _ => Err(Error::Format("invalid hex".into())),
    };
    let mut out = [0u8; 32];
    for i in 0..32 { out[i] = (nib(b[i * 2])? << 4) | nib(b[i * 2 + 1])?; }
    Ok(out)
}

#[cfg(feature = "brotli-dec")]
#[derive(Clone, Default)] struct VecAlloc;
#[cfg(feature = "brotli-dec")]
struct VecMem<T>(Vec<T>);
#[cfg(feature = "brotli-dec")]
impl<T> Default for VecMem<T> { fn default() -> Self { Self(Vec::new()) } }
#[cfg(feature = "brotli-dec")]
impl<T> SliceWrapper<T> for VecMem<T> { fn slice(&self) -> &[T] { &self.0 } }
#[cfg(feature = "brotli-dec")]
impl<T> SliceWrapperMut<T> for VecMem<T> { fn slice_mut(&mut self) -> &mut [T] { &mut self.0 } }
#[cfg(feature = "brotli-dec")]
impl<T: Default + Clone> Allocator<T> for VecAlloc {
    type AllocatedMemory = VecMem<T>;
    fn alloc_cell(&mut self, len: usize) -> VecMem<T> { VecMem(vec![T::default(); len]) }
    fn free_cell(&mut self, mut d: VecMem<T>) { d.0.clear(); }
}
#[cfg(feature = "brotli-enc")]
impl BrotliAlloc for VecAlloc {}
#[cfg(feature = "brotli-enc")]
struct SliceR<'a>(&'a [u8], usize);
#[cfg(feature = "brotli-enc")]
impl<'a> CustomRead<Error> for SliceR<'a> {
    fn read(&mut self, buf: &mut [u8]) -> std::result::Result<usize, Error> {
        let n = (self.0.len() - self.1).min(buf.len());
        buf[..n].copy_from_slice(&self.0[self.1..self.1 + n]);
        self.1 += n;
        Ok(n)
    }
}
#[cfg(feature = "brotli-enc")]
struct VecW(Vec<u8>);
#[cfg(feature = "brotli-enc")]
impl CustomWrite<Error> for VecW {
    fn write(&mut self, buf: &[u8]) -> std::result::Result<usize, Error> { self.0.extend_from_slice(buf); Ok(buf.len()) }
    fn flush(&mut self) -> std::result::Result<(), Error> { Ok(()) }
}

#[cfg(feature = "brotli-dec")]
fn cap_dict(dict: &[u8]) -> &[u8] {
    let lim = (1 << 21) - 16;
    if dict.len() > lim { &dict[dict.len() - lim..] } else { dict }
}

#[cfg(feature = "brotli-enc")]
pub fn brotli_compress(raw: &[u8], dict: &[u8], quality: i32) -> Result<Vec<u8>> {
    let mut params = BrotliEncoderParams::default();
    params.quality = quality.clamp(1, 11);
    params.lgwin = 21;
    params.size_hint = raw.len();
    let (mut r, mut w, mut ib, mut ob) = (SliceR(raw, 0), VecW(Vec::new()), vec![0u8; 4096], vec![0u8; 4096]);
    BrotliCompressCustomIoCustomDict(&mut r, &mut w, &mut ib, &mut ob, &params, VecAlloc, &mut |_, _, _, _| {}, cap_dict(dict), Error::Format("brotli EOF".into()))?;
    Ok(w.0)
}

#[cfg(feature = "brotli-dec")]
pub fn brotli_decompress(compressed: &[u8], dict: &[u8]) -> Result<Vec<u8>> {
    let mut state = BrotliState::new_with_custom_dictionary(VecAlloc, VecAlloc, VecAlloc, VecMem(cap_dict(dict).to_vec()));
    let (mut out, mut in_off, mut avail_in, mut tmp, mut total) = (Vec::new(), 0, compressed.len(), [0u8; 8192], 0);
    loop {
        let (mut avail_out, mut out_off) = (tmp.len(), 0);
        let res = BrotliDecompressStream(&mut avail_in, &mut in_off, compressed, &mut avail_out, &mut out_off, &mut tmp, &mut total, &mut state);
        if out_off > 0 { out.extend_from_slice(&tmp[..out_off]); }
        match res {
            BrotliResult::ResultSuccess => return Ok(out),
            BrotliResult::NeedsMoreOutput => continue,
            _ => return Err(Error::Format("corrupt/truncated brotli stream".into())),
        }
    }
}

#[cfg(not(feature = "brotli-dec"))]
pub fn brotli_decompress(_compressed: &[u8], _dict: &[u8]) -> Result<Vec<u8>> {
    Err(Error::Format("brotli decoder disabled in this build".into()))
}
