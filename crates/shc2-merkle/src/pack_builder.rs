//! Clean Rust asset compilers and strict zero-leakage domain pack builders (`merkle-v1`).
//!
//! Converts official HL7 FHIR R4 schema and THO / Big-4 terminology assets into canonical
//! `MKV1` content-addressed Merkle objects (`SchemaObj`, `VocabObj`, `DictObj`), and builds
//! zero-leakage domain manifests for:
//! - `ips` (`ips-full-v1`, HL7 IPS 2.0.1 + SHC2 IPS)
//! - `ips_eu` (`ips-eu-nordic-v1`, decentralized EU/Nordic regional overlay inheriting `ips`)
//! - `dental-chart` (`dental-chart-v1`, Adult 32-Tooth Perio & Restorative)
//! - `cycle-log` (`cycle-log-v1`, Menstrual & Reproductive Cycle Log)
//!
//! STRICT ZERO-LEAKAGE: Built exclusively from official HL7 FHIR R4 schemas, HL7 THO 7.5.0,
//! Big-4 standard terminologies, normative IG `CodeSystem`s / `FORMAT.md` / `MAPPING.md`,
//! and universal anatomical / physiological laws.

use crate::merkle::{
    brotli_decompress, hex_encode, CalendarGridPrior, CohortCalendarPrior, CondColGe, ManifestObj,
    MerkleStore, NeighborPredictor, NumericHint, PriorObj, Sha256Hash, TableObj, TableRule,
};
use crate::schema::{
    FhirElemDef, FhirTypeDef, SchemaObj, ValueSetDef, ELEM_FLAG_HAS_VS, ELEM_FLAG_IS_ARRAY,
    ELEM_FLAG_IS_BOILERPLATE, ELEM_FLAG_IS_CHOICE, TYPE_KIND_BACKBONE, TYPE_KIND_COMPLEX,
    TYPE_KIND_RESOURCE,
};
use crate::view::{
    CompanionViewDef, EntrySortDef, IndexedLayerDef, IndexedTableDef,
    KeyExtractDef, MatchRule, ResourceRule, RoleDef, Selector, SharedFieldDef, TableColDef,
    ViewDef, ViewProfile,
};
use crate::vocab::{read_uvarint, CompiledVocab, VocabConcept, VocabObj, VocabSystem};
use crate::{Error, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

/// Canonical 1-byte manifest aliases (`1..=15`) for all built-in SHC2 Merkle-v1 domains.
pub const DOMAIN_ALIASES: &[(&str, u8)] = &[
    ("ips", 1),
    ("ips_eu", 2),
    ("dental-chart", 3),
    ("cycle-log", 4),
    ("ecg-strip", 5),
    ("cgm-agp", 6),
    ("pgx-cpic", 7),
    ("bp-smbp", 8),
    ("cied-implant", 9),
    ("adi-polst", 10),
    ("insurance-card", 11),
    ("eye-exam", 12),
    ("oncology-mcode", 13),
    ("growth-chart", 14),
    ("genetic-pedigree", 15),
];

/// Summary of all content-addressed base and flat domain manifests emitted into a `MerkleStore`.
#[derive(Clone, Debug)]
pub struct BuiltPacks {
    pub schema_r4: Sha256Hash,
    pub text_model: Sha256Hash,
    pub a0_baseline: Sha256Hash,
    /// Domain name -> flat root manifest SHA-256.
    pub manifests: BTreeMap<String, Sha256Hash>,
    /// Domain name -> list of domain-specific overlay object hashes (for `.br` download sizing).
    pub overlay_objects: BTreeMap<String, Vec<(&'static str, Sha256Hash)>>,
    /// Shared asset name -> object hash (for reporting shared download sizes).
    pub shared_objects: Vec<(String, Sha256Hash)>,
}

/// Shared content-addressed base assets passed to modular domain pack builders
/// (`packs_signal`, `packs_clinical`).
#[derive(Clone, Debug)]
pub struct SharedAssets {
    pub schema_r4: Sha256Hash,
    pub text_model: Sha256Hash,
    pub vocab_r4_urls: Sha256Hash,
    pub tho_hash: Sha256Hash,
    /// Atomic per-CodeSystem SHA-256 hashes keyed by slug:
    /// `"loinc"`, `"icd-10-cm"`, `"hcpcs"`, `"ucum"`, `"cvx"`,
    /// `"iso-11073-mdc"`, `"rxnorm"`, `"who-atc"`, `"edqm"`, `"snomed-ct-int"`.
    pub atomic_cs: BTreeMap<String, Sha256Hash>,
    pub schema_obj: SchemaObj,
    pub r4_urls_vocab: VocabObj,
    pub tho_vocab: VocabObj,
    pub atomic_objs: BTreeMap<String, VocabObj>,
}

impl SharedAssets {
    pub fn schema_hex(&self) -> String {
        hex_encode(&self.schema_r4)
    }

    pub fn text_model_hex(&self) -> String {
        hex_encode(&self.text_model)
    }

    pub fn cs_hash(&self, slug: &str) -> Result<Sha256Hash> {
        self.atomic_cs
            .get(slug)
            .copied()
            .ok_or_else(|| Error::NotFound(format!("missing atomic CodeSystem {slug}")))
    }

    pub fn cs_obj(&self, slug: &str) -> Result<&VocabObj> {
        self.atomic_objs
            .get(slug)
            .ok_or_else(|| Error::NotFound(format!("missing atomic CodeSystem {slug}")))
    }

    /// Build the canonical flat vocab hash stack:
    /// `[fhir-r4-spec-uris-v1, ...atomic_cs(cs_slugs), hl7-tho-7.5.0, ...extra_vocabs]`.
    pub fn vocab_stack(
        &self,
        cs_slugs: &[&str],
        extra_vocabs: &[Sha256Hash],
    ) -> Result<Vec<String>> {
        let mut out = Vec::with_capacity(2 + cs_slugs.len() + extra_vocabs.len());
        out.push(hex_encode(&self.vocab_r4_urls));
        for &slug in cs_slugs {
            out.push(hex_encode(&self.cs_hash(slug)?));
        }
        out.push(hex_encode(&self.tho_hash));
        for h in extra_vocabs {
            out.push(hex_encode(h));
        }
        Ok(out)
    }

    /// Build the matching `VocabObj` slice for `vocab_stack` (for compiling `hot_ordinals`).
    pub fn vocab_objs_for_stack(
        &self,
        cs_slugs: &[&str],
        extra_vocabs: &[VocabObj],
    ) -> Result<Vec<VocabObj>> {
        let mut out = Vec::with_capacity(2 + cs_slugs.len() + extra_vocabs.len());
        out.push(self.r4_urls_vocab.clone());
        for &slug in cs_slugs {
            out.push(self.cs_obj(slug)?.clone());
        }
        out.push(self.tho_vocab.clone());
        out.extend(extra_vocabs.iter().cloned());
        Ok(out)
    }

    /// Compile sorted, deduplicated global ordinals (`hot_ordinals`) for `(system_uri, codes)`
    /// against the exact vocab stack `[r4_urls, ...cs_slugs, tho, ...extra_vocabs]`.
    pub fn compile_hot_ordinals(
        &self,
        cs_slugs: &[&str],
        extra_vocabs: &[VocabObj],
        system_codes: &[(&str, &[&str])],
    ) -> Result<BTreeMap<String, Vec<u32>>> {
        let vocabs = self.vocab_objs_for_stack(cs_slugs, extra_vocabs)?;
        compile_hot_ordinals(&vocabs, &self.schema_obj.url_prefixes, system_codes)
    }

    /// Emit a flat `ManifestObj` into `store` with the standard R4 schema, public-lexicon
    /// `TextModelObj`, `vocab_stack(cs_slugs, extra_vocabs)`, and the domain's prior/table/view hashes.
    pub fn put_domain_manifest(
        &self,
        store: &mut MerkleStore,
        id: &str,
        cs_slugs: &[&str],
        extra_vocabs: &[Sha256Hash],
        priors: &[Sha256Hash],
        tables: &[Sha256Hash],
        views: &[Sha256Hash],
    ) -> Result<Sha256Hash> {
        store.put_manifest(&ManifestObj {
            id: id.to_owned(),
            schema: Some(self.schema_hex()),
            dict: None,
            text_model: Some(self.text_model_hex()),
            vocab: self.vocab_stack(cs_slugs, extra_vocabs)?,
            prior: priors.iter().map(|h| hex_encode(h)).collect(),
            table: tables.iter().map(|h| hex_encode(h)).collect(),
            view: views.iter().map(|h| hex_encode(h)).collect(),
        })
    }
}

/// Compile sorted, deduplicated global ordinals (`hot_ordinals`) for `(system_uri, codes)`
/// against an ordered slice of `VocabObj` chunks.
pub fn compile_hot_ordinals(
    vocabs: &[VocabObj],
    schema_prefixes: &[String],
    system_codes: &[(&str, &[&str])],
) -> Result<BTreeMap<String, Vec<u32>>> {
    let compiled = CompiledVocab::compile(vocabs, schema_prefixes, &BTreeMap::new())?;
    let mut out = BTreeMap::new();
    for &(sys_uri, codes) in system_codes {
        if let Some(csys) = compiled.system(sys_uri) {
            let mut ords: Vec<u32> = codes
                .iter()
                .filter_map(|c| {
                    csys.lookup(c)
                        .and_then(|(si, lo, _)| csys.global_ordinal(si, lo))
                })
                .collect();
            ords.sort_unstable();
            ords.dedup();
            if !ords.is_empty() {
                out.insert(sys_uri.to_owned(), ords);
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// 1. Canonical Asset Compilers (Legacy FSHM / TPK2 -> Clean merkle-v1 CBOR)
// ---------------------------------------------------------------------------

/// Import official FHIR R4 `fhir-schema.bin.br` (`FSHM` v1) into our clean canonical `SchemaObj`
/// + universal spec URIs, without any external legacy engine crate dependency.
pub fn import_fshm_to_schema(fshm_br_path: &Path) -> Result<(SchemaObj, VocabObj)> {
    const FSHM_MAGIC: &[u8; 4] = b"FSHM";
    const FSHM_ELEM_IS_ARRAY: u8 = 0x01;
    const FSHM_ELEM_IS_CHOICE: u8 = 0x02;
    const FSHM_ELEM_HAS_VS: u8 = 0x04;
    const FSHM_ELEM_MULTI_TYPE: u8 = 0x08;
    const FSHM_ELEM_IS_BOILERPLATE: u8 = 0x10;
    const FSHM_KIND_RESOURCE: u8 = 1;
    const FSHM_KIND_COMPLEX: u8 = 2;
    const FSHM_KIND_BACKBONE: u8 = 3;

    let raw_br = std::fs::read(fshm_br_path)
        .map_err(|e| Error::Io(format!("read {}: {e}", fshm_br_path.display())))?;
    let bytes = brotli_decompress(&raw_br, &[])?;
    if bytes.len() < 16 || &bytes[0..4] != FSHM_MAGIC {
        return Err(Error::Format("invalid FSHM header".into()));
    }
    let mut pos = 4usize;
    let read_u8 = |b: &[u8], p: &mut usize| -> Result<u8> {
        let v = *b.get(*p).ok_or_else(|| Error::Format("FSHM truncated u8".into()))?;
        *p += 1;
        Ok(v)
    };
    let read_u16_le = |b: &[u8], p: &mut usize| -> Result<u16> {
        let s = b.get(*p..*p + 2).ok_or_else(|| Error::Format("FSHM truncated u16".into()))?;
        *p += 2;
        Ok(u16::from_le_bytes([s[0], s[1]]))
    };
    let read_u32_le = |b: &[u8], p: &mut usize| -> Result<u32> {
        let s = b.get(*p..*p + 4).ok_or_else(|| Error::Format("FSHM truncated u32".into()))?;
        *p += 4;
        Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    };
    let read_uvar = |b: &[u8], p: &mut usize| -> Result<usize> {
        let v = read_uvarint(b, p)?;
        usize::try_from(v).map_err(|_| Error::Format("FSHM varint overflow".into()))
    };
    let read_str = |b: &[u8], p: &mut usize| -> Result<String> {
        let len = read_uvar(b, p)?;
        let s = b.get(*p..*p + len).ok_or_else(|| Error::Format("FSHM truncated string".into()))?;
        *p += len;
        let st = std::str::from_utf8(s).map_err(|_| Error::Format("FSHM invalid utf-8".into()))?;
        Ok(st.to_owned())
    };

    let fmt_ver = read_u8(&bytes, &mut pos)?;
    if fmt_ver != 1 {
        return Err(Error::Format(format!("unsupported FSHM version {fmt_ver}")));
    }
    let _flags = read_u8(&bytes, &mut pos)?;
    let reserved = read_u16_le(&bytes, &mut pos)?;
    if reserved != 0 {
        return Err(Error::Format("non-zero FSHM reserved header".into()));
    }
    let _r5_off = read_u32_le(&bytes, &mut pos)?;
    let _r6_off = read_u32_le(&bytes, &mut pos)?;

    // Section 1: Universal Spec URL Roots & Prefixes
    let exact_count = read_uvar(&bytes, &mut pos)?;
    let mut exact_roots = Vec::with_capacity(exact_count.min(256));
    for _ in 0..exact_count {
        exact_roots.push(read_str(&bytes, &mut pos)?);
    }
    let prefix_count = read_uvar(&bytes, &mut pos)?;
    let mut prefixes = Vec::with_capacity(prefix_count.min(256));
    for _ in 0..prefix_count {
        prefixes.push(read_str(&bytes, &mut pos)?);
    }

    // Section 2: R4 Base Schema
    let _r4_ver = read_str(&bytes, &mut pos)?;
    let prim_count = read_uvar(&bytes, &mut pos)?;
    let mut primitives = Vec::with_capacity(prim_count);
    for _ in 0..prim_count {
        primitives.push(read_str(&bytes, &mut pos)?);
    }
    let res_count = read_uvar(&bytes, &mut pos)?;
    for _ in 0..res_count {
        let _ = read_uvar(&bytes, &mut pos)?;
    }

    let type_count = read_uvar(&bytes, &mut pos)?;
    let mut type_headers: Vec<(u8, String)> = Vec::with_capacity(type_count);
    for _ in 0..type_count {
        let kb = read_u8(&bytes, &mut pos)?;
        let kind = match kb {
            FSHM_KIND_RESOURCE => TYPE_KIND_RESOURCE,
            FSHM_KIND_COMPLEX => TYPE_KIND_COMPLEX,
            FSHM_KIND_BACKBONE => TYPE_KIND_BACKBONE,
            _ => return Err(Error::Format(format!("invalid FSHM type kind {kb}"))),
        };
        let name = read_str(&bytes, &mut pos)?;
        type_headers.push((kind, name));
    }

    let fn_count = read_uvar(&bytes, &mut pos)?;
    let mut field_names = Vec::with_capacity(fn_count);
    for _ in 0..fn_count {
        field_names.push(read_str(&bytes, &mut pos)?);
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum RawTypeRef {
        Prim(u16),
        Struct(u16),
    }
    struct RawElem {
        name: String,
        flags: u8,
        types: Vec<RawTypeRef>,
        vs_idx: Option<u16>,
    }

    let decode_tid = |tid: usize| -> Result<RawTypeRef> {
        if tid < prim_count {
            Ok(RawTypeRef::Prim(tid as u16))
        } else if tid < prim_count + type_count {
            Ok(RawTypeRef::Struct((tid - prim_count) as u16))
        } else {
            Err(Error::Format(format!("FSHM type_id {tid} out of range")))
        }
    };

    let mut raw_types: Vec<(u8, String, Vec<RawElem>)> = Vec::with_capacity(type_count + 1);
    for (kind, name) in type_headers {
        let elem_count = read_uvar(&bytes, &mut pos)?;
        let mut elements = Vec::with_capacity(elem_count);
        for _ in 0..elem_count {
            let ef = read_u8(&bytes, &mut pos)?;
            let fn_id = read_uvar(&bytes, &mut pos)?;
            let el_name = field_names
                .get(fn_id)
                .ok_or_else(|| Error::Format("FSHM field_name_id out of bounds".into()))?
                .clone();
            let mut el_types = Vec::new();
            if (ef & FSHM_ELEM_MULTI_TYPE) != 0 {
                let tc = read_uvar(&bytes, &mut pos)?;
                el_types.reserve(tc.min(64));
                for _ in 0..tc {
                    el_types.push(decode_tid(read_uvar(&bytes, &mut pos)?)?);
                }
            } else {
                el_types.push(decode_tid(read_uvar(&bytes, &mut pos)?)?);
            }
            let vs_idx = if (ef & FSHM_ELEM_HAS_VS) != 0 {
                let vid = read_uvar(&bytes, &mut pos)?;
                Some(u16::try_from(vid).map_err(|_| Error::Format("FSHM vs_id overflow".into()))?)
            } else {
                None
            };
            let mut flags = 0u8;
            if (ef & FSHM_ELEM_IS_ARRAY) != 0 {
                flags |= ELEM_FLAG_IS_ARRAY;
            }
            if (ef & FSHM_ELEM_IS_CHOICE) != 0 {
                flags |= ELEM_FLAG_IS_CHOICE;
            }
            if vs_idx.is_some() {
                flags |= ELEM_FLAG_HAS_VS;
            }
            if (ef & FSHM_ELEM_IS_BOILERPLATE) != 0 {
                flags |= ELEM_FLAG_IS_BOILERPLATE;
            }
            elements.push(RawElem {
                name: el_name,
                flags,
                types: el_types,
                vs_idx,
            });
        }
        raw_types.push((kind, name, elements));
    }

    let vs_count = read_uvar(&bytes, &mut pos)?;
    let mut valuesets = Vec::with_capacity(vs_count);
    for _ in 0..vs_count {
        let _strength = read_u8(&bytes, &mut pos)?;
        let code_count = read_uvar(&bytes, &mut pos)?;
        let mut codes = Vec::with_capacity(code_count);
        for _ in 0..code_count {
            codes.push(read_str(&bytes, &mut pos)?);
        }
        valuesets.push(ValueSetDef { codes });
    }

    // Synthesize abstract "Resource" type if not present in FSHM and remap the 4 Resource-typed elements
    let abstract_res_idx = if let Some(p) = raw_types.iter().position(|(_, n, _)| n == "Resource") {
        p as u16
    } else {
        let idx = u16::try_from(raw_types.len())
            .map_err(|_| Error::Format("too many types adding Resource".into()))?;
        raw_types.push((TYPE_KIND_COMPLEX, String::from("Resource"), Vec::new()));
        idx
    };
    let abstract_res_ref = RawTypeRef::Struct(abstract_res_idx);
    for (_, type_name, elements) in raw_types.iter_mut() {
        for el in elements.iter_mut() {
            let is_resource_elem = el.name == "contained"
                || (type_name == "Bundle.entry" && el.name == "resource")
                || (type_name == "Bundle.entry.response" && el.name == "outcome")
                || (type_name == "Parameters.parameter" && el.name == "resource");
            if is_resource_elem && el.types.len() == 1 && el.types[0] == RawTypeRef::Prim(0) {
                el.types[0] = abstract_res_ref;
            }
        }
    }

    let type_names: Vec<String> = raw_types.iter().map(|(_, n, _)| n.clone()).collect();
    let mut types = Vec::with_capacity(raw_types.len());
    for (kind, name, raw_elems) in raw_types {
        let mut elements = Vec::with_capacity(raw_elems.len());
        for el in raw_elems {
            let el_types = el
                .types
                .into_iter()
                .map(|tr| match tr {
                    RawTypeRef::Prim(pi) => primitives[pi as usize].clone(),
                    RawTypeRef::Struct(si) => type_names[si as usize].clone(),
                })
                .collect();
            elements.push(FhirElemDef {
                name: el.name,
                flags: el.flags,
                types: el_types,
                vs_idx: el.vs_idx,
            });
        }
        types.push(FhirTypeDef {
            name,
            kind,
            elements,
        });
    }

    let schema = SchemaObj {
        id: "fhir-r4-core-v1".into(),
        fhir_version: "R4".into(),
        primitives,
        url_prefixes: prefixes.clone(),
        valuesets,
        types,
    };

    let spec_uris_vocab = VocabObj {
        id: "fhir-r4-spec-uris-v1".into(),
        exact_uris: exact_roots,
        url_prefixes: prefixes,
        ..Default::default()
    };

    Ok((schema, spec_uris_vocab))
}

/// Fast sequential importer from a legacy `TPK2` `.tpk.br` file into a clean canonical `VocabObj`.
pub fn import_tpk2_to_vocab(tpk2_br_path: &Path, id: &str) -> Result<VocabObj> {
    let raw_br = std::fs::read(tpk2_br_path)
        .map_err(|e| Error::Io(format!("read {}: {e}", tpk2_br_path.display())))?;
    let data = brotli_decompress(&raw_br, &[])?;
    parse_tpk2_to_vocab(&data, id, None)
}

/// Split a multi-system `TPK2` `.tpk.br` bundle into atomic per-`CodeSystem` versioned `VocabObj`s.
pub fn split_tpk2_into_atomic_vocabs(tpk2_br_path: &Path) -> Result<Vec<(String, VocabObj)>> {
    let raw_br = std::fs::read(tpk2_br_path)
        .map_err(|e| Error::Io(format!("read {}: {e}", tpk2_br_path.display())))?;
    let data = brotli_decompress(&raw_br, &[])?;
    let multi = parse_tpk2_to_vocab(&data, "tmp", None)?;
    let mut out = Vec::with_capacity(multi.systems.len());
    for sys in multi.systems {
        let (slug, rel_ver, edition) = atomic_system_meta(&sys.uri);
        let versioned = sys.with_version(
            Some(rel_ver.to_owned()),
            Some(edition.to_owned()),
        );
        let obj = VocabObj {
            id: format!("cs-{slug}-v1"),
            systems: vec![versioned],
            ..Default::default()
        };
        out.push((slug.to_owned(), obj));
    }
    Ok(out)
}

fn atomic_system_meta(uri: &str) -> (&'static str, &'static str, &'static str) {
    match uri {
        "http://loinc.org" => ("loinc", "2.78", "LOINC International"),
        "http://hl7.org/fhir/sid/icd-10-cm" => ("icd-10-cm", "2026", "US-CMS"),
        "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets" => ("hcpcs", "2026", "US-CMS"),
        "http://unitsofmeasure.org" => ("ucum", "2.1", "UCUM"),
        "http://hl7.org/fhir/sid/cvx" => ("cvx", "2026", "US-CDC"),
        "urn:iso:std:iso:11073:10101" => ("iso-11073-mdc", "2026", "ISO/IEEE 11073"),
        "http://www.nlm.nih.gov/research/umls/rxnorm" => ("rxnorm", "2026-01", "US-NLM"),
        "http://www.whocc.no/atc" => ("who-atc", "2026", "WHOCC"),
        "http://standardterms.edqm.eu" => ("edqm", "2026", "EDQM"),
        "http://snomed.info/sct" => (
            "snomed-ct-int",
            "http://snomed.info/sct/900000000000207008/version/20260101",
            "SNOMED CT International",
        ),
        _ => ("other", "2026", "External"),
    }
}

fn read_u16_le(buf: &[u8], off: usize) -> Result<u16> {
    let b: [u8; 2] = buf
        .get(off..off + 2)
        .ok_or_else(|| Error::Format("TPK2 truncated u16".into()))?
        .try_into()
        .unwrap();
    Ok(u16::from_le_bytes(b))
}

fn read_u32_le(buf: &[u8], off: usize) -> Result<u32> {
    let b: [u8; 4] = buf
        .get(off..off + 4)
        .ok_or_else(|| Error::Format("TPK2 truncated u32".into()))?
        .try_into()
        .unwrap();
    Ok(u32::from_le_bytes(b))
}

fn read_len_utf8<'a>(buf: &'a [u8], pos: &mut usize) -> Result<&'a str> {
    let len = read_uvarint(buf, pos)? as usize;
    let slice = buf
        .get(*pos..*pos + len)
        .ok_or_else(|| Error::Format("TPK2 truncated string".into()))?;
    *pos += len;
    std::str::from_utf8(slice).map_err(|_| Error::Format("TPK2 invalid UTF-8".into()))
}

fn parse_tpk2_to_vocab(
    data: &[u8],
    id: &str,
    default_version: Option<(&str, &str)>,
) -> Result<VocabObj> {
    if data.len() < 24 || &data[0..4] != b"TPK2" || data[4] != 2 {
        return Err(Error::Format("invalid TPK2 v2 binary".into()));
    }
    let block_size = read_u16_le(data, 6)? as usize;
    let system_count = read_u32_le(data, 8)? as usize;
    let systems_dir_off = read_u32_le(data, 16)? as usize;

    let mut systems = Vec::with_capacity(system_count);
    for sid in 0..system_count {
        let off = systems_dir_off + sid * 28;
        let uri_off = read_u32_le(data, off)? as usize;
        let uri_len = read_u16_le(data, off + 4)? as usize;
        let concept_count = read_u32_le(data, off + 12)? as usize;
        let block_count = read_u32_le(data, off + 16)? as usize;
        let block_offsets_off = read_u32_le(data, off + 20)? as usize;
        let block_data_off = read_u32_le(data, off + 24)? as usize;

        let uri = std::str::from_utf8(
            data.get(uri_off..uri_off + uri_len)
                .ok_or_else(|| Error::Format("TPK2 uri out of bounds".into()))?,
        )
        .map_err(|_| Error::Format("TPK2 invalid UTF-8 uri".into()))?
        .to_owned();

        let mut concepts = Vec::with_capacity(concept_count);
        for blk in 0..block_count {
            let entry_count = block_size.min(concept_count.saturating_sub(blk * block_size));
            let rel = read_u32_le(data, block_offsets_off + blk * 4)? as usize;
            let mut pos = block_data_off + rel;

            let mut codes = Vec::with_capacity(entry_count);
            let mut cur = Vec::<u8>::new();
            for _ in 0..entry_count {
                let shared = *data
                    .get(pos)
                    .ok_or_else(|| Error::Format("TPK2 EOF in code prefix".into()))?
                    as usize;
                pos += 1;
                let suf_len = read_uvarint(data, &mut pos)? as usize;
                let suf = data
                    .get(pos..pos + suf_len)
                    .ok_or_else(|| Error::Format("TPK2 code suffix out of bounds".into()))?;
                pos += suf_len;
                cur.truncate(shared);
                cur.extend_from_slice(suf);
                let code = std::str::from_utf8(&cur)
                    .map_err(|_| Error::Format("TPK2 invalid UTF-8 code".into()))?
                    .to_owned();
                codes.push(code);
            }

            for code in codes {
                let df = *data
                    .get(pos)
                    .ok_or_else(|| Error::Format("TPK2 EOF in display flag".into()))?;
                pos += 1;
                let (pt, fsn) = match df {
                    0 => (String::new(), None),
                    1 => (read_len_utf8(data, &mut pos)?.to_owned(), None),
                    2 => {
                        let pt = read_len_utf8(data, &mut pos)?.to_owned();
                        let fsn = read_len_utf8(data, &mut pos)?.to_owned();
                        (pt, Some(fsn))
                    }
                    3 => {
                        let pt = read_len_utf8(data, &mut pos)?.to_owned();
                        let suf = read_len_utf8(data, &mut pos)?;
                        let fsn = format!("{pt}{suf}");
                        (pt, Some(fsn))
                    }
                    _ => return Err(Error::Format(format!("unknown TPK2 display flag {df}"))),
                };
                concepts.push(VocabConcept { code, pt, fsn });
            }
        }
        let mut vs = VocabSystem::from_concepts(uri, concepts);
        if let Some((ver, ed)) = default_version {
            vs = vs.with_version(Some(ver.to_owned()), Some(ed.to_owned()));
        }
        systems.push(vs);
    }

    Ok(VocabObj {
        id: id.to_owned(),
        systems,
        ..Default::default()
    })
}

/// Decompress a Brotli-encoded `SpecDict` asset into raw dictionary bytes for `store.put_dict`.
pub fn load_spec_dict(dict_br_path: &Path) -> Result<Vec<u8>> {
    let raw_br = std::fs::read(dict_br_path)
        .map_err(|e| Error::Io(format!("read {}: {e}", dict_br_path.display())))?;
    brotli_decompress(&raw_br, &[])
}

fn extract_system_codes(vocab: &VocabObj, system_uri: &str) -> Result<Vec<String>> {
    for sys in &vocab.systems {
        if sys.uri == system_uri {
            return Ok(sys
                .decode_concepts()?
                .into_iter()
                .map(|c| c.code)
                .collect());
        }
    }
    Ok(Vec::new())
}

// ---------------------------------------------------------------------------
// 2. Domain 1: `ips` (HL7 IPS 2.0.1 + SHC2 IPS) & `ips_eu` Regional Overlay
// ---------------------------------------------------------------------------

const SHC2_PROF: &str = "https://lab.smarthealth.cards/StructureDefinition/";
const SHC2_IPS_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle";
const UV_IPS_PROF: &str = "http://hl7.org/fhir/uv/ips/StructureDefinition/";
const EU_EPS_PROF: &str = "http://hl7.eu/fhir/eps/StructureDefinition/";
const EU_BASE_PROF: &str = "http://hl7.eu/fhir/base/StructureDefinition/";

pub const SYS_IPS_ABSENT: &str = "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips";
pub const SYS_LOINC: &str = "http://loinc.org";
pub const SYS_SNOMED: &str = "http://snomed.info/sct";
pub const SYS_UCUM: &str = "http://unitsofmeasure.org";
pub const SYS_CVX: &str = "http://hl7.org/fhir/sid/cvx";
pub const SYS_ATC: &str = "http://www.whocc.no/atc";
pub const SYS_EDQM: &str = "http://standardterms.edqm.eu";
pub const SYS_RXNORM: &str = "http://www.nlm.nih.gov/research/umls/rxnorm";
pub const SYS_MDC: &str = "urn:iso:std:iso:11073:10101";
pub const SYS_ICD10: &str = "http://hl7.org/fhir/sid/icd-10-cm";
pub const SYS_HCPCS: &str = "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets";
pub const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
pub const SYS_COND_CAT: &str = "http://terminology.hl7.org/CodeSystem/condition-category";
pub const SYS_COND_CLIN: &str = "http://terminology.hl7.org/CodeSystem/condition-clinical";
pub const SYS_COND_VER: &str = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
pub const SYS_ALLERGY_CLIN: &str = "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
pub const SYS_ALLERGY_VER: &str =
    "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification";
pub const SYS_LIST_EMPTY: &str = "http://terminology.hl7.org/CodeSystem/list-empty-reason";
pub const SYS_CONSENT_SCOPE: &str = "http://terminology.hl7.org/CodeSystem/consentscope";
pub const SYS_OBS_VAL: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
pub const SYS_OBS_INTERP: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
pub const DAR_EXT_URL: &str = "http://hl7.org/fhir/StructureDefinition/data-absent-reason";

const IPS_ABSENT_CONCEPTS: &[(&str, &str)] = &[
    ("no-allergy-info", "No information about allergies"),
    ("no-device-info", "No information about device"),
    ("no-immunization-info", "No information about immunizations"),
    ("no-known-allergies", "No known allergies"),
    ("no-known-devices", "No known devices in use"),
    ("no-known-environmental-allergies", "No known environmental allergies"),
    ("no-known-food-allergies", "No known food allergies"),
    ("no-known-immunizations", "No known immunizations"),
    ("no-known-medication-allergies", "No known medication allergies"),
    ("no-known-medications", "No known medications"),
    ("no-known-problems", "No known problems"),
    ("no-known-procedures", "No known procedures"),
    ("no-medication-info", "No information about medications"),
    ("no-problem-info", "No information about current problems"),
    ("no-procedure-info", "No information about past history of procedures"),
];

const IPS_SECTIONS: &[(&str, &str, &str, Option<&str>)] = &[
    ("48765-2", "Allergies and adverse reactions Document", "Allergies and Intolerances", Some("allergies")),
    ("10160-0", "History of Medication use Narrative", "Medication List", Some("medications")),
    ("11450-4", "Problem list - Reported", "Problem List", Some("problems")),
    ("11369-6", "History of Immunization note", "Immunizations", None),
    ("47519-4", "History of Procedures Document", "History of Procedures", None),
    ("30954-2", "Relevant diagnostic tests/laboratory data note", "Diagnostic Results", None),
    ("8716-3", "Vital signs note", "Vital Signs", None),
    ("46264-8", "History of medical device use", "Medical Devices", None),
    ("29762-2", "Social history note", "Social History", None),
    ("10162-6", "History of pregnancies Narrative", "History of Pregnancy", None),
    ("42348-3", "Advance Healthcare Directives", "Advance Directives", None),
    ("104605-1", "Alert", "Alerts", None),
    ("47420-5", "Functional status assessment note", "Functional Status", None),
    ("11348-0", "History of Past illness note", "History of Past Illness", None),
    ("81338-6", "Patient Goals, preferences, and priorities for care experience", "Patient Story", None),
    ("18776-5", "Plan of care note", "Plan of Care", None),
];

/// Completes a Pack prior: every `any:{T}.{e}` presence key also seeds `p:{T}.{e}` (unless the
/// Pack sets it), so the same expectation applies to a single object of the type (which codes the
/// `p:` bit only) and, within a cohort, to "every object has it" (SPEC §3.4 `presence_p0`).
pub fn finish_prior(mut p: PriorObj) -> PriorObj {
    let mirrored: Vec<(String, u16)> = p.presence_p0.iter()
        .filter_map(|(k, &v)| k.strip_prefix("any:").map(|b| (format!("p:{b}"), v)))
        .filter(|(k, _)| !p.presence_p0.contains_key(k))
        .collect();
    p.presence_p0.extend(mirrored);
    p
}

pub fn u16_map(pairs: &[(&str, u16)]) -> BTreeMap<String, u16> {
    pairs.iter().map(|&(k, v)| (k.to_owned(), v)).collect()
}

pub fn s_vec(items: &[&str]) -> Vec<String> {
    items.iter().map(|&s| s.to_owned()).collect()
}

pub fn concepts_from_pairs(pairs: &[(&str, &str)]) -> Vec<VocabConcept> {
    pairs
        .iter()
        .map(|&(c, d)| VocabConcept {
            code: c.to_owned(),
            pt: d.to_owned(),
            fsn: None,
        })
        .collect()
}

pub fn coding_json(system: &str, code: &str, display: &str) -> Value {
    if display.is_empty() {
        json!({ "system": system, "code": code })
    } else {
        json!({ "system": system, "code": code, "display": display })
    }
}

pub fn cc_json(system: &str, code: &str, display: &str) -> Value {
    json!({ "coding": [coding_json(system, code, display)] })
}

pub fn cc_text_json(system: &str, code: &str, display: &str, text: &str) -> Value {
    json!({ "coding": [coding_json(system, code, display)], "text": text })
}

pub fn cat_json(system: &str, code: &str, display: &str) -> Value {
    json!([cc_json(system, code, display)])
}

fn build_ips_vocab_local() -> VocabObj {
    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_LOINC.into(),
        u16_map(&[
            // IPS Document & Sections
            ("60591-5", 4096), ("48765-2", 3072), ("10160-0", 3072), ("11450-4", 3072),
            ("11369-6", 2048), ("47519-4", 2048), ("30954-2", 2048), ("8716-3", 2048),
            ("46264-8", 1536), ("29762-2", 1536), ("10162-6", 1536), ("42348-3", 1536),
            ("104605-1", 1536), ("47420-5", 512), ("11348-0", 512), ("81338-6", 512), ("18776-5", 512),
            // FHIR R4 Vital Signs Panel
            ("85354-9", 2048), ("8480-6", 2048), ("8462-4", 2048), ("8867-4", 2048),
            ("9279-1", 1536), ("8310-5", 1536), ("2708-6", 1536), ("59408-5", 1536),
            ("8302-2", 1536), ("29463-7", 1536), ("39156-5", 1536), ("8287-5", 512),
            ("3150-0", 512), ("3151-8", 512),
            // IPS Social History & Pregnancy
            ("72166-2", 1536), ("74013-4", 1536), ("82810-3", 1536),
            ("11778-8", 1024), ("11779-6", 1024), ("11780-4", 1024),
            ("11636-8", 768), ("11637-6", 768), ("11638-4", 768), ("11639-2", 768),
            ("11640-0", 768), ("11612-9", 768), ("11613-7", 768), ("11614-5", 768), ("33065-4", 768),
            // Standard LOINC Top clinical lab panels (CBC, BMP/CMP, HbA1c, Lipids, TSH, Coag, UA)
            ("718-7", 1024), ("4544-3", 1024), ("6690-2", 1024), ("789-8", 1024), ("777-3", 1024),
            ("787-2", 768), ("785-6", 768), ("786-4", 768), ("788-0", 512), ("26464-8", 512),
            ("2345-7", 1024), ("2339-0", 1024), ("2160-0", 1024), ("3094-0", 1024), ("2951-2", 1024),
            ("2823-3", 1024), ("2075-0", 768), ("1963-8", 768), ("17861-6", 768), ("1742-6", 768),
            ("1920-8", 768), ("6768-6", 768), ("1975-2", 768), ("1751-7", 768), ("2885-2", 768),
            ("33914-3", 1024), ("62238-1", 1024), ("48642-3", 512), ("48643-1", 512),
            ("4548-4", 1024), ("17856-6", 768), ("59261-8", 512),
            ("2093-3", 1024), ("2085-9", 1024), ("2089-1", 1024), ("13457-7", 1024), ("2571-8", 1024),
            ("3016-3", 1024), ("3026-2", 768), ("3024-7", 768), ("6301-6", 768), ("5902-2", 768),
            ("1988-5", 768), ("30522-7", 512), ("10839-9", 512), ("6598-7", 512), ("33762-6", 512),
            ("14682-9", 768), ("14749-6", 768), ("14647-2", 768), ("14646-4", 768), ("14927-8", 768),
            ("2498-4", 512), ("2276-4", 512), ("2132-9", 512), ("1989-3", 512), ("5792-7", 512),
            ("5804-0", 512), ("882-1", 768), ("883-9", 768), ("10331-7", 768),
            ("11502-2", 512), ("26436-6", 512), ("18725-2", 512), ("24323-8", 512), ("58410-2", 512),
        ]),
    );
    hot_weights.insert(
        SYS_SNOMED.into(),
        u16_map(&[
            ("255604002", 2048), ("6736007", 2048), ("24484000", 2048),
            ("77386006", 1536), ("60001007", 1536), ("152231000119106", 1024),
            ("449868002", 1024), ("428041000124106", 1024), ("8517006", 1024),
            ("266919005", 1024), ("77176002", 1024), ("266927001", 1024),
            ("38341003", 1024), ("44054006", 1024), ("46635009", 768), ("195967001", 1024),
            ("49436004", 1024), ("13645005", 1024), ("55822004", 1024), ("84114007", 1024),
            ("53741008", 768), ("709044004", 768), ("40930008", 768), ("35489007", 768),
            ("197480006", 768), ("396275006", 768), ("235595009", 768), ("37796009", 768),
            ("59621000", 768), ("73211009", 768), ("22298006", 768), ("230690007", 768),
            ("414916001", 512), ("363346000", 512), ("254837009", 512), ("442311008", 512),
            ("91936005", 1024), ("387458008", 1024), ("762952008", 1024), ("111088007", 768),
            ("387406002", 768), ("764146007", 1024), ("372687004", 768),
            ("39579001", 1024), ("126485001", 1024), ("271807003", 1024), ("41291007", 768),
            ("4386001", 768), ("267036007", 768), ("422587007", 768), ("422400008", 768),
            ("26643006", 1536), ("47625008", 1024), ("34206005", 1024), ("78421000", 1024),
            ("18679011", 768), ("6064005", 768), ("385055001", 1024), ("385049006", 1024),
            ("80146002", 768), ("38102005", 768), ("232717009", 768), ("73761001", 768),
            ("14106009", 768), ("67270000", 768), ("118690002", 512), ("71388002", 512),
            ("10828004", 1024), ("260385009", 1024), ("260373001", 1024), ("260415000", 1024),
            ("17621005", 768), ("263654008", 768), ("52101004", 768), ("2667000", 768),
        ]),
    );
    hot_weights.insert(
        SYS_UCUM.into(),
        u16_map(&[
            ("mg", 4096), ("g", 2048), ("kg", 2048), ("cm", 2048), ("m", 1024),
            ("mm[Hg]", 3072), ("/min", 2048), ("%", 3072), ("Cel", 2048), ("[degF]", 1024),
            ("mg/dL", 2048), ("mmol/L", 2048), ("g/dL", 1536), ("g/L", 1536),
            ("10*3/uL", 1536), ("10*6/uL", 1024), ("10*9/L", 1536), ("10*12/L", 1024),
            ("U/L", 1536), ("mIU/L", 1024), ("mL/min/{1.73_m2}", 1536),
            ("ug", 1536), ("mL", 1536), ("L", 1024), ("IU", 1024), ("kg/m2", 1536),
            ("fL", 1024), ("pg", 1024), ("s", 1024), ("{ratio}", 768), ("umol/L", 1536),
            ("mmol/mol", 1024), ("ng/mL", 1024), ("ug/L", 1024), ("mEq/L", 1536),
            ("{tbl}", 1024), ("1", 1024), ("wk", 768), ("d", 1024), ("h", 768),
            ("mg/L", 1024), ("ng/L", 768), ("pmol/L", 768), ("mL/min", 768),
        ]),
    );
    hot_weights.insert(
        SYS_CVX.into(),
        u16_map(&[
            ("03", 1024), ("08", 1024), ("10", 1024), ("20", 1024), ("21", 1024),
            ("33", 1024), ("43", 1024), ("49", 1024), ("52", 1024), ("62", 1024),
            ("88", 1024), ("113", 1024), ("115", 1536), ("133", 1024), ("140", 1536),
            ("141", 1536), ("150", 1024), ("158", 1024), ("165", 1024), ("187", 1536),
            ("207", 2048), ("208", 2048), ("213", 1536), ("229", 1024), ("300", 1024),
            ("309", 1024), ("312", 1024),
        ]),
    );
    hot_weights.insert(
        SYS_OBS_CAT.into(),
        u16_map(&[("laboratory", 4096), ("vital-signs", 4096), ("imaging", 1024), ("social-history", 1024), ("exam", 1024)]),
    );
    hot_weights.insert(SYS_COND_CAT.into(), u16_map(&[("problem-list-item", 4096), ("encounter-diagnosis", 512)]));
    hot_weights.insert(SYS_COND_CLIN.into(), u16_map(&[("active", 4096), ("resolved", 1024), ("inactive", 512), ("remission", 512)]));
    hot_weights.insert(SYS_COND_VER.into(), u16_map(&[("confirmed", 4096), ("unconfirmed", 512), ("provisional", 512)]));
    hot_weights.insert(SYS_ALLERGY_CLIN.into(), u16_map(&[("active", 4096), ("resolved", 512), ("inactive", 512)]));
    hot_weights.insert(SYS_ALLERGY_VER.into(), u16_map(&[("confirmed", 4096), ("unconfirmed", 512), ("refuted", 256)]));
    hot_weights.insert(SYS_OBS_INTERP.into(), u16_map(&[("N", 4096), ("H", 2048), ("L", 2048), ("HH", 512), ("LL", 512), ("A", 1024)]));
    hot_weights.insert(SYS_LIST_EMPTY.into(), u16_map(&[("nilknown", 4096), ("unavailable", 1024), ("notasked", 512), ("closed", 256)]));
    hot_weights.insert(SYS_CONSENT_SCOPE.into(), u16_map(&[("adr", 4096)]));
    hot_weights.insert(SYS_OBS_VAL.into(), u16_map(&[("SUBSETTED", 4096)]));

    VocabObj {
        id: "ips-local-vocab-v1".into(),
        exact_uris: vec![
            SHC2_IPS_BUNDLE.into(),
            format!("{UV_IPS_PROF}Bundle-uv-ips"),
            format!("{UV_IPS_PROF}Composition-uv-ips"),
            format!("{UV_IPS_PROF}Patient-uv-ips"),
            format!("{UV_IPS_PROF}Organization-uv-ips"),
            format!("{UV_IPS_PROF}AllergyIntolerance-uv-ips"),
            format!("{UV_IPS_PROF}Condition-uv-ips"),
            format!("{UV_IPS_PROF}MedicationStatement-uv-ips"),
            format!("{UV_IPS_PROF}MedicationRequest-uv-ips"),
            format!("{UV_IPS_PROF}Medication-uv-ips"),
            format!("{UV_IPS_PROF}Immunization-uv-ips"),
            format!("{UV_IPS_PROF}Procedure-uv-ips"),
            format!("{UV_IPS_PROF}Device-uv-ips"),
            format!("{UV_IPS_PROF}DeviceUseStatement-uv-ips"),
            format!("{UV_IPS_PROF}Flag-alert-uv-ips"),
            format!("{UV_IPS_PROF}Observation-results-laboratory-pathology-uv-ips"),
            format!("{UV_IPS_PROF}Observation-results-radiology-uv-ips"),
            "http://hl7.org/fhir/StructureDefinition/vitalsigns".into(),
            SYS_IPS_ABSENT.into(),
            SYS_EDQM.into(),
            SYS_ATC.into(),
            SYS_CVX.into(),
            "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets".into(),
            "urn:ietf:rfc:3986".into(),
            "urn:ietf:rfc:9562".into(),
            DAR_EXT_URL.into(),
        ],
        url_prefixes: vec![
            format!("{SHC2_PROF}shc2-ips-"),
            UV_IPS_PROF.into(),
            EU_EPS_PROF.into(),
            EU_BASE_PROF.into(),
            "http://hl7.org/fhir/StructureDefinition/".into(),
        ],
        systems: vec![VocabSystem::from_concepts(
            SYS_IPS_ABSENT,
            concepts_from_pairs(IPS_ABSENT_CONCEPTS),
        )],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_ips_hot_ordinals(
    tho_vocab: &VocabObj,
    ips_vocabs: &[VocabObj],
    schema_prefixes: &[String],
) -> Result<BTreeMap<String, Vec<u32>>> {
    let compiled = CompiledVocab::compile(ips_vocabs, schema_prefixes, &BTreeMap::new())?;
    let mut out = BTreeMap::new();
    for &sys_uri in &[SYS_SNOMED, SYS_LOINC] {
        let codes = extract_system_codes(tho_vocab, sys_uri)?;
        if let Some(csys) = compiled.system(sys_uri) {
            let mut ords: Vec<u32> = codes
                .iter()
                .filter_map(|c| {
                    csys.lookup(c)
                        .and_then(|(si, lo, _)| csys.global_ordinal(si, lo))
                })
                .collect();
            ords.sort_unstable();
            ords.dedup();
            if !ords.is_empty() {
                out.insert(sys_uri.to_owned(), ords);
            }
        }
    }
    Ok(out)
}

fn build_ips_prior(hot_ordinals: BTreeMap<String, Vec<u32>>) -> PriorObj {
    let mut presence_p0 = u16_map(&[
        ("p:Bundle.entry", 1024),
        ("any:Bundle.entry.resource", 1024),
        ("p:Bundle.identifier", 8192),
        ("any:Composition.date", 2048),
        ("any:Composition.section", 2048),
        ("any:Composition.section.code", 2048),
        ("any:Composition.section.entry", 4096),
        ("any:Patient.name", 2048),
        ("any:Patient.gender", 4096),
        ("any:Patient.birthDate", 4096),
        ("any:HumanName.family", 4096),
        ("any:HumanName.given", 4096),
        ("any:Organization.name", 2048),
        ("any:AllergyIntolerance.code", 2048),
        ("any:Condition.code", 2048),
        ("any:Medication.code", 2048),
        ("any:MedicationStatement.medication", 2048),
        ("any:MedicationRequest.medication", 2048),
        ("any:Immunization.vaccineCode", 2048),
        ("any:Immunization.occurrence", 2048),
        ("any:Procedure.code", 2048),
        ("any:Observation.code", 2048),
        ("any:Observation.category", 4096),
        ("any:Observation.effective", 4096),
        ("any:Observation.value", 8192),
        ("any:Device.type", 2048),
        ("any:Consent.category", 2048),
        ("any:Flag.code", 2048),
        ("any:CodeableConcept.coding", 2048),
        ("any:Coding.system", 2048),
        ("any:Coding.code", 2048),
        ("any:Coding.display", 4096),
        ("any:Quantity.value", 2048),
        ("any:Quantity.unit", 4096),
        ("any:Quantity.system", 4096),
        ("any:Quantity.code", 4096),
        ("any:Reference.reference", 2048),
    ]);

    let closed_zero: &[(&str, &[&str])] = &[
        ("Bundle", &["total", "link", "signature"]),
        ("Bundle.entry", &["link", "search", "request", "response"]),
        ("Composition", &["category", "encounter", "confidentiality", "attester", "relatesTo", "event"]),
        ("Composition.section", &["author", "focus", "mode", "orderedBy", "section"]),
        ("Patient", &["active", "deceased", "maritalStatus", "multipleBirth", "photo", "contact", "communication", "generalPractitioner", "managingOrganization", "link"]),
        ("Organization", &["active", "type", "alias", "partOf", "contact", "endpoint"]),
        ("AllergyIntolerance", &["encounter", "recorder", "asserter", "lastOccurrence"]),
        ("AllergyIntolerance.reaction", &["substance", "description", "onset", "exposureRoute", "note"]),
        ("Condition", &["bodySite", "encounter", "recorder", "asserter", "stage", "evidence"]),
        ("Medication", &["status", "manufacturer", "amount", "ingredient", "batch"]),
        ("MedicationStatement", &["basedOn", "partOf", "statusReason", "category", "context", "dateAsserted", "informationSource", "derivedFrom", "reasonCode", "reasonReference"]),
        ("MedicationRequest", &["statusReason", "category", "priority", "doNotPerform", "reported", "encounter", "supportingInformation", "requester", "performer", "performerType", "recorder", "reasonCode", "reasonReference", "instantiatesCanonical", "instantiatesUri", "basedOn", "groupIdentifier", "courseOfTherapyType", "insurance", "dispenseRequest", "substitution", "priorPrescription", "detectedIssue", "eventHistory"]),
        ("Immunization", &["statusReason", "encounter", "recorded", "primarySource", "reportOrigin", "location", "manufacturer", "expirationDate", "site", "route", "doseQuantity", "performer", "reasonCode", "reasonReference", "isSubpotent", "subpotentReason", "education", "programEligibility", "fundingSource", "reaction", "protocolApplied"]),
        ("Procedure", &["instantiatesCanonical", "instantiatesUri", "basedOn", "partOf", "statusReason", "category", "encounter", "recorder", "asserter", "performer", "location", "reasonCode", "reasonReference", "bodySite", "outcome", "report", "complication", "complicationDetail", "followUp", "focalDevice", "usedReference", "usedCode"]),
        ("Observation", &["basedOn", "partOf", "focus", "encounter", "issued", "dataAbsentReason", "bodySite", "method", "specimen", "device", "derivedFrom"]),
        ("Observation.component", &["dataAbsentReason", "referenceRange"]),
        ("Observation.referenceRange", &["type", "appliesTo", "age"]),
        ("Device", &["definition", "udiCarrier", "status", "statusReason", "distinctIdentifier", "manufacturer", "manufactureDate", "expirationDate", "lotNumber", "serialNumber", "deviceName", "modelNumber", "partNumber", "specialization", "version", "property", "owner", "contact", "location", "url", "note", "safety", "parent"]),
        ("DeviceUseStatement", &["basedOn", "derivedFrom", "recordedOn", "source", "reasonCode", "reasonReference", "bodySite"]),
        ("Consent", &["performer", "organization", "source", "verification"]),
        ("Flag", &["category", "encounter", "author"]),
        ("Coding", &["version", "userSelected"]),
        ("Reference", &["type", "identifier", "display"]),
        ("HumanName", &["prefix", "suffix", "period"]),
        ("Meta", &["versionId", "lastUpdated", "source", "security"]),
        ("Dosage", &["sequence", "additionalInstruction", "patientInstruction", "timing", "site", "method", "maxDosePerPeriod", "maxDosePerAdministration", "maxDosePerLifetime"]),
        ("Annotation", &["author", "time"]),
    ];
    for &(td, els) in closed_zero {
        for &el in els {
            // The card's Bundle is one object: only its `p:` bit is ever coded.
            presence_p0.insert(format!("{}:{td}.{el}", if td == "Bundle" { "p" } else { "any" }), 61440);
        }
    }

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("document", 64), ("collection", 8)]));
    enum_weights.insert("Composition.status".into(), u16_map(&[("final", 64), ("preliminary", 4), ("amended", 4)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64), ("preliminary", 4), ("amended", 4), ("corrected", 4)]));
    enum_weights.insert("MedicationStatement.status".into(), u16_map(&[("active", 64), ("completed", 16), ("stopped", 8), ("intended", 4), ("on-hold", 4), ("unknown", 4), ("not-taken", 4)]));
    enum_weights.insert("MedicationRequest.status".into(), u16_map(&[("active", 64), ("completed", 16), ("stopped", 8), ("on-hold", 4), ("unknown", 4)]));
    enum_weights.insert("MedicationRequest.intent".into(), u16_map(&[("order", 64), ("plan", 8), ("instance-order", 4)]));
    enum_weights.insert("Immunization.status".into(), u16_map(&[("completed", 64), ("not-done", 4)]));
    enum_weights.insert("Procedure.status".into(), u16_map(&[("completed", 64), ("in-progress", 4), ("not-done", 4), ("unknown", 4)]));
    enum_weights.insert("DeviceUseStatement.status".into(), u16_map(&[("active", 64), ("completed", 16), ("stopped", 4)]));
    enum_weights.insert("Consent.status".into(), u16_map(&[("active", 64), ("draft", 4), ("inactive", 4)]));
    enum_weights.insert("Flag.status".into(), u16_map(&[("active", 64), ("inactive", 4)]));
    enum_weights.insert("Patient.gender".into(), u16_map(&[("female", 32), ("male", 32), ("other", 4), ("unknown", 4)]));
    enum_weights.insert("AllergyIntolerance.type".into(), u16_map(&[("allergy", 48), ("intolerance", 16)]));
    enum_weights.insert("AllergyIntolerance.criticality".into(), u16_map(&[("high", 32), ("low", 24), ("unable-to-assess", 8)]));
    enum_weights.insert("AllergyIntolerance.reaction.severity".into(), u16_map(&[("mild", 24), ("moderate", 24), ("severe", 16)]));
    enum_weights.insert("Narrative.status".into(), u16_map(&[("generated", 64), ("additional", 8), ("extensions", 4)]));

    let text_dict = [
        "International Patient Summary",
        "Patient summary Document",
        "Allergies and Intolerances",
        "Allergies and adverse reactions Document",
        "Medication List",
        "History of Medication use Narrative",
        "Problem List",
        "Problem list - Reported",
        "Immunizations",
        "History of Immunization note",
        "History of Procedures",
        "History of Procedures Document",
        "Diagnostic Results",
        "Relevant diagnostic tests/laboratory data note",
        "Vital Signs",
        "Vital signs note",
        "Medical Devices",
        "History of medical device use",
        "Social History",
        "Social history note",
        "History of Pregnancy",
        "History of pregnancies Narrative",
        "Advance Directives",
        "Advance Healthcare Directives",
        "Alerts",
        "Problem List Item",
        "Advanced Care Directive",
        "<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>",
        "</li><li>",
        "</li></ul></div>",
        "<div xmlns=\"http://www.w3.org/1999/xhtml\">No known allergies</div>",
        "<div xmlns=\"http://www.w3.org/1999/xhtml\">No known medications</div>",
        "<div xmlns=\"http://www.w3.org/1999/xhtml\">No known problems</div>",
        UV_IPS_PROF,
        "https://lab.smarthealth.cards/StructureDefinition/shc2-ips-",
        DAR_EXT_URL,
        "urn:ietf:rfc:3986",
        "urn:uuid:",
    ]
    .join("\n")
        + "\n";

    PriorObj {
        id: "ips-prior-v1".into(),
        presence_p0,
        enum_weights,
        hot_ordinals,
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_ips_tables() -> TableObj {
    let mut sections_tbl = BTreeMap::new();
    let mut sec_order = Vec::new();
    for &(code, display, title, empty_plural) in IPS_SECTIONS {
        let mut row = json!({ "code": code, "display": display, "title": title });
        if let Some(ep) = empty_plural {
            row["empty_plural"] = json!(ep);
        }
        sections_tbl.insert(code.to_owned(), row);
        sec_order.push(code.to_owned());
    }

    let mut absent_tbl = BTreeMap::new();
    let mut absent_order = Vec::new();
    for &(code, display) in IPS_ABSENT_CONCEPTS {
        absent_tbl.insert(code.to_owned(), json!({ "code": code, "display": display }));
        absent_order.push(code.to_owned());
    }

    let std_ccs_spec: &[(&str, &str, &str, &str)] = &[
        ("comp_type", SYS_LOINC, "60591-5", "Patient summary Document"),
        ("cond_prob", SYS_COND_CAT, "problem-list-item", "Problem List Item"),
        ("obs_lab", SYS_OBS_CAT, "laboratory", "Laboratory"),
        ("obs_img", SYS_OBS_CAT, "imaging", "Imaging"),
        ("obs_vs", SYS_OBS_CAT, "vital-signs", "Vital Signs"),
        ("obs_sh", SYS_OBS_CAT, "social-history", "Social History"),
        ("obs_exam", SYS_OBS_CAT, "exam", "Exam"),
        ("consent_adr", SYS_CONSENT_SCOPE, "adr", "Advanced Care Directive"),
        ("allergy_active", SYS_ALLERGY_CLIN, "active", "Active"),
        ("allergy_resolved", SYS_ALLERGY_CLIN, "resolved", "Resolved"),
        ("allergy_inactive", SYS_ALLERGY_CLIN, "inactive", "Inactive"),
        ("allergy_confirmed", SYS_ALLERGY_VER, "confirmed", "Confirmed"),
        ("allergy_unconfirmed", SYS_ALLERGY_VER, "unconfirmed", "Unconfirmed"),
        ("cond_active", SYS_COND_CLIN, "active", "Active"),
        ("cond_resolved", SYS_COND_CLIN, "resolved", "Resolved"),
        ("cond_inactive", SYS_COND_CLIN, "inactive", "Inactive"),
        ("cond_remission", SYS_COND_CLIN, "remission", "Remission"),
        ("cond_confirmed", SYS_COND_VER, "confirmed", "Confirmed"),
        ("cond_unconfirmed", SYS_COND_VER, "unconfirmed", "Unconfirmed"),
        ("cond_provisional", SYS_COND_VER, "provisional", "Provisional"),
        ("empty_nilknown", SYS_LIST_EMPTY, "nilknown", "Nil Known"),
        ("empty_unavailable", SYS_LIST_EMPTY, "unavailable", "Unavailable"),
        ("empty_notasked", SYS_LIST_EMPTY, "notasked", "Not Asked"),
        ("empty_closed", SYS_LIST_EMPTY, "closed", "Closed"),
        ("interp_N", SYS_OBS_INTERP, "N", "Normal"),
        ("interp_H", SYS_OBS_INTERP, "H", "High"),
        ("interp_L", SYS_OBS_INTERP, "L", "Low"),
        ("interp_HH", SYS_OBS_INTERP, "HH", "Critical high"),
        ("interp_LL", SYS_OBS_INTERP, "LL", "Critical low"),
        ("interp_A", SYS_OBS_INTERP, "A", "Abnormal"),
        ("sev_mild", SYS_SNOMED, "255604002", "Mild"),
        ("sev_mod", SYS_SNOMED, "6736007", "Moderate severity"),
        ("sev_sev", SYS_SNOMED, "24484000", "Severe"),
    ];
    let mut std_ccs = BTreeMap::new();
    let mut std_cc_order = Vec::new();
    for &(k, sys, code, disp) in std_ccs_spec {
        std_ccs.insert(
            k.to_owned(),
            json!({ "system": sys, "code": code, "display": disp }),
        );
        std_cc_order.push(k.to_owned());
    }

    let mut std_codings = BTreeMap::new();
    std_codings.insert(
        "subsetted".into(),
        json!({ "system": SYS_OBS_VAL, "code": "SUBSETTED", "display": "subsetted" }),
    );

    let mut tables = BTreeMap::new();
    tables.insert("ips_sections".into(), sections_tbl);
    tables.insert("ips_absent_unknown".into(), absent_tbl);
    tables.insert("ips_standard_ccs".into(), std_ccs);
    tables.insert("ips_standard_codings".into(), std_codings);

    TableObj {
        id: "ips-tables-v1".into(),
        tables,
        table_rules: vec![
            TableRule {
                id: "ips_standard_cc_rule".into(),
                target_type: "CodeableConcept".into(),
                table: "ips_standard_ccs".into(),
                key_order: std_cc_order,
                template: json!({
                    "coding": [{ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }]
                }),
            },
            TableRule {
                id: "ips_section_cc_rule".into(),
                target_type: "CodeableConcept".into(),
                table: "ips_sections".into(),
                key_order: sec_order,
                template: json!({
                    "coding": [{ "system": SYS_LOINC, "code": "{{code}}", "display": "{{display}}" }]
                }),
            },
            TableRule {
                id: "ips_absent_cc_rule".into(),
                target_type: "CodeableConcept".into(),
                table: "ips_absent_unknown".into(),
                key_order: absent_order,
                template: json!({
                    "coding": [{ "system": SYS_IPS_ABSENT, "code": "{{code}}", "display": "{{display}}" }]
                }),
            },
            TableRule {
                id: "ips_subsetted_coding_rule".into(),
                target_type: "Coding".into(),
                table: "ips_standard_codings".into(),
                key_order: vec!["subsetted".into()],
                template: json!({ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }),
            },
        ],
    }
}

fn ips_section_templates(count: usize) -> BTreeMap<String, Value> {
    let sections: Vec<Value> = IPS_SECTIONS
        .iter()
        .take(count)
        .map(|&(code, display, title, empty_noun)| {
            let mut m = json!({ "code": code, "display": display, "title": title });
            if let Some(n) = empty_noun {
                m["emptyNoun"] = json!(n);
            }
            m
        })
        .collect();
    let mut out = BTreeMap::new();
    out.insert("system".into(), json!(SYS_LOINC));
    out.insert(
        "emptyTextPrefixByCode".into(),
        json!({
            "nilknown": "No known ",
            "unavailable": "Information unavailable: ",
            "notasked": "Not asked: ",
            "closed": "List closed: ",
        }),
    );
    out.insert("sections".into(), Value::Array(sections));
    out
}

fn ips_roles() -> BTreeMap<String, RoleDef> {
    let mut roles = BTreeMap::new();
    roles.insert(
        "composition".into(),
        RoleDef {
            resource_type: "Composition".into(),
        },
    );
    roles.insert(
        "patient".into(),
        RoleDef {
            resource_type: "Patient".into(),
        },
    );
    roles.insert(
        "author".into(),
        RoleDef {
            resource_type: "Organization".into(),
        },
    );
    roles
}

/// The structural open-world twin of a closed profile (SPEC §3.6.1): matches always, and predicts
/// nothing that only the lab's own exports carry — no Bundle or resource `meta.profile`, no
/// template `meta`, no rule or layer chosen by `meta.profile`.
pub fn open_world_profile(closed: &ViewProfile, id: &str) -> ViewProfile {
    let mut p = closed.clone();
    p.id = id.into();
    p.match_rule = MatchRule { always: true, ..Default::default() };
    p.bundle_defaults.remove("metaProfile");
    p.resource_rules.retain(|r| r.selector.profile.is_none());
    for r in &mut p.resource_rules { r.default_meta_profile = None; r.slice_defaults.remove("meta"); }
    let drop_meta = |t: &mut Value| { if let Some(m) = t.as_object_mut() { m.remove("meta"); } };
    for it in &mut p.indexed_tables {
        it.layers.retain(|l| l.selector.profile.is_none());
        for l in &mut it.layers { drop_meta(&mut l.template); }
    }
    for cv in &mut p.companion_views { drop_meta(&mut cv.template); }
    p
}

pub fn rt_rule(
    rt: &str,
    when: BTreeMap<String, Value>,
    profile: Option<String>,
    defaults: Vec<(&str, Value)>,
) -> ResourceRule {
    ResourceRule {
        selector: Selector {
            resource_type: Some(rt.to_owned()),
            when,
            ..Default::default()
        },
        default_meta_profile: profile,
        defaults: defaults.into_iter().map(|(k, v)| (k.to_owned(), v)).collect(),
        ..Default::default()
    }
}

pub fn when_eq(pairs: &[(&str, Value)]) -> BTreeMap<String, Value> {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), v.clone())).collect()
}

fn build_ips_view() -> ViewDef {
    let comp_type = json!({
        "coding": [{ "system": SYS_LOINC, "code": "60591-5", "display": "Patient summary Document" }]
    });
    let cond_cat_prob = json!([{
        "coding": [{ "system": SYS_COND_CAT, "code": "problem-list-item", "display": "Problem List Item" }]
    }]);
    let consent_scope_adr = json!({
        "coding": [{ "system": SYS_CONSENT_SCOPE, "code": "adr", "display": "Advanced Care Directive" }]
    });
    let dar_performer = json!([{
        "extension": [{ "url": DAR_EXT_URL, "valueCode": "unknown" }]
    }]);

    let mut shc2_bundle_defaults = BTreeMap::new();
    shc2_bundle_defaults.insert("type".into(), json!("document"));
    shc2_bundle_defaults.insert("metaProfile".into(), json!(SHC2_IPS_BUNDLE));
    shc2_bundle_defaults.insert("timestampCopyFrom".into(), json!({ "role": "composition", "path": "date" }));

    let shc2_ips_closed = ViewProfile {
        id: "shc2-ips-closed-v1".into(),
        match_rule: MatchRule {
            bundle_profile: Some(SHC2_IPS_BUNDLE.into()),
            ..Default::default()
        },
        roles: ips_roles(),
        section_templates: ips_section_templates(12),
        bundle_defaults: shc2_bundle_defaults,
        resource_rules: vec![
            rt_rule("Composition", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-composition")), vec![
                ("status", json!("final")),
                ("type", comp_type.clone()),
                ("subject", json!({ "$ref": "patient" })),
                ("author", json!([{ "$ref": "author" }])),
                ("title", json!("International Patient Summary")),
                ("custodian", json!({ "$ref": "author" })),
            ]),
            rt_rule("Patient", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-patient")), vec![]),
            rt_rule("Organization", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-organization")), vec![]),
            rt_rule("AllergyIntolerance", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-allergy-intolerance")), vec![
                ("patient", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Condition", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-condition")), vec![
                ("category", cond_cat_prob),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Medication", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-medication")), vec![]),
            rt_rule("MedicationStatement", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-medication-statement")), vec![
                ("status", json!("active")),
                ("medicationReference", json!({ "$nextOfType": "Medication" })),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("MedicationRequest", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-medication-request")), vec![
                ("status", json!("active")),
                ("intent", json!("order")),
                ("medicationReference", json!({ "$nextOfType": "Medication" })),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Immunization", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-immunization")), vec![
                ("status", json!("completed")),
                ("patient", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Procedure", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-procedure")), vec![
                ("status", json!("completed")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Device", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-device")), vec![
                ("patient", json!({ "$ref": "patient" })),
            ]),
            rt_rule("DeviceUseStatement", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-device-use-statement")), vec![
                ("status", json!("active")),
                ("subject", json!({ "$ref": "patient" })),
                ("device", json!({ "$nextOfType": "Device" })),
            ]),
            rt_rule("Consent", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-consent")), vec![
                ("status", json!("active")),
                ("scope", consent_scope_adr),
                ("patient", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Flag", BTreeMap::new(), Some(format!("{SHC2_PROF}shc2-ips-flag")), vec![
                ("status", json!("active")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", when_eq(&[("category", json!("laboratory"))]), Some(format!("{SHC2_PROF}shc2-ips-observation-lab")), vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
                ("performer", dar_performer.clone()),
            ]),
            rt_rule("Observation", when_eq(&[("category", json!("imaging"))]), Some(format!("{SHC2_PROF}shc2-ips-observation-radiology")), vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
                ("performer", dar_performer),
            ]),
            rt_rule("Observation", when_eq(&[("category", json!("vital-signs"))]), Some(format!("{SHC2_PROF}shc2-ips-observation-vital-sign")), vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", when_eq(&[("category", json!("social-history")), ("code", json!("74013-4"))]), Some(format!("{SHC2_PROF}shc2-ips-observation-alcohol-use")), vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", when_eq(&[("category", json!("social-history"))]), Some(format!("{SHC2_PROF}shc2-ips-observation-tobacco-use")), vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", when_eq(&[("code", json!({ "$in": ["11778-8", "11779-6", "11780-4"] }))]), Some(format!("{SHC2_PROF}shc2-ips-observation-pregnancy-edd")), vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", when_eq(&[("code", json!({ "$in": ["11636-8", "11637-6", "11638-4", "11639-2", "11640-0", "11612-9", "11613-7", "11614-5", "33065-4"] }))]), Some(format!("{SHC2_PROF}shc2-ips-observation-pregnancy-outcome")), vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", when_eq(&[("code", json!("82810-3"))]), Some(format!("{SHC2_PROF}shc2-ips-observation-pregnancy-status")), vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("Observation", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("subject", json!({ "$ref": "patient" })),
            ]),
        ],
        ..Default::default()
    };

    let mut ow_bundle_defaults = BTreeMap::new();
    ow_bundle_defaults.insert("type".into(), json!("document"));
    ow_bundle_defaults.insert("timestampCopyFrom".into(), json!({ "role": "composition", "path": "date" }));

    let open_world_ips = ViewProfile {
        id: "hl7-ips-open-world-v1".into(),
        match_rule: MatchRule { always: true, ..Default::default() },
        roles: ips_roles(),
        section_templates: ips_section_templates(16),
        bundle_defaults: ow_bundle_defaults,
        resource_rules: vec![
            rt_rule("Composition", BTreeMap::new(), None, vec![
                ("status", json!("final")),
                ("type", comp_type),
                ("subject", json!({ "$ref": "patient" })),
            ]),
            rt_rule("AllergyIntolerance", BTreeMap::new(), None, vec![("patient", json!({ "$ref": "patient" }))]),
            rt_rule("Condition", BTreeMap::new(), None, vec![("subject", json!({ "$ref": "patient" }))]),
            rt_rule("MedicationStatement", BTreeMap::new(), None, vec![("status", json!("active")), ("subject", json!({ "$ref": "patient" }))]),
            rt_rule("MedicationRequest", BTreeMap::new(), None, vec![("status", json!("active")), ("intent", json!("order")), ("subject", json!({ "$ref": "patient" }))]),
            rt_rule("Immunization", BTreeMap::new(), None, vec![("status", json!("completed")), ("patient", json!({ "$ref": "patient" }))]),
            rt_rule("Procedure", BTreeMap::new(), None, vec![("status", json!("completed")), ("subject", json!({ "$ref": "patient" }))]),
            rt_rule("Observation", BTreeMap::new(), None, vec![("status", json!("final")), ("subject", json!({ "$ref": "patient" }))]),
            rt_rule("DeviceUseStatement", BTreeMap::new(), None, vec![("status", json!("active")), ("subject", json!({ "$ref": "patient" }))]),
            rt_rule("Consent", BTreeMap::new(), None, vec![("status", json!("active")), ("patient", json!({ "$ref": "patient" }))]),
            rt_rule("Flag", BTreeMap::new(), None, vec![("status", json!("active")), ("subject", json!({ "$ref": "patient" }))]),
        ],
        ..Default::default()
    };

    ViewDef {
        id: "ips-view-v1".into(),
        profiles: vec![shc2_ips_closed, open_world_ips],
    }
}

