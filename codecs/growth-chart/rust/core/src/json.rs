//! Strict `#![no_std]`, zero-float, zero-panic Full FHIR Lockdown parser for `growth-chart`.
//!
//! Accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope:
//! `{ "bundle": <Shc2GrowthChartBundle>, "shlink"?: <ShlInput> }`.
//!
//! Strictly validates every resource against the closed `Shc2GrowthChartBundle` profile family
//! (`Patient`, optional `Practitioner`, optional `Organization`, optional `gestational-age`,
//! optional `mid-parental-height`, chronological per-visit `height`/`weight`/`head-circumference`/
//! `bone-age` Observations with per-observation notes, and optional `codec-derived` BMI
//! Observations whose computed values and `derivedFrom` links are verified against the exact
//! pure-integer formula), rejecting any unknown fields, duplicate keys, contained resources,
//! extensions, primitive extensions, `entered-in-error` statuses, dangling references, or
//! tampered derived BMI values.

use crate::model::*;
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts,
    parse_annotation, parse_bundle_envelope, parse_card_input, parse_codeable_concept,
    parse_human_name, parse_quantity_raw, parse_reference, parse_single_code_cc, CardInput,
    JsonDoc, NodeId, ParsedBundle, CODEC_DERIVED_CODE, CODEC_PROVENANCE_SYSTEM,
};
use shc2_codec_kit::{alloc, at, limit, malformed, put, Av, Buf, Mem, Pod, ShlInput, StrRef, R};

const LOINC: &str = "http://loinc.org";
const UCUM: &str = "http://unitsofmeasure.org";
const OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const GROWTH_CS: &str = "https://lab.smarthealth.cards/CodeSystem/growth-chart";

#[derive(Clone, Copy, Default)]
struct VisitEntryRefs {
    height_idx: Option<usize>,
    weight_idx: Option<usize>,
    has_bmi: bool,
}
impl Pod for VisitEntryRefs {}

#[derive(Clone, Copy, Default)]
struct PendingBmi {
    age_days: u16,
    bmi_tenths: u64,
    ref_a: usize,
    ref_b: usize,
}
impl Pod for PendingBmi {}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ObsKind {
    GestationalAge,
    MidParentalHeight,
    HeightStanding,
    HeightRecumbent,
    Weight,
    Bmi,
    HeadCircumference,
    BoneAge,
}

fn check_meta_no_tag(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(res_node, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed on non-derived resources"));
        }
    }
    Ok(())
}

fn check_derived_bmi_meta(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    let meta = doc
        .get_object(res_node, "meta")
        .ok_or(malformed("BMI Observation must carry codec-derived meta.tag"))?;
    let tags = doc
        .get_array(meta, "tag")
        .ok_or(malformed("BMI Observation must carry codec-derived meta.tag"))?;
    if tags.len() != 1 {
        return Err(malformed("derived BMI meta.tag must have exactly 1 entry"));
    }
    let t0 = at(tags, 0);
    if doc.get_str(t0, "system") != Some(CODEC_PROVENANCE_SYSTEM)
        || doc.get_str(t0, "code") != Some(CODEC_DERIVED_CODE)
    {
        return Err(malformed("derived BMI meta.tag must be codec-derived"));
    }
    Ok(())
}

fn push_validated_str<M: Mem>(
    m: &mut M,
    text: &mut Buf,
    s: &str,
    max_len: usize,
) -> R<StrRef> {
    validate_text(s.as_bytes(), max_len)?;
    text.push_str(m, s.as_bytes())
}

