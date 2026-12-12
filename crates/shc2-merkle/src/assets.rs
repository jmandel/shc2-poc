//! Reproducible compilation of the public R4, terminology and prose inputs.
use crate::schema::{
    FhirElemDef, FhirTypeDef, SchemaObj, ValueSetDef, ELEM_FLAG_HAS_VS, ELEM_FLAG_IS_ARRAY,
    ELEM_FLAG_IS_BOILERPLATE, ELEM_FLAG_IS_CHOICE, TYPE_KIND_BACKBONE, TYPE_KIND_COMPLEX,
    TYPE_KIND_RESOURCE,
};
use crate::vocab::read_uvarint;
use crate::{brotli_decompress, Error, Result, VocabConcept, VocabObj, VocabSystem};
use std::path::Path;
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
        let v = *b
            .get(*p)
            .ok_or_else(|| Error::Format("FSHM truncated u8".into()))?;
        *p += 1;
        Ok(v)
    };
    let read_u16_le = |b: &[u8], p: &mut usize| -> Result<u16> {
        let s = b
            .get(*p..*p + 2)
            .ok_or_else(|| Error::Format("FSHM truncated u16".into()))?;
        *p += 2;
        Ok(u16::from_le_bytes([s[0], s[1]]))
    };
    let read_u32_le = |b: &[u8], p: &mut usize| -> Result<u32> {
        let s = b
            .get(*p..*p + 4)
            .ok_or_else(|| Error::Format("FSHM truncated u32".into()))?;
        *p += 4;
        Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    };
    let read_uvar = |b: &[u8], p: &mut usize| -> Result<usize> {
        let v = read_uvarint(b, p)?;
        usize::try_from(v).map_err(|_| Error::Format("FSHM varint overflow".into()))
    };
    let read_str = |b: &[u8], p: &mut usize| -> Result<String> {
        let len = read_uvar(b, p)?;
        let s = b
            .get(*p..*p + len)
            .ok_or_else(|| Error::Format("FSHM truncated string".into()))?;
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
        let versioned = sys.with_version(Some(rel_ver.to_owned()), Some(edition.to_owned()));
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

pub(crate) fn parse_tpk2_to_vocab(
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

/// Compile a strict zero-leakage public-lexicon `StaticTextModel` (`TextModelObj`) EXCLUSIVELY
/// from official public assets in `assets/merkle-inputs/`:
/// - `spec-dict-2m.br` (official FHIR R4 spec prose, XHTML narratives, URLs — weight 4x)
/// - `fhir-schema.bin.br` (official FHIR R4 type/element/valueset names & URL prefixes — weight 2x)
/// - `tho-7.5.0.tpk.br`, `packs/pack-open-clinical.tpk.br`, `packs/pack-drug-standards.tpk.br`,
///   `packs/pack-snomed-full.tpk.br`, and `domains/*.tpk.br` (official SNOMED/LOINC/RxNorm/ICD-10-CM/THO/IG
///   concept preferred terms — weight 1x).
///
/// ZERO sample corpus bundles are ever read!
pub fn build_public_text_model(
    repo_root: &Path,
) -> Result<(crate::text_ppm::StaticTextModel, Vec<String>)> {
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
                        let k3 = ((b2 as u32) << 24)
                            | ((b1 as u32) << 16)
                            | ((b0 as u32) << 8)
                            | (b as u32);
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
        &std::fs::read(&spec_path)
            .map_err(|e| Error::Io(format!("read {}: {e}", spec_path.display())))?,
        &[],
    )?;
    feed_chunk(&spec_raw, 4);
    sources.push(format!(
        "spec-dict-2m.br ({} KiB raw, 4x)",
        spec_raw.len() / 1024
    ));

    // 2. Official FHIR R4 Schema (types, element names, valueset codes, URL prefixes)
    let fshm_path = inputs.join("fhir-schema.bin.br");
    let (schema_obj, spec_uris) = import_fshm_to_schema(&fshm_path)?;
    let mut schema_buf = Vec::with_capacity(64 * 1024);
    for u in &spec_uris.exact_uris {
        schema_buf.extend_from_slice(u.as_bytes());
        schema_buf.push(b'\n');
    }
    for p in &schema_obj.url_prefixes {
        schema_buf.extend_from_slice(p.as_bytes());
        schema_buf.push(b'\n');
    }
    for t in &schema_obj.types {
        schema_buf.extend_from_slice(t.name.as_bytes());
        schema_buf.push(b'\n');
        for e in &t.elements {
            schema_buf.extend_from_slice(e.name.as_bytes());
            schema_buf.push(b'\n');
        }
    }
    for vs in &schema_obj.valuesets {
        for c in &vs.codes {
            schema_buf.extend_from_slice(c.as_bytes());
            schema_buf.push(b'\n');
        }
    }
    feed_chunk(&schema_buf, 2);
    sources.push(format!(
        "fhir-schema.bin.br ({} KiB strings, 2x)",
        schema_buf.len() / 1024
    ));

    // 3. Official THO 7.5.0 + Big-4 + IG CodeSystem displays (strictly assets/merkle-inputs/)
    let tpk_paths = [
        "tho-7.5.0.tpk.br",
        "packs/pack-open-clinical.tpk.br",
        "packs/pack-drug-standards.tpk.br",
        "packs/pack-snomed-full.tpk.br",
        "domains/c4dic.tpk.br",
    ];
    for rel in tpk_paths {
        let p = inputs.join(rel);
        if !p.exists() {
            continue;
        }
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
                if c >= 4 {
                    Some((nx as u8, c))
                } else {
                    None
                }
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
            o2_by_ctx
                .entry((k >> 8) as u16)
                .or_default()
                .push(((k & 0xFF) as u8, c));
        }
    }
    let mut o2_ctxs: Vec<(u16, u64, Vec<(u8, u32)>)> = o2_by_ctx
        .into_iter()
        .filter_map(|(ctx, mut row)| {
            let tot: u64 = row.iter().map(|x| x.1 as u64).sum();
            if tot < 8 {
                return None;
            }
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
            o3_by_ctx
                .entry(k >> 8)
                .or_default()
                .push(((k & 0xFF) as u8, c));
        }
    }
    let mut o3_ctxs: Vec<(u32, u64, Vec<(u8, u32)>)> = o3_by_ctx
        .into_iter()
        .filter_map(|(ctx, mut row)| {
            let tot: u64 = row.iter().map(|x| x.1 as u64).sum();
            if tot < 6 {
                return None;
            }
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
