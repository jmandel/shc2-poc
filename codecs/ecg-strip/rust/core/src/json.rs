//! Strict closed FHIR R4 `Bundle` parser for `ecg-strip` (`shc_encode`).
//!
//! Parses ONLY the canonical CODEC-ABI v0.2 card-contents envelope
//! `{ "bundle"?: Shc2EcgStripBundle, "shlink"?: ShlInput }` via `shc2_codec_kit::fhir_bundle`
//! (zero floats, zero heap allocator, `#![no_std]`, `#![forbid(unsafe_code)]`).
//!
//! Enforces closed object keys, forbids `contained`, `implicitRules`, `language`, `text`,
//! `extension`, `modifierExtension`, primitive extensions (`_*`), `entered-in-error` statuses,
//! duplicate patients/devices, dangling references, mismatched lead sampling/metadata, and
//! mathematically verifies every sample of optional `codec-derived` limb leads (`III`, `aVR`,
//! `aVL`, `aVF`) against exact integer Einthoven/Goldberger equations.

use crate::model::*;
use crate::util::*;
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts, is_codec_derived,
    parse_bundle_envelope, parse_card_input, parse_codeable_concept, parse_coding, parse_reference,
    CardInput, JsonDoc, NodeId, ParsedBundle, CODEC_DERIVED_CODE, CODEC_PROVENANCE_SYSTEM,
};
use shc2_codec_kit::mem::Decimal;
use shc2_codec_kit::ShlInput;

const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const SYS_UCUM: &str = "http://unitsofmeasure.org";

fn copy_bytes<M: Mem>(mem: &mut M, src: &[u8]) -> R<&'static [u8]> {
    let out = alloc::<M, u8>(mem, src.len())?;
    for (i, &b) in src.iter().enumerate() {
        put(out, i, b);
    }
    Ok(out)
}

fn check_no_meta_tag(doc: &JsonDoc, obj: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(obj, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed on primary ecg-strip resources"));
        }
    }
    Ok(())
}

fn check_derived_meta_tag(doc: &JsonDoc, obs_node: NodeId) -> R<()> {
    let meta = doc
        .get_object(obs_node, "meta")
        .ok_or(malformed("derived limb lead Observation requires meta.tag"))?;
    let tags = doc
        .get_array(meta, "tag")
        .ok_or(malformed("derived limb lead Observation requires meta.tag"))?;
    if tags.len() != 1 {
        return Err(malformed("derived limb lead Observation must have exactly 1 meta.tag"));
    }
    let tag = parse_coding(doc, at(tags, 0), MAX_STR_MED)?;
    if tag.system != Some(CODEC_PROVENANCE_SYSTEM) || tag.code != Some(CODEC_DERIVED_CODE) {
        return Err(malformed("derived limb lead meta.tag must be codec-provenance#codec-derived"));
    }
    if let Some(disp) = tag.display {
        validate_no_ctrl_text(disp.as_bytes(), MAX_STR_MED)?;
    }
    Ok(())
}

/// Converts a non-negative `Decimal` with at most 3 fractional digits to exact `value * 1000`.
fn decimal_to_milli(d: Decimal) -> Option<u64> {
    let d = d.normalize();
    if d.neg || d.scale > 3 {
        return None;
    }
    let mul = match d.scale {
        0 => 1000u64,
        1 => 100u64,
        2 => 10u64,
        3 => 1u64,
        _ => return None,
    };
    d.mantissa.checked_mul(mul)
}

/// Infers exact integer `sampleRateHz` (`50..=1000`) from `valueSampledData.period` (ms)
/// verifying exact round-trip equality with `round(1_000_000 / sr) / 1000`.
pub fn infer_sample_rate_hz(period_dec: Decimal) -> R<u32> {
    let period_milli = decimal_to_milli(period_dec)
        .ok_or(malformed("valueSampledData.period must be a non-negative decimal with <= 3 fractional digits"))?;
    if !(1_000..=20_000).contains(&period_milli) {
        return Err(malformed("valueSampledData.period out of 50..=1000 Hz range"));
    }
    let fs0 = (1_000_000u64 + (period_milli >> 1)) / period_milli.max(1);
    let cands = [fs0.saturating_sub(1), fs0, fs0.saturating_add(1)];
    for &cand in &cands {
        if (MIN_SAMPLE_RATE_HZ as u64..=MAX_SAMPLE_RATE_HZ as u64).contains(&cand) {
            let expected = (1_000_000u64 + (cand >> 1)) / cand.max(1);
            if expected == period_milli {
                return Ok(cand as u32);
            }
        }
    }
    Err(malformed(
        "valueSampledData.period does not match an exact integer sampleRateHz in 50..=1000",
    ))
}