fn build_eu_nordic_vocab() -> VocabObj {
    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(
        SYS_ATC.into(),
        u16_map(&[
            ("A10BA02", 2048), ("C10AA05", 2048), ("C10AA01", 1536), ("C09AA05", 1536),
            ("C09AA02", 1536), ("C09CA01", 1536), ("C08CA01", 1536), ("C07AB02", 1536),
            ("C07AB07", 1536), ("B01AC06", 2048), ("B01AF02", 1536), ("A02BC01", 1536),
            ("H03AA01", 1536), ("R03AC02", 1536), ("N02BE01", 2048), ("M01AE01", 1536),
            ("J01CA04", 1536),
        ]),
    );
    hot_weights.insert(
        SYS_EDQM.into(),
        u16_map(&[
            ("10219000", 2048), ("10221000", 2048), ("10210000", 1536), ("11201000", 1536),
            ("20053000", 2048), ("20045000", 1536), ("20066000", 1536), ("20020000", 1536),
        ]),
    );
    VocabObj {
        id: "eu-nordic-ips-overlay-vocab-v1".into(),
        exact_uris: vec![
            format!("{EU_EPS_PROF}bundle-eu-eps"),
            format!("{EU_EPS_PROF}composition-eu-eps"),
            format!("{EU_EPS_PROF}patient-eu-eps"),
            format!("{EU_EPS_PROF}allergyIntolerance-eu-eps"),
            format!("{EU_EPS_PROF}condition-eu-eps"),
            format!("{EU_EPS_PROF}medicationStatement-eu-eps"),
            format!("{EU_EPS_PROF}medicationRequest-eu-eps"),
            format!("{EU_EPS_PROF}medication-eu-eps"),
            format!("{EU_EPS_PROF}immunization-eu-eps"),
            format!("{EU_EPS_PROF}procedure-eu-eps"),
            "https://spor.ema.europa.eu/v1/lists/200000000004".into(),
            "urn:oid:1.2.208.176.1.2".into(),
            "urn:oid:1.2.752.129.2.1.3.1".into(),
            "urn:oid:2.16.578.1.12.4.1.4.1".into(),
            "urn:oid:1.2.246.21".into(),
        ],
        url_prefixes: s_vec(&[
            EU_EPS_PROF,
            EU_BASE_PROF,
            "https://spor.ema.europa.eu/",
            "http://hl7.dk/fhir/core/StructureDefinition/",
            "http://hl7.se/fhir/ig/base/StructureDefinition/",
            "http://hl7.no/fhir/StructureDefinition/",
            "https://hl7.fi/fhir/finnish-base-profiles/StructureDefinition/",
        ]),
        systems: Vec::new(),
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_eu_nordic_prior() -> PriorObj {
    let text_dict = [
        "European Patient Summary",
        "MyHealth@EU",
        EU_EPS_PROF,
        EU_BASE_PROF,
        SYS_EDQM,
        SYS_ATC,
        "urn:oid:1.2.208.176.1.2",
        "urn:oid:1.2.752.129.2.1.3.1",
        "urn:oid:2.16.578.1.12.4.1.4.1",
    ]
    .join("\n")
        + "\n";
    PriorObj {
        id: "eu-nordic-ips-overlay-prior-v1".into(),
        text_dict_chunks: vec![text_dict],
        ..Default::default()
    }
}

fn build_eu_nordic_tables() -> TableObj {
    let mut eu_profs = BTreeMap::new();
    for &(rt, slug) in &[
        ("Bundle", "bundle-eu-eps"),
        ("Composition", "composition-eu-eps"),
        ("Patient", "patient-eu-eps"),
        ("AllergyIntolerance", "allergyIntolerance-eu-eps"),
        ("Condition", "condition-eu-eps"),
        ("MedicationStatement", "medicationStatement-eu-eps"),
        ("MedicationRequest", "medicationRequest-eu-eps"),
        ("Medication", "medication-eu-eps"),
        ("Immunization", "immunization-eu-eps"),
        ("Procedure", "procedure-eu-eps"),
    ] {
        eu_profs.insert(rt.to_owned(), json!(format!("{EU_EPS_PROF}{slug}")));
    }
    let mut tables = BTreeMap::new();
    tables.insert("eu_eps_profiles".into(), eu_profs);
    TableObj {
        id: "eu-nordic-ips-overlay-tables-v1".into(),
        tables,
        table_rules: Vec::new(),
    }
}

fn build_eu_nordic_view() -> ViewDef {
    let comp_type = json!({
        "coding": [{ "system": SYS_LOINC, "code": "60591-5", "display": "Patient summary Document" }]
    });
    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("document"));
    bundle_defaults.insert("metaProfile".into(), json!(format!("{EU_EPS_PROF}bundle-eu-eps")));
    bundle_defaults.insert("timestampCopyFrom".into(), json!({ "role": "composition", "path": "date" }));

    ViewDef {
        id: "eu-nordic-ips-overlay-view-v1".into(),
        profiles: vec![ViewProfile {
            id: "eu-eps-nordic-v1".into(),
            match_rule: MatchRule {
                bundle_profile: Some(format!("{EU_EPS_PROF}bundle-eu-eps")),
                ..Default::default()
            },
            roles: ips_roles(),
            section_templates: ips_section_templates(16),
            bundle_defaults,
            resource_rules: vec![
                rt_rule("Composition", BTreeMap::new(), Some(format!("{EU_EPS_PROF}composition-eu-eps")), vec![
                    ("status", json!("final")),
                    ("type", comp_type),
                    ("subject", json!({ "$ref": "patient" })),
                ]),
                rt_rule("Patient", BTreeMap::new(), Some(format!("{EU_EPS_PROF}patient-eu-eps")), vec![]),
                rt_rule("AllergyIntolerance", BTreeMap::new(), Some(format!("{EU_EPS_PROF}allergyIntolerance-eu-eps")), vec![("patient", json!({ "$ref": "patient" }))]),
                rt_rule("Condition", BTreeMap::new(), Some(format!("{EU_EPS_PROF}condition-eu-eps")), vec![("subject", json!({ "$ref": "patient" }))]),
                rt_rule("Medication", BTreeMap::new(), Some(format!("{EU_EPS_PROF}medication-eu-eps")), vec![]),
                rt_rule("MedicationStatement", BTreeMap::new(), Some(format!("{EU_EPS_PROF}medicationStatement-eu-eps")), vec![("status", json!("active")), ("subject", json!({ "$ref": "patient" }))]),
                rt_rule("MedicationRequest", BTreeMap::new(), Some(format!("{EU_EPS_PROF}medicationRequest-eu-eps")), vec![("status", json!("active")), ("intent", json!("order")), ("subject", json!({ "$ref": "patient" }))]),
                rt_rule("Immunization", BTreeMap::new(), Some(format!("{EU_EPS_PROF}immunization-eu-eps")), vec![("status", json!("completed")), ("patient", json!({ "$ref": "patient" }))]),
                rt_rule("Procedure", BTreeMap::new(), Some(format!("{EU_EPS_PROF}procedure-eu-eps")), vec![("status", json!("completed")), ("subject", json!({ "$ref": "patient" }))]),
                rt_rule("Observation", BTreeMap::new(), None, vec![("status", json!("final")), ("subject", json!({ "$ref": "patient" }))]),
            ],
            ..Default::default()
        }],
    }
}

// ---------------------------------------------------------------------------
// 3. Domain 2: `dental-chart` (Adult 32-Tooth Perio & Restorative)
// ---------------------------------------------------------------------------

const PROF_DENTAL_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle";
const PROF_DENTAL_PATIENT: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-patient";
const PROF_DENTAL_PRAC: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-practitioner";
const PROF_DENTAL_SUMMARY: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary";
const PROF_DENTAL_STATUS: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-tooth-status";
const PROF_DENTAL_PERIO: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio";
const PROF_DENTAL_CARIES: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-caries";
const PROF_DENTAL_REST: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-restoration";

const CS_DENTAL: &str = "https://lab.smarthealth.cards/CodeSystem/dental-chart";
const CS_PROVENANCE: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
const CS_EX_TOOTH: &str = "http://terminology.hl7.org/CodeSystem/ex-tooth";
const CS_ADA_UNIV: &str = "http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem";
const CS_ADA_CDT: &str = "http://www.ada.org/cdt";
const DISP_DENTAL_DERIVED: &str = "Computed by the sender's software from charted tooth findings";

// Official 32 Permanent Adult Dentition Metadata: (universal, fdi, sctid)
// Source: ISO 3950 (FDI), ADA Universal Numbering System, SNOMED CT permanent tooth structures
const TEETH_META: &[(u8, u8, u64)] = &[
    (1, 18, 68085002), (2, 17, 863902006), (3, 16, 865995000), (4, 15, 36492000),
    (5, 14, 57826002), (6, 13, 860767006), (7, 12, 424877001), (8, 11, 422653006),
    (9, 21, 424399000), (10, 22, 423185002), (11, 23, 860780009), (12, 24, 61897005),
    (13, 25, 23226009), (14, 26, 865988009), (15, 27, 863901004), (16, 28, 87704003),
    (17, 38, 74344005), (18, 37, 863898000), (19, 36, 866006002), (20, 35, 24573005),
    (21, 34, 2400006), (22, 33, 860782001), (23, 32, 423331005), (24, 31, 425106001),
    (25, 41, 424575004), (26, 42, 423937004), (27, 43, 860785004), (28, 44, 80140008),
    (29, 45, 8873007), (30, 46, 866005003), (31, 47, 863899008), (32, 48, 38994002),
];

const TOOTH_KINDS: &[&str] = &[
    "central incisor", "lateral incisor", "canine", "first premolar",
    "second premolar", "first molar", "second molar", "third molar",
];
const SITE_CODES: &[&str] = &["MB", "B", "DB", "ML", "L", "DL"];
const SITE_DISPLAYS: &[&str] = &[
    "Mesio-buccal (MB)", "Mid-buccal (B)", "Disto-buccal (DB)",
    "Mesio-lingual (ML)", "Mid-lingual (L)", "Disto-lingual (DL)",
];
const SURFACE_SPEC: &[(u8, &str, &str, &str)] = &[
    (0, "surface-M", "M", "Mesial"),
    (1, "surface-O", "O", "Occlusal"),
    (2, "surface-D", "D", "Distal"),
    (3, "surface-B", "B", "Buccal"),
    (4, "surface-L", "L", "Lingual/Palatal"),
    (5, "surface-I", "I", "Incisal"),
    (6, "surface-F", "F", "Facial/Labial"),
    (7, "surface-R", "R", "Root/Cervical"),
];
const STATUS_SPEC: &[(&str, &str)] = &[
    ("present", "Present"),
    ("missing", "Missing"),
    ("implant", "Dental implant"),
    ("unerupted", "Unerupted"),
    ("root-tip", "Retained root tip"),
];
const RESTORATION_SPEC: &[(&str, &str)] = &[
    ("restoration-amalgam", "Amalgam restoration"),
    ("restoration-composite", "Composite restoration"),
    ("restoration-crown", "Dental crown"),
    ("restoration-veneer", "Dental veneer"),
    ("restoration-pontic", "Bridge pontic"),
    ("restoration-root-canal", "Root canal therapy"),
    ("restoration-sealant", "Dental sealant"),
];

fn tooth_displays(universal: u8, fdi: u8) -> (String, String) {
    let q = fdi / 10;
    let pos = ((fdi % 10) - 1) as usize;
    let arch = if q <= 2 { "maxillary " } else { "mandibular " };
    let side = if q == 1 || q == 4 { "right " } else { "left " };
    let kind = TOOTH_KINDS[pos];
    let snomed_disp = format!("Structure of permanent {arch}{side}{kind} tooth");
    // Exact literal displays from HL7 THO 7.5.0 ADAUniversalToothDesignationSystem
    let ada_disp = match universal {
        19 => "Permanent mandibular left second molar tooth".to_owned(),
        21 => "Permanent mandibular lower left first premolar tooth".to_owned(),
        _ => format!("Permanent {arch}{side}{kind} tooth"),
    };
    (snomed_disp, ada_disp)
}

/// 192-site anatomically continuous 2D buccal/lingual arch walk over `tooth_idx * 6 + site_idx`.
fn build_arch_walk_perm() -> Vec<usize> {
    let mut perm = Vec::with_capacity(192);
    for t in 0..16 {
        let sites: [usize; 3] = if t < 8 { [2, 1, 0] } else { [0, 1, 2] };
        for s in sites {
            perm.push(t * 6 + s);
        }
    }
    for t in (0..16).rev() {
        let sites: [usize; 3] = if t >= 8 { [5, 4, 3] } else { [3, 4, 5] };
        for s in sites {
            perm.push(t * 6 + s);
        }
    }
    for t in 16..32 {
        let sites: [usize; 3] = if t < 24 { [2, 1, 0] } else { [0, 1, 2] };
        for s in sites {
            perm.push(t * 6 + s);
        }
    }
    for t in (16..32).rev() {
        let sites: [usize; 3] = if t >= 24 { [5, 4, 3] } else { [3, 4, 5] };
        for s in sites {
            perm.push(t * 6 + s);
        }
    }
    perm
}

fn dental_cs_concepts() -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = vec![
        ("perio-summary".into(), "Periodontal examination summary".into()),
        ("teeth-present".into(), "Teeth present".into()),
        ("teeth-missing".into(), "Teeth missing".into()),
        ("teeth-implants".into(), "Dental implants".into()),
        ("sites-probed".into(), "Periodontal sites probed".into()),
        ("bop-percent".into(), "Bleeding on probing percentage".into()),
        ("sites-ge-4mm".into(), "Probing sites >= 4 mm".into()),
        ("sites-ge-6mm".into(), "Probing sites >= 6 mm".into()),
        ("max-probing-depth".into(), "Maximum probing depth".into()),
        ("active-caries-teeth".into(), "Teeth with active caries".into()),
        ("tooth-status".into(), "Tooth status".into()),
    ];
    for &(c, d) in STATUS_SPEC {
        v.push((c.into(), d.into()));
    }
    for (&sc, &sd) in SITE_CODES.iter().zip(SITE_DISPLAYS.iter()) {
        v.push((format!("probing-{sc}"), format!("Periodontal pocket depth - {sd}")));
    }
    for (&sc, &sd) in SITE_CODES.iter().zip(SITE_DISPLAYS.iter()) {
        v.push((format!("margin-{sc}"), format!("Gingival margin - {sd}")));
    }
    for (&sc, &sd) in SITE_CODES.iter().zip(SITE_DISPLAYS.iter()) {
        v.push((format!("bop-{sc}"), format!("Bleeding on probing - {sd}")));
    }
    v.push(("mobility".into(), "Tooth mobility (Miller grade)".into()));
    v.push(("furcation".into(), "Furcation involvement grade".into()));
    for &(_, c, _, d) in SURFACE_SPEC {
        v.push((c.into(), d.into()));
    }
    v.push(("full-tooth".into(), "Whole tooth / unspecified surfaces".into()));
    for &(c, d) in RESTORATION_SPEC {
        v.push((c.into(), d.into()));
    }
    v
}