/// Strictly parse an exact non-negative decimal JSON number scaled by `10^scale` with zero floats.
/// Rejects negative numbers, scientific notation, leading zeros, and non-zero fractional digits
/// beyond `scale` (e.g. `50.25` when `scale == 1` is rejected as `MALFORMED`).
fn parse_exact_scaled(raw: &str, scale: u8) -> R<u64> {
    let b = raw.as_bytes();
    if b.is_empty() {
        return Err(malformed("empty numeric value"));
    }
    for &c in b {
        if c == b'-' || c == b'+' || c == b'e' || c == b'E' {
            return Err(malformed("negative or scientific notation not allowed"));
        }
    }

    let mut dot_pos: Option<usize> = None;
    for (i, &c) in b.iter().enumerate() {
        if c == b'.' {
            if dot_pos.is_some() {
                return Err(malformed("multiple decimal points"));
            }
            dot_pos = Some(i);
        } else if !c.is_ascii_digit() {
            return Err(malformed("invalid digit in number"));
        }
    }

    let (int_part, frac_part) = match dot_pos {
        Some(pos) => (b.get(..pos).unwrap_or(&[]), b.get(pos + 1..).unwrap_or(&[])),
        None => (b, &[][..]),
    };

    if int_part.is_empty() || (int_part.len() > 1 && at(int_part, 0) == b'0') {
        return Err(malformed("invalid integer part in numeric value"));
    }
    if dot_pos.is_some() && frac_part.is_empty() {
        return Err(malformed("trailing decimal point"));
    }
    if scale == 0 && dot_pos.is_some() {
        return Err(malformed("integer value required (no decimal point)"));
    }

    let mut val = 0u64;
    for &c in int_part {
        val = val
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as u64))
            .ok_or(malformed("numeric overflow"))?;
    }

    let mut used_frac = 0u8;
    for &c in frac_part {
        if used_frac < scale {
            val = val
                .checked_mul(10)
                .and_then(|x| x.checked_add((c - b'0') as u64))
                .ok_or(malformed("numeric overflow"))?;
            used_frac += 1;
        } else if c != b'0' {
            return Err(malformed("value exceeds supported decimal precision"));
        }
    }

    while used_frac < scale {
        val = val.checked_mul(10).ok_or(malformed("numeric overflow"))?;
        used_frac += 1;
    }

    Ok(val)
}

fn check_single_category(doc: &JsonDoc, obs_node: NodeId, expected_code: &str) -> R<()> {
    let cats = doc
        .get_array(obs_node, "category")
        .ok_or(malformed("Observation.category is required"))?;
    if cats.len() != 1 {
        return Err(malformed("Observation.category must have exactly 1 entry"));
    }
    let code = parse_single_code_cc(doc, at(cats, 0), OBS_CAT)?;
    if code != expected_code {
        return Err(malformed("unexpected Observation.category code"));
    }
    Ok(())
}

fn check_subject_patient(doc: &JsonDoc, bundle: &ParsedBundle, obs_node: NodeId, patient_idx: usize) -> R<()> {
    let subj = doc
        .get(obs_node, "subject")
        .ok_or(malformed("Observation.subject is required"))?;
    let r = parse_reference(doc, subj)?;
    match bundle.resolve_ref(doc, r) {
        Some(idx) if idx == patient_idx => Ok(()),
        _ => Err(malformed("Observation.subject must resolve to Bundle Patient")),
    }
}

fn check_performer_exact(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    obs_node: NodeId,
    pract_idx: Option<usize>,
    org_idx: Option<usize>,
) -> R<()> {
    let expected_count = usize::from(pract_idx.is_some()) + usize::from(org_idx.is_some());
    let Some(perf_node) = doc.get(obs_node, "performer") else {
        if expected_count == 0 {
            return Ok(());
        }
        return Err(malformed(
            "Observation.performer must reference Bundle Practitioner/Organization when present",
        ));
    };
    if expected_count == 0 {
        return Err(malformed(
            "Observation.performer is not allowed when no Practitioner/Organization is in Bundle",
        ));
    }
    let arr = doc
        .as_array(perf_node)
        .ok_or(malformed("Observation.performer must be an array"))?;
    if arr.len() != expected_count {
        return Err(malformed("Observation.performer count mismatch"));
    }
    let mut saw_pract = false;
    let mut saw_org = false;
    for &item in arr {
        let r = parse_reference(doc, item)?;
        let Some(idx) = bundle.resolve_ref(doc, r) else {
            return Err(malformed("dangling Observation.performer reference"));
        };
        if Some(idx) == pract_idx && !saw_pract {
            saw_pract = true;
        } else if Some(idx) == org_idx && !saw_org {
            saw_org = true;
        } else {
            return Err(malformed(
                "Observation.performer must reference each Bundle Practitioner/Organization exactly once",
            ));
        }
    }
    if pract_idx.is_some() != saw_pract || org_idx.is_some() != saw_org {
        return Err(malformed("Observation.performer mismatch"));
    }
    Ok(())
}