/// Infers exact integer `microvoltsPerUnit` (`1..=1000`) from `valueSampledData.factor` (mV/LSB).
pub fn infer_uv_per_unit(factor_dec: Decimal) -> R<u32> {
    let uv = decimal_to_milli(factor_dec)
        .ok_or(malformed("valueSampledData.factor must be a positive decimal with <= 3 fractional digits"))?;
    if !(MIN_UV_PER_UNIT as u64..=MAX_UV_PER_UNIT as u64).contains(&uv) {
        return Err(malformed("valueSampledData.factor out of 1..=1000 uV/LSB range"));
    }
    Ok(uv as u32)
}

/// Parse a canonical base-10 signed integer token (`0`, `[1-9][0-9]*`, or `-[1-9][0-9]*`) into `i32`.
#[inline]
fn parse_canonical_i32_token(tok: &[u8]) -> R<i32> {
    if tok.is_empty() {
        return Err(malformed("empty sample token in valueSampledData.data"));
    }
    let (neg, digits) = if at(tok, 0) == b'-' {
        let rest = tok.get(1..).unwrap_or(&[]);
        if rest.is_empty() || at(rest, 0) == b'0' {
            return Err(malformed("invalid negative integer in valueSampledData.data"));
        }
        (true, rest)
    } else {
        if tok.len() > 1 && at(tok, 0) == b'0' {
            return Err(malformed("leading zero in valueSampledData.data"));
        }
        (false, tok)
    };
    let mut mag: i64 = 0;
    for &c in digits {
        if !c.is_ascii_digit() {
            return Err(malformed("non-integer token in valueSampledData.data"));
        }
        mag = mag.saturating_mul(10).saturating_add((c - b'0') as i64);
        if mag > 2_147_483_648 {
            return Err(malformed("sample integer overflow in valueSampledData.data"));
        }
    }
    let val = if neg { -mag } else { mag };
    if val < i32::MIN as i64 || val > i32::MAX as i64 {
        return Err(malformed("sample out of i32 range"));
    }
    Ok(val as i32)
}

/// Fast, zero-float two-pass parser for space-separated signed 16-bit integer ADC samples.
fn parse_i16_samples<M: Mem>(mem: &mut M, data: &[u8]) -> R<&'static [Sample]> {
    if data.is_empty() {
        return Err(malformed("valueSampledData.data must not be empty"));
    }
    if at(data, 0) == b' ' || at(data, data.len() - 1) == b' ' {
        return Err(malformed("valueSampledData.data must not have leading or trailing spaces"));
    }
    // Pass 1: exact token count + spacing syntax check
    let mut count = 1usize;
    let mut prev_space = false;
    for &b in data {
        if b == b' ' {
            if prev_space {
                return Err(malformed("consecutive spaces in valueSampledData.data"));
            }
            prev_space = true;
            count += 1;
            if count > MAX_SAMPLES_PER_LEAD {
                return Err(limit("samples per lead exceed 12000"));
            }
        } else {
            prev_space = false;
        }
    }

    let out = alloc::<M, Sample>(mem, count)?;
    let mut idx = 0usize;
    let mut start = 0usize;
    let mut i = 0usize;
    while i <= data.len() {
        if i == data.len() || at(data, i) == b' ' {
            let tok = data.get(start..i).unwrap_or(&[]);
            let v = parse_canonical_i32_token(tok)?;
            if v < i16::MIN as i32 || v > i16::MAX as i32 {
                return Err(malformed("direct lead sample out of i16 range (-32768..=32767)"));
            }
            put(out, idx, Sample(v as i16));
            idx += 1;
            start = i + 1;
        }
        i += 1;
    }
    if idx != count {
        return Err(malformed("internal sample count mismatch"));
    }
    Ok(out)
}