fn build_dental_vocab() -> VocabObj {
    let mut snomed_concepts = vec![
        VocabConcept { code: "286546002".into(), pt: "Depth of periodontal pocket".into(), fsn: None },
        VocabConcept { code: "80967001".into(), pt: "Dental caries".into(), fsn: None },
    ];
    let mut fdi_concepts = Vec::with_capacity(32);
    let mut ada_concepts = Vec::with_capacity(32);
    let mut snomed_hot = u16_map(&[("286546002", 4096), ("80967001", 1024)]);
    let mut fdi_hot = BTreeMap::new();
    let mut ada_hot = BTreeMap::new();
    for &(u, fdi, sctid) in TEETH_META {
        let (sdisp, adisp) = tooth_displays(u, fdi);
        snomed_concepts.push(VocabConcept { code: sctid.to_string(), pt: sdisp, fsn: None });
        fdi_concepts.push(VocabConcept { code: fdi.to_string(), pt: fdi.to_string(), fsn: None });
        ada_concepts.push(VocabConcept { code: u.to_string(), pt: adisp, fsn: None });
        snomed_hot.insert(sctid.to_string(), 512);
        fdi_hot.insert(fdi.to_string(), 512);
        ada_hot.insert(u.to_string(), 512);
    }

    let mut dental_hot = u16_map(&[
        ("tooth-status", 4096), ("present", 4096), ("missing", 2048),
        ("implant", 512), ("perio-summary", 1024), ("full-tooth", 512),
    ]);
    for &sc in SITE_CODES {
        dental_hot.insert(format!("probing-{sc}"), 2048);
        dental_hot.insert(format!("margin-{sc}"), 2048);
        dental_hot.insert(format!("bop-{sc}"), 2048);
    }
    for &(_, c, _, _) in SURFACE_SPEC {
        dental_hot.insert(c.into(), 512);
    }
    for &(c, _) in RESTORATION_SPEC {
        dental_hot.insert(c.into(), 512);
    }

    let dental_concepts: Vec<VocabConcept> = dental_cs_concepts()
        .into_iter()
        .map(|(code, pt)| VocabConcept { code, pt, fsn: None })
        .collect();

    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(CS_DENTAL.into(), dental_hot);
    hot_weights.insert(SYS_SNOMED.into(), snomed_hot);
    hot_weights.insert(CS_EX_TOOTH.into(), fdi_hot);
    hot_weights.insert(CS_ADA_UNIV.into(), ada_hot);
    hot_weights.insert(SYS_UCUM.into(), u16_map(&[("mm", 8192), ("{teeth}", 1024), ("{sites}", 1024), ("%", 512)]));
    hot_weights.insert(SYS_OBS_CAT.into(), u16_map(&[("exam", 8192)]));
    hot_weights.insert(CS_PROVENANCE.into(), u16_map(&[("codec-derived", 2048)]));

    VocabObj {
        id: "dental-chart-vocab-v1".into(),
        exact_uris: s_vec(&[
            CS_DENTAL, CS_PROVENANCE, CS_EX_TOOTH, CS_ADA_UNIV, CS_ADA_CDT,
            SYS_SNOMED, SYS_UCUM, SYS_OBS_CAT,
        ]),
        url_prefixes: s_vec(&[
            "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-",
            "https://lab.smarthealth.cards/CodeSystem/",
        ]),
        systems: vec![
            VocabSystem::from_concepts(CS_DENTAL, dental_concepts),
            VocabSystem::from_concepts(CS_PROVENANCE, concepts_from_pairs(&[("codec-derived", DISP_DENTAL_DERIVED)])),
            VocabSystem::from_concepts(SYS_SNOMED, snomed_concepts),
            VocabSystem::from_concepts(CS_EX_TOOTH, fdi_concepts),
            VocabSystem::from_concepts(CS_ADA_UNIV, ada_concepts),
            VocabSystem::from_concepts(SYS_UCUM, concepts_from_pairs(&[("mm", "mm"), ("%", "%"), ("{teeth}", "{teeth}"), ("{sites}", "{sites}")])),
            VocabSystem::from_concepts(SYS_OBS_CAT, concepts_from_pairs(&[("exam", "Exam")])),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

fn build_dental_prior() -> PriorObj {
    let arch_perm = build_arch_walk_perm();
    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 64), ("document", 2)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 64), ("amended", 2), ("preliminary", 2)]));

    PriorObj {
        id: "dental-chart-prior-v1".into(),
        presence_p0: u16_map(&[
            ("p:Bundle.type", 512), ("p:Bundle.entry", 256), ("p:Bundle.meta", 1024),
            ("any:Patient.name", 8192), ("any:Patient.birthDate", 8192),
            ("any:Patient.active", 56000), ("any:Patient.telecom", 64500), ("any:Patient.address", 64500),
            ("any:Practitioner.name", 1024),
            ("any:Observation.status", 512), ("any:Observation.category", 512),
            ("any:Observation.code", 512), ("any:Observation.subject", 512),
            ("any:Observation.performer", 16384), ("any:Observation.effective", 512),
            ("any:Observation.bodySite", 2048), ("any:Observation.value", 16384),
            ("any:Observation.component", 16384), ("any:Observation.note", 60000),
        ]),
        enum_weights,
        neighbor_predictors: vec![
            NeighborPredictor {
                id: "dental_arch_walk_probing_192".into(),
                matrix_name: Some("probing_depth".into()),
                length: 192,
                order_perm: arch_perm.clone(),
                reset_indices: vec![0, 96],
                ..Default::default()
            },
            NeighborPredictor {
                id: "dental_arch_walk_margin_192".into(),
                matrix_name: Some("gingival_margin".into()),
                length: 192,
                order_perm: arch_perm.clone(),
                reset_indices: vec![0, 96],
                ..Default::default()
            },
            NeighborPredictor {
                id: "dental_arch_walk_bop_192".into(),
                matrix_name: Some("bop".into()),
                length: 192,
                order_perm: arch_perm,
                reset_indices: vec![0, 96],
                cond_col_ge: Some(CondColGe {
                    matrix: "probing_depth".into(),
                    threshold: 4,
                }),
                ..Default::default()
            },
        ],
        text_dict_chunks: vec![[
            PROF_DENTAL_BUNDLE, PROF_DENTAL_STATUS, PROF_DENTAL_PERIO, PROF_DENTAL_SUMMARY,
            CS_DENTAL, CS_PROVENANCE, CS_EX_TOOTH, CS_ADA_UNIV,
            "Periodontal examination summary Tooth status Active dental caries Whole tooth",
            "Periodontal pocket depth Gingival margin Bleeding on probing",
            "Structure of permanent maxillary mandibular right left molar premolar canine incisor tooth",
            "perio-summary tooth- perio- caries- restoration- codec-derived",
        ]
        .join("\n")
            + "\n"],
        ..Default::default()
    }
}

