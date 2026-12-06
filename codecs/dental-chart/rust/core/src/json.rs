//! Strict `#![no_std]`, zero-float, zero-panic Full FHIR Lockdown parser for `dental-chart`.
//!
//! Accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope:
//! `{ "bundle": <Shc2DentalChartBundle> }`, `{ "bundle": <Shc2DentalChartBundle>, "shlink": <ShlInput> }`,
//! or `{ "shlink": <ShlInput> }`.
//!
//! Strictly validates every resource against the closed `shc2-dental-chart-*` FHIR R4 profile
//! family, enforces official THO/SNOMED tooth codings (`http://snomed.info/sct`,
//! `http://terminology.hl7.org/CodeSystem/ex-tooth`, and
//! `http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem`), resolves all
//! internal references (`fullUrl` and `ResourceType/id`), verifies optional `codec-derived`
//! `perio-summary` components against pure-integer computation from charted teeth, and projects
//! into the canonical `Chart` wire struct with bit-for-bit `shc_encode(shc_decode(wire)) === wire`.

use crate::model::*;
use crate::tooth::TEETH;
use crate::util::*;
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts, parse_annotation,
    parse_bundle_envelope, parse_card_input, parse_codeable_concept, parse_human_name,
    parse_quantity_raw, parse_reference, CardInput, JsonDoc, NodeId, ParsedBundle,
    ParsedCodeableConcept, CODEC_DERIVED_CODE, CODEC_PROVENANCE_SYSTEM,
};
use shc2_codec_kit::shlink::{MAX_SHL_FLAG_LEN, MAX_SHL_LABEL_LEN, MAX_SHL_URL_LEN};

const CS: &str = "https://lab.smarthealth.cards/CodeSystem/dental-chart";
const SNOMED: &str = "http://snomed.info/sct";
const EX_TOOTH: &str = "http://terminology.hl7.org/CodeSystem/ex-tooth";
const ADA_UNIV: &str = "http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem";
const UCUM: &str = "http://unitsofmeasure.org";
const OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";

fn check_meta_no_tag(doc: &JsonDoc, node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(node, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is only allowed on codec-derived perio-summary"));
        }
    }
    Ok(())
}

fn check_derived_meta_tag(doc: &JsonDoc, node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(node, "meta") {
        if let Some(tags) = doc.get_array(meta, "tag") {
            if tags.len() != 1 {
                return Err(malformed("perio-summary meta.tag must have at most 1 entry"));
            }
            let t0 = at(tags, 0);
            if doc.get_str(t0, "system") != Some(CODEC_PROVENANCE_SYSTEM)
                || doc.get_str(t0, "code") != Some(CODEC_DERIVED_CODE)
            {
                return Err(malformed("perio-summary meta.tag must be codec-provenance#codec-derived"));
            }
        }
    }
    Ok(())
}

fn push_text<M: Mem>(
    mem: &mut M,
    buf: &mut Buf,
    s: &str,
    max_len: usize,
    strict: bool,
    err_msg: &'static str,
) -> R<StrRef> {
    let b = s.as_bytes();
    if b.is_empty() {
        return Err(malformed(err_msg));
    }
    if b.len() > max_len {
        return Err(limit(err_msg));
    }
    if strict {
        if !is_valid_strict_text(b, max_len) {
            return Err(malformed(err_msg));
        }
    } else if !is_valid_text(b) {
        return Err(malformed(err_msg));
    }
    buf.push_str(mem, b)
}

fn validate_closed_cc<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    max_codings: usize,
) -> R<ParsedCodeableConcept<'a>> {
    let cc = parse_codeable_concept(doc, node, max_codings, MAX_CC_TEXT_LEN)?;
    if let Some(t) = cc.text {
        if !is_valid_strict_text(t.as_bytes(), MAX_CC_TEXT_LEN) {
            return Err(malformed("invalid CodeableConcept.text"));
        }
    }
    for i in 0..cc.coding_len() {
        let Some(c) = cc.coding(doc, i) else {
            return Err(malformed("invalid Coding"));
        };
        if let Some(s) = c.system {
            if !is_valid_strict_text(s.as_bytes(), MAX_CC_SYSTEM_LEN) {
                return Err(malformed("invalid Coding.system"));
            }
        }
        if let Some(code) = c.code {
            if !is_valid_strict_text(code.as_bytes(), MAX_CC_CODE_LEN) {
                return Err(malformed("invalid Coding.code"));
            }
        }
        if let Some(disp) = c.display {
            if !is_valid_strict_text(disp.as_bytes(), MAX_CC_DISPLAY_LEN) {
                return Err(malformed("invalid Coding.display"));
            }
        }
    }
    Ok(cc)
}

fn cc_has_coding(doc: &JsonDoc, cc: &ParsedCodeableConcept<'_>, system: &str, code: &str) -> bool {
    for i in 0..cc.coding_len() {
        if let Some(c) = cc.coding(doc, i) {
            if c.system == Some(system) && c.code == Some(code) {
                return true;
            }
        }
    }
    false
}

fn cc_is_single_coding(
    doc: &JsonDoc,
    cc: &ParsedCodeableConcept<'_>,
    system: &str,
    code: &str,
) -> bool {
    if cc.coding_len() != 1 {
        return false;
    }
    match cc.coding(doc, 0) {
        Some(c) => c.system == Some(system) && c.code == Some(code),
        None => false,
    }
}