/// Streams and mathematically verifies every sample of a `codec-derived` limb lead (`III`, `aVR`,
/// `aVL`, `aVF`) directly against Einthoven/Goldberger equations on wire leads `I` and `II`.
fn verify_derived_samples(
    data: &[u8],
    derived_id: u8,
    lead_i: &[Sample],
    lead_ii: &[Sample],
) -> R<()> {
    if data.is_empty() {
        return Err(malformed("derived valueSampledData.data must not be empty"));
    }
    if at(data, 0) == b' ' || at(data, data.len() - 1) == b' ' {
        return Err(malformed("derived valueSampledData.data must not have leading or trailing spaces"));
    }
    let expected_len = lead_i.len();
    if lead_ii.len() != expected_len {
        return Err(malformed("lead I and II sample counts differ"));
    }

    let mut idx = 0usize;
    let mut start = 0usize;
    let mut i = 0usize;
    while i <= data.len() {
        if i == data.len() || at(data, i) == b' ' {
            if start == i {
                return Err(malformed("consecutive spaces in derived valueSampledData.data"));
            }
            if idx >= expected_len {
                return Err(malformed("derived limb lead has more samples than leads I and II"));
            }
            let tok = data.get(start..i).unwrap_or(&[]);
            let got = parse_canonical_i32_token(tok)?;
            let want = derive_limb_sample(derived_id, at(lead_i, idx).0 as i32, at(lead_ii, idx).0 as i32);
            if got != want {
                return Err(malformed(
                    "derived limb lead sample does not match Einthoven/Goldberger equation",
                ));
            }
            idx += 1;
            start = i + 1;
        }
        i += 1;
    }
    if idx != expected_len {
        return Err(malformed("derived limb lead sample count does not match leads I and II"));
    }
    Ok(())
}

fn parse_patient_resource<M: Mem>(
    mem: &mut M,
    doc: &JsonDoc,
    pat_node: NodeId,
) -> R<Option<Patient>> {
    check_domain_resource_closed(doc, pat_node, &["name", "birthDate"], false)?;
    check_no_meta_tag(doc, pat_node)?;

    let mut pat = Patient::empty();

    if let Some(names_node) = doc.get(pat_node, "name") {
        let arr = doc
            .as_array(names_node)
            .ok_or(malformed("Patient.name must be an array"))?;
        if arr.len() != 1 {
            return Err(malformed("Patient.name must contain exactly 1 HumanName"));
        }
        let hn = at(arr, 0);
        check_keys(doc, hn, &["family", "given"])?;
        if let Some(fam) = doc.opt_str(hn, "family", MAX_STR_SHORT)? {
            validate_no_ctrl_text(fam.as_bytes(), MAX_STR_SHORT)?;
            pat.family = Some(copy_bytes(mem, fam.as_bytes())?);
        }
        if let Some(g_node) = doc.get(hn, "given") {
            let garr = doc
                .as_array(g_node)
                .ok_or(malformed("Patient.name.given must be an array"))?;
            if garr.is_empty() || garr.len() > MAX_GIVEN {
                return Err(malformed("Patient.name.given must have 1..=4 entries"));
            }
            pat.given_len = garr.len();
            for (i, &gn) in garr.iter().enumerate() {
                let s = doc
                    .as_str(gn)
                    .ok_or(malformed("Patient.name.given entries must be strings"))?;
                validate_no_ctrl_text(s.as_bytes(), MAX_STR_SHORT)?;
                if let Some(slot) = pat.given.get_mut(i) {
                    *slot = copy_bytes(mem, s.as_bytes())?;
                }
            }
        }
        if pat.family.is_none() && pat.given_len == 0 {
            return Err(malformed("Patient.name requires family or given"));
        }
    }

    if let Some(bd) = doc.opt_str(pat_node, "birthDate", 10)? {
        if !is_valid_fhir_date(bd.as_bytes()) {
            return Err(malformed("invalid Patient.birthDate"));
        }
        pat.birth_date = Some(copy_bytes(mem, bd.as_bytes())?);
    }

    if pat.is_empty() {
        Ok(None)
    } else {
        Ok(Some(pat))
    }
}