fn build_dental_tables() -> TableObj {
    let mut teeth_tbl = BTreeMap::new();
    for &(u, fdi, sctid) in TEETH_META {
        let (sdisp, adisp) = tooth_displays(u, fdi);
        teeth_tbl.insert(
            u.to_string(),
            json!({
                "universal": u.to_string(),
                "fdi": fdi.to_string(),
                "sctid": sctid.to_string(),
                "snomed_display": sdisp,
                "ada_display": adisp,
                "text": format!("Tooth #{u} (FDI {fdi})"),
            }),
        );
    }

    let statuses_tbl: BTreeMap<String, Value> = STATUS_SPEC
        .iter()
        .map(|&(c, d)| (c.into(), json!({ "code": c, "display": d })))
        .collect();
    let surfaces_tbl: BTreeMap<String, Value> = SURFACE_SPEC
        .iter()
        .map(|&(bit, c, short, d)| (c.into(), json!({ "bit": bit, "code": c, "short": short, "display": d })))
        .collect();
    let restorations_tbl: BTreeMap<String, Value> = RESTORATION_SPEC
        .iter()
        .map(|&(c, d)| (c.into(), json!({ "code": c, "display": d })))
        .collect();
    let mut exam_cat_tbl = BTreeMap::new();
    exam_cat_tbl.insert("exam".into(), json!({ "code": "exam", "display": "Exam" }));

    let mut obs_codes_tbl = BTreeMap::new();
    obs_codes_tbl.insert("tooth-status".into(), json!({ "system": CS_DENTAL, "code": "tooth-status", "display": "Tooth status", "text": "Tooth status" }));
    obs_codes_tbl.insert("perio-summary".into(), json!({ "system": CS_DENTAL, "code": "perio-summary", "display": "Periodontal examination summary", "text": "Periodontal examination summary" }));
    obs_codes_tbl.insert("286546002".into(), json!({ "system": SYS_SNOMED, "code": "286546002", "display": "Depth of periodontal pocket", "text": "Periodontal examination" }));
    obs_codes_tbl.insert("80967001".into(), json!({ "system": SYS_SNOMED, "code": "80967001", "display": "Dental caries", "text": "Active dental caries" }));

    let mut comp_codes_tbl = BTreeMap::new();
    let mut comp_order = Vec::new();
    for (c, d) in dental_cs_concepts() {
        if c.starts_with("probing-")
            || c.starts_with("margin-")
            || c.starts_with("bop-")
            || c.starts_with("teeth-")
            || c.starts_with("sites-")
            || matches!(c.as_str(), "bop-percent" | "max-probing-depth" | "active-caries-teeth" | "mobility" | "furcation")
        {
            comp_order.push(c.clone());
            comp_codes_tbl.insert(c.clone(), json!({ "code": c, "display": d }));
        }
    }
    comp_order.sort();

    let mut tables = BTreeMap::new();
    tables.insert("permanent_teeth_32".into(), teeth_tbl);
    tables.insert("dental_statuses".into(), statuses_tbl);
    tables.insert("dental_surfaces_8".into(), surfaces_tbl);
    tables.insert("dental_restorations_7".into(), restorations_tbl);
    tables.insert("dental_exam_cat".into(), exam_cat_tbl);
    tables.insert("dental_obs_codes".into(), obs_codes_tbl);
    tables.insert("dental_comp_codes".into(), comp_codes_tbl);

    TableObj {
        id: "dental-chart-table-v1".into(),
        tables,
        table_rules: vec![
            TableRule {
                id: "dental_tooth_bodysite_32".into(),
                target_type: "CodeableConcept".into(),
                table: "permanent_teeth_32".into(),
                key_order: (1..=32).map(|u| u.to_string()).collect(),
                template: json!({
                    "coding": [
                        { "system": SYS_SNOMED, "code": "{{sctid}}", "display": "{{snomed_display}}" },
                        { "system": CS_EX_TOOTH, "code": "{{fdi}}", "display": "{{fdi}}" },
                        { "system": CS_ADA_UNIV, "code": "{{universal}}", "display": "{{ada_display}}" },
                    ],
                    "text": "{{text}}"
                }),
            },
            TableRule {
                id: "dental_status_vcc".into(),
                target_type: "CodeableConcept".into(),
                table: "dental_statuses".into(),
                key_order: STATUS_SPEC.iter().map(|&(c, _)| c.into()).collect(),
                template: json!({
                    "coding": [{ "system": CS_DENTAL, "code": "{{code}}", "display": "{{display}}" }],
                    "text": "{{display}}"
                }),
            },
            TableRule {
                id: "dental_restoration_code".into(),
                target_type: "CodeableConcept".into(),
                table: "dental_restorations_7".into(),
                key_order: RESTORATION_SPEC.iter().map(|&(c, _)| c.into()).collect(),
                template: json!({
                    "coding": [{ "system": CS_DENTAL, "code": "{{code}}", "display": "{{display}}" }],
                    "text": "{{display}}"
                }),
            },
            TableRule {
                id: "dental_obs_code_cc".into(),
                target_type: "CodeableConcept".into(),
                table: "dental_obs_codes".into(),
                key_order: s_vec(&["tooth-status", "286546002", "80967001", "perio-summary"]),
                template: json!({
                    "coding": [{ "system": "{{system}}", "code": "{{code}}", "display": "{{display}}" }],
                    "text": "{{text}}"
                }),
            },
            TableRule {
                id: "dental_comp_code_cc".into(),
                target_type: "CodeableConcept".into(),
                table: "dental_comp_codes".into(),
                key_order: comp_order,
                template: json!({
                    "coding": [{ "system": CS_DENTAL, "code": "{{code}}", "display": "{{display}}" }]
                }),
            },
            TableRule {
                id: "dental_exam_cat_cc".into(),
                target_type: "CodeableConcept".into(),
                table: "dental_exam_cat".into(),
                key_order: vec!["exam".into()],
                template: json!({
                    "coding": [{ "system": SYS_OBS_CAT, "code": "{{code}}", "display": "{{display}}" }]
                }),
            },
        ],
    }
}

