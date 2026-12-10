//! Canonical `vocab` Merkle object (`kind = 3`), multi-segment stacking, Zipf Tier-0/1 tables,
//! and reversible display transforms (`SPEC.md` §3.3).

use crate::cbor::{decode_cbor, to_cbor_bytes, CborVal};
use crate::{Error, Result};
use std::collections::BTreeMap;

pub const SNOMED_TAGS: &[&str] = &[
    "disorder", "finding", "procedure", "qualifier value", "substance", "body structure",
    "morphologic abnormality", "observable entity", "situation", "physical object",
    "regime/therapy", "product", "clinical drug", "medicinal product", "medicinal product form",
    "organism", "occupation", "person", "environment", "event", "specimen", "tumor staging",
    "staging scale", "assessment scale", "cell structure", "attribute", "navigational concept",
    "social concept", "record artifact", "geographic location", "dose form", "unit of presentation",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VocabConcept { pub code: String, pub pt: String, pub fsn: Option<String> }

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct VocabSystem {
    pub uri: String,
    pub release_version: Option<String>,
    pub edition: Option<String>,
    pub count: u32,
    pub data: Vec<u8>,
}

impl VocabSystem {
    pub fn from_concepts(uri: impl Into<String>, mut concepts: Vec<VocabConcept>) -> Self {
        concepts.sort_by(|a, b| a.code.as_bytes().cmp(b.code.as_bytes()));
        concepts.dedup_by(|a, b| a.code == b.code);
        let mut data = Vec::with_capacity(concepts.len() * 24);
        write_uvarint(concepts.len() as u64, &mut data);
        let mut prev = String::new();
        for c in &concepts {
            let plen = prev.as_bytes().iter().zip(c.code.as_bytes()).take_while(|(a, b)| a == b).count();
            let suf = &c.code.as_bytes()[plen..];
            write_uvarint(plen as u64, &mut data);
            write_uvarint(suf.len() as u64, &mut data);
            data.extend_from_slice(suf);
            write_uvarint(c.pt.len() as u64, &mut data);
            data.extend_from_slice(c.pt.as_bytes());
            match &c.fsn {
                None => data.push(0),
                Some(fsn) => match match_snomed_tag(&c.pt, fsn) {
                    Some(ti) => { data.push(2); data.push(ti); }
                    None => { data.push(1); write_uvarint(fsn.len() as u64, &mut data); data.extend_from_slice(fsn.as_bytes()); }
                },
            }
            prev.clear();
            prev.push_str(&c.code);
        }
        Self { uri: uri.into(), release_version: None, edition: None, count: concepts.len() as u32, data }
    }

    pub fn with_version(mut self, release_version: Option<String>, edition: Option<String>) -> Self {
        self.release_version = release_version;
        self.edition = edition;
        self
    }

    pub fn decode_concepts(&self) -> Result<Vec<VocabConcept>> {
        let (mut pos, mut prev) = (0usize, Vec::<u8>::new());
        let count = read_uvarint(&self.data, &mut pos)? as usize;
        let mut out = Vec::with_capacity(count.min(1_048_576));
        for _ in 0..count {
            let plen = read_uvarint(&self.data, &mut pos)? as usize;
            let slen = read_uvarint(&self.data, &mut pos)? as usize;
            if plen > prev.len() || pos + slen > self.data.len() { return Err(Error::Format("corrupt VocabSystem entry".into())); }
            prev.truncate(plen);
            prev.extend_from_slice(&self.data[pos..pos + slen]);
            pos += slen;
            let code = std::str::from_utf8(&prev).map_err(|_| Error::Format("bad UTF-8 code".into()))?.to_owned();
            let pt_len = read_uvarint(&self.data, &mut pos)? as usize;
            if pos + pt_len >= self.data.len() { return Err(Error::Format("truncated vocab pt".into())); }
            let pt = std::str::from_utf8(&self.data[pos..pos + pt_len]).map_err(|_| Error::Format("bad UTF-8 pt".into()))?.to_owned();
            pos += pt_len;
            let mode = self.data[pos];
            pos += 1;
            let fsn = match mode {
                0 => None,
                1 => {
                    let fl = read_uvarint(&self.data, &mut pos)? as usize;
                    if pos + fl > self.data.len() { return Err(Error::Format("truncated vocab fsn".into())); }
                    let s = std::str::from_utf8(&self.data[pos..pos + fl]).map_err(|_| Error::Format("bad UTF-8 fsn".into()))?.to_owned();
                    pos += fl;
                    Some(s)
                }
                2 => {
                    if pos >= self.data.len() { return Err(Error::Format("truncated snomed tag".into())); }
                    let idx = self.data[pos] as usize;
                    pos += 1;
                    let tag = SNOMED_TAGS.get(idx).ok_or_else(|| Error::Format("bad snomed tag".into()))?;
                    Some(format!("{pt} ({tag})"))
                }
                _ => return Err(Error::Format("unknown vocab fsn_mode".into())),
            };
            out.push(VocabConcept { code, pt, fsn });
        }
        Ok(out)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct VocabObj {
    pub id: String,
    pub exact_uris: Vec<String>,
    pub url_prefixes: Vec<String>,
    pub systems: Vec<VocabSystem>,
    pub hot_weights: BTreeMap<String, BTreeMap<String, u16>>,
    pub hot_lists: BTreeMap<String, Vec<String>>,
}

impl VocabObj {
    pub fn to_canonical_cbor(&self) -> Result<Vec<u8>> {
        let mut root = vec![(CborVal::Text("id".into()), CborVal::Text(self.id.clone()))];
        let str_arr = |v: &[String]| CborVal::Array(v.iter().cloned().map(CborVal::Text).collect());
        if !self.exact_uris.is_empty() { root.push((CborVal::Text("exact_uris".into()), str_arr(&self.exact_uris))); }
        if !self.url_prefixes.is_empty() { root.push((CborVal::Text("url_prefixes".into()), str_arr(&self.url_prefixes))); }
        if !self.systems.is_empty() {
            let arr = self.systems.iter().map(|s| {
                let mut m = vec![
                    (CborVal::Text("uri".into()), CborVal::Text(s.uri.clone())),
                    (CborVal::Text("count".into()), CborVal::Int(s.count as i128)),
                    (CborVal::Text("data".into()), CborVal::Bytes(s.data.clone())),
                ];
                if let Some(rv) = &s.release_version { m.push((CborVal::Text("release_version".into()), CborVal::Text(rv.clone()))); }
                if let Some(ed) = &s.edition { m.push((CborVal::Text("edition".into()), CborVal::Text(ed.clone()))); }
                CborVal::Map(m)
            }).collect();
            root.push((CborVal::Text("systems".into()), CborVal::Array(arr)));
        }
        if !self.hot_weights.is_empty() {
            let m = self.hot_weights.iter().map(|(s, w)| {
                (CborVal::Text(s.clone()), CborVal::Map(w.iter().map(|(c, &v)| (CborVal::Text(c.clone()), CborVal::Int(v as i128))).collect()))
            }).collect();
            root.push((CborVal::Text("hot_weights".into()), CborVal::Map(m)));
        }
        if !self.hot_lists.is_empty() {
            let m = self.hot_lists.iter().map(|(s, l)| (CborVal::Text(s.clone()), str_arr(l))).collect();
            root.push((CborVal::Text("hot_lists".into()), CborVal::Map(m)));
        }
        to_cbor_bytes(&CborVal::Map(root))
    }

    pub fn from_canonical_cbor(bytes: &[u8]) -> Result<Self> {
        let CborVal::Map(pairs) = decode_cbor(bytes)? else { return Err(Error::Cbor("VocabObj must be map".into())); };
        let mut obj = VocabObj::default();
        let pull_strs = |a: Vec<CborVal>| a.into_iter().filter_map(|x| match x { CborVal::Text(s) => Some(s), _ => None }).collect::<Vec<_>>();
        for (k, v) in pairs {
            let CborVal::Text(ks) = k else { continue };
            match (ks.as_str(), v) {
                ("id", CborVal::Text(s)) => obj.id = s,
                ("exact_uris", CborVal::Array(a)) => obj.exact_uris = pull_strs(a),
                ("url_prefixes", CborVal::Array(a)) => obj.url_prefixes = pull_strs(a),
                ("systems", CborVal::Array(a)) => for item in a {
                    if let CborVal::Map(sp) = item {
                        let mut sys = VocabSystem::default();
                        for (sk, sv) in sp {
                            if let CborVal::Text(sks) = sk {
                                match (sks.as_str(), sv) {
                                    ("uri", CborVal::Text(u)) => sys.uri = u,
                                    ("release_version", CborVal::Text(rv)) => sys.release_version = Some(rv),
                                    ("edition", CborVal::Text(ed)) => sys.edition = Some(ed),
                                    ("count", CborVal::Int(n)) => sys.count = n as u32,
                                    ("data", CborVal::Bytes(b)) => sys.data = b,
                                    _ => {}
                                }
                            }
                        }
                        obj.systems.push(sys);
                    }
                },
                ("hot_weights", CborVal::Map(hw)) => for (sk, sv) in hw {
                    if let (CborVal::Text(sys), CborVal::Map(inner)) = (sk, sv) {
                        let m = inner.into_iter().filter_map(|(ck, cv)| match (ck, cv) {
                            (CborVal::Text(c), CborVal::Int(w)) => Some((c, w.clamp(1, u16::MAX as i128) as u16)),
                            _ => None,
                        }).collect();
                        obj.hot_weights.insert(sys, m);
                    }
                },
                ("hot_lists", CborVal::Map(hl)) => for (sk, sv) in hl {
                    if let (CborVal::Text(sys), CborVal::Array(a)) = (sk, sv) { obj.hot_lists.insert(sys, pull_strs(a)); }
                },
                _ => {}
            }
        }
        Ok(obj)
    }
}

#[derive(Clone, Debug)]
pub struct VocabSegment {
    pub release_version: Option<String>,
    pub edition: Option<String>,
    pub base_ordinal: u32,
    pub concepts: Vec<VocabConcept>,
}
impl VocabSegment {
    pub fn find_code(&self, code: &str) -> Option<usize> {
        self.concepts.binary_search_by(|c| c.code.as_bytes().cmp(code.as_bytes())).ok()
    }
}

#[derive(Clone, Debug)]
pub struct CompiledSystem {
    pub uri: String,
    pub segments: Vec<VocabSegment>,
    pub hot_tier0: Vec<(u16, u32, u16)>,
    pub hot_tier0_lookup: BTreeMap<String, usize>,
    pub hot_tier1: Vec<(u16, u32)>,
    pub hot_tier1_lookup: BTreeMap<String, usize>,
}

impl CompiledSystem {
    pub fn lookup(&self, code: &str) -> Option<(u16, u32, &VocabConcept)> {
        for (si, seg) in self.segments.iter().enumerate() {
            if let Some(ord) = seg.find_code(code) { return Some((si as u16, ord as u32, &seg.concepts[ord])); }
        }
        None
    }
    pub fn get(&self, seg_idx: u16, ord: u32) -> Option<&VocabConcept> {
        self.segments.get(seg_idx as usize).and_then(|s| s.concepts.get(ord as usize))
    }
    pub fn segment_version(&self, seg_idx: u16) -> Option<&str> {
        self.segments.get(seg_idx as usize).and_then(|s| s.release_version.as_deref())
    }
    pub fn total_count(&self) -> u32 {
        self.segments.last().map_or(0, |s| s.base_ordinal.saturating_add(s.concepts.len() as u32))
    }
    pub fn global_ordinal(&self, seg_idx: u16, local_ord: u32) -> Option<u32> {
        let seg = self.segments.get(seg_idx as usize)?;
        if (local_ord as usize) < seg.concepts.len() { Some(seg.base_ordinal + local_ord) } else { None }
    }
    pub fn resolve_global_ordinal(&self, global_ord: u32) -> Option<(u16, u32)> {
        for (si, seg) in self.segments.iter().enumerate() {
            let end = seg.base_ordinal.saturating_add(seg.concepts.len() as u32);
            if global_ord >= seg.base_ordinal && global_ord < end {
                return Some((si as u16, global_ord - seg.base_ordinal));
            }
        }
        None
    }
}

#[derive(Clone, Debug, Default)]
pub struct CompiledVocab {
    pub exact_uris: Vec<String>,
    pub exact_uri_idx: BTreeMap<String, usize>,
    pub url_prefixes: Vec<String>,
    pub systems: Vec<CompiledSystem>,
    pub system_idx: BTreeMap<String, usize>,
}

impl CompiledVocab {
    pub fn compile(
        packs: &[VocabObj],
        schema_prefixes: &[String],
        prior_hot_ordinals: &BTreeMap<String, Vec<u32>>,
    ) -> Result<Self> {
        let (mut exact_uris, mut exact_uri_idx) = (Vec::new(), BTreeMap::new());
        let (mut url_prefixes, mut pseen) = (Vec::new(), BTreeMap::new());
        for p in schema_prefixes { if pseen.insert(p.clone(), ()).is_none() { url_prefixes.push(p.clone()); } }
        let mut sys_segs: BTreeMap<String, Vec<VocabSegment>> = BTreeMap::new();
        let mut sys_order = Vec::new();
        let mut m_hw: BTreeMap<String, BTreeMap<String, u16>> = BTreeMap::new();
        let mut m_hl: BTreeMap<String, Vec<String>> = BTreeMap::new();

        for pack in packs {
            for u in &pack.exact_uris { if !exact_uri_idx.contains_key(u) { exact_uri_idx.insert(u.clone(), exact_uris.len()); exact_uris.push(u.clone()); } }
            for p in &pack.url_prefixes { if pseen.insert(p.clone(), ()).is_none() { url_prefixes.push(p.clone()); } }
            for sys in &pack.systems {
                if !exact_uri_idx.contains_key(&sys.uri) { exact_uri_idx.insert(sys.uri.clone(), exact_uris.len()); exact_uris.push(sys.uri.clone()); }
                if !sys_segs.contains_key(&sys.uri) { sys_order.push(sys.uri.clone()); }
                let concepts = sys.decode_concepts()?;
                if !concepts.is_empty() {
                    let entry = sys_segs.entry(sys.uri.clone()).or_default();
                    let base_ordinal = entry.last().map_or(0, |prev| prev.base_ordinal.saturating_add(prev.concepts.len() as u32));
                    entry.push(VocabSegment {
                        release_version: sys.release_version.clone(),
                        edition: sys.edition.clone(),
                        base_ordinal,
                        concepts,
                    });
                }
            }
            for (s, wm) in &pack.hot_weights { m_hw.entry(s.clone()).or_default().extend(wm.iter().map(|(k, &v)| (k.clone(), v))); }
            for (s, l) in &pack.hot_lists { m_hl.entry(s.clone()).or_default().extend(l.iter().cloned()); }
        }
        url_prefixes.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));

        let (mut systems, mut system_idx) = (Vec::with_capacity(sys_order.len()), BTreeMap::new());
        for uri in sys_order {
            let mut cs = CompiledSystem {
                uri: uri.clone(), segments: sys_segs.remove(&uri).unwrap_or_default(),
                hot_tier0: Vec::new(), hot_tier0_lookup: BTreeMap::new(),
                hot_tier1: Vec::new(), hot_tier1_lookup: BTreeMap::new(),
            };
            if let Some(wm) = m_hw.get(&uri) {
                let mut pairs: Vec<_> = wm.iter().map(|(c, &w)| (c, w)).collect();
                pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
                for (code, w) in pairs.into_iter().take(510) {
                    if let Some((si, ord, _)) = cs.lookup(code) {
                        cs.hot_tier0_lookup.insert(code.clone(), cs.hot_tier0.len());
                        cs.hot_tier0.push((si, ord, w.max(1)));
                    }
                }
            }
            if let Some(list) = m_hl.get(&uri) {
                for code in list {
                    if cs.hot_tier0_lookup.contains_key(code) || cs.hot_tier1_lookup.contains_key(code) { continue; }
                    if let Some((si, ord, _)) = cs.lookup(code) {
                        cs.hot_tier1_lookup.insert(code.clone(), cs.hot_tier1.len());
                        cs.hot_tier1.push((si, ord));
                    }
                }
            }
            if let Some(ords) = prior_hot_ordinals.get(&uri) {
                for &gord in ords {
                    if let Some((si, local_ord)) = cs.resolve_global_ordinal(gord) {
                        let code = cs.segments[si as usize].concepts[local_ord as usize].code.clone();
                        if cs.hot_tier0_lookup.contains_key(&code) || cs.hot_tier1_lookup.contains_key(&code) { continue; }
                        cs.hot_tier1_lookup.insert(code, cs.hot_tier1.len());
                        cs.hot_tier1.push((si, local_ord));
                    }
                }
            }
            system_idx.insert(uri, systems.len());
            systems.push(cs);
        }
        Ok(Self { exact_uris, exact_uri_idx, url_prefixes, systems, system_idx })
    }
    pub fn system(&self, uri: &str) -> Option<&CompiledSystem> { self.system_idx.get(uri).map(|&i| &self.systems[i]) }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DisplayTransform { Absent, ExactPt, LowerPt, CapFirstPt, LowerFirstPt, ExactFsn, SnomedTag(u8), CaseFlip(Vec<u8>), Literal }

pub fn classify_display(display: Option<&str>, pt: &str, fsn: Option<&str>) -> DisplayTransform {
    let Some(d) = display else { return DisplayTransform::Absent; };
    if d == pt { return DisplayTransform::ExactPt; }
    if fsn == Some(d) { return DisplayTransform::ExactFsn; }
    if d.eq_ignore_ascii_case(pt) && d.len() == pt.len() && d.is_ascii() && pt.is_ascii() {
        if d == pt.to_ascii_lowercase() { return DisplayTransform::LowerPt; }
        if flip_first_ascii(pt, true) == d { return DisplayTransform::CapFirstPt; }
        if flip_first_ascii(pt, false) == d { return DisplayTransform::LowerFirstPt; }
        let flips: Vec<u8> = pt.bytes().zip(d.bytes()).enumerate().filter(|&(_, (a, b))| a != b).filter(|&(i, _)| i < 255).map(|(i, _)| i as u8).collect();
        if flips.len() <= 8 { return DisplayTransform::CaseFlip(flips); }
    }
    if let Some(ti) = match_snomed_tag(pt, d) { return DisplayTransform::SnomedTag(ti); }
    DisplayTransform::Literal
}

pub fn reconstruct_display(tf: &DisplayTransform, pt: &str, fsn: Option<&str>, literal: Option<String>) -> Option<String> {
    match tf {
        DisplayTransform::Absent => None,
        DisplayTransform::ExactPt => Some(pt.to_owned()),
        DisplayTransform::LowerPt => Some(pt.to_ascii_lowercase()),
        DisplayTransform::CapFirstPt => Some(flip_first_ascii(pt, true)),
        DisplayTransform::LowerFirstPt => Some(flip_first_ascii(pt, false)),
        DisplayTransform::ExactFsn => fsn.map(ToOwned::to_owned).or_else(|| Some(pt.to_owned())),
        DisplayTransform::SnomedTag(i) => Some(format!("{pt} ({})", SNOMED_TAGS.get(*i as usize).copied().unwrap_or(""))),
        DisplayTransform::CaseFlip(flips) => {
            let mut b = pt.as_bytes().to_vec();
            for &p in flips {
                if let Some(c) = b.get_mut(p as usize) {
                    *c = if c.is_ascii_lowercase() { c.to_ascii_uppercase() } else { c.to_ascii_lowercase() };
                }
            }
            Some(String::from_utf8_lossy(&b).into_owned())
        }
        DisplayTransform::Literal => literal,
    }
}

fn flip_first_ascii(s: &str, upper: bool) -> String {
    let mut b = s.as_bytes().to_vec();
    if let Some(c) = b.iter_mut().find(|c| c.is_ascii_alphabetic()) {
        *c = if upper { c.to_ascii_uppercase() } else { c.to_ascii_lowercase() };
    }
    String::from_utf8_lossy(&b).into_owned()
}

pub fn match_snomed_tag(pt: &str, full: &str) -> Option<u8> {
    let rest = full.strip_prefix(pt)?.strip_prefix(" (")?.strip_suffix(')')?;
    SNOMED_TAGS.iter().position(|&t| t == rest).map(|i| i as u8)
}

pub fn write_uvarint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let mut b = (v & 0x7F) as u8;
        v >>= 7;
        if v != 0 { b |= 0x80; }
        out.push(b);
        if v == 0 { break; }
    }
}