fn parse_device_resource<M: Mem>(mem: &mut M, doc: &JsonDoc, dev_node: NodeId) -> R<Source> {
    check_domain_resource_closed(doc, dev_node, &["deviceName", "version"], false)?;
    check_no_meta_tag(doc, dev_node)?;

    let dn_arr = doc
        .get_array(dev_node, "deviceName")
        .ok_or(malformed("Device.deviceName is required"))?;
    if dn_arr.len() != 1 {
        return Err(malformed("Device.deviceName must have exactly 1 entry"));
    }
    let dn0 = at(dn_arr, 0);
    check_keys(doc, dn0, &["name", "type"])?;
    let name_str = doc.req_str(dn0, "name", MAX_STR_MED)?;
    validate_no_ctrl_text(name_str.as_bytes(), MAX_STR_MED)?;
    let dtype = doc.req_str(dn0, "type", 32)?;
    if dtype != "user-friendly-name" {
        return Err(malformed("Device.deviceName.type must be \"user-friendly-name\""));
    }
    let name = copy_bytes(mem, name_str.as_bytes())?;

    let version = if let Some(v_node) = doc.get(dev_node, "version") {
        let varr = doc
            .as_array(v_node)
            .ok_or(malformed("Device.version must be an array"))?;
        if varr.len() != 1 {
            return Err(malformed("Device.version must have exactly 1 entry"));
        }
        let v0 = at(varr, 0);
        check_keys(doc, v0, &["value"])?;
        let vstr = doc.req_str(v0, "value", MAX_STR_SHORT)?;
        validate_no_ctrl_text(vstr.as_bytes(), MAX_STR_SHORT)?;
        Some(copy_bytes(mem, vstr.as_bytes())?)
    } else {
        None
    };

    Ok(Source { name, version })
}

fn check_obs_category(doc: &JsonDoc, obs_node: NodeId) -> R<()> {
    let cats = doc
        .get_array(obs_node, "category")
        .ok_or(malformed("Observation.category is required"))?;
    if cats.len() != 1 {
        return Err(malformed("Observation.category must have exactly 1 entry"));
    }
    let cat0 = at(cats, 0);
    check_keys(doc, cat0, &["coding"])?;
    let codings = doc
        .get_array(cat0, "coding")
        .ok_or(malformed("Observation.category.coding is required"))?;
    if codings.len() != 1 {
        return Err(malformed("Observation.category.coding must have exactly 1 entry"));
    }
    let c = parse_coding(doc, at(codings, 0), MAX_STR_MED)?;
    if c.system != Some(SYS_OBS_CAT) || c.code != Some("procedure") {
        return Err(malformed(
            "Observation.category must be observation-category#procedure",
        ));
    }
    if let Some(d) = c.display {
        validate_no_ctrl_text(d.as_bytes(), MAX_STR_MED)?;
    }
    Ok(())
}

fn parse_lead_code<M: Mem>(
    mem: &mut M,
    doc: &JsonDoc,
    obs_node: NodeId,
) -> R<(u8, Option<CodeableConcept>)> {
    let code_node = doc
        .get(obs_node, "code")
        .ok_or(malformed("Observation.code is required"))?;
    let pcc = parse_codeable_concept(doc, code_node, MAX_CC_CODINGS, MAX_STR_LONG)?;
    let mut cc = CodeableConcept::empty();
    cc.ncodings = pcc.coding_len();
    for i in 0..pcc.coding_len() {
        let pc = pcc
            .coding(doc, i)
            .ok_or(malformed("invalid Observation.code.coding"))?;
        let mut c = Coding::empty();
        if let Some(s) = pc.system {
            validate_no_ctrl_text(s.as_bytes(), MAX_STR_MED)?;
            c.system = Some(copy_bytes(mem, s.as_bytes())?);
        }
        if let Some(code) = pc.code {
            validate_no_ctrl_text(code.as_bytes(), MAX_STR_SHORT)?;
            c.code = Some(copy_bytes(mem, code.as_bytes())?);
        }
        if let Some(disp) = pc.display {
            validate_no_ctrl_text(disp.as_bytes(), MAX_STR_MED)?;
            c.display = Some(copy_bytes(mem, disp.as_bytes())?);
        }
        if let Some(slot) = cc.codings.get_mut(i) {
            *slot = c;
        }
    }
    if let Some(txt) = pcc.text {
        validate_no_ctrl_text(txt.as_bytes(), MAX_STR_LONG)?;
        cc.text = Some(copy_bytes(mem, txt.as_bytes())?);
    }
    cc.validate()?;

    if let Some(builtin_id) = match_canonical_builtin_lead_cc(&cc) {
        Ok((builtin_id, None))
    } else {
        Ok((LEAD_CUSTOM, Some(cc)))
    }
}