fn store_custom_cc<M: Mem>(
    doc: &JsonDoc,
    cc: &ParsedCodeableConcept<'_>,
    mem: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    if cc.coding_len() > MAX_CC_CODINGS {
        return Err(limit("CodeableConcept.coding exceeds 4 entries"));
    }
    if codings.n > u16::MAX as usize {
        return Err(limit("too many codings in card"));
    }
    let coding_start = codings.n as u16;
    let n = cc.coding_len();
    for i in 0..n {
        let Some(c) = cc.coding(doc, i) else {
            return Err(malformed("invalid Coding"));
        };
        let (has_system, system) = if let Some(s) = c.system {
            (true, text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_code, code) = if let Some(s) = c.code {
            (true, text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_display, display) = if let Some(s) = c.display {
            (true, text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        codings.push(
            mem,
            Coding {
                has_system,
                system,
                has_code,
                code,
                has_display,
                display,
            },
        )?;
    }
    let (has_text, cc_text) = if let Some(t) = cc.text {
        (true, text.push_str(mem, t.as_bytes())?)
    } else {
        (false, StrRef::EMPTY)
    };
    Ok(CustomCc {
        coding_start,
        coding_len: n as u8,
        has_text,
        text: cc_text,
    })
}

fn resolve_ref_exact(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    ref_node: NodeId,
    expected_idx: usize,
    err_msg: &'static str,
) -> R<()> {
    let r = parse_reference(doc, ref_node)?;
    match bundle.resolve_ref(doc, r) {
        Some(idx) if idx == expected_idx => Ok(()),
        _ => Err(malformed(err_msg)),
    }
}

/// Parse an exact whole-integer UCUM Quantity with no comparator.
fn parse_ucum_int_qty(
    doc: &JsonDoc,
    node: NodeId,
    expected_unit: &str,
    min: i64,
    max: i64,
) -> R<i64> {
    let q = parse_quantity_raw(doc, node, false)?;
    if q.system != Some(UCUM) {
        return Err(malformed("Quantity.system must be http://unitsofmeasure.org"));
    }
    if q.code != Some(expected_unit) || q.unit != Some(expected_unit) {
        return Err(malformed("unexpected UCUM Quantity unit/code"));
    }
    let val_node = doc.get(node, "value").ok_or(malformed("Quantity.value is required"))?;
    let v = doc
        .as_strict_i64(val_node)
        .ok_or(malformed("Quantity.value must be an exact integer"))?;
    if v < min || v > max {
        return Err(malformed("Quantity.value out of bounds"));
    }
    Ok(v)
}

/// Parse an exact non-negative decimal with at most 1 fractional digit into tenths (e.g. 16.7 -> 167, 0 or 0.0 -> 0).
fn parse_tenths_u64(raw: &str, max_tenths: u64) -> R<u64> {
    let b = raw.as_bytes();
    if b.is_empty() || at(b, 0) == b'-' {
        return Err(malformed("expected non-negative tenths decimal"));
    }
    for &c in b {
        if c == b'e' || c == b'E' {
            return Err(malformed("scientific notation is not allowed"));
        }
    }
    let mut dot_pos: Option<usize> = None;
    for (i, &c) in b.iter().enumerate() {
        if c == b'.' {
            if dot_pos.is_some() {
                return Err(malformed("invalid decimal"));
            }
            dot_pos = Some(i);
        } else if !c.is_ascii_digit() {
            return Err(malformed("invalid digit in decimal"));
        }
    }
    let (int_part, frac_part) = match dot_pos {
        Some(p) => (b.get(..p).unwrap_or(&[]), b.get(p + 1..).unwrap_or(&[])),
        None => (b, &[][..]),
    };
    if int_part.is_empty() || (int_part.len() > 1 && at(int_part, 0) == b'0') {
        return Err(malformed("invalid integer part in decimal"));
    }
    if dot_pos.is_some() && frac_part.is_empty() {
        return Err(malformed("trailing decimal point"));
    }
    let mut flen = frac_part.len();
    while flen > 0 && at(frac_part, flen - 1) == b'0' {
        flen -= 1;
    }
    if flen > 1 {
        return Err(malformed("bop-percent must have at most 1 decimal place"));
    }
    let mut whole: u64 = 0;
    for &c in int_part {
        whole = whole
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as u64))
            .ok_or(malformed("decimal overflow"))?;
    }
    let frac: u64 = if flen == 1 {
        (at(frac_part, 0) - b'0') as u64
    } else {
        0
    };
    let tenths = whole
        .checked_mul(10)
        .and_then(|x| x.checked_add(frac))
        .ok_or(malformed("decimal overflow"))?;
    if tenths > max_tenths {
        return Err(malformed("bop-percent out of bounds"));
    }
    Ok(tenths)
}

fn parse_ucum_percent_tenths(doc: &JsonDoc, node: NodeId) -> R<u64> {
    let q = parse_quantity_raw(doc, node, false)?;
    if q.system != Some(UCUM) {
        return Err(malformed("Quantity.system must be http://unitsofmeasure.org"));
    }
    if q.code != Some("%") || q.unit != Some("%") {
        return Err(malformed("bop-percent unit/code must be '%'"));
    }
    parse_tenths_u64(q.raw_value, 1000)
}

fn parse_patient<M: Mem>(doc: &JsonDoc, res: NodeId, mem: &mut M, c: &mut Chart) -> R<()> {
    check_domain_resource_closed(doc, res, &["active", "name", "birthDate"], false)?;
    check_meta_no_tag(doc, res)?;

    if let Some(act_node) = doc.get(res, "active") {
        let act = doc
            .as_bool(act_node)
            .ok_or(malformed("Patient.active must be a boolean"))?;
        if !act {
            return Err(malformed("Patient.active must be true when present"));
        }
    }

    if let Some(names_node) = doc.get(res, "name") {
        let arr = doc
            .as_array(names_node)
            .ok_or(malformed("Patient.name must be an array"))?;
        if arr.len() != 1 {
            return Err(malformed("Patient.name must have exactly 1 HumanName"));
        }
        let hn = parse_human_name(doc, at(arr, 0), MAX_FAMILY, MAX_GIVEN_COUNT)?;
        if hn.text.is_some() {
            return Err(malformed("Patient.name[0].text is not allowed; use family/given"));
        }
        if let Some(fam) = hn.family {
            c.family = push_text(mem, &mut c.text, fam, MAX_FAMILY, false, "invalid Patient.name[0].family")?;
        }
        let gc = hn.given_len();
        if gc > MAX_GIVEN_COUNT {
            return Err(limit("Patient.name[0].given exceeds 4 entries"));
        }
        for i in 0..gc {
            let Some(g) = hn.given(doc, i) else {
                return Err(malformed("invalid Patient.name[0].given"));
            };
            let sr = push_text(mem, &mut c.text, g, MAX_GIVEN_LEN, false, "invalid Patient.name[0].given")?;
            put(&mut c.given, i, sr);
        }
        c.given_count = gc as u8;
    }

    if let Some(bd_str) = doc.opt_str(res, "birthDate", 16)? {
        let days = parse_date_since(bd_str.as_bytes(), 1900, 2099, EPOCH1900)
            .ok_or(malformed("invalid Patient.birthDate (expected YYYY-MM-DD in 1900..2099)"))?;
        c.has_birth_date = true;
        c.birth_date_days = days;
    }

    Ok(())
}

fn parse_practitioner<M: Mem>(doc: &JsonDoc, res: NodeId, mem: &mut M, c: &mut Chart) -> R<()> {
    check_domain_resource_closed(doc, res, &["name"], false)?;
    check_meta_no_tag(doc, res)?;

    let names_node = doc
        .get(res, "name")
        .ok_or(malformed("Practitioner.name is required"))?;
    let arr = doc
        .as_array(names_node)
        .ok_or(malformed("Practitioner.name must be an array"))?;
    if arr.len() != 1 {
        return Err(malformed("Practitioner.name must have exactly 1 HumanName"));
    }
    let hn = parse_human_name(doc, at(arr, 0), MAX_PROVIDER, 1)?;
    if hn.family.is_some() || hn.given_len() > 0 {
        return Err(malformed("Practitioner.name[0] must carry text only"));
    }
    let Some(t) = hn.text else {
        return Err(malformed("Practitioner.name[0].text is required"));
    };
    c.provider = push_text(mem, &mut c.text, t, MAX_PROVIDER, false, "invalid Practitioner.name[0].text")?;
    Ok(())
}

/// Validate common Observation header fields and return parsed `exam_date_days`.
fn parse_obs_common(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res: NodeId,
    patient_idx: usize,
    prac_idx: Option<usize>,
    exam_date_days: &mut Option<u16>,
) -> R<()> {
    let status = doc
        .get_str(res, "status")
        .ok_or(malformed("Observation.status is required"))?;
    if status != "final" {
        return Err(malformed("Observation.status must be \"final\""));
    }

    let cats = doc
        .get_array(res, "category")
        .ok_or(malformed("Observation.category is required"))?;
    if cats.len() != 1 {
        return Err(malformed("Observation.category must have exactly 1 entry"));
    }
    let cat_cc = validate_closed_cc(doc, at(cats, 0), 1)?;
    if cat_cc.text.is_some() || !cc_is_single_coding(doc, &cat_cc, OBS_CAT, "exam") {
        return Err(malformed("Observation.category must be observation-category#exam"));
    }

    let subj_node = doc
        .get(res, "subject")
        .ok_or(malformed("Observation.subject is required"))?;
    resolve_ref_exact(
        doc,
        bundle,
        subj_node,
        patient_idx,
        "Observation.subject must reference the Bundle Patient",
    )?;

    match (prac_idx, doc.get(res, "performer")) {
        (Some(pidx), Some(perf_node)) => {
            let arr = doc
                .as_array(perf_node)
                .ok_or(malformed("Observation.performer must be an array"))?;
            if arr.len() != 1 {
                return Err(malformed("Observation.performer must have exactly 1 entry"));
            }
            resolve_ref_exact(
                doc,
                bundle,
                at(arr, 0),
                pidx,
                "Observation.performer must reference the Bundle Practitioner",
            )?;
        }
        (None, None) => {}
        (Some(_), None) => {
            return Err(malformed(
                "Observation.performer is required when Bundle includes a Practitioner",
            ));
        }
        (None, Some(_)) => {
            return Err(malformed(
                "Observation.performer is not allowed without a Bundle Practitioner",
            ));
        }
    }

    let eff = doc.req_str(res, "effectiveDateTime", 16)?;
    let days = parse_date_since(eff.as_bytes(), 2000, 2099, EPOCH2000)
        .ok_or(malformed("invalid Observation.effectiveDateTime (expected YYYY-MM-DD in 2000..2099)"))?
        as u16;
    match *exam_date_days {
        None => *exam_date_days = Some(days),
        Some(prev) if prev == days => {}
        Some(_) => {
            return Err(malformed("all Observations in Bundle must share one effectiveDateTime"));
        }
    }

    Ok(())
}

/// Resolve a tooth index (`0..32` for Universal `#1..#32`) from a closed `Observation.bodySite`.
/// Accepts only official SNOMED CT (`http://snomed.info/sct`), HL7 THO Oral Site / FDI
/// (`http://terminology.hl7.org/CodeSystem/ex-tooth`), and HL7 THO ADA Universal
/// (`http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem`), requiring every
/// coding to be valid and agree on the same permanent tooth `1..=32`.
fn parse_tooth_body_site(doc: &JsonDoc, res: NodeId) -> R<usize> {
    let bs_node = doc
        .get(res, "bodySite")
        .ok_or(malformed("per-tooth Observation.bodySite is required"))?;
    let cc = validate_closed_cc(doc, bs_node, 3)?;
    if cc.coding_len() == 0 {
        return Err(malformed("Observation.bodySite requires 1..3 standard tooth codings"));
    }

    let mut resolved: Option<usize> = None;
    for i in 0..cc.coding_len() {
        let Some(c) = cc.coding(doc, i) else {
            return Err(malformed("invalid bodySite coding"));
        };
        let Some(sys) = c.system else {
            return Err(malformed("bodySite.coding.system is required"));
        };
        let Some(code) = c.code else {
            return Err(malformed("bodySite.coding.code is required"));
        };

        let idx: usize = if sys == SNOMED {
            let sct = parse_u32_ascii(code.as_bytes())
                .ok_or(malformed("invalid SNOMED CT tooth code"))?;
            let mut found = None;
            for (ti, tm) in TEETH.iter().enumerate() {
                if tm.sctid == sct {
                    found = Some(ti);
                    break;
                }
            }
            found.ok_or(malformed("unknown permanent tooth SNOMED CT code"))?
        } else if sys == EX_TOOTH {
            let fdi = parse_u32_ascii(code.as_bytes())
                .ok_or(malformed("invalid ex-tooth FDI code"))?;
            let mut found = None;
            for (ti, tm) in TEETH.iter().enumerate() {
                if tm.fdi as u32 == fdi {
                    found = Some(ti);
                    break;
                }
            }
            found.ok_or(malformed("unknown permanent tooth ex-tooth FDI code"))?
        } else if sys == ADA_UNIV {
            let univ = parse_u32_ascii(code.as_bytes())
                .ok_or(malformed("invalid ADA Universal tooth code"))?;
            if !(1..=32).contains(&univ) {
                return Err(malformed("ADA Universal tooth code must be 1..32"));
            }
            (univ - 1) as usize
        } else {
            return Err(malformed("unsupported bodySite.coding.system"));
        };

        match resolved {
            None => resolved = Some(idx),
            Some(prev) if prev == idx => {}
            Some(_) => {
                return Err(malformed("conflicting tooth codings in Observation.bodySite"));
            }
        }
    }

    resolved.ok_or(malformed("unable to resolve tooth from Observation.bodySite"))
}

fn surface_bit_from_code(code: &str) -> Option<u8> {
    match code {
        "surface-M" => Some(1u8 << 0),
        "surface-O" => Some(1u8 << 1),
        "surface-D" => Some(1u8 << 2),
        "surface-B" => Some(1u8 << 3),
        "surface-L" => Some(1u8 << 4),
        "surface-I" => Some(1u8 << 5),
        "surface-F" => Some(1u8 << 6),
        "surface-R" => Some(1u8 << 7),
        _ => None,
    }
}

fn surface_bit_from_letter(b: u8) -> Option<u8> {
    match b {
        b'M' => Some(1u8 << 0),
        b'O' => Some(1u8 << 1),
        b'D' => Some(1u8 << 2),
        b'B' => Some(1u8 << 3),
        b'L' => Some(1u8 << 4),
        b'I' => Some(1u8 << 5),
        b'F' => Some(1u8 << 6),
        b'R' => Some(1u8 << 7),
        _ => None,
    }
}

/// Write canonical comma-separated surface letters (e.g. "M,O,D") for `mask` into `out`, returning length.
fn fmt_surface_prefix(mask: u8, out: &mut [u8; 16]) -> usize {
    const LETTERS: [u8; 8] = [b'M', b'O', b'D', b'B', b'L', b'I', b'F', b'R'];
    let mut n = 0usize;
    for i in 0..8 {
        if ((mask >> i) & 1) != 0 {
            if n > 0 {
                put(out, n, b',');
                n += 1;
            }
            put(out, n, at(&LETTERS, i));
            n += 1;
        }
    }
    n
}

/// Returns true if `text` is a comma/space-separated listing of the exact surface letters in `mask`.
fn text_matches_surface_mask(text: &str, mask: u8) -> bool {
    let b = text.as_bytes();
    if b.is_empty() || mask == 0 {
        return false;
    }
    let mut parsed_mask = 0u8;
    let mut i = 0usize;
    let mut expect_letter = true;
    while i < b.len() {
        let ch = at(b, i);
        if expect_letter {
            let Some(bit) = surface_bit_from_letter(ch) else {
                return false;
            };
            if (parsed_mask & bit) != 0 {
                return false;
            }
            parsed_mask |= bit;
            expect_letter = false;
            i += 1;
        } else if ch == b',' || ch == b' ' {
            while i < b.len() && (at(b, i) == b',' || at(b, i) == b' ') {
                i += 1;
            }
            expect_letter = true;
        } else {
            return false;
        }
    }
    !expect_letter && parsed_mask == mask
}

fn parse_surface_vcc<M: Mem>(
    doc: &JsonDoc,
    vcc_node: NodeId,
    mem: &mut M,
    c: &mut Chart,
    allow_full_tooth: bool,
) -> R<SurfaceSet> {
    let cc = validate_closed_cc(doc, vcc_node, 12)?;

    // Check whole-tooth sentinel for restorations
    if allow_full_tooth && cc_is_single_coding(doc, &cc, CS, "full-tooth") {
        if let Some(t) = cc.text {
            if t != "Whole tooth" && t != "Whole tooth / unspecified surfaces" {
                return Err(malformed("unexpected text on full-tooth valueCodeableConcept"));
            }
        }
        return Ok(SurfaceSet::default());
    }

    let mut mask = 0u8;
    let mut custom_indices = [0usize; MAX_CC_CODINGS];
    let mut custom_n = 0usize;

    for i in 0..cc.coding_len() {
        let Some(cd) = cc.coding(doc, i) else {
            return Err(malformed("invalid surface coding"));
        };
        if cd.system == Some(CS) {
            let Some(code) = cd.code else {
                return Err(malformed("missing code in dental-chart surface coding"));
            };
            let Some(bit) = surface_bit_from_code(code) else {
                return Err(malformed("invalid dental-chart surface code"));
            };
            if (mask & bit) != 0 {
                return Err(malformed("duplicate built-in surface coding"));
            }
            mask |= bit;
        } else {
            if custom_n >= MAX_CC_CODINGS {
                return Err(limit("too many custom surface codings (max 4)"));
            }
            put(&mut custom_indices, custom_n, i);
            custom_n += 1;
        }
    }

    // Case 1: Pure built-in surfaces
    if mask != 0 && custom_n == 0 {
        let extra_text = match cc.text {
            None => None,
            Some(t) if text_matches_surface_mask(t, mask) => None,
            Some(t) => Some(t),
        };
        let Some(et) = extra_text else {
            return Ok(SurfaceSet {
                mask,
                custom_start: 0,
                custom_len: 0,
            });
        };
        // Built-in surface mask + extra custom text
        let mut pfx = [0u8; 16];
        let plen = fmt_surface_prefix(mask, &mut pfx);
        let stripped = if et.as_bytes().len() > plen + 1
            && et.as_bytes().get(..plen) == pfx.get(..plen)
            && at(et.as_bytes(), plen) == b','
        {
            et.get(plen + 1..).unwrap_or(et)
        } else {
            et
        };
        if c.custom_ccs.n > u16::MAX as usize {
            return Err(limit("too many custom CodeableConcepts in card"));
        }
        let custom_start = c.custom_ccs.n as u16;
        let t_ref = push_text(mem, &mut c.text, stripped, MAX_CC_TEXT_LEN, true, "invalid surface text")?;
        c.custom_ccs.push(
            mem,
            CustomCc {
                coding_start: 0,
                coding_len: 0,
                has_text: true,
                text: t_ref,
            },
        )?;
        return Ok(SurfaceSet {
            mask,
            custom_start,
            custom_len: 1,
        });
    }

    // Case 2: Pure custom CodeableConcept (no built-in surface codings)
    if mask == 0 {
        if c.custom_ccs.n > u16::MAX as usize {
            return Err(limit("too many custom CodeableConcepts in card"));
        }
        let custom_start = c.custom_ccs.n as u16;
        let stored = store_custom_cc(doc, &cc, mem, &mut c.text, &mut c.codings)?;
        c.custom_ccs.push(mem, stored)?;
        return Ok(SurfaceSet {
            mask: 0,
            custom_start,
            custom_len: 1,
        });
    }

    // Case 3: Mixed built-in surfaces + custom codings (+ optional text)
    if c.codings.n > u16::MAX as usize || c.custom_ccs.n > u16::MAX as usize {
        return Err(limit("too many custom codings in card"));
    }
    let coding_start = c.codings.n as u16;
    let mut first_summary: Option<&str> = None;
    for k in 0..custom_n {
        let ci = at(&custom_indices, k);
        let Some(cd) = cc.coding(doc, ci) else {
            return Err(malformed("invalid custom surface coding"));
        };
        if k == 0 {
            first_summary = cd.display.or(cd.code).or(cd.system);
        }
        let (has_system, system) = if let Some(s) = cd.system {
            (true, c.text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_code, code) = if let Some(s) = cd.code {
            (true, c.text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_display, display) = if let Some(s) = cd.display {
            (true, c.text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        c.codings.push(
            mem,
            Coding {
                has_system,
                system,
                has_code,
                code,
                has_display,
                display,
            },
        )?;
    }

    let mut has_text = false;
    let mut text_ref = StrRef::EMPTY;
    if let Some(t) = cc.text {
        let mut pfx = [0u8; 16];
        let plen = fmt_surface_prefix(mask, &mut pfx);
        let stripped = if t.as_bytes().len() > plen + 1
            && t.as_bytes().get(..plen) == pfx.get(..plen)
            && at(t.as_bytes(), plen) == b','
        {
            t.get(plen + 1..).unwrap_or(t)
        } else {
            t
        };
        if first_summary != Some(stripped) {
            text_ref = push_text(mem, &mut c.text, stripped, MAX_CC_TEXT_LEN, true, "invalid surface text")?;
            has_text = true;
        }
    }

    let custom_start = c.custom_ccs.n as u16;
    c.custom_ccs.push(
        mem,
        CustomCc {
            coding_start,
            coding_len: custom_n as u8,
            has_text,
            text: text_ref,
        },
    )?;

    Ok(SurfaceSet {
        mask,
        custom_start,
        custom_len: 1,
    })
}

fn parse_tooth_status_obs<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res: NodeId,
    patient_idx: usize,
    prac_idx: Option<usize>,
    exam_date_days: &mut Option<u16>,
    mem: &mut M,
    c: &mut Chart,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res,
        &[
            "status",
            "category",
            "code",
            "subject",
            "performer",
            "effectiveDateTime",
            "bodySite",
            "valueCodeableConcept",
        ],
        false,
    )?;
    check_meta_no_tag(doc, res)?;
    parse_obs_common(doc, bundle, res, patient_idx, prac_idx, exam_date_days)?;

    let code_node = doc.get(res, "code").ok_or(malformed("Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node, 1)?;
    if !cc_is_single_coding(doc, &code_cc, CS, "tooth-status") {
        return Err(malformed("tooth-status Observation.code must be dental-chart#tooth-status"));
    }

    let ti = parse_tooth_body_site(doc, res)?;
    if at(&c.teeth, ti).status != ST_OMITTED {
        return Err(malformed("duplicate tooth-status Observation for the same tooth"));
    }

    let v_node = doc
        .get(res, "valueCodeableConcept")
        .ok_or(malformed("tooth-status Observation.valueCodeableConcept is required"))?;
    let vcc = validate_closed_cc(doc, v_node, MAX_CC_CODINGS)?;

    let mut status = ST_CUSTOM;
    let mut status_cc = CustomCc::default();

    if vcc.coding_len() == 1 {
        if let Some(c0) = vcc.coding(doc, 0) {
            if c0.system == Some(CS) {
                let (st_val, canon_disp) = match c0.code {
                    Some("present") => (ST_PRESENT, "Present"),
                    Some("missing") => (ST_MISSING, "Missing"),
                    Some("implant") => (ST_IMPLANT, "Dental implant"),
                    Some("unerupted") => (ST_UNERUPTED, "Unerupted"),
                    Some("root-tip") => (ST_ROOT_TIP, "Retained root tip"),
                    _ => return Err(malformed("unknown dental-chart tooth status code")),
                };
                if (c0.display.is_none() || c0.display == Some(canon_disp))
                    && (vcc.text.is_none() || vcc.text == Some(canon_disp))
                {
                    status = st_val;
                } else {
                    status_cc = store_custom_cc(doc, &vcc, mem, &mut c.text, &mut c.codings)?;
                }
            }
        }
    }

    if status == ST_CUSTOM && status_cc == CustomCc::default() {
        // Reject invalid dental-chart codes in multi-coding status escapes
        for i in 0..vcc.coding_len() {
            if let Some(ci) = vcc.coding(doc, i) {
                if ci.system == Some(CS) {
                    return Err(malformed("unexpected dental-chart code in custom tooth status"));
                }
            }
        }
        status_cc = store_custom_cc(doc, &vcc, mem, &mut c.text, &mut c.codings)?;
    }

    if let Some(t) = c.teeth.get_mut(ti) {
        t.status = status;
        t.status_cc = status_cc;
    }
    Ok(())
}

fn site_idx_from_suffix(suf: &str) -> Option<usize> {
    match suf {
        "MB" => Some(0),
        "B" => Some(1),
        "DB" => Some(2),
        "ML" => Some(3),
        "L" => Some(4),
        "DL" => Some(5),
        _ => None,
    }
}

fn parse_perio_obs(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res: NodeId,
    patient_idx: usize,
    prac_idx: Option<usize>,
    exam_date_days: &mut Option<u16>,
    c: &mut Chart,
    seen_perio_mask: &mut u32,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res,
        &[
            "status",
            "category",
            "code",
            "subject",
            "performer",
            "effectiveDateTime",
            "bodySite",
            "component",
        ],
        false,
    )?;
    check_meta_no_tag(doc, res)?;
    parse_obs_common(doc, bundle, res, patient_idx, prac_idx, exam_date_days)?;

    let code_node = doc.get(res, "code").ok_or(malformed("Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node, 1)?;
    if !cc_is_single_coding(doc, &code_cc, SNOMED, "286546002") {
        return Err(malformed("perio Observation.code must be SNOMED 286546002"));
    }

    let ti = parse_tooth_body_site(doc, res)?;
    let bit = 1u32 << ti;
    if (*seen_perio_mask & bit) != 0 {
        return Err(malformed("duplicate periodontal Observation for the same tooth"));
    }
    *seen_perio_mask |= bit;

    let st = at(&c.teeth, ti).status;
    if st == ST_OMITTED {
        return Err(malformed("periodontal Observation requires a tooth-status Observation"));
    }
    if !(st == ST_PRESENT || st == ST_IMPLANT || st == ST_CUSTOM) {
        return Err(malformed("periodontal findings not allowed for this tooth status"));
    }

    let comps = doc
        .get_array(res, "component")
        .ok_or(malformed("perio Observation.component is required"))?;
    if comps.is_empty() || comps.len() > 20 {
        return Err(malformed("perio Observation.component must have 1..20 entries"));
    }

    let mut probe_mask: u8 = 0;
    let mut probing = [0u8; 6];
    let mut margin_mask: u8 = 0;
    let mut margin = [0i8; 6];
    let mut bop_seen_mask: u8 = 0;
    let mut bop_val_mask: u8 = 0;
    let mut mobility: u8 = 0;
    let mut furcation: u8 = 0;

    for &cn in comps {
        check_keys(doc, cn, &["code", "valueQuantity", "valueBoolean", "valueInteger"])?;
        let c_code_node = doc.get(cn, "code").ok_or(malformed("component.code is required"))?;
        let c_cc = validate_closed_cc(doc, c_code_node, 1)?;
        if c_cc.text.is_some() || c_cc.coding_len() != 1 {
            return Err(malformed("perio component.code must have 1 dental-chart coding"));
        }
        let Some(cd) = c_cc.coding(doc, 0) else {
            return Err(malformed("invalid perio component.code"));
        };
        if cd.system != Some(CS) {
            return Err(malformed("perio component.code.system must be dental-chart"));
        }
        let Some(code) = cd.code else {
            return Err(malformed("perio component.code.code is required"));
        };

        if let Some(suf) = code.strip_prefix("probing-") {
            let Some(si) = site_idx_from_suffix(suf) else {
                return Err(malformed("invalid probing site code"));
            };
            let sbit = 1u8 << si;
            if (probe_mask & sbit) != 0 {
                return Err(malformed("duplicate probing site component"));
            }
            if doc.get(cn, "valueBoolean").is_some() || doc.get(cn, "valueInteger").is_some() {
                return Err(malformed("probing component must use valueQuantity"));
            }
            let qn = doc.get(cn, "valueQuantity").ok_or(malformed("probing component requires valueQuantity"))?;
            let mm = parse_ucum_int_qty(doc, qn, "mm", 0, 15)? as u8;
            probe_mask |= sbit;
            put(&mut probing, si, mm);
        } else if let Some(suf) = code.strip_prefix("margin-") {
            let Some(si) = site_idx_from_suffix(suf) else {
                return Err(malformed("invalid margin site code"));
            };
            let sbit = 1u8 << si;
            if (margin_mask & sbit) != 0 {
                return Err(malformed("duplicate margin site component"));
            }
            if doc.get(cn, "valueBoolean").is_some() || doc.get(cn, "valueInteger").is_some() {
                return Err(malformed("margin component must use valueQuantity"));
            }
            let qn = doc.get(cn, "valueQuantity").ok_or(malformed("margin component requires valueQuantity"))?;
            let mm = parse_ucum_int_qty(doc, qn, "mm", -10, 10)? as i8;
            margin_mask |= sbit;
            put(&mut margin, si, mm);
        } else if let Some(suf) = code.strip_prefix("bop-") {
            let Some(si) = site_idx_from_suffix(suf) else {
                return Err(malformed("invalid bop site code"));
            };
            let sbit = 1u8 << si;
            if (bop_seen_mask & sbit) != 0 {
                return Err(malformed("duplicate bop site component"));
            }
            if doc.get(cn, "valueQuantity").is_some() || doc.get(cn, "valueInteger").is_some() {
                return Err(malformed("bop component must use valueBoolean"));
            }
            let bv = doc
                .get_bool(cn, "valueBoolean")
                .ok_or(malformed("bop component requires valueBoolean"))?;
            bop_seen_mask |= sbit;
            if bv {
                bop_val_mask |= sbit;
            }
        } else if code == "mobility" {
            if mobility != 0 {
                return Err(malformed("duplicate mobility component"));
            }
            if doc.get(cn, "valueQuantity").is_some() || doc.get(cn, "valueBoolean").is_some() {
                return Err(malformed("mobility component must use valueInteger"));
            }
            let vn = doc.get(cn, "valueInteger").ok_or(malformed("mobility requires valueInteger"))?;
            let v = doc
                .as_strict_u64(vn)
                .ok_or(malformed("mobility must be an integer 0..3"))?;
            if v > 3 {
                return Err(malformed("mobility must be 0..3"));
            }
            mobility = (v + 1) as u8;
        } else if code == "furcation" {
            if furcation != 0 {
                return Err(malformed("duplicate furcation component"));
            }
            if doc.get(cn, "valueQuantity").is_some() || doc.get(cn, "valueBoolean").is_some() {
                return Err(malformed("furcation component must use valueInteger"));
            }
            let vn = doc.get(cn, "valueInteger").ok_or(malformed("furcation requires valueInteger"))?;
            let v = doc
                .as_strict_u64(vn)
                .ok_or(malformed("furcation must be an integer 0..3"))?;
            if v > 3 {
                return Err(malformed("furcation must be 0..3"));
            }
            furcation = (v + 1) as u8;
        } else {
            return Err(malformed("unknown component code in perio Observation"));
        }
    }

    if probe_mask != 0 && probe_mask != 0x3F {
        return Err(malformed("probing requires all 6 sites (MB, B, DB, ML, L, DL)"));
    }
    if margin_mask != 0 && margin_mask != 0x3F {
        return Err(malformed("margin requires all 6 sites (MB, B, DB, ML, L, DL)"));
    }
    if bop_seen_mask != 0 && bop_seen_mask != 0x3F {
        return Err(malformed("bop requires all 6 sites (MB, B, DB, ML, L, DL)"));
    }

    if let Some(t) = c.teeth.get_mut(ti) {
        if probe_mask == 0x3F {
            t.has_probing = true;
            t.probing = probing;
        }
        if margin_mask == 0x3F {
            t.has_margin = true;
            t.margin = margin;
        }
        if bop_seen_mask == 0x3F {
            t.has_bop = true;
            t.bop_mask = bop_val_mask;
        }
        t.mobility = mobility;
        t.furcation = furcation;
    }

    Ok(())
}

fn parse_caries_obs<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res: NodeId,
    patient_idx: usize,
    prac_idx: Option<usize>,
    exam_date_days: &mut Option<u16>,
    mem: &mut M,
    c: &mut Chart,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res,
        &[
            "status",
            "category",
            "code",
            "subject",
            "performer",
            "effectiveDateTime",
            "bodySite",
            "valueCodeableConcept",
        ],
        false,
    )?;
    check_meta_no_tag(doc, res)?;
    parse_obs_common(doc, bundle, res, patient_idx, prac_idx, exam_date_days)?;

    let code_node = doc.get(res, "code").ok_or(malformed("Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node, 1)?;
    if !cc_is_single_coding(doc, &code_cc, SNOMED, "80967001") {
        return Err(malformed("caries Observation.code must be SNOMED 80967001"));
    }

    let ti = parse_tooth_body_site(doc, res)?;
    let t0 = at(&c.teeth, ti);
    if t0.status == ST_OMITTED {
        return Err(malformed("caries Observation requires a tooth-status Observation"));
    }
    if !(t0.status == ST_PRESENT || t0.status == ST_ROOT_TIP || t0.status == ST_CUSTOM) {
        return Err(malformed("caries not allowed for this tooth status"));
    }
    if !t0.caries.is_empty() {
        return Err(malformed("duplicate caries Observation for the same tooth"));
    }

    let v_node = doc
        .get(res, "valueCodeableConcept")
        .ok_or(malformed("caries Observation.valueCodeableConcept is required"))?;
    let set = parse_surface_vcc(doc, v_node, mem, c, false)?;
    if set.is_empty() {
        return Err(malformed("caries surfaces must not be empty"));
    }
    if let Some(t) = c.teeth.get_mut(ti) {
        t.caries = set;
    }
    Ok(())
}

fn parse_restoration_obs<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res: NodeId,
    patient_idx: usize,
    prac_idx: Option<usize>,
    exam_date_days: &mut Option<u16>,
    mem: &mut M,
    c: &mut Chart,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res,
        &[
            "status",
            "category",
            "code",
            "subject",
            "performer",
            "effectiveDateTime",
            "bodySite",
            "valueCodeableConcept",
        ],
        false,
    )?;
    check_meta_no_tag(doc, res)?;
    parse_obs_common(doc, bundle, res, patient_idx, prac_idx, exam_date_days)?;

    let ti = parse_tooth_body_site(doc, res)?;
    let t0 = at(&c.teeth, ti);
    if t0.status == ST_OMITTED {
        return Err(malformed("restoration Observation requires a tooth-status Observation"));
    }
    if t0.status == ST_UNERUPTED {
        return Err(malformed("restorations not allowed on unerupted teeth"));
    }
    if (t0.rest_count as usize) >= MAX_RESTORATIONS {
        return Err(malformed("too many restorations on one tooth (max 6)"));
    }

    let code_node = doc.get(res, "code").ok_or(malformed("Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node, MAX_CC_CODINGS)?;

    let mut kind = RK_CUSTOM;
    let mut kind_cc = CustomCc::default();

    if code_cc.coding_len() == 1 {
        if let Some(c0) = code_cc.coding(doc, 0) {
            if c0.system == Some(CS) {
                let (rk_val, canon_disp) = match c0.code {
                    Some("restoration-amalgam") => (RK_AMALGAM, "Amalgam restoration"),
                    Some("restoration-composite") => (RK_COMPOSITE, "Composite restoration"),
                    Some("restoration-crown") => (RK_CROWN, "Dental crown"),
                    Some("restoration-veneer") => (RK_VENEER, "Dental veneer"),
                    Some("restoration-pontic") => (RK_PONTIC, "Bridge pontic"),
                    Some("restoration-root-canal") => (RK_ROOT_CANAL, "Root canal therapy"),
                    Some("restoration-sealant") => (RK_SEALANT, "Dental sealant"),
                    _ => return Err(malformed("invalid dental-chart restoration code")),
                };
                if (c0.display.is_none() || c0.display == Some(canon_disp))
                    && (code_cc.text.is_none() || code_cc.text == Some(canon_disp))
                {
                    kind = rk_val;
                } else {
                    kind_cc = store_custom_cc(doc, &code_cc, mem, &mut c.text, &mut c.codings)?;
                }
            }
        }
    }

    if kind == RK_CUSTOM && kind_cc == CustomCc::default() {
        for i in 0..code_cc.coding_len() {
            if let Some(ci) = code_cc.coding(doc, i) {
                if ci.system == Some(CS) {
                    return Err(malformed("unexpected dental-chart code in custom restoration"));
                }
                if ci.system == Some(SNOMED)
                    && (ci.code == Some("286546002") || ci.code == Some("80967001"))
                {
                    return Err(malformed("reserved SNOMED code cannot be used as restoration"));
                }
            }
        }
        kind_cc = store_custom_cc(doc, &code_cc, mem, &mut c.text, &mut c.codings)?;
    }

    let v_node = doc
        .get(res, "valueCodeableConcept")
        .ok_or(malformed("restoration Observation.valueCodeableConcept is required"))?;
    let surfaces = parse_surface_vcc(doc, v_node, mem, c, true)?;

    let idx = at(&c.teeth, ti).rest_count as usize;
    if let Some(t) = c.teeth.get_mut(ti) {
        put(
            &mut t.restorations,
            idx,
            Restoration {
                kind,
                kind_cc,
                surfaces,
            },
        );
        t.rest_count = (idx + 1) as u8;
    }

    Ok(())
}

/// Strictly validate optional `perio-summary` Observation, extract optional clinical `note`,
/// and verify all 9 derived summary components match `compute_summary(c)` identically.
fn parse_and_verify_perio_summary<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res: NodeId,
    patient_idx: usize,
    prac_idx: Option<usize>,
    exam_date_days: &mut Option<u16>,
    mem: &mut M,
    c: &mut Chart,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res,
        &[
            "status",
            "category",
            "code",
            "subject",
            "performer",
            "effectiveDateTime",
            "note",
            "component",
        ],
        false,
    )?;
    check_derived_meta_tag(doc, res)?;
    parse_obs_common(doc, bundle, res, patient_idx, prac_idx, exam_date_days)?;

    let code_node = doc.get(res, "code").ok_or(malformed("perio-summary.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node, 1)?;
    if !cc_is_single_coding(doc, &code_cc, CS, "perio-summary") {
        return Err(malformed("perio-summary.code must be dental-chart#perio-summary"));
    }

    if let Some(notes_node) = doc.get(res, "note") {
        let arr = doc
            .as_array(notes_node)
            .ok_or(malformed("perio-summary.note must be an array"))?;
        if arr.len() != 1 {
            return Err(malformed("perio-summary.note must have exactly 1 Annotation"));
        }
        let note_str = parse_annotation(doc, at(arr, 0), MAX_NOTE)?;
        c.note = push_text(mem, &mut c.text, note_str, MAX_NOTE, false, "invalid perio-summary note")?;
    }

    let comps = doc
        .get_array(res, "component")
        .ok_or(malformed("perio-summary.component is required"))?;
    if comps.len() != 9 {
        return Err(malformed("perio-summary.component must have exactly 9 summary metrics"));
    }

    let expected = compute_summary(c);
    let mut seen_bits: u16 = 0;

    for &cn in comps {
        check_keys(doc, cn, &["code", "valueQuantity"])?;
        let c_code_node = doc.get(cn, "code").ok_or(malformed("perio-summary component.code is required"))?;
        let c_cc = validate_closed_cc(doc, c_code_node, 1)?;
        if c_cc.text.is_some() || c_cc.coding_len() != 1 {
            return Err(malformed("perio-summary component.code must have 1 dental-chart coding"));
        }
        let Some(cd) = c_cc.coding(doc, 0) else {
            return Err(malformed("invalid perio-summary component.code"));
        };
        if cd.system != Some(CS) {
            return Err(malformed("perio-summary component.code.system must be dental-chart"));
        }
        let Some(code) = cd.code else {
            return Err(malformed("perio-summary component.code.code is required"));
        };
        let qn = doc
            .get(cn, "valueQuantity")
            .ok_or(malformed("perio-summary component requires valueQuantity"))?;

        let bit: u16 = match code {
            "teeth-present" => {
                let v = parse_ucum_int_qty(doc, qn, "{teeth}", 0, 32)? as u64;
                if v != expected.teeth_present {
                    return Err(malformed("derived perio-summary teeth-present disagrees with teeth"));
                }
                1 << 0
            }
            "teeth-missing" => {
                let v = parse_ucum_int_qty(doc, qn, "{teeth}", 0, 32)? as u64;
                if v != expected.teeth_missing {
                    return Err(malformed("derived perio-summary teeth-missing disagrees with teeth"));
                }
                1 << 1
            }
            "teeth-implants" => {
                let v = parse_ucum_int_qty(doc, qn, "{teeth}", 0, 32)? as u64;
                if v != expected.teeth_implants {
                    return Err(malformed("derived perio-summary teeth-implants disagrees with teeth"));
                }
                1 << 2
            }
            "sites-probed" => {
                let v = parse_ucum_int_qty(doc, qn, "{sites}", 0, 192)? as u64;
                if v != expected.sites_probed {
                    return Err(malformed("derived perio-summary sites-probed disagrees with teeth"));
                }
                1 << 3
            }
            "bop-percent" => {
                let v = parse_ucum_percent_tenths(doc, qn)?;
                if v != expected.bop_tenths {
                    return Err(malformed("derived perio-summary bop-percent disagrees with teeth"));
                }
                1 << 4
            }
            "sites-ge-4mm" => {
                let v = parse_ucum_int_qty(doc, qn, "{sites}", 0, 192)? as u64;
                if v != expected.sites_ge4 {
                    return Err(malformed("derived perio-summary sites-ge-4mm disagrees with teeth"));
                }
                1 << 5
            }
            "sites-ge-6mm" => {
                let v = parse_ucum_int_qty(doc, qn, "{sites}", 0, 192)? as u64;
                if v != expected.sites_ge6 {
                    return Err(malformed("derived perio-summary sites-ge-6mm disagrees with teeth"));
                }
                1 << 6
            }
            "max-probing-depth" => {
                let v = parse_ucum_int_qty(doc, qn, "mm", 0, 15)? as u64;
                if v != expected.max_depth {
                    return Err(malformed("derived perio-summary max-probing-depth disagrees with teeth"));
                }
                1 << 7
            }
            "active-caries-teeth" => {
                let v = parse_ucum_int_qty(doc, qn, "{teeth}", 0, 32)? as u64;
                if v != expected.active_caries_teeth {
                    return Err(malformed("derived perio-summary active-caries-teeth disagrees with teeth"));
                }
                1 << 8
            }
            _ => return Err(malformed("unknown component code in perio-summary")),
        };

        if (seen_bits & bit) != 0 {
            return Err(malformed("duplicate component code in perio-summary"));
        }
        seen_bits |= bit;
    }

    if seen_bits != 0x1FF {
        return Err(malformed("perio-summary is missing required summary components"));
    }

    Ok(())
}

fn validate_shlink_strings(c: &Chart) -> R<()> {
    let shl = &c.shlink;
    if !is_valid_strict_text(c.text.slice_ref(shl.url), MAX_SHL_URL_LEN) {
        return Err(malformed("invalid shlink.url"));
    }
    if shl.has_exp && shl.exp > MAX_SAFE_INT {
        return Err(malformed("shlink.exp exceeds safe integer range"));
    }
    if shl.has_flag && !is_valid_strict_text(c.text.slice_ref(shl.flag), MAX_SHL_FLAG_LEN) {
        return Err(malformed("invalid shlink.flag"));
    }
    if shl.has_label && !is_valid_strict_text(c.text.slice_ref(shl.label), MAX_SHL_LABEL_LEN) {
        return Err(malformed("invalid shlink.label"));
    }
    Ok(())
}

/// Strictly parse `{ "bundle"?: <Shc2DentalChartBundle>, "shlink"?: <ShlInput> }` into `Chart`.
pub fn parse_card_json<M: Mem>(mem: &mut M, inp: &[u8]) -> R<Chart> {
    let mut c = Chart::new(mem)?;
    let doc = JsonDoc::parse(mem, inp)?;

    let bundle_node = match parse_card_input(&doc, doc.root, mem, &mut c.text, true)? {
        CardInput::BundleOnly(b) => {
            c.has_clinical = true;
            b
        }
        CardInput::BundleAndShlink(b, shl) => {
            c.shlink = shl;
            validate_shlink_strings(&c)?;
            c.has_clinical = true;
            b
        }
        CardInput::ShlinkOnly(shl) => {
            c.shlink = shl;
            validate_shlink_strings(&c)?;
            c.has_clinical = false;
            return Ok(c);
        }
    };

    // Reject any primitive extension (`_*`) anywhere under Bundle
    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;

    let bundle = parse_bundle_envelope(&doc, mem, bundle_node, "collection", false, false)?;
    check_meta_no_tag(&doc, bundle_node)?;

    if bundle.len() < 2 {
        return Err(malformed("Shc2DentalChartBundle requires at least Patient and 1 Observation"));
    }

    // Pass 1: Classify entries strictly
    let mut patient_idx: Option<usize> = None;
    let mut prac_idx: Option<usize> = None;
    let mut perio_summary_idx: Option<usize> = None;
    let mut tooth_status_indices: Av<u32> = Av::with_cap(mem, 32)?;
    let mut perio_indices: Av<u32> = Av::empty();
    let mut caries_indices: Av<u32> = Av::empty();
    let mut rest_indices: Av<u32> = Av::empty();

    for e in bundle.entries() {
        let rt = doc.str_from_ref(e.resource_type);
        let idx = e.index as usize;
        match rt {
            "Patient" => {
                if patient_idx.is_some() {
                    return Err(malformed("Shc2DentalChartBundle allows at most 1 Patient"));
                }
                patient_idx = Some(idx);
            }
            "Practitioner" => {
                if prac_idx.is_some() {
                    return Err(malformed("Shc2DentalChartBundle allows at most 1 Practitioner"));
                }
                prac_idx = Some(idx);
            }
            "Observation" => {
                let code_node = doc
                    .get(e.resource, "code")
                    .ok_or(malformed("Observation.code is required"))?;
                let code_cc = validate_closed_cc(&doc, code_node, MAX_CC_CODINGS)?;
                if cc_has_coding(&doc, &code_cc, CS, "perio-summary") {
                    if perio_summary_idx.is_some() {
                        return Err(malformed("Shc2DentalChartBundle allows at most 1 perio-summary"));
                    }
                    perio_summary_idx = Some(idx);
                } else if cc_has_coding(&doc, &code_cc, CS, "tooth-status") {
                    if tooth_status_indices.n >= 32 {
                        return Err(malformed("at most 32 tooth-status Observations allowed"));
                    }
                    tooth_status_indices.push(mem, e.index)?;
                } else if cc_has_coding(&doc, &code_cc, SNOMED, "286546002") {
                    if perio_indices.n >= 32 {
                        return Err(malformed("at most 32 perio Observations allowed"));
                    }
                    perio_indices.push(mem, e.index)?;
                } else if cc_has_coding(&doc, &code_cc, SNOMED, "80967001") {
                    if caries_indices.n >= 32 {
                        return Err(malformed("at most 32 caries Observations allowed"));
                    }
                    caries_indices.push(mem, e.index)?;
                } else if doc.get(e.resource, "bodySite").is_some()
                    && doc.get(e.resource, "valueCodeableConcept").is_some()
                {
                    if rest_indices.n >= 32 * MAX_RESTORATIONS {
                        return Err(limit("too many restoration Observations in Bundle"));
                    }
                    rest_indices.push(mem, e.index)?;
                } else {
                    return Err(malformed("unsupported Observation in Shc2DentalChartBundle"));
                }
            }
            _ => {
                return Err(malformed("unsupported resourceType in Shc2DentalChartBundle"));
            }
        }
    }

    let Some(pidx) = patient_idx else {
        return Err(malformed("Shc2DentalChartBundle requires exactly 1 Patient"));
    };
    if perio_summary_idx.is_none() && tooth_status_indices.n == 0 {
        return Err(malformed(
            "Shc2DentalChartBundle requires at least one tooth-status or perio-summary Observation",
        ));
    }

    // Pass 2: Parse Patient and optional Practitioner
    let p_entry = bundle.entry(pidx).ok_or(malformed("missing Patient entry"))?;
    parse_patient(&doc, p_entry.resource, mem, &mut c)?;

    if let Some(pr_idx) = prac_idx {
        let pr_entry = bundle.entry(pr_idx).ok_or(malformed("missing Practitioner entry"))?;
        parse_practitioner(&doc, pr_entry.resource, mem, &mut c)?;
    }

    let mut exam_date_days: Option<u16> = None;

    // Pass 3: Parse tooth-status Observations first
    for &idx in tooth_status_indices.as_slice() {
        let entry = bundle.entry(idx as usize).ok_or(malformed("missing tooth-status entry"))?;
        parse_tooth_status_obs(
            &doc,
            &bundle,
            entry.resource,
            pidx,
            prac_idx,
            &mut exam_date_days,
            mem,
            &mut c,
        )?;
    }

    // Pass 4: Parse perio, caries, and restoration Observations
    let mut seen_perio_mask = 0u32;
    for &idx in perio_indices.as_slice() {
        let entry = bundle.entry(idx as usize).ok_or(malformed("missing perio entry"))?;
        parse_perio_obs(
            &doc,
            &bundle,
            entry.resource,
            pidx,
            prac_idx,
            &mut exam_date_days,
            &mut c,
            &mut seen_perio_mask,
        )?;
    }

    for &idx in caries_indices.as_slice() {
        let entry = bundle.entry(idx as usize).ok_or(malformed("missing caries entry"))?;
        parse_caries_obs(
            &doc,
            &bundle,
            entry.resource,
            pidx,
            prac_idx,
            &mut exam_date_days,
            mem,
            &mut c,
        )?;
    }

    for &idx in rest_indices.as_slice() {
        let entry = bundle.entry(idx as usize).ok_or(malformed("missing restoration entry"))?;
        parse_restoration_obs(
            &doc,
            &bundle,
            entry.resource,
            pidx,
            prac_idx,
            &mut exam_date_days,
            mem,
            &mut c,
        )?;
    }

    // Canonicalize restoration ordering on every tooth
    for i in 0..32 {
        if at(&c.teeth, i).rest_count > 1 {
            let mut t = at(&c.teeth, i);
            sort_restorations(&mut t, &c.text, &c.codings, &c.custom_ccs);
            put(&mut c.teeth, i, t);
        }
    }

    // Pass 5: Verify optional codec-derived perio-summary Observation against computed metrics
    if let Some(sidx) = perio_summary_idx {
        let s_entry = bundle.entry(sidx).ok_or(malformed("missing perio-summary entry"))?;
        parse_and_verify_perio_summary(
            &doc,
            &bundle,
            s_entry.resource,
            pidx,
            prac_idx,
            &mut exam_date_days,
            mem,
            &mut c,
        )?;
    }

    let Some(edays) = exam_date_days else {
        return Err(malformed("missing Observation.effectiveDateTime"));
    };
    c.exam_date_days = edays;

    Ok(c)
}