fn parse_optional_note<M: Mem>(
    doc: &JsonDoc,
    obs_node: NodeId,
    m: &mut M,
    text: &mut Buf,
) -> R<StrRef> {
    let Some(note_node) = doc.get(obs_node, "note") else {
        return Ok(StrRef::EMPTY);
    };
    let arr = doc
        .as_array(note_node)
        .ok_or(malformed("Observation.note must be an array"))?;
    if arr.len() != 1 {
        return Err(malformed("Observation.note must have exactly 1 entry"));
    }
    let note_str = parse_annotation(doc, at(arr, 0), MAX_NOTE_LEN)?;
    push_validated_str(m, text, note_str, MAX_NOTE_LEN)
}

fn classify_obs_code(doc: &JsonDoc, obs_node: NodeId) -> R<ObsKind> {
    let code_node = doc
        .get(obs_node, "code")
        .ok_or(malformed("Observation.code is required"))?;
    let cc = parse_codeable_concept(doc, code_node, 2, 128)?;
    if cc.coding_len() == 0 {
        return Err(malformed("Observation.code.coding is required"));
    }
    if let Some(t) = cc.text {
        validate_text(t.as_bytes(), 128)?;
    }

    let c0 = cc.coding(doc, 0).ok_or(malformed("missing Coding"))?;
    let s0 = c0.system.ok_or(malformed("Coding.system is required"))?;
    let k0 = c0.code.ok_or(malformed("Coding.code is required"))?;
    if let Some(d0) = c0.display {
        validate_text(d0.as_bytes(), 128)?;
    }

    if cc.coding_len() == 1 {
        if s0 == GROWTH_CS && k0 == "mid-parental-height" {
            if let Some(t) = cc.text {
                if t != "Mid-parental target height" {
                    return Err(malformed(
                        "mid-parental-height code.text must be \"Mid-parental target height\"",
                    ));
                }
            }
            return Ok(ObsKind::MidParentalHeight);
        }
        if cc.text.is_some() {
            return Err(malformed("unexpected Observation.code.text"));
        }
        if s0 == LOINC {
            return match k0 {
                "76516-4" => Ok(ObsKind::GestationalAge),
                "8302-2" => Ok(ObsKind::HeightStanding),
                "29463-7" => Ok(ObsKind::Weight),
                "39156-5" => Ok(ObsKind::Bmi),
                "9843-4" => Ok(ObsKind::HeadCircumference),
                "85151-9" => Ok(ObsKind::BoneAge),
                _ => Err(malformed("unsupported LOINC Observation.code")),
            };
        }
        return Err(malformed("unsupported Observation.code"));
    }

    // Dual coding (exact len == 2)
    if cc.text.is_some() {
        return Err(malformed("unexpected Observation.code.text"));
    }
    let c1 = cc.coding(doc, 1).ok_or(malformed("missing second Coding"))?;
    let s1 = c1.system.ok_or(malformed("Coding.system is required"))?;
    let k1 = c1.code.ok_or(malformed("Coding.code is required"))?;
    if let Some(d1) = c1.display {
        validate_text(d1.as_bytes(), 128)?;
    }
    if s0 != LOINC || s1 != LOINC {
        return Err(malformed("dual-coded Observation must use http://loinc.org"));
    }

    if (k0 == "8302-2" && k1 == "8306-3") || (k0 == "8306-3" && k1 == "8302-2") {
        return Ok(ObsKind::HeightRecumbent);
    }
    if (k0 == "76516-4" && k1 == "18185-9") || (k0 == "18185-9" && k1 == "76516-4") {
        return Ok(ObsKind::GestationalAge);
    }

    Err(malformed("unsupported dual Observation.code"))
}