fn parse_interpretation<M: Mem>(
    mem: &mut M,
    doc: &JsonDoc,
    obs_node: NodeId,
) -> R<Option<Interpretation>> {
    let Some(interp_node) = doc.get(obs_node, "interpretation") else {
        return Ok(None);
    };
    let arr = doc
        .as_array(interp_node)
        .ok_or(malformed("Observation.interpretation must be an array"))?;
    if arr.len() != 1 {
        return Err(malformed("Observation.interpretation must have exactly 1 entry"));
    }
    let cc_node = at(arr, 0);
    check_keys(doc, cc_node, &["coding", "text"])?;

    let mut it = Interpretation::empty();
    if let Some(c_node) = doc.get(cc_node, "coding") {
        let carr = doc
            .as_array(c_node)
            .ok_or(malformed("interpretation.coding must be an array"))?;
        if carr.len() != 1 {
            return Err(malformed("interpretation.coding must have exactly 1 entry"));
        }
        let pc = parse_coding(doc, at(carr, 0), MAX_STR_MED)?;
        if let Some(s) = pc.system {
            validate_no_ctrl_text(s.as_bytes(), MAX_STR_MED)?;
            it.system = Some(copy_bytes(mem, s.as_bytes())?);
        }
        if let Some(c) = pc.code {
            validate_no_ctrl_text(c.as_bytes(), MAX_STR_SHORT)?;
            it.code = Some(copy_bytes(mem, c.as_bytes())?);
        }
        if let Some(d) = pc.display {
            validate_no_ctrl_text(d.as_bytes(), MAX_STR_MED)?;
            it.display = Some(copy_bytes(mem, d.as_bytes())?);
        }
    }
    if let Some(txt) = doc.opt_str(cc_node, "text", MAX_STR_LONG)? {
        validate_multiline_text(txt.as_bytes(), MAX_STR_LONG)?;
        it.text = Some(copy_bytes(mem, txt.as_bytes())?);
    }
    if it.code.is_none() && it.text.is_none() {
        return Err(malformed("Observation.interpretation requires coding.code or text"));
    }
    Ok(Some(it))
}

fn parse_note<M: Mem>(mem: &mut M, doc: &JsonDoc, obs_node: NodeId) -> R<Option<&'static [u8]>> {
    let Some(note_node) = doc.get(obs_node, "note") else {
        return Ok(None);
    };
    let arr = doc
        .as_array(note_node)
        .ok_or(malformed("Observation.note must be an array"))?;
    if arr.len() != 1 {
        return Err(malformed("Observation.note must have exactly 1 entry"));
    }
    let n0 = at(arr, 0);
    check_keys(doc, n0, &["text"])?;
    let txt = doc.req_str(n0, "text", MAX_STR_LONG)?;
    validate_multiline_text(txt.as_bytes(), MAX_STR_LONG)?;
    Ok(Some(copy_bytes(mem, txt.as_bytes())?))
}

struct SampledHeader<'a> {
    sample_rate_hz: u32,
    uv_per_unit: u32,
    data: &'a [u8],
}

fn parse_sampled_data_header<'a>(doc: &'a JsonDoc, obs_node: NodeId) -> R<SampledHeader<'a>> {
    let sd = doc
        .get_object(obs_node, "valueSampledData")
        .ok_or(malformed("Observation.valueSampledData is required"))?;
    check_keys(doc, sd, &["origin", "period", "factor", "dimensions", "data"])?;

    let origin = doc
        .get_object(sd, "origin")
        .ok_or(malformed("valueSampledData.origin is required"))?;
    check_keys(doc, origin, &["value", "unit", "system", "code"])?;
    let orig_val = doc
        .get(origin, "value")
        .and_then(|n| doc.as_decimal(n))
        .ok_or(malformed("valueSampledData.origin.value is required"))?;
    if orig_val.neg || orig_val.mantissa != 0 {
        return Err(malformed("valueSampledData.origin.value must be 0"));
    }
    if doc.get_str(origin, "unit") != Some("mV")
        || doc.get_str(origin, "system") != Some(SYS_UCUM)
        || doc.get_str(origin, "code") != Some("mV")
    {
        return Err(malformed(
            "valueSampledData.origin must be 0 mV (http://unitsofmeasure.org#mV)",
        ));
    }

    let period_dec = doc
        .get(sd, "period")
        .and_then(|n| doc.as_decimal(n))
        .ok_or(malformed("valueSampledData.period is required"))?;
    let sample_rate_hz = infer_sample_rate_hz(period_dec)?;

    let factor_dec = doc
        .get(sd, "factor")
        .and_then(|n| doc.as_decimal(n))
        .ok_or(malformed("valueSampledData.factor is required"))?;
    let uv_per_unit = infer_uv_per_unit(factor_dec)?;

    let dims = doc
        .get(sd, "dimensions")
        .and_then(|n| doc.as_strict_u64(n))
        .ok_or(malformed("valueSampledData.dimensions must be integer 1"))?;
    if dims != 1 {
        return Err(malformed("valueSampledData.dimensions must be 1"));
    }

    let data_node = doc
        .get(sd, "data")
        .ok_or(malformed("valueSampledData.data is required"))?;
    let data = doc
        .as_bytes(data_node)
        .ok_or(malformed("valueSampledData.data must be a string"))?;
    if data.is_empty() {
        return Err(malformed("valueSampledData.data must not be empty"));
    }

    Ok(SampledHeader { sample_rate_hz, uv_per_unit, data })
}