pub fn read_uvarint(buf: &[u8], pos: &mut usize) -> Result<u64> {
    let (mut out, mut shift) = (0u64, 0u32);
    loop {
        if *pos >= buf.len() || shift >= 64 { return Err(Error::Format("bad uvarint".into())); }
        let b = buf[*pos];
        *pos += 1;
        out |= ((b & 0x7F) as u64) << shift;
        if (b & 0x80) == 0 { return Ok(out); }
        shift += 7;
    }
}

/// Compact delta-uvarint encoding for `PriorObj.hot_ordinals`:
/// byte 0 = `0` (sorted ascending deltas: `ord[0], ord[i] - ord[i-1]`) or `1` (raw ranked uvarints).
pub fn encode_ordinal_list(ords: &[u32]) -> Vec<u8> {
    let is_sorted = ords.windows(2).all(|w| w[1] >= w[0]);
    let mut out = Vec::with_capacity(2 + ords.len() * 2);
    out.push(if is_sorted { 0 } else { 1 });
    write_uvarint(ords.len() as u64, &mut out);
    if is_sorted {
        let mut prev = 0u32;
        for &o in ords {
            write_uvarint((o - prev) as u64, &mut out);
            prev = o;
        }
    } else {
        for &o in ords { write_uvarint(o as u64, &mut out); }
    }
    out
}

pub fn decode_ordinal_list(buf: &[u8]) -> Result<Vec<u32>> {
    if buf.is_empty() { return Ok(Vec::new()); }
    let mode = buf[0];
    let mut pos = 1usize;
    let len = read_uvarint(buf, &mut pos)? as usize;
    let mut out = Vec::with_capacity(len.min(1_048_576));
    match mode {
        0 => {
            let mut cur = 0u32;
            for _ in 0..len {
                let d = read_uvarint(buf, &mut pos)? as u32;
                cur = cur.checked_add(d).ok_or_else(|| Error::Format("ordinal overflow".into()))?;
                out.push(cur);
            }
        }
        1 => {
            for _ in 0..len { out.push(read_uvarint(buf, &mut pos)? as u32); }
        }
        _ => return Err(Error::Format(format!("bad ordinal_list mode {mode}"))),
    }
    Ok(out)
}