fn tooth_bodysite_template() -> Value {
    json!({
        "coding": [
            { "system": SYS_SNOMED, "code": "{{row.sctid}}", "display": "{{row.snomed_display}}" },
            { "system": CS_EX_TOOTH, "code": "{{row.fdi}}", "display": "{{row.fdi}}" },
            { "system": CS_ADA_UNIV, "code": "{{row.universal}}", "display": "{{row.ada_display}}" },
        ],
        "text": "{{row.text}}"
    })
}

fn dental_exam_category() -> Value {
    json!([{ "coding": [{ "system": SYS_OBS_CAT, "code": "exam", "display": "Exam" }] }])
}

fn build_dental_view() -> ViewDef {
    let mut roles = BTreeMap::new();
    roles.insert("patient".into(), RoleDef { resource_type: "Patient".into() });
    roles.insert("practitioner".into(), RoleDef { resource_type: "Practitioner".into() });

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("collection"));
    bundle_defaults.insert("metaProfile".into(), json!(PROF_DENTAL_BUNDLE));

    let mut perio_comps: Vec<Value> = Vec::with_capacity(20);
    for s in 0..6 {
        perio_comps.push(json!({
            "$if": "col_present.probing_depth",
            "then": {
                "code": { "coding": [{ "system": CS_DENTAL, "code": format!("probing-{}", SITE_CODES[s]), "display": format!("Periodontal pocket depth - {}", SITE_DISPLAYS[s]) }] },
                "valueQuantity": { "value": format!("{{{{sites.{s}.probing_depth}}}}"), "unit": "mm", "system": SYS_UCUM, "code": "mm" }
            }
        }));
    }
    for s in 0..6 {
        perio_comps.push(json!({
            "$if": "col_present.gingival_margin",
            "then": {
                "code": { "coding": [{ "system": CS_DENTAL, "code": format!("margin-{}", SITE_CODES[s]), "display": format!("Gingival margin - {}", SITE_DISPLAYS[s]) }] },
                "valueQuantity": { "value": format!("{{{{sites.{s}.gingival_margin}}}}"), "unit": "mm", "system": SYS_UCUM, "code": "mm" }
            }
        }));
    }
    for s in 0..6 {
        perio_comps.push(json!({
            "$if": "col_present.bop",
            "then": {
                "code": { "coding": [{ "system": CS_DENTAL, "code": format!("bop-{}", SITE_CODES[s]), "display": format!("Bleeding on probing - {}", SITE_DISPLAYS[s]) }] },
                "valueBoolean": format!("{{{{sites.{s}.bop}}}}")
            }
        }));
    }
    perio_comps.push(json!({
        "$if": "scalars.mobility",
        "then": {
            "code": { "coding": [{ "system": CS_DENTAL, "code": "mobility", "display": "Tooth mobility (Miller grade)" }] },
            "valueInteger": "{{scalars.mobility}}"
        }
    }));
    perio_comps.push(json!({
        "$if": "scalars.furcation",
        "then": {
            "code": { "coding": [{ "system": CS_DENTAL, "code": "furcation", "display": "Furcation involvement grade" }] },
            "valueInteger": "{{scalars.furcation}}"
        }
    }));

    let surface_coding_foreach = json!([{
        "$forEach": {
            "in": "mask_rows",
            "as": "item",
            "body": { "system": CS_DENTAL, "code": "{{item.code}}", "display": "{{item.display}}" }
        }
    }]);

    let indexed_table = IndexedTableDef {
        id: "dental_32_table".into(),
        table: "permanent_teeth_32".into(),
        keys: (1..=32).map(|u| u.to_string()).collect(),
        shared_fields: vec![
            SharedFieldDef { name: "effectiveDateTime".into(), path: "effectiveDateTime".into() },
            SharedFieldDef { name: "performer".into(), path: "performer".into() },
            SharedFieldDef { name: "subject".into(), path: "subject".into() },
        ],
        layers: vec![
            // Layer 1: Dense per-tooth status (`enum`)
            IndexedLayerDef {
                id: "tooth_status".into(),
                selector: Selector {
                    resource_type: Some("Observation".into()),
                    system: Some(CS_DENTAL.into()),
                    code: Some("tooth-status".into()),
                    ..Default::default()
                },
                key_extract: KeyExtractDef {
                    path: format!("bodySite.coding[@system={CS_ADA_UNIV}].code"),
                },
                sparse: false,
                sites: 0,
                columns: vec![TableColDef {
                    name: "value".into(),
                    kind: "enum".into(),
                    path: Some("valueCodeableConcept.coding.code".into()),
                    table: Some("dental_statuses".into()),
                    values: STATUS_SPEC.iter().map(|&(c, _)| c.into()).collect(),
                    default_value: Some(json!("present")),
                    ..Default::default()
                }],
                template: json!({
                    "resourceType": "Observation",
                    "id": "tooth-{{key}}",
                    "meta": { "profile": [PROF_DENTAL_STATUS] },
                    "status": "final",
                    "category": dental_exam_category(),
                    "code": { "coding": [{ "system": CS_DENTAL, "code": "tooth-status", "display": "Tooth status" }], "text": "Tooth status" },
                    "subject": { "$copyVar": "subject" },
                    "performer": { "$copyVar": "performer" },
                    "effectiveDateTime": "{{effectiveDateTime}}",
                    "bodySite": tooth_bodysite_template(),
                    "valueCodeableConcept": {
                        "coding": [{ "system": CS_DENTAL, "code": "{{value_row.code}}", "display": "{{value_row.display}}" }],
                        "text": "{{value_row.display}}"
                    }
                }),
            },
            // Layer 2: Dense 32x6 periodontal exam (`int_matrix` + `bool_matrix` + `int_scalar`)
            IndexedLayerDef {
                id: "perio_sites".into(),
                selector: Selector {
                    resource_type: Some("Observation".into()),
                    system: Some(SYS_SNOMED.into()),
                    code: Some("286546002".into()),
                    ..Default::default()
                },
                key_extract: KeyExtractDef {
                    path: format!("bodySite.coding[@system={CS_ADA_UNIV}].code"),
                },
                sparse: false,
                sites: 6,
                columns: vec![
                    TableColDef {
                        name: "probing_depth".into(),
                        kind: "int_matrix".into(),
                        path: Some("valueQuantity.value".into()),
                        site_codes: SITE_CODES.iter().map(|s| format!("probing-{s}")).collect(),
                        optional: true,
                        scale: 1,
                        default_value: Some(json!(2)),
                        ..Default::default()
                    },
                    TableColDef {
                        name: "gingival_margin".into(),
                        kind: "int_matrix".into(),
                        path: Some("valueQuantity.value".into()),
                        site_codes: SITE_CODES.iter().map(|s| format!("margin-{s}")).collect(),
                        optional: true,
                        scale: 1,
                        default_value: Some(json!(0)),
                        ..Default::default()
                    },
                    TableColDef {
                        name: "bop".into(),
                        kind: "bool_matrix".into(),
                        path: Some("valueBoolean".into()),
                        site_codes: SITE_CODES.iter().map(|s| format!("bop-{s}")).collect(),
                        optional: true,
                        scale: 1,
                        default_value: Some(json!(false)),
                        ..Default::default()
                    },
                    TableColDef {
                        name: "mobility".into(),
                        kind: "int_scalar".into(),
                        path: Some("valueInteger".into()),
                        component_code: Some("mobility".into()),
                        scale: 1,
                        ..Default::default()
                    },
                    TableColDef {
                        name: "furcation".into(),
                        kind: "int_scalar".into(),
                        path: Some("valueInteger".into()),
                        component_code: Some("furcation".into()),
                        scale: 1,
                        ..Default::default()
                    },
                ],
                template: json!({
                    "resourceType": "Observation",
                    "id": "perio-{{key}}",
                    "meta": { "profile": [PROF_DENTAL_PERIO] },
                    "status": "final",
                    "category": dental_exam_category(),
                    "code": { "coding": [{ "system": SYS_SNOMED, "code": "286546002", "display": "Depth of periodontal pocket" }], "text": "Periodontal examination" },
                    "subject": { "$copyVar": "subject" },
                    "performer": { "$copyVar": "performer" },
                    "effectiveDateTime": "{{effectiveDateTime}}",
                    "bodySite": tooth_bodysite_template(),
                    "component": perio_comps
                }),
            },
            // Layer 3: Sparse active caries (`bit_mask`)
            IndexedLayerDef {
                id: "caries".into(),
                selector: Selector {
                    resource_type: Some("Observation".into()),
                    system: Some(SYS_SNOMED.into()),
                    code: Some("80967001".into()),
                    ..Default::default()
                },
                key_extract: KeyExtractDef {
                    path: format!("bodySite.coding[@system={CS_ADA_UNIV}].code"),
                },
                sparse: true,
                sites: 0,
                columns: vec![TableColDef {
                    name: "mask".into(),
                    kind: "bit_mask".into(),
                    path: Some("valueCodeableConcept.coding".into()),
                    table: Some("dental_surfaces_8".into()),
                    bits: 8,
                    ..Default::default()
                }],
                template: json!({
                    "resourceType": "Observation",
                    "id": "caries-{{key}}",
                    "meta": { "profile": [PROF_DENTAL_CARIES] },
                    "status": "final",
                    "category": dental_exam_category(),
                    "code": { "coding": [{ "system": SYS_SNOMED, "code": "80967001", "display": "Dental caries" }], "text": "Active dental caries" },
                    "subject": { "$copyVar": "subject" },
                    "performer": { "$copyVar": "performer" },
                    "effectiveDateTime": "{{effectiveDateTime}}",
                    "bodySite": tooth_bodysite_template(),
                    "valueCodeableConcept": {
                        "coding": surface_coding_foreach.clone(),
                        "text": "{{mask_text}}"
                    }
                }),
            },
            // Layer 4: Sparse restorations (`enum` + `bit_mask`)
            IndexedLayerDef {
                id: "restoration".into(),
                selector: Selector {
                    resource_type: Some("Observation".into()),
                    system: Some(CS_DENTAL.into()),
                    code_in: RESTORATION_SPEC.iter().map(|&(c, _)| c.into()).collect(),
                    ..Default::default()
                },
                key_extract: KeyExtractDef {
                    path: format!("bodySite.coding[@system={CS_ADA_UNIV}].code"),
                },
                sparse: true,
                sites: 0,
                columns: vec![
                    TableColDef {
                        name: "kind".into(),
                        kind: "enum".into(),
                        path: Some("code.coding.code".into()),
                        table: Some("dental_restorations_7".into()),
                        ..Default::default()
                    },
                    TableColDef {
                        name: "mask".into(),
                        kind: "bit_mask".into(),
                        path: Some("valueCodeableConcept.coding".into()),
                        table: Some("dental_surfaces_8".into()),
                        bits: 8,
                        ..Default::default()
                    },
                ],
                template: json!({
                    "resourceType": "Observation",
                    "id": "restoration-{{key}}-0",
                    "meta": { "profile": [PROF_DENTAL_REST] },
                    "status": "final",
                    "category": dental_exam_category(),
                    "code": {
                        "coding": [{ "system": CS_DENTAL, "code": "{{kind_row.code}}", "display": "{{kind_row.display}}" }],
                        "text": "{{kind_row.display}}"
                    },
                    "subject": { "$copyVar": "subject" },
                    "performer": { "$copyVar": "performer" },
                    "effectiveDateTime": "{{effectiveDateTime}}",
                    "bodySite": tooth_bodysite_template(),
                    "valueCodeableConcept": {
                        "coding": [
                            {
                                "$forEach": {
                                    "in": "mask_rows",
                                    "as": "item",
                                    "body": { "system": CS_DENTAL, "code": "{{item.code}}", "display": "{{item.display}}" }
                                }
                            },
                            {
                                "$if": "mask",
                                "else": { "system": CS_DENTAL, "code": "full-tooth", "display": "Whole tooth / unspecified surfaces" }
                            }
                        ],
                        "text": "{{mask_text}}"
                    }
                }),
            },
        ],
    };

    let closed = ViewProfile {
            id: "shc2-dental-chart-closed-v1".into(),
            match_rule: MatchRule {
                bundle_profile: Some(PROF_DENTAL_BUNDLE.into()),
                ..Default::default()
            },
            roles,
            bundle_defaults,
            indexed_tables: vec![indexed_table],
            resource_rules: vec![
                rt_rule("Patient", BTreeMap::new(), Some(PROF_DENTAL_PATIENT.into()), vec![("id", json!({ "$entryIndexStr": true }))]),
                rt_rule("Practitioner", BTreeMap::new(), Some(PROF_DENTAL_PRAC.into()), vec![("id", json!({ "$entryIndexStr": true }))]),
                rt_rule("Observation", when_eq(&[("code", json!("perio-summary"))]), Some(PROF_DENTAL_SUMMARY.into()), vec![
                    ("id", json!("perio-summary")),
                    ("status", json!("final")),
                    ("category", dental_exam_category()),
                    ("subject", json!({ "$ref": "patient" })),
                    ("performer", json!([{ "$ref": "practitioner" }])),
                ]),
            ],
            ..Default::default()
    };
    let open = open_world_profile(&closed, "dental-chart-open-v1");
    ViewDef { id: "dental-chart-view-v1".into(), profiles: vec![closed, open] }
}