struct ObsCommon {
    recorded_at: &'static [u8],
    interpretation: Option<Interpretation>,
    note: Option<&'static [u8]>,
}

fn parse_obs_common<M: Mem>(
    mem: &mut M,
    doc: &JsonDoc,
    bdl: &ParsedBundle,
    obs_node: NodeId,
    pat_idx: usize,
    dev_idx: Option<usize>,
) -> R<ObsCommon> {
    if doc.get_str(obs_node, "status") != Some("final") {
        return Err(malformed("Observation.status must be \"final\""));
    }
    check_obs_category(doc, obs_node)?;

    let subj_node = doc
        .get(obs_node, "subject")
        .ok_or(malformed("Observation.subject is required"))?;
    let subj_ref = parse_reference(doc, subj_node)?;
    if bdl.resolve_ref(doc, subj_ref) != Some(pat_idx) {
        return Err(malformed("Observation.subject must resolve to the Bundle Patient"));
    }

    let dt = doc.req_str(obs_node, "effectiveDateTime", 40)?;
    if !is_valid_fhir_datetime(dt.as_bytes()) {
        return Err(malformed("invalid Observation.effectiveDateTime"));
    }
    let recorded_at = copy_bytes(mem, dt.as_bytes())?;

    match (dev_idx, doc.get(obs_node, "device")) {
        (Some(di), Some(dnode)) => {
            let dref = parse_reference(doc, dnode)?;
            if bdl.resolve_ref(doc, dref) != Some(di) {
                return Err(malformed("Observation.device must resolve to the Bundle Device"));
            }
        }
        (Some(_), None) => {
            return Err(malformed(
                "Observation.device is required when a Device entry is present in the Bundle",
            ));
        }
        (None, Some(_)) => {
            return Err(malformed(
                "Observation.device is forbidden when no Device entry is present in the Bundle",
            ));
        }
        (None, None) => {}
    }

    let interpretation = parse_interpretation(mem, doc, obs_node)?;
    let note = parse_note(mem, doc, obs_node)?;

    Ok(ObsCommon { recorded_at, interpretation, note })
}

fn interp_opt_eq(a: &Option<Interpretation>, b: &Option<Interpretation>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => x.eq_interp(y),
        _ => false,
    }
}