fn find_or_insert_visit(
    visits: &mut [Visit],
    refs: &mut [VisitEntryRefs],
    nvisits: &mut usize,
    age_days: u16,
) -> R<usize> {
    for i in 0..*nvisits {
        if let Some(v) = visits.get(i) {
            if v.age_days == age_days {
                return Ok(i);
            }
        }
    }
    if *nvisits >= MAX_VISITS {
        return Err(limit("distinct visit dates exceed maximum of 128"));
    }
    let idx = *nvisits;
    put(
        visits,
        idx,
        Visit {
            age_days,
            ..Visit::default()
        },
    );
    put(refs, idx, VisitEntryRefs::default());
    *nvisits += 1;
    Ok(idx)
}

fn parse_visit_age(doc: &JsonDoc, obs_node: NodeId, birth_epoch_days: i64) -> R<u16> {
    let eff = doc.req_str(obs_node, "effectiveDateTime", 16)?;
    let epoch = parse_iso_date_epoch_days(eff.as_bytes())?;
    let diff = epoch - birth_epoch_days;
    if diff < 0 || diff > MAX_AGE_DAYS as i64 {
        return Err(malformed("visit date must be 0..=7670 days after Patient.birthDate"));
    }
    Ok(diff as u16)
}

fn parse_ucum_qty<'a>(
    doc: &'a JsonDoc,
    obs_node: NodeId,
    expected_code: &str,
    expected_unit: &str,
) -> R<&'a str> {
    let q_node = doc
        .get(obs_node, "valueQuantity")
        .ok_or(malformed("Observation.valueQuantity is required"))?;
    let q = parse_quantity_raw(doc, q_node, false)?;
    if q.system != Some(UCUM) {
        return Err(malformed("valueQuantity.system must be http://unitsofmeasure.org"));
    }
    if q.code != Some(expected_code) || q.unit != Some(expected_unit) {
        return Err(malformed("unexpected valueQuantity unit/code"));
    }
    Ok(q.raw_value)
}