// ---------------------------------------------------------------------------
// 4. Domain 3: `cycle-log` (Menstrual & Reproductive Cycle Log)
// ---------------------------------------------------------------------------

const CS_CYCLE: &str = "https://lab.smarthealth.cards/CodeSystem/cycle-log";
const SYS_NDC: &str = "http://hl7.org/fhir/sid/ndc";

const CYCLE_LOINC_CONCEPTS: &[(&str, &str)] = &[
    ("72514-3", "Pain severity - 0-10 verbal numeric rating [Score] - Reported"),
    ("2106-3", "Choriogonadotropin [Presence] in Urine"),
    ("93832-4", "Sleep duration"),
    ("8659-5", "Birth control method - Reported"),
    ("82810-3", "Pregnancy status"),
    ("63895-7", "Breastfeeding status"),
    ("64700-8", "Menstrual cycle typical days PhenX"),
    ("92656-8", "Number of menstrual periods per year"),
    ("65930-0", "Over the past 3 months, how many menstrual periods have you missed [EDDS]"),
    ("63889-0", "Have you had a menstrual period within the last year [PhenX]"),
    ("64701-6", "Have your menstrual periods stopped permanently [PhenX]"),
    ("64702-4", "How old were you when your periods stopped [PhenX]"),
    ("63888-2", "Age at first menstrual period"),
    ("LA137-2", "None"),
    ("LA27908-5", "Combined oral contraceptive pills"),
    ("LA27909-3", "Progestin only contraceptive pills"),
    ("LA16581-3", "Contraceptive patch"),
    ("LA27911-9", "Vaginal ring"),
    ("LA27907-7", "Injectables"),
    ("LA27901-0", "Implantable rod"),
    ("LA27902-8", "IUD with Progestin"),
    ("LA27903-6", "IUD copper"),
    ("LA27904-4", "IUD unspecified"),
    ("LA27912-7", "Male condom"),
    ("LA27918-4", "Fertility awareness-based methods"),
    ("LA27919-2", "Lactational amenorrhea method"),
    ("LA15173-0", "Pregnant"),
    ("LA29252-6", "Currently breastfeeding"),
    ("LA14649-0", "Less than 21 days"),
    ("LA14650-8", "21-25 days"),
    ("LA14651-6", "26-32 days"),
    ("LA14652-4", "33-35 days"),
    ("LA14653-2", "36-90 days"),
    ("LA14654-0", "More than 90 days"),
    ("LA14655-7", "Too variable to say"),
    ("LA12688-0", "Don't know"),
    ("LA33-6", "Yes"),
    ("LA32-8", "No"),
    ("LA14656-5", "Yes, no menstrual periods"),
    ("LA14657-3", "Yes, but have periods now due to female hormones"),
    ("LA12693-0", "Not sure"),
];

const R4_VITAL_LOINC: &[&str] = &[
    "85353-1", "9279-1", "76170-0", "76172-6", "76171-8", "19840-8", "33438-3", "76270-8", "11291-2",
    "60978-4", "73795-7", "73799-9", "76476-1", "76477-9", "8867-4", "8889-8", "8890-6", "8891-4",
    "8892-2", "8893-0", "40443-4", "55425-3", "68999-2", "11328-2", "69000-8", "8886-4",
    "2708-6", "19224-5", "20564-1", "2709-4", "2710-2", "2713-6", "51733-4", "59408-5", "59417-6",
    "89276-0", "97549-0", "8310-5", "60834-9", "60835-6", "60836-4", "60838-0", "60955-2", "61009-7",
    "75539-7", "75987-8", "76010-8", "76011-6", "76278-1", "8309-7", "8328-7", "8329-5", "8330-3",
    "8331-1", "8332-9", "8333-7", "8334-5", "91371-5", "98657-0", "98663-8", "8302-2", "3137-7",
    "3138-5", "8306-3", "8308-9", "9843-4", "8287-5", "29463-7", "3141-9", "3142-7", "75292-3",
    "79348-9", "8350-1", "8351-9", "39156-5", "89270-3", "85354-9", "35094-2", "8459-0", "76534-7",
    "55284-4", "8480-6", "8462-4", "8478-0",
];

const CORE_VITAL_LOINC: &[&str] = &[
    "8310-5", "8867-4", "9279-1", "2708-6", "8302-2",
    "29463-7", "39156-5", "85354-9", "8480-6", "8462-4",
];

const CYCLE_SCT_CONCEPTS: &[(&str, &str)] = &[
    ("364316005", "Sexual intercourse observable"),
    ("260385009", "Negative"), ("10828004", "Positive"), ("82334004", "Indeterminate"),
    ("63537005", "Protected sexual intercourse"), ("2314005", "Unprotected sexual intercourse"),
    ("70256003", "Sexual intercourse - finding"),
    // Starter symptoms (7..21)
    ("431416001", "Menstrual cramp"), ("161891005", "Backache"), ("25064002", "Headache"),
    ("37796009", "Migraine"), ("271681002", "Stomach ache"), ("422587007", "Nausea"),
    ("55222007", "Tenderness of breast"), ("43548008", "Mittelschmerz"), ("84229001", "Fatigue"),
    ("116289008", "Abdominal bloating"), ("366979004", "Depressed mood"),
    ("55929007", "Feeling irritable"), ("73595000", "Stress"), ("71315007", "Dyspareunia"),
    // Extended symptoms (21..41)
    ("11381005", "Acne"), ("30473006", "Pain in pelvis"), ("279039007", "Low back pain"),
    ("53430007", "Pain of breast"), ("18963009", "Mood swings"), ("48694002", "Anxiety"),
    ("62315008", "Diarrhea"), ("14760008", "Constipation"), ("404640003", "Dizziness"),
    ("248132003", "Craving for food or drink"), ("289532003", "Passing clots vaginally"),
    ("42984000", "Night sweats"), ("193462001", "Insomnia"), ("31908003", "Vaginal dryness"),
    ("80313002", "Palpitations"), ("165232002", "Urinary incontinence"),
    ("225038006", "Memory lapses"), ("56317004", "Alopecia"),
    ("58436003", "Increased libido"), ("8357008", "Reduced libido"),
    // Built-in medications (41..48)
    ("38268001", "Ibuprofen-containing product"), ("11847009", "Naproxen-containing product"),
    ("90332006", "Acetaminophen-containing product"), ("34364009", "Mefenamic acid-containing product"),
    ("109006003", "Tranexamic acid-containing product"), ("30729008", "Iron-containing product"),
    ("6247001", "Folic acid-containing product"),
    // Built-in conditions (48..63)
    ("237055002", "Polycystic ovary syndrome"), ("95315005", "Uterine leiomyoma"),
    ("784314006", "Uterine adenomyosis"), ("1237359009", "Endometrial polyp"),
    ("129103003", "Endometriosis"), ("128105004", "von Willebrand disorder"),
    ("64779008", "Blood coagulation disorder"), ("87522002", "Iron deficiency anemia"),
    ("40930008", "Hypothyroidism"), ("34486009", "Hyperthyroidism"),
    ("237662005", "Hyperprolactinemia"), ("237788002", "Premature ovarian insufficiency"),
    ("237120002", "Hypothalamic amenorrhea"), ("161541000119104", "Perimenopausal state"),
    ("76498008", "Postmenopausal state"),
    // Built-in procedures (63..76)
    ("65200003", "Insertion of intrauterine contraceptive device"),
    ("1263416007", "Removal of intrauterine contraceptive device"),
    ("169553002", "Implantation of subcutaneous contraceptive"),
    ("301807007", "Removal of subcutaneous contraceptive implant"),
    ("1372819003", "Administration of postcoital oral contraceptive"),
    ("236886002", "Hysterectomy"), ("265060005", "Endometrial ablation"),
    ("83152002", "Oophorectomy"), ("76876009", "Excision of bilateral ovaries"),
    ("42010004", "Uterine myomectomy"), ("11401008", "Dilation and curettage of uterus"),
    ("236884004", "Excision of uterine polyp"), ("312138002", "Embolization of uterine artery"),
];

fn load_cycle_codesystem(repo_root: &Path) -> Result<Vec<(String, String)>> {
    let p = repo_root.join("codecs/cycle-log/CodeSystem-cycle-log.json");
    let raw = std::fs::read_to_string(&p)
        .map_err(|e| Error::Io(format!("read {}: {e}", p.display())))?;
    let val: Value = serde_json::from_str(&raw).map_err(|e| Error::Format(e.to_string()))?;
    let mut out = Vec::new();
    if let Some(arr) = val.get("concept").and_then(Value::as_array) {
        for c in arr {
            if let Some(code) = c.get("code").and_then(Value::as_str) {
                let disp = c.get("display").and_then(Value::as_str).unwrap_or("");
                out.push((code.to_owned(), disp.to_owned()));
            }
        }
    }
    Ok(out)
}