pub fn parse_strip<M: Mem>(
    mem: &mut M,
    input: &[u8],
    kit_text: &mut Buf,
) -> R<EcgStrip> {
    let doc = JsonDoc::parse(mem, input)?;
    let card = parse_card_input(&doc, doc.root, mem, kit_text, true)?;
    let (bundle_node, shlink) = match card {
        CardInput::ShlinkOnly(shl) => {
            let strip = EcgStrip::shlink_only(shl);
            strip.validate(kit_text)?;
            return Ok(strip);
        }
        CardInput::BundleOnly(b) => (b, ShlInput::default()),
        CardInput::BundleAndShlink(b, s) => (b, s),
    };

    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;
    check_no_meta_tag(&doc, bundle_node)?;

    let bdl = parse_bundle_envelope(&doc, mem, bundle_node, "collection", false, false)?;
    if bdl.len() < 2 || bdl.len() > 14 {
        return Err(malformed("Bundle.entry count out of closed ecg-strip bounds (2..=14)"));
    }

    // Pass 1: Classify every Bundle entry strictly
    let mut pat_idx: Option<usize> = None;
    let mut dev_idx: Option<usize> = None;
    let mut direct_obs = [0usize; MAX_LEADS];
    let mut direct_len = 0usize;
    let mut derived_obs = [0usize; 4];
    let mut derived_len = 0usize;

    for e in bdl.entries() {
        let rt = doc.str_from_ref(e.resource_type);
        let idx = e.index as usize;
        match rt {
            "Patient" => {
                if pat_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly 1 Patient"));
                }
                pat_idx = Some(idx);
            }
            "Device" => {
                if dev_idx.is_some() {
                    return Err(malformed("Bundle must contain at most 1 Device"));
                }
                dev_idx = Some(idx);
            }
            "Observation" => {
                let has_df = doc.get(e.resource, "derivedFrom").is_some();
                let is_der = e.codec_derived || has_df || is_codec_derived(&doc, e.resource);
                if is_der {
                    if derived_len >= 4 {
                        return Err(malformed("at most 4 codec-derived limb lead Observations allowed"));
                    }
                    put(&mut derived_obs, derived_len, idx);
                    derived_len += 1;
                } else {
                    if direct_len >= MAX_LEADS {
                        return Err(malformed("at most 12 direct lead Observations allowed"));
                    }
                    put(&mut direct_obs, direct_len, idx);
                    direct_len += 1;
                }
            }
            _ => return Err(malformed("unsupported resourceType in ecg-strip Bundle")),
        }
    }

    let pat_idx = pat_idx.ok_or(malformed("Bundle requires 1 Patient entry"))?;
    if direct_len == 0 {
        return Err(malformed("Bundle requires at least 1 direct lead Observation"));
    }
    if derived_len != 0 && derived_len != 4 {
        return Err(malformed(
            "Bundle must contain either 0 or all 4 codec-derived limb leads (III, aVR, aVL, aVF)",
        ));
    }

    // Parse Patient & optional Device
    let pat_entry = bdl.entry(pat_idx).ok_or(malformed("missing Patient entry"))?;
    let patient = parse_patient_resource(mem, &doc, pat_entry.resource)?;

    let source = if let Some(di) = dev_idx {
        let dev_entry = bdl.entry(di).ok_or(malformed("missing Device entry"))?;
        Some(parse_device_resource(mem, &doc, dev_entry.resource)?)
    } else {
        None
    };

    // Parse direct wire-encoded lead Observations in Bundle order
    let mut leads = [LeadSeries::empty(); MAX_LEADS];
    let mut recorded_at: &'static [u8] = &[];
    let mut sample_rate_hz = 0u32;
    let mut uv_per_unit = 0u32;
    let mut interpretation: Option<Interpretation> = None;
    let mut note: Option<&'static [u8]> = None;
    let mut num_samples = 0usize;

    for k in 0..direct_len {
        let eidx = at(&direct_obs, k);
        let entry = bdl.entry(eidx).ok_or(malformed("missing Observation entry"))?;
        let obs_node = entry.resource;

        check_domain_resource_closed(
            &doc,
            obs_node,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "valueSampledData",
                "interpretation",
                "note",
                "device",
            ],
            false,
        )?;
        check_no_meta_tag(&doc, obs_node)?;

        let common = parse_obs_common(mem, &doc, &bdl, obs_node, pat_idx, dev_idx)?;
        let (lead_id, custom_code) = parse_lead_code(mem, &doc, obs_node)?;
        let sd = parse_sampled_data_header(&doc, obs_node)?;
        let samples = parse_i16_samples(mem, sd.data)?;

        if k == 0 {
            recorded_at = common.recorded_at;
            sample_rate_hz = sd.sample_rate_hz;
            uv_per_unit = sd.uv_per_unit;
            interpretation = common.interpretation;
            note = common.note;
            num_samples = samples.len();
        } else {
            if common.recorded_at != recorded_at {
                return Err(malformed("all lead Observations must share effectiveDateTime"));
            }
            if sd.sample_rate_hz != sample_rate_hz {
                return Err(malformed("all lead Observations must share valueSampledData.period"));
            }
            if sd.uv_per_unit != uv_per_unit {
                return Err(malformed("all lead Observations must share valueSampledData.factor"));
            }
            if !interp_opt_eq(&common.interpretation, &interpretation) {
                return Err(malformed("all lead Observations must share interpretation"));
            }
            if common.note != note {
                return Err(malformed("all lead Observations must share note"));
            }
            if samples.len() != num_samples {
                return Err(malformed("all lead Observations must have identical sample count"));
            }
        }

        if let Some(slot) = leads.get_mut(k) {
            *slot = LeadSeries { lead_id, custom_code, samples };
        }
    }

    // Verify optional 4 codec-derived Einthoven/Goldberger limb leads
    let derive_limb_leads = if derived_len == 4 {
        let l0_ok = leads
            .first()
            .map(|l| l.lead_id == 0 && l.custom_code.is_none())
            .unwrap_or(false);
        let l1_ok = leads
            .get(1)
            .map(|l| l.lead_id == 1 && l.custom_code.is_none())
            .unwrap_or(false);
        if direct_len != 2 || !l0_ok || !l1_ok {
            return Err(malformed(
                "codec-derived limb leads require exactly 2 direct leads [I, II] in order",
            ));
        }

        let s_i = leads.first().map(|l| l.samples).unwrap_or(&[]);
        let s_ii = leads.get(1).map(|l| l.samples).unwrap_or(&[]);
        let idx_i = at(&direct_obs, 0);
        let idx_ii = at(&direct_obs, 1);
        let mut seen_derived_mask = 0u8;

        for d in 0..4 {
            let eidx = at(&derived_obs, d);
            let entry = bdl.entry(eidx).ok_or(malformed("missing derived Observation entry"))?;
            let obs_node = entry.resource;

            check_domain_resource_closed(
                &doc,
                obs_node,
                &[
                    "status",
                    "category",
                    "code",
                    "subject",
                    "effectiveDateTime",
                    "valueSampledData",
                    "interpretation",
                    "note",
                    "device",
                    "derivedFrom",
                ],
                false,
            )?;
            check_derived_meta_tag(&doc, obs_node)?;

            let common = parse_obs_common(mem, &doc, &bdl, obs_node, pat_idx, dev_idx)?;
            if common.recorded_at != recorded_at {
                return Err(malformed("derived lead effectiveDateTime mismatch"));
            }
            if !interp_opt_eq(&common.interpretation, &interpretation) {
                return Err(malformed("derived lead interpretation mismatch"));
            }
            if common.note != note {
                return Err(malformed("derived lead note mismatch"));
            }

            let (lead_id, custom_code) = parse_lead_code(mem, &doc, obs_node)?;
            if custom_code.is_some() || !(2..=5).contains(&lead_id) {
                return Err(malformed(
                    "codec-derived lead must be built-in III, aVR, aVL, or aVF",
                ));
            }
            let bit = 1u8 << (lead_id.saturating_sub(2) & 7);
            if (seen_derived_mask & bit) != 0 {
                return Err(malformed("duplicate codec-derived limb lead"));
            }
            seen_derived_mask |= bit;

            // derivedFrom MUST have 2 distinct references resolving to Lead I and Lead II
            let df_arr = doc
                .get_array(obs_node, "derivedFrom")
                .ok_or(malformed("derived limb lead Observation requires derivedFrom"))?;
            if df_arr.len() != 2 {
                return Err(malformed("derived limb lead derivedFrom must have 2 references"));
            }
            let r0 = bdl.resolve_ref(&doc, parse_reference(&doc, at(df_arr, 0))?);
            let r1 = bdl.resolve_ref(&doc, parse_reference(&doc, at(df_arr, 1))?);
            let refs_ok = (r0 == Some(idx_i) && r1 == Some(idx_ii))
                || (r0 == Some(idx_ii) && r1 == Some(idx_i));
            if !refs_ok {
                return Err(malformed(
                    "derived limb lead derivedFrom must reference leads I and II",
                ));
            }

            let sd = parse_sampled_data_header(&doc, obs_node)?;
            if sd.sample_rate_hz != sample_rate_hz {
                return Err(malformed("derived lead period mismatch"));
            }
            if sd.uv_per_unit != uv_per_unit {
                return Err(malformed("derived lead factor mismatch"));
            }

            verify_derived_samples(sd.data, lead_id, s_i, s_ii)?;
        }

        if seen_derived_mask != 0x0f {
            return Err(malformed("missing one or more codec-derived limb leads"));
        }
        true
    } else {
        false
    };

    let strip = EcgStrip {
        has_clinical: true,
        derive_limb_leads,
        patient,
        source,
        recorded_at,
        sample_rate_hz,
        uv_per_unit,
        interpretation,
        note,
        leads,
        leads_len: direct_len,
        num_samples,
        shlink,
    };
    strip.validate(kit_text)?;
    Ok(strip)
}