/// Strictly parse `{ "bundle": Shc2GrowthChartBundle, "shlink"?: ShlInput }` into `GrowthChart`.
#[inline(never)]
pub fn parse_record<M: Mem>(m: &mut M, text: &mut Buf, input: &[u8]) -> R<GrowthChart> {
    if input.is_empty() {
        return Err(malformed("empty JSON input"));
    }

    let doc = JsonDoc::parse(m, input)?;
    let (bundle_node, shlink) = match parse_card_input(&doc, doc.root, m, text, false)? {
        CardInput::BundleOnly(b) => (b, ShlInput::default()),
        CardInput::BundleAndShlink(b, shl) => {
            let u = text.slice_ref(shl.url);
            validate_text(u, 512)?;
            if u == b"https://" {
                return Err(malformed("shlink.url must not be bare https://"));
            }
            if shl.has_flag {
                validate_text(text.slice_ref(shl.flag), 16)?;
            }
            if shl.has_label {
                validate_text(text.slice_ref(shl.label), 128)?;
            }
            (b, shl)
        }
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("bundle is required (link-only input not supported)"));
        }
    };

    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;
    let bundle = parse_bundle_envelope(&doc, m, bundle_node, "collection", false, false)?;
    check_meta_no_tag(&doc, bundle_node)?;

    // Pass 1: Locate & validate Patient (1..1), Practitioner (0..1), Organization (0..1),
    // and reject unsupported resourceTypes.
    let mut patient_idx: Option<usize> = None;
    let mut pract_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut patient = Patient::default();
    let mut provider = Provider::default();

    for entry in bundle.entries() {
        let rt = doc.str_from_ref(entry.resource_type);
        let res = entry.resource;
        match rt {
            "Patient" => {
                if patient_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 Patient"));
                }
                check_domain_resource_closed(&doc, res, &["name", "gender", "birthDate"], false)?;
                check_meta_no_tag(&doc, res)?;

                if let Some(name_node) = doc.get(res, "name") {
                    let arr = doc
                        .as_array(name_node)
                        .ok_or(malformed("Patient.name must be an array"))?;
                    if arr.len() != 1 {
                        return Err(malformed("Patient.name must have exactly 1 entry"));
                    }
                    let hn = parse_human_name(&doc, at(arr, 0), MAX_NAME_LEN, MAX_GIVEN_NAMES)?;
                    if hn.text.is_some() {
                        return Err(malformed("Patient.name.text is not allowed"));
                    }
                    if let Some(fam) = hn.family {
                        patient.family = push_validated_str(m, text, fam, MAX_NAME_LEN)?;
                    }
                    let ng = hn.given_len();
                    for i in 0..ng {
                        let g = hn
                            .given(&doc, i)
                            .ok_or(malformed("invalid Patient.name.given"))?;
                        let gref = push_validated_str(m, text, g, MAX_NAME_LEN)?;
                        put(&mut patient.given, i, gref);
                    }
                    patient.ngiven = ng as u8;
                }

                let gender = doc.req_str(res, "gender", 16)?;
                patient.sex = parse_sex(gender.as_bytes())?;
                let bdate = doc.req_str(res, "birthDate", 16)?;
                patient.birth_days = parse_birth_days(bdate.as_bytes())?;
                patient_idx = Some(entry.index as usize);
            }
            "Practitioner" => {
                if pract_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 Practitioner"));
                }
                check_domain_resource_closed(&doc, res, &["name"], false)?;
                check_meta_no_tag(&doc, res)?;
                let arr = doc
                    .get_array(res, "name")
                    .ok_or(malformed("Practitioner.name is required"))?;
                if arr.len() != 1 {
                    return Err(malformed("Practitioner.name must have exactly 1 entry"));
                }
                let n0 = at(arr, 0);
                check_keys(&doc, n0, &["text"])?;
                let pname = doc.req_str(n0, "text", MAX_PROVIDER_LEN)?;
                provider.name = push_validated_str(m, text, pname, MAX_PROVIDER_LEN)?;
                pract_idx = Some(entry.index as usize);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 Organization"));
                }
                check_domain_resource_closed(&doc, res, &["name"], false)?;
                check_meta_no_tag(&doc, res)?;
                let cname = doc.req_str(res, "name", MAX_PROVIDER_LEN)?;
                provider.clinic_name = push_validated_str(m, text, cname, MAX_PROVIDER_LEN)?;
                org_idx = Some(entry.index as usize);
            }
            "Observation" => {}
            _ => return Err(malformed("unsupported resourceType in growth-chart Bundle")),
        }
    }

    let Some(pat_idx) = patient_idx else {
        return Err(malformed("Bundle must contain exactly 1 Patient"));
    };

    let birth_epoch_days = EPOCH_1900_DAYS + patient.birth_days as i64;
    let mut birth_buf = [0u8; 10];
    format_date_from_1900(patient.birth_days, &mut birth_buf);

    let visits = alloc::<M, Visit>(m, MAX_VISITS)?;
    let vrefs = alloc::<M, VisitEntryRefs>(m, MAX_VISITS)?;
    let mut nvisits: usize = 0;
    let mut pending_bmis: Av<PendingBmi> = Av::with_cap(m, 16)?;

    // Pass 2: Validate and collect all Observation entries.
    for entry in bundle.entries() {
        if doc.str_from_ref(entry.resource_type) != "Observation" {
            continue;
        }
        let obs = entry.resource;
        let eidx = entry.index as usize;

        let status = doc.req_str(obs, "status", 32)?;
        if status != "final" {
            return Err(malformed("Observation.status must be \"final\""));
        }

        let kind = classify_obs_code(&doc, obs)?;
        match kind {
            ObsKind::GestationalAge => {
                if patient.has_ga_weeks {
                    return Err(malformed("duplicate gestational age Observation"));
                }
                check_domain_resource_closed(
                    &doc,
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "valueQuantity",
                    ],
                    false,
                )?;
                check_meta_no_tag(&doc, obs)?;
                check_single_category(&doc, obs, "exam")?;
                check_subject_patient(&doc, &bundle, obs, pat_idx)?;

                let eff = doc.req_str(obs, "effectiveDateTime", 16)?;
                if eff.as_bytes() != &birth_buf {
                    return Err(malformed(
                        "gestational-age effectiveDateTime must equal Patient.birthDate",
                    ));
                }

                let q_node = doc
                    .get(obs, "valueQuantity")
                    .ok_or(malformed("gestational-age valueQuantity is required"))?;
                let q = parse_quantity_raw(&doc, q_node, false)?;
                if q.system != Some(UCUM) {
                    return Err(malformed("gestational-age valueQuantity.system must be UCUM"));
                }
                if q.code == Some("wk") && q.unit == Some("wk") {
                    let wk = parse_exact_scaled(q.raw_value, 0)?;
                    if wk < MIN_GA_WEEKS as u64 || wk > MAX_GA_WEEKS as u64 {
                        return Err(malformed("gestational age weeks must be 22..=44"));
                    }
                    patient.has_ga_weeks = true;
                    patient.ga_weeks = wk as u8;
                    patient.has_ga_days = false;
                } else if q.code == Some("d") && q.unit == Some("d") {
                    let total_d = parse_exact_scaled(q.raw_value, 0)?;
                    if total_d < MIN_GA_TOTAL_DAYS as u64 || total_d > MAX_GA_TOTAL_DAYS as u64 {
                        return Err(malformed("gestational age days must be 154..=314"));
                    }
                    patient.has_ga_weeks = true;
                    patient.ga_weeks = (total_d / 7) as u8;
                    patient.has_ga_days = true;
                    patient.ga_days = (total_d % 7) as u8;
                } else {
                    return Err(malformed("gestational-age unit/code must be wk or d"));
                }
            }
            ObsKind::MidParentalHeight => {
                if patient.has_mph {
                    return Err(malformed("duplicate mid-parental-height Observation"));
                }
                check_domain_resource_closed(
                    &doc,
                    obs,
                    &["status", "category", "code", "subject", "valueQuantity"],
                    false,
                )?;
                check_meta_no_tag(&doc, obs)?;
                check_single_category(&doc, obs, "exam")?;
                check_subject_patient(&doc, &bundle, obs, pat_idx)?;

                let raw = parse_ucum_qty(&doc, obs, "cm", "cm")?;
                let mm = parse_exact_scaled(raw, 1)?;
                if mm < MIN_MPH_MM as u64 || mm > MAX_MPH_MM as u64 {
                    return Err(malformed("mid-parental height must be 120.0..=210.0 cm"));
                }
                patient.has_mph = true;
                patient.mph_mm = mm as u16;
            }
            ObsKind::HeightStanding | ObsKind::HeightRecumbent => {
                check_domain_resource_closed(
                    &doc,
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "performer",
                        "valueQuantity",
                        "note",
                    ],
                    false,
                )?;
                check_meta_no_tag(&doc, obs)?;
                check_single_category(&doc, obs, "vital-signs")?;
                check_subject_patient(&doc, &bundle, obs, pat_idx)?;
                check_performer_exact(&doc, &bundle, obs, pract_idx, org_idx)?;

                let age = parse_visit_age(&doc, obs, birth_epoch_days)?;
                let raw = parse_ucum_qty(&doc, obs, "cm", "cm")?;
                let mm = parse_exact_scaled(raw, 1)?;
                if mm < MIN_HEIGHT_MM as u64 || mm > MAX_HEIGHT_MM as u64 {
                    return Err(malformed("height must be 20.0..=230.0 cm"));
                }
                let note = parse_optional_note(&doc, obs, m, text)?;

                let vi = find_or_insert_visit(visits, vrefs, &mut nvisits, age)?;
                let Some(v) = visits.get_mut(vi) else {
                    return Err(malformed("visit index out of bounds"));
                };
                if v.has_height {
                    return Err(malformed("duplicate height Observation on same visit date"));
                }
                v.has_height = true;
                v.height_mm = mm as u16;
                v.height_pos = if kind == ObsKind::HeightRecumbent {
                    POS_RECUMBENT
                } else {
                    POS_STANDING
                };
                v.height_note = note;
                if let Some(vr) = vrefs.get_mut(vi) {
                    vr.height_idx = Some(eidx);
                }
            }
            ObsKind::Weight => {
                check_domain_resource_closed(
                    &doc,
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "performer",
                        "valueQuantity",
                        "note",
                    ],
                    false,
                )?;
                check_meta_no_tag(&doc, obs)?;
                check_single_category(&doc, obs, "vital-signs")?;
                check_subject_patient(&doc, &bundle, obs, pat_idx)?;
                check_performer_exact(&doc, &bundle, obs, pract_idx, org_idx)?;

                let age = parse_visit_age(&doc, obs, birth_epoch_days)?;
                let raw = parse_ucum_qty(&doc, obs, "kg", "kg")?;
                let dag = parse_exact_scaled(raw, 2)?;
                if dag < MIN_WEIGHT_DAG as u64 || dag > MAX_WEIGHT_DAG as u64 {
                    return Err(malformed("weight must be 0.30..=250.00 kg"));
                }
                let note = parse_optional_note(&doc, obs, m, text)?;

                let vi = find_or_insert_visit(visits, vrefs, &mut nvisits, age)?;
                let Some(v) = visits.get_mut(vi) else {
                    return Err(malformed("visit index out of bounds"));
                };
                if v.has_weight {
                    return Err(malformed("duplicate weight Observation on same visit date"));
                }
                v.has_weight = true;
                v.weight_dag = dag as u16;
                v.weight_note = note;
                if let Some(vr) = vrefs.get_mut(vi) {
                    vr.weight_idx = Some(eidx);
                }
            }
            ObsKind::HeadCircumference => {
                check_domain_resource_closed(
                    &doc,
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "performer",
                        "valueQuantity",
                        "note",
                    ],
                    false,
                )?;
                check_meta_no_tag(&doc, obs)?;
                check_single_category(&doc, obs, "vital-signs")?;
                check_subject_patient(&doc, &bundle, obs, pat_idx)?;
                check_performer_exact(&doc, &bundle, obs, pract_idx, org_idx)?;

                let age = parse_visit_age(&doc, obs, birth_epoch_days)?;
                let raw = parse_ucum_qty(&doc, obs, "cm", "cm")?;
                let mm = parse_exact_scaled(raw, 1)?;
                if mm < MIN_HC_MM as u64 || mm > MAX_HC_MM as u64 {
                    return Err(malformed("head circumference must be 20.0..=70.0 cm"));
                }
                let note = parse_optional_note(&doc, obs, m, text)?;

                let vi = find_or_insert_visit(visits, vrefs, &mut nvisits, age)?;
                let Some(v) = visits.get_mut(vi) else {
                    return Err(malformed("visit index out of bounds"));
                };
                if v.has_hc {
                    return Err(malformed("duplicate head circumference Observation on same visit date"));
                }
                v.has_hc = true;
                v.hc_mm = mm as u16;
                v.hc_note = note;
            }
            ObsKind::BoneAge => {
                check_domain_resource_closed(
                    &doc,
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "performer",
                        "valueQuantity",
                        "note",
                    ],
                    false,
                )?;
                check_meta_no_tag(&doc, obs)?;
                check_single_category(&doc, obs, "imaging")?;
                check_subject_patient(&doc, &bundle, obs, pat_idx)?;
                check_performer_exact(&doc, &bundle, obs, pract_idx, org_idx)?;

                let age = parse_visit_age(&doc, obs, birth_epoch_days)?;
                let raw = parse_ucum_qty(&doc, obs, "mo", "mo")?;
                let mo = parse_exact_scaled(raw, 0)?;
                if mo > MAX_BONE_AGE_MONTHS as u64 {
                    return Err(malformed("bone age must be 0..=240 mo"));
                }
                let note = parse_optional_note(&doc, obs, m, text)?;

                let vi = find_or_insert_visit(visits, vrefs, &mut nvisits, age)?;
                let Some(v) = visits.get_mut(vi) else {
                    return Err(malformed("visit index out of bounds"));
                };
                if v.has_bone_age {
                    return Err(malformed("duplicate bone age Observation on same visit date"));
                }
                v.has_bone_age = true;
                v.bone_age_months = mo as u8;
                v.bone_age_note = note;
            }
            ObsKind::Bmi => {
                check_domain_resource_closed(
                    &doc,
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "valueQuantity",
                        "derivedFrom",
                    ],
                    false,
                )?;
                check_derived_bmi_meta(&doc, obs)?;
                check_single_category(&doc, obs, "vital-signs")?;
                check_subject_patient(&doc, &bundle, obs, pat_idx)?;

                let age = parse_visit_age(&doc, obs, birth_epoch_days)?;
                if age < AGE_24_MONTHS_DAYS {
                    return Err(malformed("derived BMI requires visit age >= 730 days"));
                }
                let raw = parse_ucum_qty(&doc, obs, "kg/m2", "kg/m2")?;
                let bmi_tenths = parse_exact_scaled(raw, 1)?;

                let df_arr = doc
                    .get_array(obs, "derivedFrom")
                    .ok_or(malformed("derived BMI requires derivedFrom"))?;
                if df_arr.len() != 2 {
                    return Err(malformed("derived BMI derivedFrom must have exactly 2 references"));
                }
                let ra_str = parse_reference(&doc, at(df_arr, 0))?;
                let rb_str = parse_reference(&doc, at(df_arr, 1))?;
                let Some(ref_a) = bundle.resolve_ref(&doc, ra_str) else {
                    return Err(malformed("dangling derivedFrom reference in BMI Observation"));
                };
                let Some(ref_b) = bundle.resolve_ref(&doc, rb_str) else {
                    return Err(malformed("dangling derivedFrom reference in BMI Observation"));
                };
                if ref_a == ref_b {
                    return Err(malformed("duplicate derivedFrom reference in BMI Observation"));
                }

                if pending_bmis.n >= MAX_VISITS {
                    return Err(limit("BMI Observations exceed maximum visit count"));
                }
                pending_bmis.push(
                    m,
                    PendingBmi {
                        age_days: age,
                        bmi_tenths,
                        ref_a,
                        ref_b,
                    },
                )?;
            }
        }
    }

    if nvisits == 0 {
        return Err(malformed(
            "Bundle must contain at least one direct anthropometric visit Observation",
        ));
    }

    // Pass 3: Verify every optional codec-derived BMI Observation against its visit's exact height & weight.
    for bmi in pending_bmis.as_slice() {
        let mut found: Option<usize> = None;
        for i in 0..nvisits {
            if visits.get(i).map(|v| v.age_days) == Some(bmi.age_days) {
                found = Some(i);
                break;
            }
        }
        let Some(vi) = found else {
            return Err(malformed("derived BMI has no matching visit Observations"));
        };
        let Some(v) = visits.get(vi) else {
            return Err(malformed("visit index out of bounds"));
        };
        if !v.derives_bmi() {
            return Err(malformed(
                "derived BMI requires both height and weight at age >= 730 days",
            ));
        }
        let Some(vr) = vrefs.get_mut(vi) else {
            return Err(malformed("visit ref index out of bounds"));
        };
        if vr.has_bmi {
            return Err(malformed("duplicate derived BMI Observation on same visit date"));
        }
        let (Some(hidx), Some(widx)) = (vr.height_idx, vr.weight_idx) else {
            return Err(malformed("derived BMI missing height/weight references"));
        };
        let refs_match =
            (bmi.ref_a == hidx && bmi.ref_b == widx) || (bmi.ref_a == widx && bmi.ref_b == hidx);
        if !refs_match {
            return Err(malformed(
                "derived BMI derivedFrom must reference that visit's height and weight Observations",
            ));
        }
        let expected_bmi = compute_bmi_tenths(v.weight_dag, v.height_mm);
        if bmi.bmi_tenths != expected_bmi {
            return Err(malformed(
                "derived BMI valueQuantity does not match exact pure-integer BMI formula",
            ));
        }
        vr.has_bmi = true;
    }

    // Sort visits chronologically by age_days (deterministic insertion sort, nvisits <= 128).
    for i in 1..nvisits {
        let key = at(visits, i);
        let mut j = i;
        while j > 0 && at(visits, j - 1).age_days > key.age_days {
            let prev = at(visits, j - 1);
            put(visits, j, prev);
            j -= 1;
        }
        put(visits, j, key);
    }

    Ok(GrowthChart {
        patient,
        provider,
        visits,
        nvisits,
        shlink,
    })
}