fn build_cycle_vocab(cs_concepts: &[(String, String)]) -> VocabObj {
    let primary_series = [
        "menstrual-bleeding", "menstrual-flow", "symptom", "basal-body-temperature",
        "cervical-mucus", "mood-valence", "energy-level", "contraceptive-pill-taken",
    ];
    let daily_vals = [
        "flow-none", "flow-spotting", "flow-light", "flow-moderate", "flow-heavy",
        "mucus-dry", "mucus-sticky", "mucus-creamy", "mucus-watery", "mucus-egg-white",
        "valence-very-unpleasant", "valence-unpleasant", "valence-slightly-unpleasant",
        "valence-neutral", "valence-slightly-pleasant", "valence-pleasant", "valence-very-pleasant",
        "energy-exhausted", "energy-low", "energy-high", "energy-energized",
    ];
    let mut cycle_hot = BTreeMap::new();
    for (code, _) in cs_concepts {
        let w = if primary_series.contains(&code.as_str()) {
            4096
        } else if daily_vals.contains(&code.as_str()) {
            2048
        } else {
            1024
        };
        cycle_hot.insert(code.clone(), w);
    }

    let mut loinc_hot = BTreeMap::new();
    for &c in &["72514-3", "93832-4", "8659-5", "2106-3", "82810-3", "63895-7"] {
        loinc_hot.insert(c.to_owned(), 4096);
    }
    for &c in CORE_VITAL_LOINC {
        loinc_hot.entry(c.to_owned()).or_insert(2048);
    }
    for &(c, _) in CYCLE_LOINC_CONCEPTS {
        loinc_hot.entry(c.to_owned()).or_insert(1024);
    }
    for &c in R4_VITAL_LOINC {
        loinc_hot.entry(c.to_owned()).or_insert(256);
    }

    let mut sct_hot = BTreeMap::new();
    for (i, &(c, _)) in CYCLE_SCT_CONCEPTS.iter().enumerate() {
        let w = if i < 7 {
            4096
        } else if i < 21 {
            2048
        } else if i < 48 {
            1024
        } else {
            512
        };
        sct_hot.insert(c.to_owned(), w);
    }

    let mut hot_weights = BTreeMap::new();
    hot_weights.insert(CS_CYCLE.into(), cycle_hot);
    hot_weights.insert(SYS_LOINC.into(), loinc_hot);
    hot_weights.insert(SYS_SNOMED.into(), sct_hot);
    hot_weights.insert(SYS_OBS_CAT.into(), u16_map(&[("vital-signs", 4096)]));
    hot_weights.insert(
        SYS_COND_CLIN.into(),
        u16_map(&[("active", 4096), ("resolved", 1024), ("inactive", 512), ("remission", 512), ("recurrence", 256), ("relapse", 256)]),
    );
    hot_weights.insert(SYS_OBS_VAL.into(), u16_map(&[("SUBSETTED", 4096)]));

    let cycle_concepts: Vec<VocabConcept> = cs_concepts
        .iter()
        .map(|(code, pt)| VocabConcept { code: code.clone(), pt: pt.clone(), fsn: None })
        .collect();

    VocabObj {
        id: "cycle-log-vocab-v1".into(),
        exact_uris: s_vec(&[
            CS_CYCLE, SYS_SNOMED, SYS_LOINC, SYS_RXNORM, SYS_UCUM, SYS_ATC,
            SYS_ICD10, SYS_NDC, SYS_OBS_CAT, SYS_COND_CLIN, SYS_OBS_VAL,
        ]),
        url_prefixes: s_vec(&[
            "https://lab.smarthealth.cards/CodeSystem/",
            "https://lab.smarthealth.cards/StructureDefinition/",
            "http://terminology.hl7.org/CodeSystem/",
        ]),
        systems: vec![
            VocabSystem::from_concepts(CS_CYCLE, cycle_concepts),
            VocabSystem::from_concepts(SYS_LOINC, concepts_from_pairs(CYCLE_LOINC_CONCEPTS)),
            VocabSystem::from_concepts(SYS_SNOMED, concepts_from_pairs(CYCLE_SCT_CONCEPTS)),
        ],
        hot_weights,
        hot_lists: BTreeMap::new(),
    }
}

pub fn kt4(a: [u16; 2], b: [u16; 2], c: [u16; 2], d: [u16; 2]) -> BTreeMap<String, [u16; 2]> {
    let mut m = BTreeMap::new();
    m.insert("00".into(), a);
    m.insert("01".into(), b);
    m.insert("10".into(), c);
    m.insert("11".into(), d);
    m
}

fn build_cycle_prior(cs_concepts: &[(String, String)]) -> PriorObj {
    let mut dict_lines: Vec<String> = s_vec(&[
        "Menstrual bleeding",
        "Patient-reported menstrual flow category",
        "Basal body temperature",
        "Pain severity - 0-10 verbal numeric rating [Score] - Reported",
        "Vital Signs",
        "user-friendly-name",
        "subsetted",
    ]);
    for (_, disp) in cs_concepts {
        if !disp.is_empty() {
            dict_lines.push(disp.clone());
        }
    }
    for &(_, disp) in CYCLE_LOINC_CONCEPTS {
        dict_lines.push(disp.to_owned());
    }
    for &(_, disp) in CYCLE_SCT_CONCEPTS {
        dict_lines.push(disp.to_owned());
    }

    let flow_cohort = format!("{CS_CYCLE}|menstrual-flow");
    let bleed_cohort = format!("{CS_CYCLE}|menstrual-bleeding");

    let mut cohort_priors = BTreeMap::new();
    cohort_priors.insert(flow_cohort.clone(), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: None,
        kt_init: kt4([24, 1], [4, 12], [16, 2], [4, 14]), daily_set_mode: false,
    });
    cohort_priors.insert(bleed_cohort, CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: None,
        kt_init: kt4([20, 2], [4, 12], [16, 2], [4, 14]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|menstrual-fluid-volume"), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: Some(flow_cohort.clone()),
        kt_init: kt4([24, 1], [5, 10], [16, 2], [5, 12]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{SYS_LOINC}|72514-3"), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: Some(flow_cohort.clone()),
        kt_init: kt4([18, 2], [6, 8], [14, 3], [6, 10]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|symptom"), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: Some(flow_cohort.clone()),
        kt_init: kt4([16, 3], [6, 8], [12, 3], [5, 10]), daily_set_mode: true,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|basal-body-temperature"), CohortCalendarPrior {
        periodic_lag: 0, periodic_window: 0, cond_on_cohort: None,
        kt_init: kt4([10, 4], [4, 12], [8, 6], [2, 24]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|skin-temperature-deviation"), CohortCalendarPrior {
        periodic_lag: 0, periodic_window: 0, cond_on_cohort: None,
        kt_init: kt4([8, 4], [3, 14], [6, 8], [1, 28]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|nightly-skin-temperature"), CohortCalendarPrior {
        periodic_lag: 0, periodic_window: 0, cond_on_cohort: None,
        kt_init: kt4([8, 4], [3, 14], [6, 8], [1, 28]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|cervical-mucus"), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: None,
        kt_init: kt4([16, 2], [4, 10], [12, 3], [4, 14]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|ovulation-test"), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: None,
        kt_init: kt4([22, 1], [4, 10], [16, 2], [5, 10]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|pdg-test"), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: None,
        kt_init: kt4([24, 1], [5, 8], [18, 2], [6, 8]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{SYS_LOINC}|2106-3"), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 4, cond_on_cohort: None,
        kt_init: kt4([28, 1], [10, 4], [20, 1], [10, 4]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{SYS_SNOMED}|364316005"), CohortCalendarPrior {
        periodic_lag: 7, periodic_window: 1, cond_on_cohort: None,
        kt_init: kt4([12, 3], [10, 4], [12, 3], [10, 4]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|mood-valence"), CohortCalendarPrior {
        periodic_lag: 0, periodic_window: 0, cond_on_cohort: None,
        kt_init: kt4([10, 4], [5, 10], [8, 6], [3, 18]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|energy-level"), CohortCalendarPrior {
        periodic_lag: 0, periodic_window: 0, cond_on_cohort: None,
        kt_init: kt4([10, 4], [5, 10], [8, 6], [3, 18]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{SYS_LOINC}|93832-4"), CohortCalendarPrior {
        periodic_lag: 7, periodic_window: 0, cond_on_cohort: None,
        kt_init: kt4([8, 4], [3, 14], [6, 8], [1, 24]), daily_set_mode: false,
    });
    cohort_priors.insert(format!("{CS_CYCLE}|contraceptive-pill-taken"), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 1, cond_on_cohort: None,
        kt_init: kt4([12, 2], [2, 18], [8, 6], [1, 28]), daily_set_mode: false,
    });
    cohort_priors.insert("MedicationStatement".into(), CohortCalendarPrior {
        periodic_lag: 28, periodic_window: 3, cond_on_cohort: Some(flow_cohort),
        kt_init: kt4([18, 2], [5, 10], [14, 3], [4, 14]), daily_set_mode: true,
    });

    let mut enum_weights = BTreeMap::new();
    enum_weights.insert("Bundle.type".into(), u16_map(&[("collection", 128), ("document", 4)]));
    enum_weights.insert("Observation.status".into(), u16_map(&[("final", 128), ("amended", 2), ("preliminary", 2)]));
    enum_weights.insert("MedicationStatement.status".into(), u16_map(&[("completed", 64), ("not-taken", 8)]));
    enum_weights.insert("Procedure.status".into(), u16_map(&[("completed", 128)]));
    enum_weights.insert("Device.deviceName.type".into(), u16_map(&[("user-friendly-name", 128)]));

    let mut markov_2level = BTreeMap::new();
    markov_2level.insert("Observation.value".into(), kt4([16, 4], [4, 12], [12, 4], [3, 20]));

    let mut numeric_hints = BTreeMap::new();
    numeric_hints.insert("Quantity.value".into(), NumericHint { lo: 0, hi: 1440, grid: 1 });

    PriorObj {
        id: "cycle-log-prior-v1".into(),
        presence_p0: u16_map(&[
            ("any:Observation.status", 128), ("any:Observation.code", 128),
            ("any:Observation.subject", 128), ("any:Observation.effective", 2048),
            ("any:Observation.device", 8192),
            ("any:MedicationStatement.status", 128), ("any:MedicationStatement.medication", 128),
            ("any:MedicationStatement.subject", 128), ("any:MedicationStatement.effective", 512),
            ("any:Procedure.status", 128), ("any:Procedure.code", 128),
            ("any:Procedure.subject", 128), ("any:Procedure.performed", 512),
            ("any:Condition.code", 128), ("any:Condition.subject", 128),
            ("any:Condition.asserter", 512),
        ]),
        enum_weights,
        markov_2level,
        numeric_hints,
        calendar_grid: Some(CalendarGridPrior {
            enabled: true,
            max_span_days: 10_000,
            periodic_lag: 28,
            periodic_window: 3,
            cohort_priors,
        }),
        text_dict_chunks: vec![dict_lines.join("\n") + "\n"],
        ..Default::default()
    }
}

fn build_cycle_tables() -> TableObj {
    let mut cohort_rank = BTreeMap::new();
    let ranks: &[(&str, i64)] = &[
        ("Observation|http://loinc.org|8659-5", 1),
        ("Observation|http://loinc.org|82810-3", 1),
        ("Observation|http://loinc.org|63895-7", 1),
        ("Observation|http://loinc.org|64700-8", 2),
        ("Observation|http://loinc.org|92656-8", 2),
        ("Observation|http://loinc.org|65930-0", 2),
        ("Observation|http://loinc.org|63889-0", 2),
        ("Observation|http://loinc.org|64701-6", 2),
        ("Observation|http://loinc.org|64702-4", 2),
        ("Observation|http://loinc.org|63888-2", 2),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|menstrual-bleeding", 3),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|menstrual-flow", 4),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|menstrual-fluid-volume", 5),
        ("Observation|http://loinc.org|72514-3", 6),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|symptom", 7),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|basal-body-temperature", 8),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|skin-temperature-deviation", 9),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|nightly-skin-temperature", 9),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|cervical-mucus", 10),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|ovulation-test", 11),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|pdg-test", 12),
        ("Observation|http://loinc.org|2106-3", 13),
        ("Observation|http://snomed.info/sct|364316005", 14),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|mood-valence", 15),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|energy-level", 16),
        ("Observation|http://loinc.org|93832-4", 17),
        ("Observation|https://lab.smarthealth.cards/CodeSystem/cycle-log|contraceptive-pill-taken", 18),
        ("MedicationStatement", 19),
    ];
    for &(k, r) in ranks {
        cohort_rank.insert(k.to_owned(), json!(r));
    }

    let mut code_tie_rank = BTreeMap::new();
    for (idx, &code) in ["38268001", "11847009", "90332006", "34364009", "109006003", "30729008", "6247001"]
        .iter()
        .enumerate()
    {
        code_tie_rank.insert(code.to_owned(), json!(idx));
    }

    let mut flow_to_bleeding_map = BTreeMap::new();
    flow_to_bleeding_map.insert("flow-none".into(), json!({ "bleeding": false }));
    for &c in &["flow-spotting", "flow-light", "flow-moderate", "flow-heavy"] {
        flow_to_bleeding_map.insert(c.to_owned(), json!({ "bleeding": true }));
    }

    let vital_cat = json!([{ "coding": [{ "system": SYS_OBS_CAT, "code": "vital-signs", "display": "Vital Signs" }] }]);
    let mut obs_default_category = BTreeMap::new();
    for &c in R4_VITAL_LOINC {
        obs_default_category.insert(c.to_owned(), vital_cat.clone());
    }

    let mut obs_code_default_unit = BTreeMap::new();
    for &(c, u) in &[
        ("menstrual-fluid-volume", "mL"), ("72514-3", "{score}"), ("93832-4", "min"),
        ("92656-8", "/a"), ("65930-0", "{#}/(3.mo)"), ("64702-4", "a"), ("63888-2", "a"),
        ("8867-4", "/min"), ("9279-1", "/min"), ("2708-6", "%"), ("39156-5", "kg/m2"),
        ("8480-6", "mm[Hg]"), ("8462-4", "mm[Hg]"),
    ] {
        obs_code_default_unit.insert(c.to_owned(), json!(u));
    }

    let mut tables = BTreeMap::new();
    tables.insert("cohort_rank".into(), cohort_rank);
    tables.insert("code_tie_rank".into(), code_tie_rank);
    tables.insert("flow_to_bleeding_map".into(), flow_to_bleeding_map);
    tables.insert("obs_default_category".into(), obs_default_category);
    tables.insert("obs_code_default_unit".into(), obs_code_default_unit);

    TableObj {
        id: "cycle-log-tables-v1".into(),
        tables,
        table_rules: Vec::new(),
    }
}

fn build_cycle_view() -> ViewDef {
    let mut roles = BTreeMap::new();
    roles.insert("patient".into(), RoleDef { resource_type: "Patient".into() });
    roles.insert("device".into(), RoleDef { resource_type: "Device".into() });

    let mut rt_buckets = BTreeMap::new();
    for &(rt, b) in &[
        ("Patient", 0), ("Device", 1), ("Condition", 2), ("Procedure", 3),
        ("Observation", 4), ("MedicationStatement", 4),
    ] {
        rt_buckets.insert(rt.to_owned(), b);
    }

    let mut bundle_defaults = BTreeMap::new();
    bundle_defaults.insert("type".into(), json!("collection"));

    ViewDef {
        id: "cycle-log-view-v1".into(),
        profiles: vec![ViewProfile {
            id: "cycle-log-r4-v1".into(),
            match_rule: MatchRule { always: true, ..Default::default() },
            roles,
            entry_sort: Some(EntrySortDef {
                enabled: true,
                rt_buckets,
                date_paths: s_vec(&["effectiveDateTime", "effectivePeriod.start", "performedDateTime"]),
                rank_table: Some("cohort_rank".into()),
                date_prefix_len: Some(10),
                code_tie_table: Some("code_tie_rank".into()),
                numeric_code_systems: vec![SYS_SNOMED.into()],
                time_before_code_types: vec!["MedicationStatement".into()],
            }),
            companion_views: vec![CompanionViewDef {
                id: "flow_to_bleeding".into(),
                source_selector: Selector {
                    resource_type: Some("Observation".into()),
                    system: Some(CS_CYCLE.into()),
                    code: Some("menstrual-flow".into()),
                    ..Default::default()
                },
                target_selector: Selector {
                    resource_type: Some("Observation".into()),
                    system: Some(CS_CYCLE.into()),
                    code: Some("menstrual-bleeding".into()),
                    ..Default::default()
                },
                join_path: "effectiveDateTime".into(),
                key_path: "valueCodeableConcept.coding.code".into(),
                table: "flow_to_bleeding_map".into(),
                template: json!({
                    "resourceType": "Observation",
                    "code": { "coding": [{ "system": CS_CYCLE, "code": "menstrual-bleeding", "display": "Menstrual bleeding" }] },
                    "subject": { "$copySource": "subject" },
                    "effectiveDateTime": { "$copySource": "effectiveDateTime" },
                    "valueBoolean": "{{row.bleeding}}",
                    "device": { "$copySource": "device" }
                }),
            }],
            bundle_defaults,
            resource_rules: vec![
                rt_rule("Condition", BTreeMap::new(), None, vec![
                    ("subject", json!({ "$ref": "patient" })),
                    ("asserter", json!({ "$ref": "patient" })),
                ]),
                rt_rule("Procedure", BTreeMap::new(), None, vec![
                    ("status", json!("completed")),
                    ("subject", json!({ "$ref": "patient" })),
                ]),
                rt_rule("MedicationStatement", BTreeMap::new(), None, vec![
                    ("status", json!("completed")),
                    ("subject", json!({ "$ref": "patient" })),
                ]),
                rt_rule("Observation", BTreeMap::new(), None, vec![
                    ("status", json!("final")),
                    ("subject", json!({ "$ref": "patient" })),
                    ("device", json!({ "$ref": "device" })),
                    ("category", json!({ "$tableLookup": { "table": "obs_default_category", "keyPath": "code.coding.code" } })),
                ]),
            ],
            ..Default::default()
        }],
    }
}

// ---------------------------------------------------------------------------
// 5. Top-Level Pack Compiler Driver
// ---------------------------------------------------------------------------

/// Build all shared atomic per-`CodeSystem` objects and flat runtime domain manifests
/// (`ips`, `ips_eu`, `dental-chart`, `cycle-log`) into `store`, registering 1-byte aliases `1..=4`.
pub fn build_all_packs(store: &mut MerkleStore, repo_root: &Path) -> Result<BuiltPacks> {
    let assets_dir = repo_root.join("assets/merkle-inputs");

    // 1. Canonical FHIR R4 schema + universal spec URIs + zero-leakage public-lexicon TextModelObj
    let (schema_obj, r4_urls_vocab) = import_fshm_to_schema(&assets_dir.join("fhir-schema.bin.br"))?;
    let schema_r4 = store.put_schema(&schema_obj)?;
    let vocab_r4_urls = store.put_vocab(&r4_urls_vocab)?;

    let (tm_obj, _tm_sources) = build_public_text_model(repo_root)?;
    let text_model = store.put_text_model(&tm_obj)?;

    // 2. HL7 THO 7.5.0 + Atomic per-CodeSystem versioned standard terminologies
    let tho_raw_br = std::fs::read(assets_dir.join("tho-7.5.0.tpk.br"))
        .map_err(|e| Error::Io(format!("read tho-7.5.0.tpk.br: {e}")))?;
    let tho_data = brotli_decompress(&tho_raw_br, &[])?;
    let tho_vocab_obj = parse_tpk2_to_vocab(&tho_data, "hl7-tho-7.5.0", Some(("7.5.0", "HL7 THO")))?;
    let vocab_tho = store.put_vocab(&tho_vocab_obj)?;

    let mut atomic_objs: BTreeMap<String, VocabObj> = BTreeMap::new();
    let mut atomic_hashes: BTreeMap<String, Sha256Hash> = BTreeMap::new();
    for rel_path in &[
        "packs/pack-open-clinical.tpk.br",
        "packs/pack-drug-standards.tpk.br",
        "packs/pack-snomed-full.tpk.br",
    ] {
        for (slug, vobj) in split_tpk2_into_atomic_vocabs(&assets_dir.join(rel_path))? {
            let h = store.put_vocab(&vobj)?;
            atomic_hashes.insert(slug.clone(), h);
            atomic_objs.insert(slug, vobj);
        }
    }

    let get_cs_hash = |slug: &str| -> Result<Sha256Hash> {
        atomic_hashes
            .get(slug)
            .copied()
            .ok_or_else(|| Error::NotFound(format!("missing atomic CodeSystem {slug}")))
    };
    let get_cs_obj = |slug: &str| -> Result<VocabObj> {
        atomic_objs
            .get(slug)
            .cloned()
            .ok_or_else(|| Error::NotFound(format!("missing atomic CodeSystem {slug}")))
    };

    // Flat A0 baseline manifest (R4 schema + public-lexicon TextModelObj + universal spec URIs + HL7 THO 7.5.0)
    let schema_hex = hex_encode(&schema_r4);
    let tm_hex = hex_encode(&text_model);
    let a0_baseline = store.put_manifest(&ManifestObj {
        id: "shc2-a0-baseline-v1".into(),
        schema: Some(schema_hex.clone()),
        dict: None,
        text_model: Some(tm_hex.clone()),
        vocab: vec![hex_encode(&vocab_r4_urls), hex_encode(&vocab_tho)],
        ..Default::default()
    })?;

    let mut shared_objects: Vec<(String, Sha256Hash)> = vec![
        ("schema:fhir-r4-core-v1".into(), schema_r4),
        ("text_model:public-lexicon-v1".into(), text_model),
        ("vocab:fhir-r4-spec-uris-v1".into(), vocab_r4_urls),
        ("vocab:hl7-tho-7.5.0".into(), vocab_tho),
    ];
    for (slug, &h) in &atomic_hashes {
        shared_objects.push((format!("vocab:cs-{slug}"), h));
    }
    shared_objects.push(("manifest:shc2-a0-baseline-v1".into(), a0_baseline));

    let mut manifests = BTreeMap::new();
    let mut overlay_objects: BTreeMap<String, Vec<(&'static str, Sha256Hash)>> = BTreeMap::new();

    // 3a. Domain: `ips` (flat manifest selecting atomic clinical + drug CodeSystems + compact hot_ordinals)
    let ips_cs_slugs = [
        "loinc", "ucum", "cvx", "icd-10-cm", "hcpcs", "rxnorm", "who-atc", "edqm", "snomed-ct-int",
    ];
    let ips_local_obj = build_ips_vocab_local();
    let ips_v_local = store.put_vocab(&ips_local_obj)?;

    let mut ips_vocab_objs = vec![r4_urls_vocab.clone()];
    let mut ips_vocab_hashes = vec![hex_encode(&vocab_r4_urls)];
    for slug in ips_cs_slugs {
        ips_vocab_objs.push(get_cs_obj(slug)?);
        ips_vocab_hashes.push(hex_encode(&get_cs_hash(slug)?));
    }
    ips_vocab_objs.push(tho_vocab_obj.clone());
    ips_vocab_hashes.push(hex_encode(&vocab_tho));
    ips_vocab_objs.push(ips_local_obj);
    ips_vocab_hashes.push(hex_encode(&ips_v_local));

    let ips_hot_ords = build_ips_hot_ordinals(&tho_vocab_obj, &ips_vocab_objs, &schema_obj.url_prefixes)?;
    let ips_prior = store.put_prior(&crate::pack_builder::finish_prior(build_ips_prior(ips_hot_ords)))?;
    let ips_table = store.put_table(&build_ips_tables())?;
    let ips_view = store.put_view(&build_ips_view().to_piece())?;
    let ips_manifest = store.put_manifest(&ManifestObj {
        id: "ips-full-v1".into(),
        schema: Some(schema_hex.clone()),
        dict: None,
        text_model: Some(tm_hex.clone()),
        vocab: ips_vocab_hashes.clone(),
        prior: vec![hex_encode(&ips_prior)],
        table: vec![hex_encode(&ips_table)],
        view: vec![hex_encode(&ips_view)],
    })?;
    store.register_alias(1, ips_manifest)?;
    manifests.insert("ips".into(), ips_manifest);
    overlay_objects.insert("ips".into(), vec![
        ("vocab:local", ips_v_local),
        ("prior+hot_ords", ips_prior),
        ("table", ips_table),
        ("view", ips_view),
        ("manifest", ips_manifest),
    ]);

    // 3b. Decentralized Regional Overlay: `ips_eu` (flat build-time composition over `ips`!)
    // Appends eu-nordic vocab chunk at the end so all base SNOMED/LOINC ordinals remain identical,
    // reusing `ips-prior-v1` (with hot_ordinals) and every atomic CodeSystem SHA-256 verbatim!
    let eu_vocab = store.put_vocab(&build_eu_nordic_vocab())?;
    let eu_prior = store.put_prior(&crate::pack_builder::finish_prior(build_eu_nordic_prior()))?;
    let eu_table = store.put_table(&build_eu_nordic_tables())?;
    let eu_view = store.put_view(&build_eu_nordic_view().to_piece())?;
    let mut eu_vocab_hashes = ips_vocab_hashes;
    eu_vocab_hashes.push(hex_encode(&eu_vocab));
    let eu_manifest = store.put_manifest(&ManifestObj {
        id: "ips-eu-nordic-v1".into(),
        schema: Some(schema_hex.clone()),
        dict: None,
        text_model: Some(tm_hex.clone()),
        vocab: eu_vocab_hashes,
        prior: vec![hex_encode(&ips_prior), hex_encode(&eu_prior)],
        table: vec![hex_encode(&ips_table), hex_encode(&eu_table)],
        view: vec![hex_encode(&ips_view), hex_encode(&eu_view)],
    })?;
    store.register_alias(2, eu_manifest)?;
    manifests.insert("ips_eu".into(), eu_manifest);
    overlay_objects.insert("ips_eu".into(), vec![
        ("vocab:eu-overlay", eu_vocab),
        ("prior:eu-overlay", eu_prior),
        ("table:eu-overlay", eu_table),
        ("view:eu-overlay", eu_view),
        ("manifest:eu-overlay", eu_manifest),
    ]);

    // 3c. Domain: `dental-chart` (flat manifest — only THO + dental-chart vocab, ZERO Big-4!)
    let dental_vocab = store.put_vocab(&build_dental_vocab())?;
    let dental_prior = store.put_prior(&crate::pack_builder::finish_prior(build_dental_prior()))?;
    let dental_table = store.put_table(&build_dental_tables())?;
    let dental_view = store.put_view(&build_dental_view().to_piece())?;
    let dental_manifest = store.put_manifest(&ManifestObj {
        id: "dental-chart-v1".into(),
        schema: Some(schema_hex.clone()),
        dict: None,
        text_model: Some(tm_hex.clone()),
        vocab: vec![
            hex_encode(&vocab_r4_urls),
            hex_encode(&dental_vocab),
            hex_encode(&vocab_tho),
        ],
        prior: vec![hex_encode(&dental_prior)],
        table: vec![hex_encode(&dental_table)],
        view: vec![hex_encode(&dental_view)],
    })?;
    store.register_alias(3, dental_manifest)?;
    manifests.insert("dental-chart".into(), dental_manifest);
    overlay_objects.insert("dental-chart".into(), vec![
        ("vocab", dental_vocab),
        ("prior", dental_prior),
        ("table", dental_table),
        ("view", dental_view),
        ("manifest", dental_manifest),
    ]);

    // 3d. Domain: `cycle-log` (flat manifest selecting only relevant atomic CodeSystems — no HCPCS/EDQM/CVX/MDC!)
    let cycle_cs = load_cycle_codesystem(repo_root)?;
    let cycle_vocab = store.put_vocab(&build_cycle_vocab(&cycle_cs))?;
    let cycle_prior = store.put_prior(&crate::pack_builder::finish_prior(build_cycle_prior(&cycle_cs)))?;
    let cycle_table = store.put_table(&build_cycle_tables())?;
    let cycle_view = store.put_view(&build_cycle_view().to_piece())?;
    let cycle_cs_slugs = ["loinc", "ucum", "icd-10-cm", "rxnorm", "who-atc", "snomed-ct-int"];
    let mut cycle_vocab_hashes = vec![hex_encode(&vocab_r4_urls)];
    for slug in cycle_cs_slugs {
        cycle_vocab_hashes.push(hex_encode(&get_cs_hash(slug)?));
    }
    cycle_vocab_hashes.push(hex_encode(&vocab_tho));
    cycle_vocab_hashes.push(hex_encode(&cycle_vocab));

    let cycle_manifest = store.put_manifest(&ManifestObj {
        id: "cycle-log-v1".into(),
        schema: Some(schema_hex),
        dict: None,
        text_model: Some(tm_hex),
        vocab: cycle_vocab_hashes,
        prior: vec![hex_encode(&cycle_prior)],
        table: vec![hex_encode(&cycle_table)],
        view: vec![hex_encode(&cycle_view)],
    })?;
    store.register_alias(4, cycle_manifest)?;
    manifests.insert("cycle-log".into(), cycle_manifest);
    overlay_objects.insert("cycle-log".into(), vec![
        ("vocab", cycle_vocab),
        ("prior", cycle_prior),
        ("table", cycle_table),
        ("view", cycle_view),
        ("manifest", cycle_manifest),
    ]);

    // 4. Modular domain packs (signal + clinical)
    let shared = SharedAssets {
        schema_r4,
        text_model,
        vocab_r4_urls,
        tho_hash: vocab_tho,
        atomic_cs: atomic_hashes,
        schema_obj,
        r4_urls_vocab,
        tho_vocab: tho_vocab_obj,
        atomic_objs,
    };
    crate::packs_signal::register_signal_packs(
        store,
        repo_root,
        &shared,
        &mut manifests,
        &mut overlay_objects,
    )?;
    crate::packs_clinical::register_clinical_packs(
        store,
        repo_root,
        &shared,
        &mut manifests,
        &mut overlay_objects,
    )?;

    // Register sequential 1-byte aliases (5..=15) centrally from DOMAIN_ALIASES
    for &(domain, alias) in DOMAIN_ALIASES {
        if alias >= 5 {
            if let Some(&h) = manifests.get(domain) {
                store.register_alias(alias, h)?;
            }
        }
    }

    // Every key, path and name the pieces declare must be able to take effect (SPEC §3.4, §3.6).
    let mut problems = Vec::new();
    for h in manifests.values() {
        problems.extend(crate::pack_check::check_manifest(&store.resolve_manifest(*h)?));
    }
    if !problems.is_empty() {
        return Err(Error::Format(format!("{} Pack check problems:\n{}", problems.len(), problems.join("\n"))));
    }

    Ok(BuiltPacks {
        schema_r4,
        text_model,
        a0_baseline,
        manifests,
        overlay_objects,
        shared_objects,
    })
}

/// Compile a strict zero-leakage public-lexicon `StaticTextModel` (`TextModelObj`) EXCLUSIVELY
/// from official public assets in `assets/merkle-inputs/`:
/// - `spec-dict-2m.br` (official FHIR R4 spec prose, XHTML narratives, URLs — weight 4x)
/// - `fhir-schema.bin.br` (official FHIR R4 type/element/valueset names & URL prefixes — weight 2x)
/// - `tho-7.5.0.tpk.br`, `packs/pack-open-clinical.tpk.br`, `packs/pack-drug-standards.tpk.br`,
///   `packs/pack-snomed-full.tpk.br`, and `domains/*.tpk.br` (official SNOMED/LOINC/RxNorm/ICD-10-CM/THO/IG
///   concept preferred terms — weight 1x).
///
/// ZERO sample corpus bundles are ever read!
pub fn build_public_text_model(repo_root: &Path) -> Result<(crate::text_ppm::StaticTextModel, Vec<String>)> {
    use crate::text_ppm::StaticTextModel;
    use std::collections::HashMap;

    let inputs = repo_root.join("assets/merkle-inputs");
    let mut o0 = [0u64; 256];
    let mut o1 = vec![0u32; 65536];
    let mut o2: HashMap<u32, u32> = HashMap::with_capacity(262_144);
    let mut o3: HashMap<u32, u32> = HashMap::with_capacity(1_048_576);
    let mut sources: Vec<String> = Vec::new();

    let mut feed_chunk = |data: &[u8], weight: u32| {
        let mut p1: Option<u8> = None;
        let mut p2: Option<u8> = None;
        let mut p3: Option<u8> = None;
        for &b in data {
            if b == b'\n' || b == 0 {
                p1 = None;
                p2 = None;
                p3 = None;
                continue;
            }
            o0[b as usize] += weight as u64;
            if let Some(b0) = p1 {
                let idx1 = ((b0 as usize) << 8) | (b as usize);
                o1[idx1] = o1[idx1].saturating_add(weight);
                if let Some(b1) = p2 {
                    let k2 = ((b1 as u32) << 16) | ((b0 as u32) << 8) | (b as u32);
                    *o2.entry(k2).or_insert(0) += weight;
                    if let Some(b2) = p3 {
                        let k3 = ((b2 as u32) << 24) | ((b1 as u32) << 16) | ((b0 as u32) << 8) | (b as u32);
                        *o3.entry(k3).or_insert(0) += weight;
                    }
                }
            }
            p3 = p2;
            p2 = p1;
            p1 = Some(b);
        }
    };

    // 1. Official FHIR R4 SpecDict-2M (prose, XHTML narratives, URLs, examples from spec)
    let spec_path = inputs.join("spec-dict-2m.br");
    let spec_raw = brotli_decompress(
        &std::fs::read(&spec_path).map_err(|e| Error::Io(format!("read {}: {e}", spec_path.display())))?,
        &[],
    )?;
    feed_chunk(&spec_raw, 4);
    sources.push(format!("spec-dict-2m.br ({} KiB raw, 4x)", spec_raw.len() / 1024));

    // 2. Official FHIR R4 Schema (types, element names, valueset codes, URL prefixes)
    let fshm_path = inputs.join("fhir-schema.bin.br");
    let (schema_obj, spec_uris) = import_fshm_to_schema(&fshm_path)?;
    let mut schema_buf = Vec::with_capacity(64 * 1024);
    for u in &spec_uris.exact_uris { schema_buf.extend_from_slice(u.as_bytes()); schema_buf.push(b'\n'); }
    for p in &schema_obj.url_prefixes { schema_buf.extend_from_slice(p.as_bytes()); schema_buf.push(b'\n'); }
    for t in &schema_obj.types {
        schema_buf.extend_from_slice(t.name.as_bytes()); schema_buf.push(b'\n');
        for e in &t.elements { schema_buf.extend_from_slice(e.name.as_bytes()); schema_buf.push(b'\n'); }
    }
    for vs in &schema_obj.valuesets {
        for c in &vs.codes { schema_buf.extend_from_slice(c.as_bytes()); schema_buf.push(b'\n'); }
    }
    feed_chunk(&schema_buf, 2);
    sources.push(format!("fhir-schema.bin.br ({} KiB strings, 2x)", schema_buf.len() / 1024));

    // 3. Official THO 7.5.0 + Big-4 + IG CodeSystem displays (strictly assets/merkle-inputs/)
    let tpk_paths = [
        "tho-7.5.0.tpk.br",
        "packs/pack-open-clinical.tpk.br",
        "packs/pack-drug-standards.tpk.br",
        "packs/pack-snomed-full.tpk.br",
        "domains/c4dic.tpk.br",
        "domains/oncology-mcode.tpk.br",
        "domains/pacio-adi.tpk.br",
        "domains/pgx-cpic.tpk.br",
    ];
    for rel in tpk_paths {
        let p = inputs.join(rel);
        if !p.exists() { continue; }
        let vocab = import_tpk2_to_vocab(&p, rel)?;
        let mut n_concepts = 0usize;
        for sys in &vocab.systems {
            feed_chunk(sys.uri.as_bytes(), 2);
            if let Ok(concepts) = sys.decode_concepts() {
                n_concepts += concepts.len();
                for c in &concepts {
                    feed_chunk(c.pt.as_bytes(), 1);
                }
            }
        }
        sources.push(format!("{rel} ({n_concepts} official concepts, 1x)"));
    }

    // Quantize Order-0 into 1..=256 (sum ~2048)
    let max_o0 = o0.iter().copied().max().unwrap_or(1).max(1);
    let mut q_o0 = [0u16; 256];
    for i in 0..256 {
        if o0[i] > 0 {
            q_o0[i] = ((o0[i] * 256) / max_o0).clamp(1, 256) as u16;
        }
    }

    // Quantize Order-1: top-24 next bytes per prev byte, scaled to 1..=48
    let mut o1_off = Vec::with_capacity(257);
    let mut o1_pairs = Vec::with_capacity(4096);
    o1_off.push(0u32);
    for b0 in 0..256usize {
        let mut row: Vec<(u8, u32)> = (0..256usize)
            .filter_map(|nx| {
                let c = o1[(b0 << 8) | nx];
                if c >= 4 { Some((nx as u8, c)) } else { None }
            })
            .collect();
        row.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        row.truncate(24);
        let max_c = row.first().map_or(1, |x| x.1).max(1) as u64;
        for (sym, c) in row {
            let w = ((c as u64 * 48) / max_c).clamp(1, 48) as u8;
            o1_pairs.push((sym, w));
        }
        o1_off.push(o1_pairs.len() as u32);
    }

    // Quantize Order-2: group by 16-bit ctx, keep top 16,000 contexts (top-14 next bytes, weight 1..=64)
    let mut o2_by_ctx: HashMap<u16, Vec<(u8, u32)>> = HashMap::with_capacity(32_768);
    for (k, c) in o2 {
        if c >= 2 {
            o2_by_ctx.entry((k >> 8) as u16).or_default().push(((k & 0xFF) as u8, c));
        }
    }
    let mut o2_ctxs: Vec<(u16, u64, Vec<(u8, u32)>)> = o2_by_ctx
        .into_iter()
        .filter_map(|(ctx, mut row)| {
            let tot: u64 = row.iter().map(|x| x.1 as u64).sum();
            if tot < 8 { return None; }
            row.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            row.truncate(14);
            Some((ctx, tot, row))
        })
        .collect();
    o2_ctxs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    o2_ctxs.truncate(16_000);
    o2_ctxs.sort_by_key(|x| x.0);
    let mut o2_keys = Vec::with_capacity(o2_ctxs.len());
    let mut o2_off = Vec::with_capacity(o2_ctxs.len() + 1);
    let mut o2_pairs = Vec::with_capacity(o2_ctxs.len() * 8);
    o2_off.push(0u32);
    for (ctx, _, row) in o2_ctxs {
        let max_c = row.first().map_or(1, |x| x.1).max(1) as u64;
        o2_keys.push(ctx);
        for (sym, c) in row {
            let w = ((c as u64 * 64) / max_c).clamp(1, 64) as u8;
            o2_pairs.push((sym, w));
        }
        o2_off.push(o2_pairs.len() as u32);
    }

    // Quantize Order-3: group by 24-bit ctx, keep top 64,000 contexts (top-10 next bytes, weight 1..=64)
    let mut o3_by_ctx: HashMap<u32, Vec<(u8, u32)>> = HashMap::with_capacity(131_072);
    for (k, c) in o3 {
        if c >= 2 {
            o3_by_ctx.entry(k >> 8).or_default().push(((k & 0xFF) as u8, c));
        }
    }
    let mut o3_ctxs: Vec<(u32, u64, Vec<(u8, u32)>)> = o3_by_ctx
        .into_iter()
        .filter_map(|(ctx, mut row)| {
            let tot: u64 = row.iter().map(|x| x.1 as u64).sum();
            if tot < 6 { return None; }
            row.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            row.truncate(10);
            Some((ctx, tot, row))
        })
        .collect();
    o3_ctxs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    o3_ctxs.truncate(64_000);
    o3_ctxs.sort_by_key(|x| x.0);
    let mut o3_keys = Vec::with_capacity(o3_ctxs.len());
    let mut o3_off = Vec::with_capacity(o3_ctxs.len() + 1);
    let mut o3_pairs = Vec::with_capacity(o3_ctxs.len() * 6);
    o3_off.push(0u32);
    for (ctx, _, row) in o3_ctxs {
        let max_c = row.first().map_or(1, |x| x.1).max(1) as u64;
        o3_keys.push(ctx);
        for (sym, c) in row {
            let w = ((c as u64 * 64) / max_c).clamp(1, 64) as u8;
            o3_pairs.push((sym, w));
        }
        o3_off.push(o3_pairs.len() as u32);
    }

    Ok((
        StaticTextModel {
            o0: q_o0,
            o1_off,
            o1_pairs,
            o2_keys,
            o2_off,
            o2_pairs,
            o3_keys,
            o3_off,
            o3_pairs,
        },
        sources,
    ))
}
