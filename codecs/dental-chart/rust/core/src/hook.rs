//! Hook 1 (`DentalInvariantHook`) for `dental-chart` v3:
//!
//! - **Dual-Mode Contract:**
//!   1. **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-dental-chart-bundle`):
//!      - Enforces strict closed-profile validation (rejecting all 10 negative profile fixtures,
//!        tampered `perio-summary` metrics, conflicting `bodySite` codings, mismatched exam dates,
//!        out-of-range measurements, partial 6-site arrays, unauthorized extensions/tags,
//!        primitive extensions, and duplicate JSON keys).
//!      - Projects up to 75 per-tooth FHIR Observations + `perio-summary` into ONE compact
//!        schema-valid FHIR R4 `Observation` carrying the 32-tooth status vector + 2D anatomical
//!        `ARCH_WALK` delta-coded `valueSampledData` integer series + sparse caries/restorations,
//!        expanding losslessly back to the exact canonical HL7 FHIR R4 Bundle (including the
//!        deterministically computed `codec-derived` `perio-summary`!).
//!   2. **Open-World Lossless Mode** (`Bundle.meta.profile` does NOT declare
//!      `shc2-dental-chart-bundle`):
//!      - Zero closed-profile rejections, zero coercion, zero reordering, 100% bit-for-bit
//!        lossless round-trip for arbitrary open-world dental FHIR Bundles!

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Ordering;

use shc2_codec_kit::{civil_from_days, days_from_civil, days_in_month};
use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

use crate::tooth::{ToothMeta, ARCH_WALK, TEETH, TOOTH_KINDS};

pub const SHC2_DENTAL_BUNDLE_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle";
const PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-patient";
const PROF_PRACTITIONER: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-practitioner";
const PROF_PERIO_SUMMARY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary";
const PROF_TOOTH_STATUS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-tooth-status";
const PROF_PERIO: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio";
const PROF_CARIES: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-caries";
const PROF_RESTORATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-restoration";

const CS_DENTAL: &str = "https://lab.smarthealth.cards/CodeSystem/dental-chart";
const CS_PROVENANCE: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
const CS_SNOMED: &str = "http://snomed.info/sct";
const CS_EX_TOOTH: &str = "http://terminology.hl7.org/CodeSystem/ex-tooth";
const CS_ADA_UNIV: &str =
    "http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem";
const CS_UCUM: &str = "http://unitsofmeasure.org";
const CS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";

const EPOCH_1900: i64 = days_from_civil(1900, 1, 1);
const EPOCH_2000: i64 = days_from_civil(2000, 1, 1);

const MAX_FAMILY: usize = 64;
const MAX_GIVEN_COUNT: usize = 4;
const MAX_GIVEN_LEN: usize = 48;
const MAX_PROVIDER: usize = 80;
const MAX_NOTE: usize = 128;
const MAX_RESTORATIONS: usize = 6;
const MAX_CC_CODINGS: usize = 4;
const MAX_CC_SYSTEM_LEN: usize = 128;
const MAX_CC_CODE_LEN: usize = 64;
const MAX_CC_DISPLAY_LEN: usize = 128;
const MAX_CC_TEXT_LEN: usize = 240;

const SITE_CODES: [&str; 6] = ["MB", "B", "DB", "ML", "L", "DL"];
const SITE_DISPLAYS: [&str; 6] = [
    "Mesio-buccal (MB)",
    "Mid-buccal (B)",
    "Disto-buccal (DB)",
    "Mesio-lingual (ML)",
    "Mid-lingual (L)",
    "Disto-lingual (DL)",
];

const SURF_LETTERS: [char; 8] = ['M', 'O', 'D', 'B', 'L', 'I', 'F', 'R'];
const SURF_CODES: [&str; 8] = [
    "surface-M",
    "surface-O",
    "surface-D",
    "surface-B",
    "surface-L",
    "surface-I",
    "surface-F",
    "surface-R",
];
const SURF_DISPLAYS: [&str; 8] = [
    "Mesial",
    "Occlusal",
    "Distal",
    "Buccal",
    "Lingual/Palatal",
    "Incisal",
    "Facial/Labial",
    "Root/Cervical",
];

// ---------------------------------------------------------------------------
// JSON & Calendar Helpers
// ---------------------------------------------------------------------------

fn js(s: &str) -> JsonValue {
    JsonValue::String(String::from(s))
}

fn jnum(s: String) -> JsonValue {
    JsonValue::Number(s)
}

fn jobj(pairs: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        pairs
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn jcoding(system: &str, code: &str, display: &str) -> JsonValue {
    jobj(vec![
        ("system", js(system)),
        ("code", js(code)),
        ("display", js(display)),
    ])
}

fn jref(r: &str) -> JsonValue {
    jobj(vec![("reference", js(r))])
}

fn jmeta_prof(url: &str) -> JsonValue {
    jobj(vec![("profile", JsonValue::Array(vec![js(url)]))])
}

pub fn json_eq(a: &JsonValue, b: &JsonValue) -> bool {
    match (a, b) {
        (JsonValue::Null, JsonValue::Null) => true,
        (JsonValue::Bool(x), JsonValue::Bool(y)) => x == y,
        (JsonValue::Number(x), JsonValue::Number(y)) => x == y,
        (JsonValue::String(x), JsonValue::String(y)) => x == y,
        (JsonValue::Array(x), JsonValue::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(u, v)| json_eq(u, v))
        }
        (JsonValue::Object(x), JsonValue::Object(y)) => {
            if x.len() != y.len() {
                return false;
            }
            for (k, v) in x {
                match y.iter().find(|(yk, _)| yk == k) {
                    Some((_, yv)) => {
                        if !json_eq(v, yv) {
                            return false;
                        }
                    }
                    None => return false,
                }
            }
            true
        }
        _ => false,
    }
}

fn parse_digits_u32(b: &[u8]) -> Result<u32> {
    if b.is_empty() {
        return Err(EngineError::Malformed("expected digits"));
    }
    let mut v = 0u32;
    for &c in b {
        if !c.is_ascii_digit() {
            return Err(EngineError::Malformed("expected ASCII digit"));
        }
        v = v
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as u32))
            .ok_or(EngineError::Malformed("digit overflow"))?;
    }
    Ok(v)
}

fn parse_date_in_range(s: &str, min_y: i32, max_y: i32, epoch: i64) -> Result<u32> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return Err(EngineError::Malformed("expected YYYY-MM-DD date"));
    }
    let y = parse_digits_u32(&b[0..4])? as i32;
    let mo = parse_digits_u32(&b[5..7])?;
    let d = parse_digits_u32(&b[8..10])?;
    if !(min_y..=max_y).contains(&y)
        || !(1..=12).contains(&mo)
        || d < 1
        || d > days_in_month(y as u32, mo)
    {
        return Err(EngineError::Malformed("calendar date out of range"));
    }
    let days = days_from_civil(y, mo, d) - epoch;
    if days < 0 {
        return Err(EngineError::Malformed("date before epoch"));
    }
    Ok(days as u32)
}

fn fmt_date_since(days: u32, epoch: i64) -> String {
    let (y, mo, d) = civil_from_days(epoch + days as i64);
    format!("{y:04}-{mo:02}-{d:02}")
}

fn validate_text(s: &str, max_len: usize, allow_ws_ctrl: bool) -> Result<()> {
    let b = s.as_bytes();
    if b.is_empty() {
        return Err(EngineError::Malformed("text must not be empty"));
    }
    if b.len() > max_len {
        return Err(EngineError::Limit("text exceeds max length"));
    }
    for &c in b {
        if c == 0x7f || (c < 0x20 && !(allow_ws_ctrl && matches!(c, b'\n' | b'\r' | b'\t'))) {
            return Err(EngineError::Malformed("control character in text"));
        }
    }
    Ok(())
}

fn check_keys(v: &JsonValue, allowed: &[&str]) -> Result<()> {
    let Some(entries) = v.as_object() else {
        return Err(EngineError::Malformed("expected JSON object"));
    };
    for (k, _) in entries {
        if !allowed.iter().any(|&a| a == k.as_str()) {
            return Err(EngineError::Malformed(
                "unexpected key in closed dental-chart object",
            ));
        }
    }
    Ok(())
}

fn check_no_dup_prim_contained(v: &JsonValue, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_no_dup_prim_contained(item, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (i, (k, val)) in entries.iter().enumerate() {
                if k.starts_with('_') {
                    return Err(EngineError::Malformed(
                        "primitive extensions (_*) are forbidden in closed dental-chart profile",
                    ));
                }
                if k == "contained" || k == "modifierExtension" || k == "extension" {
                    return Err(EngineError::Malformed(
                        "contained/extension/modifierExtension forbidden in closed dental-chart profile",
                    ));
                }
                for (prev_k, _) in &entries[..i] {
                    if prev_k == k {
                        return Err(EngineError::Malformed("duplicate JSON object key"));
                    }
                }
                check_no_dup_prim_contained(val, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn check_meta_no_tag(res: &JsonValue) -> Result<()> {
    if let Some(meta) = res.get("meta") {
        check_keys(meta, &["profile"])?;
    }
    Ok(())
}

fn check_derived_meta_tag(res: &JsonValue) -> Result<()> {
    if let Some(meta) = res.get("meta") {
        check_keys(meta, &["profile", "tag"])?;
        if let Some(tags_v) = meta.get("tag") {
            let tags = tags_v
                .as_array()
                .ok_or(EngineError::Malformed("meta.tag must be array"))?;
            if tags.len() != 1 {
                return Err(EngineError::Malformed(
                    "perio-summary meta.tag must have at most 1 entry",
                ));
            }
            if tags[0].get("system").and_then(|v| v.as_str()) != Some(CS_PROVENANCE)
                || tags[0].get("code").and_then(|v| v.as_str()) != Some("codec-derived")
            {
                return Err(EngineError::Malformed(
                    "perio-summary meta.tag must be codec-provenance#codec-derived",
                ));
            }
        }
    }
    Ok(())
}

fn parse_strict_i64_raw(raw: &str, min: i64, max: i64) -> Result<i64> {
    let b = raw.as_bytes();
    if b.is_empty() || b.iter().any(|&c| c == b'.' || c == b'e' || c == b'E') {
        return Err(EngineError::Malformed("expected exact integer"));
    }
    if raw == "-0" {
        return Err(EngineError::Malformed("negative zero not allowed"));
    }
    let val: i64 = raw
        .parse()
        .map_err(|_| EngineError::Malformed("invalid integer"))?;
    if val < min || val > max {
        return Err(EngineError::Malformed("integer out of range"));
    }
    Ok(val)
}

fn parse_ucum_int_qty(v: &JsonValue, expected_unit: &str, min: i64, max: i64) -> Result<i64> {
    check_keys(v, &["value", "unit", "system", "code"])?;
    if v.get("system").and_then(|x| x.as_str()) != Some(CS_UCUM) {
        return Err(EngineError::Malformed(
            "Quantity.system must be http://unitsofmeasure.org",
        ));
    }
    if v.get("unit").and_then(|x| x.as_str()) != Some(expected_unit)
        || v.get("code").and_then(|x| x.as_str()) != Some(expected_unit)
    {
        return Err(EngineError::Malformed("unexpected UCUM unit/code"));
    }
    let raw = v
        .get("value")
        .and_then(|x| x.as_number_str())
        .ok_or(EngineError::Malformed("Quantity.value must be number"))?;
    parse_strict_i64_raw(raw, min, max)
}

fn parse_tenths_u64(raw: &str, max_tenths: u64) -> Result<u64> {
    let b = raw.as_bytes();
    if b.is_empty() || b[0] == b'-' || b.iter().any(|&c| c == b'e' || c == b'E') {
        return Err(EngineError::Malformed("expected non-negative tenths decimal"));
    }
    let (int_p, frac_p) = match raw.split_once('.') {
        Some((i, f)) => {
            if f.is_empty() || f.contains('.') {
                return Err(EngineError::Malformed("invalid decimal"));
            }
            (i, f)
        }
        None => (raw, ""),
    };
    if int_p.is_empty() || (int_p.len() > 1 && int_p.starts_with('0')) {
        return Err(EngineError::Malformed("invalid integer part"));
    }
    let trimmed = frac_p.trim_end_matches('0');
    if trimmed.len() > 1 {
        return Err(EngineError::Malformed(
            "bop-percent must have at most 1 decimal place",
        ));
    }
    let whole = parse_digits_u32(int_p.as_bytes())? as u64;
    let frac = if trimmed.len() == 1 {
        parse_digits_u32(trimmed.as_bytes())? as u64
    } else {
        0
    };
    let tenths = whole * 10 + frac;
    if tenths > max_tenths {
        return Err(EngineError::Malformed("bop-percent out of bounds"));
    }
    Ok(tenths)
}

fn parse_ucum_percent_tenths(v: &JsonValue) -> Result<u64> {
    check_keys(v, &["value", "unit", "system", "code"])?;
    if v.get("system").and_then(|x| x.as_str()) != Some(CS_UCUM)
        || v.get("unit").and_then(|x| x.as_str()) != Some("%")
        || v.get("code").and_then(|x| x.as_str()) != Some("%")
    {
        return Err(EngineError::Malformed("bop-percent unit/code must be '%'"));
    }
    let raw = v
        .get("value")
        .and_then(|x| x.as_number_str())
        .ok_or(EngineError::Malformed("Quantity.value required"))?;
    parse_tenths_u64(raw, 1000)
}

fn fmt_tenths_u64(t: u64) -> String {
    let whole = t / 10;
    let frac = t % 10;
    if frac == 0 {
        whole.to_string()
    } else {
        format!("{whole}.{frac}")
    }
}

// ---------------------------------------------------------------------------
// Domain Model (Zero-Float, Exact Canonical Ordering)
// ---------------------------------------------------------------------------

#[derive(Clone, Default, PartialEq, Eq, PartialOrd, Ord)]
struct CcCoding {
    system: Option<String>,
    code: Option<String>,
    display: Option<String>,
}

#[derive(Clone, Default, PartialEq, Eq, PartialOrd, Ord)]
struct CcVal {
    codings: Vec<CcCoding>,
    text: Option<String>,
}

impl CcVal {
    fn to_json(&self) -> JsonValue {
        let mut fields = Vec::new();
        if !self.codings.is_empty() {
            let cs = self
                .codings
                .iter()
                .map(|c| {
                    let mut cf = Vec::new();
                    if let Some(s) = &c.system {
                        cf.push(("system", js(s)));
                    }
                    if let Some(code) = &c.code {
                        cf.push(("code", js(code)));
                    }
                    if let Some(d) = &c.display {
                        cf.push(("display", js(d)));
                    }
                    jobj(cf)
                })
                .collect();
            fields.push(("coding", JsonValue::Array(cs)));
        }
        if let Some(t) = &self.text {
            fields.push(("text", js(t)));
        }
        jobj(fields)
    }

    fn summary(&self) -> &str {
        if let Some(t) = &self.text {
            return t;
        }
        if let Some(c0) = self.codings.first() {
            if let Some(d) = &c0.display {
                return d;
            }
            if let Some(c) = &c0.code {
                return c;
            }
            if let Some(s) = &c0.system {
                return s;
            }
        }
        "Custom"
    }
}

fn cc_cmp(a: &CcVal, b: &CcVal) -> Ordering {
    match a.codings.len().cmp(&b.codings.len()) {
        Ordering::Equal => {}
        ord => return ord,
    }
    for (ca, cb) in a.codings.iter().zip(b.codings.iter()) {
        let o = ca
            .system
            .cmp(&cb.system)
            .then_with(|| ca.code.cmp(&cb.code))
            .then_with(|| ca.display.cmp(&cb.display));
        if o != Ordering::Equal {
            return o;
        }
    }
    a.text.cmp(&b.text)
}

fn parse_closed_cc(v: &JsonValue, max_codings: usize) -> Result<CcVal> {
    check_keys(v, &["coding", "text"])?;
    let mut out = CcVal::default();
    if let Some(ca) = v.get("coding") {
        let arr = ca
            .as_array()
            .ok_or(EngineError::Malformed("CodeableConcept.coding must be array"))?;
        if arr.is_empty() || arr.len() > max_codings {
            return Err(EngineError::Malformed("CodeableConcept.coding count invalid"));
        }
        for c in arr {
            check_keys(c, &["system", "code", "display"])?;
            let system = match c.get("system") {
                Some(s) => {
                    let st = s
                        .as_str()
                        .ok_or(EngineError::Malformed("Coding.system must be string"))?;
                    validate_text(st, MAX_CC_SYSTEM_LEN, false)?;
                    Some(String::from(st))
                }
                None => None,
            };
            let code = match c.get("code") {
                Some(s) => {
                    let st = s
                        .as_str()
                        .ok_or(EngineError::Malformed("Coding.code must be string"))?;
                    validate_text(st, MAX_CC_CODE_LEN, false)?;
                    Some(String::from(st))
                }
                None => None,
            };
            let display = match c.get("display") {
                Some(s) => {
                    let st = s
                        .as_str()
                        .ok_or(EngineError::Malformed("Coding.display must be string"))?;
                    validate_text(st, MAX_CC_DISPLAY_LEN, false)?;
                    Some(String::from(st))
                }
                None => None,
            };
            if system.is_none() && code.is_none() && display.is_none() {
                return Err(EngineError::Malformed("empty Coding"));
            }
            out.codings.push(CcCoding {
                system,
                code,
                display,
            });
        }
    }
    if let Some(t) = v.get("text") {
        let ts = t
            .as_str()
            .ok_or(EngineError::Malformed("CodeableConcept.text must be string"))?;
        validate_text(ts, MAX_CC_TEXT_LEN, false)?;
        out.text = Some(String::from(ts));
    }
    if out.codings.is_empty() && out.text.is_none() {
        return Err(EngineError::Malformed("empty CodeableConcept"));
    }
    Ok(out)
}

#[derive(Clone, Default, PartialEq, Eq)]
struct SurfaceSetVal {
    mask: u8, // bit0..7 = M,O,D,B,L,I,F,R
    custom: Vec<CcVal>,
}

impl SurfaceSetVal {
    fn is_empty(&self) -> bool {
        self.mask == 0 && self.custom.is_empty()
    }
}

fn surf_set_cmp(a: &SurfaceSetVal, b: &SurfaceSetVal) -> Ordering {
    a.mask
        .cmp(&b.mask)
        .then_with(|| a.custom.len().cmp(&b.custom.len()))
        .then_with(|| {
            for (ca, cb) in a.custom.iter().zip(b.custom.iter()) {
                let o = cc_cmp(ca, cb);
                if o != Ordering::Equal {
                    return o;
                }
            }
            Ordering::Equal
        })
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
enum ToothStatusKind {
    Omitted = 0,
    Present = 1,
    Missing = 2,
    Implant = 3,
    Unerupted = 4,
    RootTip = 5,
    Custom = 6,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
enum RestKind {
    Amalgam = 0,
    Composite = 1,
    Crown = 2,
    Veneer = 3,
    Pontic = 4,
    RootCanal = 5,
    Sealant = 6,
    Custom = 7,
}

#[derive(Clone)]
struct RestVal {
    kind: RestKind,
    kind_cc: Option<CcVal>,
    surfaces: SurfaceSetVal,
}

fn rest_cmp(a: &RestVal, b: &RestVal) -> Ordering {
    a.kind
        .cmp(&b.kind)
        .then_with(|| match (&a.kind_cc, &b.kind_cc) {
            (Some(ca), Some(cb)) => cc_cmp(ca, cb),
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Less,
            (Some(_), None) => Ordering::Greater,
        })
        .then_with(|| surf_set_cmp(&a.surfaces, &b.surfaces))
}

#[derive(Clone)]
struct ToothVal {
    status: ToothStatusKind,
    status_cc: Option<CcVal>,
    probing: Option<[u8; 6]>,
    margin: Option<[i8; 6]>,
    bop_mask: Option<u8>,
    mobility: Option<u8>,  // 0..=3
    furcation: Option<u8>, // 0..=3
    caries: SurfaceSetVal,
    restorations: Vec<RestVal>,
}

impl Default for ToothVal {
    fn default() -> Self {
        Self {
            status: ToothStatusKind::Omitted,
            status_cc: None,
            probing: None,
            margin: None,
            bop_mask: None,
            mobility: None,
            furcation: None,
            caries: SurfaceSetVal::default(),
            restorations: Vec::new(),
        }
    }
}

struct DentalClosed {
    family: Option<String>,
    given: Vec<String>,
    birth_date_days: Option<u32>, // since 1900-01-01
    provider: Option<String>,
    exam_date_days: u16, // since 2000-01-01
    note: Option<String>,
    teeth: Vec<ToothVal>, // length 32
}

#[derive(Default, PartialEq, Eq)]
struct PerioSummary {
    teeth_present: u64,
    teeth_missing: u64,
    teeth_implants: u64,
    sites_probed: u64,
    bop_tenths: u64,
    sites_ge4: u64,
    sites_ge6: u64,
    max_depth: u64,
    active_caries_teeth: u64,
}

fn compute_summary(teeth: &[ToothVal]) -> PerioSummary {
    let mut s = PerioSummary::default();
    let mut bop_sites = 0u64;
    let mut bop_eval = 0u64;
    for t in teeth {
        match t.status {
            ToothStatusKind::Present => s.teeth_present += 1,
            ToothStatusKind::Missing => s.teeth_missing += 1,
            ToothStatusKind::Implant => s.teeth_implants += 1,
            _ => {}
        }
        if let Some(p) = t.probing {
            for &mm_u8 in &p {
                let mm = mm_u8 as u64;
                s.sites_probed += 1;
                if mm >= 4 {
                    s.sites_ge4 += 1;
                }
                if mm >= 6 {
                    s.sites_ge6 += 1;
                }
                if mm > s.max_depth {
                    s.max_depth = mm;
                }
            }
        }
        if let Some(bm) = t.bop_mask {
            bop_eval += 6;
            for k in 0..6 {
                if ((bm >> k) & 1) != 0 {
                    bop_sites += 1;
                }
            }
        }
        if !t.caries.is_empty() {
            s.active_caries_teeth += 1;
        }
    }
    s.bop_tenths = if bop_eval > 0 {
        (bop_sites * 1000 + bop_eval / 2) / bop_eval
    } else {
        0
    };
    s
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Bundle Parser -> DentalClosed
// ---------------------------------------------------------------------------

fn resolve_ref(v: &JsonValue, ref_map: &BTreeMap<String, usize>) -> Result<usize> {
    check_keys(v, &["reference"])?;
    let r = v
        .get("reference")
        .and_then(|x| x.as_str())
        .ok_or(EngineError::Malformed("Reference.reference required"))?;
    ref_map
        .get(r)
        .copied()
        .ok_or(EngineError::Malformed("dangling internal reference"))
}

fn parse_tooth_body_site(res: &JsonValue) -> Result<usize> {
    let bs_v = res
        .get("bodySite")
        .ok_or(EngineError::Malformed("Observation.bodySite required"))?;
    let cc = parse_closed_cc(bs_v, 3)?;
    if cc.codings.is_empty() {
        return Err(EngineError::Malformed(
            "Observation.bodySite requires 1..3 standard tooth codings",
        ));
    }
    let mut resolved: Option<usize> = None;
    for c in &cc.codings {
        let sys = c
            .system
            .as_deref()
            .ok_or(EngineError::Malformed("bodySite.coding.system required"))?;
        let code = c
            .code
            .as_deref()
            .ok_or(EngineError::Malformed("bodySite.coding.code required"))?;
        let idx = if sys == CS_SNOMED {
            let sct = parse_digits_u32(code.as_bytes())?;
            TEETH
                .iter()
                .position(|tm| tm.sctid == sct)
                .ok_or(EngineError::Malformed("unknown SNOMED CT tooth code"))?
        } else if sys == CS_EX_TOOTH {
            let fdi = parse_digits_u32(code.as_bytes())?;
            TEETH
                .iter()
                .position(|tm| tm.fdi as u32 == fdi)
                .ok_or(EngineError::Malformed("unknown ex-tooth FDI code"))?
        } else if sys == CS_ADA_UNIV {
            let u = parse_digits_u32(code.as_bytes())?;
            if !(1..=32).contains(&u) {
                return Err(EngineError::Malformed("ADA Universal tooth must be 1..32"));
            }
            let idx = (u - 1) as usize;
            if let Some(disp) = c.display.as_deref() {
                if disp != ada_universal_display(&TEETH[idx]) {
                    return Err(EngineError::Malformed(
                        "non-canonical ADAUniversalToothDesignationSystem display",
                    ));
                }
            }
            idx
        } else {
            return Err(EngineError::Malformed("unsupported bodySite.coding.system"));
        };
        match resolved {
            None => resolved = Some(idx),
            Some(prev) if prev == idx => {}
            Some(_) => {
                return Err(EngineError::Malformed(
                    "conflicting tooth codings in Observation.bodySite",
                ))
            }
        }
    }
    resolved.ok_or(EngineError::Malformed("unable to resolve tooth"))
}

fn fmt_surface_prefix(mask: u8) -> String {
    let mut out = String::new();
    for (i, &ch) in SURF_LETTERS.iter().enumerate() {
        if ((mask >> i) & 1) != 0 {
            if !out.is_empty() {
                out.push(',');
            }
            out.push(ch);
        }
    }
    out
}

fn text_matches_surface_mask(text: &str, mask: u8) -> bool {
    if text.is_empty() || mask == 0 {
        return false;
    }
    let mut parsed = 0u8;
    let mut expect_letter = true;
    let b = text.as_bytes();
    let mut i = 0usize;
    while i < b.len() {
        let ch = b[i];
        if expect_letter {
            let bit = match ch {
                b'M' => 1 << 0,
                b'O' => 1 << 1,
                b'D' => 1 << 2,
                b'B' => 1 << 3,
                b'L' => 1 << 4,
                b'I' => 1 << 5,
                b'F' => 1 << 6,
                b'R' => 1 << 7,
                _ => return false,
            };
            if (parsed & bit) != 0 {
                return false;
            }
            parsed |= bit;
            expect_letter = false;
            i += 1;
        } else if ch == b',' || ch == b' ' {
            while i < b.len() && (b[i] == b',' || b[i] == b' ') {
                i += 1;
            }
            expect_letter = true;
        } else {
            return false;
        }
    }
    !expect_letter && parsed == mask
}

fn parse_surface_vcc(v: &JsonValue, allow_full_tooth: bool) -> Result<SurfaceSetVal> {
    let cc = parse_closed_cc(v, 12)?;
    if allow_full_tooth
        && cc.codings.len() == 1
        && cc.codings[0].system.as_deref() == Some(CS_DENTAL)
        && cc.codings[0].code.as_deref() == Some("full-tooth")
    {
        if let Some(t) = cc.text.as_deref() {
            if t != "Whole tooth" && t != "Whole tooth / unspecified surfaces" {
                return Err(EngineError::Malformed(
                    "unexpected text on full-tooth valueCodeableConcept",
                ));
            }
        }
        return Ok(SurfaceSetVal::default());
    }

    let mut mask = 0u8;
    let mut custom_codings: Vec<CcCoding> = Vec::new();
    for cd in &cc.codings {
        if cd.system.as_deref() == Some(CS_DENTAL) {
            let code = cd
                .code
                .as_deref()
                .ok_or(EngineError::Malformed("missing surface code"))?;
            let bit = match code {
                "surface-M" => 1u8 << 0,
                "surface-O" => 1u8 << 1,
                "surface-D" => 1u8 << 2,
                "surface-B" => 1u8 << 3,
                "surface-L" => 1u8 << 4,
                "surface-I" => 1u8 << 5,
                "surface-F" => 1u8 << 6,
                "surface-R" => 1u8 << 7,
                _ => return Err(EngineError::Malformed("invalid dental-chart surface code")),
            };
            if (mask & bit) != 0 {
                return Err(EngineError::Malformed("duplicate built-in surface coding"));
            }
            mask |= bit;
        } else {
            if custom_codings.len() >= MAX_CC_CODINGS {
                return Err(EngineError::Limit("too many custom surface codings (max 4)"));
            }
            custom_codings.push(cd.clone());
        }
    }

    // Pure built-in
    if mask != 0 && custom_codings.is_empty() {
        let extra = match cc.text.as_deref() {
            None => None,
            Some(t) if text_matches_surface_mask(t, mask) => None,
            Some(t) => Some(t),
        };
        let Some(et) = extra else {
            return Ok(SurfaceSetVal {
                mask,
                custom: Vec::new(),
            });
        };
        let pfx = fmt_surface_prefix(mask);
        let stripped = et
            .strip_prefix(&pfx)
            .and_then(|r| r.strip_prefix(','))
            .unwrap_or(et);
        validate_text(stripped, MAX_CC_TEXT_LEN, false)?;
        return Ok(SurfaceSetVal {
            mask,
            custom: vec![CcVal {
                codings: Vec::new(),
                text: Some(String::from(stripped)),
            }],
        });
    }

    // Pure custom
    if mask == 0 {
        if cc.codings.len() > MAX_CC_CODINGS {
            return Err(EngineError::Limit("CodeableConcept.coding exceeds 4"));
        }
        return Ok(SurfaceSetVal {
            mask: 0,
            custom: vec![cc],
        });
    }

    // Mixed built-in + custom codings
    let first_summary = custom_codings
        .first()
        .and_then(|c| {
            c.display
                .as_deref()
                .or(c.code.as_deref())
                .or(c.system.as_deref())
        })
        .map(String::from);
    let mut custom_text = None;
    if let Some(t) = cc.text.as_deref() {
        let pfx = fmt_surface_prefix(mask);
        let stripped = t
            .strip_prefix(&pfx)
            .and_then(|r| r.strip_prefix(','))
            .unwrap_or(t);
        if first_summary.as_deref() != Some(stripped) {
            validate_text(stripped, MAX_CC_TEXT_LEN, false)?;
            custom_text = Some(String::from(stripped));
        }
    }
    Ok(SurfaceSetVal {
        mask,
        custom: vec![CcVal {
            codings: custom_codings,
            text: custom_text,
        }],
    })
}

fn parse_obs_common(
    res: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    pat_idx: usize,
    prac_idx: Option<usize>,
    exam_date_days: &mut Option<u16>,
) -> Result<()> {
    if res.get("status").and_then(|v| v.as_str()) != Some("final") {
        return Err(EngineError::Malformed("Observation.status must be final"));
    }
    let cats = res
        .get("category")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Observation.category required"))?;
    if cats.len() != 1 {
        return Err(EngineError::Malformed(
            "Observation.category must have 1 entry",
        ));
    }
    let cat_cc = parse_closed_cc(&cats[0], 1)?;
    if cat_cc.text.is_some()
        || cat_cc.codings.len() != 1
        || cat_cc.codings[0].system.as_deref() != Some(CS_OBS_CAT)
        || cat_cc.codings[0].code.as_deref() != Some("exam")
    {
        return Err(EngineError::Malformed(
            "Observation.category must be observation-category#exam",
        ));
    }
    let subj = res
        .get("subject")
        .ok_or(EngineError::Malformed("Observation.subject required"))?;
    if resolve_ref(subj, ref_map)? != pat_idx {
        return Err(EngineError::Malformed(
            "Observation.subject must reference Patient",
        ));
    }
    match (prac_idx, res.get("performer")) {
        (Some(pidx), Some(pv)) => {
            let pa = pv
                .as_array()
                .ok_or(EngineError::Malformed("Observation.performer must be array"))?;
            if pa.len() != 1 || resolve_ref(&pa[0], ref_map)? != pidx {
                return Err(EngineError::Malformed(
                    "Observation.performer must reference Bundle Practitioner",
                ));
            }
        }
        (None, None) => {}
        _ => {
            return Err(EngineError::Malformed(
                "Observation.performer presence must match Bundle Practitioner",
            ))
        }
    }
    let eff = res
        .get("effectiveDateTime")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed(
            "Observation.effectiveDateTime required",
        ))?;
    let days = parse_date_in_range(eff, 2000, 2099, EPOCH_2000)? as u16;
    match *exam_date_days {
        None => *exam_date_days = Some(days),
        Some(prev) if prev == days => {}
        Some(_) => {
            return Err(EngineError::Malformed(
                "all Observations must share one effectiveDateTime",
            ))
        }
    }
    Ok(())
}

fn parse_closed_dental_bundle(bundle: &JsonValue) -> Result<DentalClosed> {
    check_no_dup_prim_contained(bundle, 0)?;
    check_keys(bundle, &["resourceType", "meta", "type", "entry"])?;
    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed(
            "closed dental-chart Bundle.type must be collection",
        ));
    }
    let meta = bundle
        .get("meta")
        .ok_or(EngineError::Malformed("Bundle.meta required"))?;
    check_keys(meta, &["profile"])?;
    let profs = meta
        .get("profile")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Bundle.meta.profile missing"))?;
    if profs.len() != 1 || profs[0].as_str() != Some(SHC2_DENTAL_BUNDLE_PROFILE) {
        return Err(EngineError::Malformed(
            "Bundle.meta.profile must declare only shc2-dental-chart-bundle",
        ));
    }

    let entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Bundle.entry must be array"))?;
    if entries.len() < 2 {
        return Err(EngineError::Malformed(
            "Shc2DentalChartBundle requires at least Patient and 1 Observation",
        ));
    }

    let mut ref_map: BTreeMap<String, usize> = BTreeMap::new();
    let mut full_urls: BTreeSet<String> = BTreeSet::new();
    for (idx, e) in entries.iter().enumerate() {
        check_keys(e, &["fullUrl", "resource"])?;
        let fu = e
            .get("fullUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or(EngineError::Malformed("Bundle.entry missing fullUrl"))?;
        if !full_urls.insert(String::from(fu)) {
            return Err(EngineError::Malformed("duplicate Bundle.entry.fullUrl"));
        }
        ref_map.insert(String::from(fu), idx);
        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("resource missing resourceType"))?;
        if let Some(id) = res.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                ref_map.insert(format!("{rt}/{id}"), idx);
            }
        }
    }

    // Pass 1: Classify entries strictly
    let mut patient_idx: Option<usize> = None;
    let mut prac_idx: Option<usize> = None;
    let mut perio_summary_idx: Option<usize> = None;
    let mut status_idxs: Vec<usize> = Vec::new();
    let mut perio_idxs: Vec<usize> = Vec::new();
    let mut caries_idxs: Vec<usize> = Vec::new();
    let mut rest_idxs: Vec<usize> = Vec::new();

    for (idx, e) in entries.iter().enumerate() {
        let res = e.get("resource").unwrap();
        let rt = res.get("resourceType").and_then(|v| v.as_str()).unwrap();
        match rt {
            "Patient" => {
                if patient_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Shc2DentalChartBundle allows at most 1 Patient",
                    ));
                }
                patient_idx = Some(idx);
            }
            "Practitioner" => {
                if prac_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Shc2DentalChartBundle allows at most 1 Practitioner",
                    ));
                }
                prac_idx = Some(idx);
            }
            "Observation" => {
                let code_v = res
                    .get("code")
                    .ok_or(EngineError::Malformed("Observation.code required"))?;
                let cc = parse_closed_cc(code_v, MAX_CC_CODINGS)?;
                let has = |sys: &str, code: &str| {
                    cc.codings
                        .iter()
                        .any(|c| c.system.as_deref() == Some(sys) && c.code.as_deref() == Some(code))
                };
                if has(CS_DENTAL, "perio-summary") {
                    if perio_summary_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate perio-summary"));
                    }
                    perio_summary_idx = Some(idx);
                } else if has(CS_DENTAL, "tooth-status") {
                    status_idxs.push(idx);
                } else if has(CS_SNOMED, "286546002") {
                    perio_idxs.push(idx);
                } else if has(CS_SNOMED, "80967001") {
                    caries_idxs.push(idx);
                } else if res.get("bodySite").is_some() && res.get("valueCodeableConcept").is_some()
                {
                    rest_idxs.push(idx);
                } else {
                    return Err(EngineError::Malformed(
                        "unsupported Observation in Shc2DentalChartBundle",
                    ));
                }
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in Shc2DentalChartBundle",
                ))
            }
        }
    }

    let pat_idx = patient_idx.ok_or(EngineError::Malformed("Patient required"))?;
    if perio_summary_idx.is_none() && status_idxs.is_empty() {
        return Err(EngineError::Malformed(
            "requires at least one tooth-status or perio-summary Observation",
        ));
    }

    // Pass 2: Patient & optional Practitioner
    let mut family = None;
    let mut given = Vec::new();
    let mut birth_date_days = None;
    {
        let res = entries[pat_idx].get("resource").unwrap();
        check_keys(
            res,
            &["resourceType", "id", "meta", "active", "name", "birthDate"],
        )?;
        check_meta_no_tag(res)?;
        if let Some(av) = res.get("active") {
            if av.as_bool() != Some(true) {
                return Err(EngineError::Malformed(
                    "Patient.active must be true when present",
                ));
            }
        }
        if let Some(nv) = res.get("name") {
            let narr = nv
                .as_array()
                .ok_or(EngineError::Malformed("Patient.name must be array"))?;
            if narr.len() != 1 {
                return Err(EngineError::Malformed(
                    "Patient.name must have 1 HumanName",
                ));
            }
            check_keys(&narr[0], &["family", "given"])?;
            if let Some(fv) = narr[0].get("family") {
                let fs = fv
                    .as_str()
                    .ok_or(EngineError::Malformed("Patient.name.family must be string"))?;
                validate_text(fs, MAX_FAMILY, true)?;
                family = Some(String::from(fs));
            }
            if let Some(gv) = narr[0].get("given") {
                let ga = gv
                    .as_array()
                    .ok_or(EngineError::Malformed("Patient.name.given must be array"))?;
                if ga.is_empty() || ga.len() > MAX_GIVEN_COUNT {
                    return Err(EngineError::Limit("Patient.name.given count invalid"));
                }
                for g in ga {
                    let gs = g
                        .as_str()
                        .ok_or(EngineError::Malformed("given must be string"))?;
                    validate_text(gs, MAX_GIVEN_LEN, true)?;
                    given.push(String::from(gs));
                }
            }
            if family.is_none() && given.is_empty() {
                return Err(EngineError::Malformed("Patient.name[0] empty"));
            }
        }
        if let Some(bd) = res.get("birthDate") {
            let bs = bd
                .as_str()
                .ok_or(EngineError::Malformed("birthDate must be string"))?;
            birth_date_days = Some(parse_date_in_range(bs, 1900, 2099, EPOCH_1900)?);
        }
    }

    let provider = if let Some(pi) = prac_idx {
        let res = entries[pi].get("resource").unwrap();
        check_keys(res, &["resourceType", "id", "meta", "name"])?;
        check_meta_no_tag(res)?;
        let narr = res
            .get("name")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Practitioner.name required"))?;
        if narr.len() != 1 {
            return Err(EngineError::Malformed("Practitioner.name must have 1 entry"));
        }
        check_keys(&narr[0], &["text"])?;
        let t = narr[0]
            .get("text")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Practitioner.name[0].text required"))?;
        validate_text(t, MAX_PROVIDER, true)?;
        Some(String::from(t))
    } else {
        None
    };

    let mut exam_date_days: Option<u16> = None;
    let mut teeth: Vec<ToothVal> = vec![ToothVal::default(); 32];

    // Pass 3: tooth-status Observations
    for &idx in &status_idxs {
        let res = entries[idx].get("resource").unwrap();
        check_keys(
            res,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "performer",
                "effectiveDateTime",
                "bodySite",
                "valueCodeableConcept",
            ],
        )?;
        check_meta_no_tag(res)?;
        parse_obs_common(res, &ref_map, pat_idx, prac_idx, &mut exam_date_days)?;
        let code_cc = parse_closed_cc(res.get("code").unwrap(), 1)?;
        if code_cc.codings.len() != 1
            || code_cc.codings[0].system.as_deref() != Some(CS_DENTAL)
            || code_cc.codings[0].code.as_deref() != Some("tooth-status")
        {
            return Err(EngineError::Malformed("invalid tooth-status code"));
        }
        let ti = parse_tooth_body_site(res)?;
        if teeth[ti].status != ToothStatusKind::Omitted {
            return Err(EngineError::Malformed("duplicate tooth-status for tooth"));
        }
        let vcc_v = res.get("valueCodeableConcept").ok_or(EngineError::Malformed(
            "tooth-status valueCodeableConcept required",
        ))?;
        let vcc = parse_closed_cc(vcc_v, MAX_CC_CODINGS)?;
        let mut status = ToothStatusKind::Custom;
        let mut status_cc: Option<CcVal> = None;
        if vcc.codings.len() == 1 && vcc.codings[0].system.as_deref() == Some(CS_DENTAL) {
            let (st_val, canon_disp) = match vcc.codings[0].code.as_deref() {
                Some("present") => (ToothStatusKind::Present, "Present"),
                Some("missing") => (ToothStatusKind::Missing, "Missing"),
                Some("implant") => (ToothStatusKind::Implant, "Dental implant"),
                Some("unerupted") => (ToothStatusKind::Unerupted, "Unerupted"),
                Some("root-tip") => (ToothStatusKind::RootTip, "Retained root tip"),
                _ => return Err(EngineError::Malformed("unknown dental-chart tooth status")),
            };
            if (vcc.codings[0].display.is_none()
                || vcc.codings[0].display.as_deref() == Some(canon_disp))
                && (vcc.text.is_none() || vcc.text.as_deref() == Some(canon_disp))
            {
                status = st_val;
            } else {
                status_cc = Some(vcc.clone());
            }
        }
        if status == ToothStatusKind::Custom && status_cc.is_none() {
            if vcc
                .codings
                .iter()
                .any(|c| c.system.as_deref() == Some(CS_DENTAL))
            {
                return Err(EngineError::Malformed(
                    "unexpected dental-chart code in custom tooth status",
                ));
            }
            status_cc = Some(vcc);
        }
        teeth[ti].status = status;
        teeth[ti].status_cc = status_cc;
    }

    // Pass 4: perio Observations
    let mut seen_perio = 0u32;
    for &idx in &perio_idxs {
        let res = entries[idx].get("resource").unwrap();
        check_keys(
            res,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "performer",
                "effectiveDateTime",
                "bodySite",
                "component",
            ],
        )?;
        check_meta_no_tag(res)?;
        parse_obs_common(res, &ref_map, pat_idx, prac_idx, &mut exam_date_days)?;
        let code_cc = parse_closed_cc(res.get("code").unwrap(), 1)?;
        if code_cc.codings.len() != 1
            || code_cc.codings[0].system.as_deref() != Some(CS_SNOMED)
            || code_cc.codings[0].code.as_deref() != Some("286546002")
        {
            return Err(EngineError::Malformed(
                "perio Observation.code must be SNOMED 286546002",
            ));
        }
        let ti = parse_tooth_body_site(res)?;
        let bit = 1u32 << ti;
        if (seen_perio & bit) != 0 {
            return Err(EngineError::Malformed("duplicate perio Observation"));
        }
        seen_perio |= bit;
        if !matches!(
            teeth[ti].status,
            ToothStatusKind::Present | ToothStatusKind::Implant | ToothStatusKind::Custom
        ) {
            return Err(EngineError::Malformed(
                "periodontal findings not allowed for this tooth status",
            ));
        }
        let comps = res
            .get("component")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("perio component required"))?;
        if comps.is_empty() || comps.len() > 20 {
            return Err(EngineError::Malformed("perio component must be 1..20"));
        }
        let mut p_mask = 0u8;
        let mut probing = [0u8; 6];
        let mut m_mask = 0u8;
        let mut margin = [0i8; 6];
        let mut b_seen = 0u8;
        let mut b_val = 0u8;
        let mut mobility = None;
        let mut furcation = None;

        for cn in comps {
            check_keys(cn, &["code", "valueQuantity", "valueBoolean", "valueInteger"])?;
            let c_cc = parse_closed_cc(
                cn.get("code")
                    .ok_or(EngineError::Malformed("component.code required"))?,
                1,
            )?;
            if c_cc.text.is_some()
                || c_cc.codings.len() != 1
                || c_cc.codings[0].system.as_deref() != Some(CS_DENTAL)
            {
                return Err(EngineError::Malformed(
                    "perio component.code must have 1 dental-chart coding",
                ));
            }
            let code = c_cc.codings[0]
                .code
                .as_deref()
                .ok_or(EngineError::Malformed("component code missing"))?;
            let site_idx = |suf: &str| -> Option<usize> {
                SITE_CODES.iter().position(|&sc| sc == suf)
            };
            if let Some(suf) = code.strip_prefix("probing-") {
                let si = site_idx(suf).ok_or(EngineError::Malformed("invalid probing site"))?;
                if (p_mask & (1 << si)) != 0
                    || cn.get("valueBoolean").is_some()
                    || cn.get("valueInteger").is_some()
                {
                    return Err(EngineError::Malformed("invalid probing component"));
                }
                let qn = cn
                    .get("valueQuantity")
                    .ok_or(EngineError::Malformed("probing requires valueQuantity"))?;
                probing[si] = parse_ucum_int_qty(qn, "mm", 0, 15)? as u8;
                p_mask |= 1 << si;
            } else if let Some(suf) = code.strip_prefix("margin-") {
                let si = site_idx(suf).ok_or(EngineError::Malformed("invalid margin site"))?;
                if (m_mask & (1 << si)) != 0
                    || cn.get("valueBoolean").is_some()
                    || cn.get("valueInteger").is_some()
                {
                    return Err(EngineError::Malformed("invalid margin component"));
                }
                let qn = cn
                    .get("valueQuantity")
                    .ok_or(EngineError::Malformed("margin requires valueQuantity"))?;
                margin[si] = parse_ucum_int_qty(qn, "mm", -10, 10)? as i8;
                m_mask |= 1 << si;
            } else if let Some(suf) = code.strip_prefix("bop-") {
                let si = site_idx(suf).ok_or(EngineError::Malformed("invalid bop site"))?;
                if (b_seen & (1 << si)) != 0
                    || cn.get("valueQuantity").is_some()
                    || cn.get("valueInteger").is_some()
                {
                    return Err(EngineError::Malformed("invalid bop component"));
                }
                let bv = cn
                    .get("valueBoolean")
                    .and_then(|x| x.as_bool())
                    .ok_or(EngineError::Malformed("bop requires valueBoolean"))?;
                b_seen |= 1 << si;
                if bv {
                    b_val |= 1 << si;
                }
            } else if code == "mobility" {
                if mobility.is_some()
                    || cn.get("valueQuantity").is_some()
                    || cn.get("valueBoolean").is_some()
                {
                    return Err(EngineError::Malformed("invalid mobility component"));
                }
                let raw = cn
                    .get("valueInteger")
                    .and_then(|x| x.as_number_str())
                    .ok_or(EngineError::Malformed("mobility requires valueInteger"))?;
                mobility = Some(parse_strict_i64_raw(raw, 0, 3)? as u8);
            } else if code == "furcation" {
                if furcation.is_some()
                    || cn.get("valueQuantity").is_some()
                    || cn.get("valueBoolean").is_some()
                {
                    return Err(EngineError::Malformed("invalid furcation component"));
                }
                let raw = cn
                    .get("valueInteger")
                    .and_then(|x| x.as_number_str())
                    .ok_or(EngineError::Malformed("furcation requires valueInteger"))?;
                furcation = Some(parse_strict_i64_raw(raw, 0, 3)? as u8);
            } else {
                return Err(EngineError::Malformed("unknown perio component code"));
            }
        }
        if (p_mask != 0 && p_mask != 0x3f)
            || (m_mask != 0 && m_mask != 0x3f)
            || (b_seen != 0 && b_seen != 0x3f)
        {
            return Err(EngineError::Malformed(
                "probing/margin/bop require all 6 sites (MB, B, DB, ML, L, DL)",
            ));
        }
        if p_mask == 0x3f {
            teeth[ti].probing = Some(probing);
        }
        if m_mask == 0x3f {
            teeth[ti].margin = Some(margin);
        }
        if b_seen == 0x3f {
            teeth[ti].bop_mask = Some(b_val);
        }
        teeth[ti].mobility = mobility;
        teeth[ti].furcation = furcation;
    }

    // Pass 5: caries Observations
    for &idx in &caries_idxs {
        let res = entries[idx].get("resource").unwrap();
        check_keys(
            res,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "performer",
                "effectiveDateTime",
                "bodySite",
                "valueCodeableConcept",
            ],
        )?;
        check_meta_no_tag(res)?;
        parse_obs_common(res, &ref_map, pat_idx, prac_idx, &mut exam_date_days)?;
        let code_cc = parse_closed_cc(res.get("code").unwrap(), 1)?;
        if code_cc.codings.len() != 1
            || code_cc.codings[0].system.as_deref() != Some(CS_SNOMED)
            || code_cc.codings[0].code.as_deref() != Some("80967001")
        {
            return Err(EngineError::Malformed(
                "caries Observation.code must be SNOMED 80967001",
            ));
        }
        let ti = parse_tooth_body_site(res)?;
        if !matches!(
            teeth[ti].status,
            ToothStatusKind::Present | ToothStatusKind::RootTip | ToothStatusKind::Custom
        ) {
            return Err(EngineError::Malformed(
                "caries not allowed for this tooth status",
            ));
        }
        if !teeth[ti].caries.is_empty() {
            return Err(EngineError::Malformed("duplicate caries Observation"));
        }
        let vcc = res.get("valueCodeableConcept").ok_or(EngineError::Malformed(
            "caries valueCodeableConcept required",
        ))?;
        let set = parse_surface_vcc(vcc, false)?;
        if set.is_empty() {
            return Err(EngineError::Malformed("caries surfaces must not be empty"));
        }
        teeth[ti].caries = set;
    }

    // Pass 6: restoration Observations
    for &idx in &rest_idxs {
        let res = entries[idx].get("resource").unwrap();
        check_keys(
            res,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "performer",
                "effectiveDateTime",
                "bodySite",
                "valueCodeableConcept",
            ],
        )?;
        check_meta_no_tag(res)?;
        parse_obs_common(res, &ref_map, pat_idx, prac_idx, &mut exam_date_days)?;
        let ti = parse_tooth_body_site(res)?;
        if matches!(
            teeth[ti].status,
            ToothStatusKind::Omitted | ToothStatusKind::Unerupted
        ) {
            return Err(EngineError::Malformed(
                "restorations not allowed for this tooth status",
            ));
        }
        if teeth[ti].restorations.len() >= MAX_RESTORATIONS {
            return Err(EngineError::Malformed("too many restorations on one tooth"));
        }
        let code_cc = parse_closed_cc(res.get("code").unwrap(), MAX_CC_CODINGS)?;
        let mut kind = RestKind::Custom;
        let mut kind_cc = None;
        if code_cc.codings.len() == 1 && code_cc.codings[0].system.as_deref() == Some(CS_DENTAL) {
            let (rk, canon_disp) = match code_cc.codings[0].code.as_deref() {
                Some("restoration-amalgam") => (RestKind::Amalgam, "Amalgam restoration"),
                Some("restoration-composite") => (RestKind::Composite, "Composite restoration"),
                Some("restoration-crown") => (RestKind::Crown, "Dental crown"),
                Some("restoration-veneer") => (RestKind::Veneer, "Dental veneer"),
                Some("restoration-pontic") => (RestKind::Pontic, "Bridge pontic"),
                Some("restoration-root-canal") => (RestKind::RootCanal, "Root canal therapy"),
                Some("restoration-sealant") => (RestKind::Sealant, "Dental sealant"),
                _ => return Err(EngineError::Malformed("invalid restoration code")),
            };
            if (code_cc.codings[0].display.is_none()
                || code_cc.codings[0].display.as_deref() == Some(canon_disp))
                && (code_cc.text.is_none() || code_cc.text.as_deref() == Some(canon_disp))
            {
                kind = rk;
            } else {
                kind_cc = Some(code_cc.clone());
            }
        }
        if kind == RestKind::Custom && kind_cc.is_none() {
            for c in &code_cc.codings {
                if c.system.as_deref() == Some(CS_DENTAL) {
                    return Err(EngineError::Malformed(
                        "unexpected dental-chart code in custom restoration",
                    ));
                }
                if c.system.as_deref() == Some(CS_SNOMED)
                    && matches!(c.code.as_deref(), Some("286546002") | Some("80967001"))
                {
                    return Err(EngineError::Malformed(
                        "reserved SNOMED code cannot be used as restoration",
                    ));
                }
            }
            kind_cc = Some(code_cc);
        }
        let vcc = res.get("valueCodeableConcept").ok_or(EngineError::Malformed(
            "restoration valueCodeableConcept required",
        ))?;
        let surfaces = parse_surface_vcc(vcc, true)?;
        teeth[ti].restorations.push(RestVal {
            kind,
            kind_cc,
            surfaces,
        });
    }

    // Canonical restoration sort per tooth
    for t in teeth.iter_mut() {
        t.restorations.sort_by(rest_cmp);
    }

    // Pass 7: Optional perio-summary verification + note extraction
    let mut note = None;
    if let Some(sidx) = perio_summary_idx {
        let res = entries[sidx].get("resource").unwrap();
        check_keys(
            res,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "performer",
                "effectiveDateTime",
                "note",
                "component",
            ],
        )?;
        check_derived_meta_tag(res)?;
        parse_obs_common(res, &ref_map, pat_idx, prac_idx, &mut exam_date_days)?;
        let code_cc = parse_closed_cc(res.get("code").unwrap(), 1)?;
        if code_cc.codings.len() != 1
            || code_cc.codings[0].system.as_deref() != Some(CS_DENTAL)
            || code_cc.codings[0].code.as_deref() != Some("perio-summary")
        {
            return Err(EngineError::Malformed("invalid perio-summary code"));
        }
        if let Some(nv) = res.get("note") {
            let narr = nv
                .as_array()
                .ok_or(EngineError::Malformed("perio-summary.note must be array"))?;
            if narr.len() != 1 {
                return Err(EngineError::Malformed(
                    "perio-summary.note must have 1 Annotation",
                ));
            }
            check_keys(&narr[0], &["text"])?;
            let nt = narr[0]
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("note.text required"))?;
            validate_text(nt, MAX_NOTE, true)?;
            note = Some(String::from(nt));
        }
        let comps = res
            .get("component")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("perio-summary.component required"))?;
        if comps.len() != 9 {
            return Err(EngineError::Malformed(
                "perio-summary.component must have 9 summary metrics",
            ));
        }
        let expected = compute_summary(&teeth);
        let mut seen_bits = 0u16;
        for cn in comps {
            check_keys(cn, &["code", "valueQuantity"])?;
            let c_cc = parse_closed_cc(
                cn.get("code")
                    .ok_or(EngineError::Malformed("summary component.code required"))?,
                1,
            )?;
            if c_cc.text.is_some()
                || c_cc.codings.len() != 1
                || c_cc.codings[0].system.as_deref() != Some(CS_DENTAL)
            {
                return Err(EngineError::Malformed("invalid perio-summary component.code"));
            }
            let code = c_cc.codings[0]
                .code
                .as_deref()
                .ok_or(EngineError::Malformed("missing summary component code"))?;
            let qn = cn.get("valueQuantity").ok_or(EngineError::Malformed(
                "summary component valueQuantity required",
            ))?;
            let bit: u16 = match code {
                "teeth-present" => {
                    if parse_ucum_int_qty(qn, "{teeth}", 0, 32)? as u64 != expected.teeth_present {
                        return Err(EngineError::Malformed("perio-summary teeth-present mismatch"));
                    }
                    1 << 0
                }
                "teeth-missing" => {
                    if parse_ucum_int_qty(qn, "{teeth}", 0, 32)? as u64 != expected.teeth_missing {
                        return Err(EngineError::Malformed("perio-summary teeth-missing mismatch"));
                    }
                    1 << 1
                }
                "teeth-implants" => {
                    if parse_ucum_int_qty(qn, "{teeth}", 0, 32)? as u64 != expected.teeth_implants
                    {
                        return Err(EngineError::Malformed(
                            "perio-summary teeth-implants mismatch",
                        ));
                    }
                    1 << 2
                }
                "sites-probed" => {
                    if parse_ucum_int_qty(qn, "{sites}", 0, 192)? as u64 != expected.sites_probed {
                        return Err(EngineError::Malformed("perio-summary sites-probed mismatch"));
                    }
                    1 << 3
                }
                "bop-percent" => {
                    if parse_ucum_percent_tenths(qn)? != expected.bop_tenths {
                        return Err(EngineError::Malformed("perio-summary bop-percent mismatch"));
                    }
                    1 << 4
                }
                "sites-ge-4mm" => {
                    if parse_ucum_int_qty(qn, "{sites}", 0, 192)? as u64 != expected.sites_ge4 {
                        return Err(EngineError::Malformed("perio-summary sites-ge-4mm mismatch"));
                    }
                    1 << 5
                }
                "sites-ge-6mm" => {
                    if parse_ucum_int_qty(qn, "{sites}", 0, 192)? as u64 != expected.sites_ge6 {
                        return Err(EngineError::Malformed("perio-summary sites-ge-6mm mismatch"));
                    }
                    1 << 6
                }
                "max-probing-depth" => {
                    if parse_ucum_int_qty(qn, "mm", 0, 15)? as u64 != expected.max_depth {
                        return Err(EngineError::Malformed(
                            "perio-summary max-probing-depth mismatch",
                        ));
                    }
                    1 << 7
                }
                "active-caries-teeth" => {
                    if parse_ucum_int_qty(qn, "{teeth}", 0, 32)? as u64
                        != expected.active_caries_teeth
                    {
                        return Err(EngineError::Malformed(
                            "perio-summary active-caries-teeth mismatch",
                        ));
                    }
                    1 << 8
                }
                _ => return Err(EngineError::Malformed("unknown perio-summary component")),
            };
            if (seen_bits & bit) != 0 {
                return Err(EngineError::Malformed("duplicate perio-summary component"));
            }
            seen_bits |= bit;
        }
        if seen_bits != 0x1ff {
            return Err(EngineError::Malformed("missing perio-summary components"));
        }
    }

    let exam_date_days = exam_date_days
        .ok_or(EngineError::Malformed("missing Observation.effectiveDateTime"))?;

    Ok(DentalClosed {
        family,
        given,
        birth_date_days,
        provider,
        exam_date_days,
        note,
        teeth,
    })
}

// ---------------------------------------------------------------------------
// Lean Flat-Tuple Projection (32-Tooth + 192-Site Arch-Walk SampledData)
// ---------------------------------------------------------------------------

fn encode_surf_token(set: &SurfaceSetVal, custom_out: &mut Vec<JsonValue>, tag: &str) -> String {
    let mut s = String::new();
    for (i, &ch) in SURF_LETTERS.iter().enumerate() {
        if ((set.mask >> i) & 1) != 0 {
            s.push(ch);
        }
    }
    for cc in &set.custom {
        s.push('@');
        custom_out.push(jobj(vec![
            ("code", jobj(vec![("text", js(tag))])),
            ("valueCodeableConcept", cc.to_json()),
        ]));
    }
    s
}

fn decode_surf_token(
    tok: &str,
    custom_list: &[CcVal],
    custom_pos: &mut usize,
) -> Result<SurfaceSetVal> {
    let mut set = SurfaceSetVal::default();
    for ch in tok.chars() {
        match ch {
            'M' => set.mask |= 1 << 0,
            'O' => set.mask |= 1 << 1,
            'D' => set.mask |= 1 << 2,
            'B' => set.mask |= 1 << 3,
            'L' => set.mask |= 1 << 4,
            'I' => set.mask |= 1 << 5,
            'F' => set.mask |= 1 << 6,
            'R' => set.mask |= 1 << 7,
            '@' => {
                let cc = custom_list
                    .get(*custom_pos)
                    .ok_or(EngineError::Malformed("custom surface CC underflow"))?
                    .clone();
                *custom_pos += 1;
                set.custom.push(cc);
            }
            _ => return Err(EngineError::Malformed("invalid surface token char")),
        }
    }
    Ok(set)
}

fn closed_to_lean(c: &DentalClosed) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::new();
    let mut push_entry = |res: JsonValue| {
        let i = entries.len();
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{i}"))),
            ("resource", res),
        ]));
    };

    // 0. Patient
    let mut pf = vec![("resourceType", js("Patient"))];
    if c.family.is_some() || !c.given.is_empty() {
        let mut nf = Vec::new();
        if let Some(f) = &c.family {
            nf.push(("family", js(f)));
        }
        if !c.given.is_empty() {
            nf.push((
                "given",
                JsonValue::Array(c.given.iter().map(|g| js(g)).collect()),
            ));
        }
        pf.push(("name", JsonValue::Array(vec![jobj(nf)])));
    }
    if let Some(bd) = c.birth_date_days {
        pf.push(("birthDate", js(&fmt_date_since(bd, EPOCH_1900))));
    }
    push_entry(jobj(pf));

    // 1. Optional Practitioner
    if let Some(prov) = &c.provider {
        push_entry(jobj(vec![
            ("resourceType", js("Practitioner")),
            ("name", JsonValue::Array(vec![jobj(vec![("text", js(prov))])])),
        ]));
    }

    // 2. Single Flat-Tuple Dental Chart Observation
    let mut obs_f = vec![
        ("resourceType", js("Observation")),
        ("effectiveDateTime", js(&fmt_date_since(c.exam_date_days as u32, EPOCH_2000))),
    ];
    if let Some(n) = &c.note {
        obs_f.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(n))])])));
    }

    let mut custom_comps: Vec<JsonValue> = Vec::new();

    // 32-char tooth status vector (omitted if all 32 omitted!)
    let any_tooth = c.teeth.iter().any(|t| t.status != ToothStatusKind::Omitted);
    if any_tooth {
        let mut st_str = String::with_capacity(32);
        for t in &c.teeth {
            let ch = match t.status {
                ToothStatusKind::Omitted => 'o',
                ToothStatusKind::Present => 'p',
                ToothStatusKind::Missing => 'm',
                ToothStatusKind::Implant => 'i',
                ToothStatusKind::Unerupted => 'u',
                ToothStatusKind::RootTip => 'r',
                ToothStatusKind::Custom => {
                    if let Some(cc) = &t.status_cc {
                        custom_comps.push(jobj(vec![
                            ("code", jobj(vec![("text", js("cs"))])),
                            ("valueCodeableConcept", cc.to_json()),
                        ]));
                    }
                    'c'
                }
            };
            st_str.push(ch);
        }
        obs_f.push(("valueString", js(&st_str)));
    }

    // Perio SampledData integer series (probing, margin, bop, mobility, furcation)
    let mut elig_mask = 0u32;
    let mut probe_mask = 0u32;
    let mut margin_mask = 0u32;
    let mut bop_teeth_mask = 0u32;
    let mut any_mob = false;
    let mut any_furc = false;
    for (i, t) in c.teeth.iter().enumerate() {
        if matches!(
            t.status,
            ToothStatusKind::Present | ToothStatusKind::Implant | ToothStatusKind::Custom
        ) {
            elig_mask |= 1u32 << i;
        }
        if t.probing.is_some() {
            probe_mask |= 1u32 << i;
        }
        if t.margin.is_some() {
            margin_mask |= 1u32 << i;
        }
        if t.bop_mask.is_some() {
            bop_teeth_mask |= 1u32 << i;
        }
        if t.mobility.is_some() {
            any_mob = true;
        }
        if t.furcation.is_some() {
            any_furc = true;
        }
    }

    if probe_mask != 0 || margin_mask != 0 || bop_teeth_mask != 0 || any_mob || any_furc {
        let pmode: i64 = if probe_mask == 0 {
            0
        } else if probe_mask == elig_mask {
            1
        } else {
            2
        };
        let mmode: i64 = if margin_mask == 0 {
            0
        } else if probe_mask != 0 && margin_mask == probe_mask {
            1
        } else {
            2
        };
        let bmode: i64 = if bop_teeth_mask == 0 {
            0
        } else if probe_mask != 0 && bop_teeth_mask == probe_mask {
            1
        } else {
            2
        };
        let flags = pmode
            | (mmode << 2)
            | (bmode << 4)
            | if any_mob { 1 << 6 } else { 0 }
            | if any_furc { 1 << 7 } else { 0 };

        let mut series: Vec<i64> = Vec::with_capacity(256);
        series.push(flags);
        if pmode == 2 {
            series.push(probe_mask as i64);
        }
        if mmode == 2 {
            series.push(margin_mask as i64);
        }
        if bmode == 2 {
            series.push(bop_teeth_mask as i64);
        }

        // Probing depths along anatomical 192-site ARCH_WALK (delta-coded!)
        if pmode > 0 {
            let mut prev = 2i64;
            for step in &ARCH_WALK {
                if step.arch_start {
                    prev = 2;
                }
                let ti = step.tooth_idx as usize;
                if let Some(p) = c.teeth[ti].probing {
                    let val = p[step.site_idx as usize] as i64;
                    series.push(val - prev);
                    prev = val;
                }
            }
        }
        // Gingival margins along ARCH_WALK (delta-coded!)
        if mmode > 0 {
            let mut prev = 0i64;
            for step in &ARCH_WALK {
                if step.arch_start {
                    prev = 0;
                }
                let ti = step.tooth_idx as usize;
                if let Some(m) = c.teeth[ti].margin {
                    let val = m[step.site_idx as usize] as i64;
                    series.push(val - prev);
                    prev = val;
                }
            }
        }
        // BOP: 6-bit mask per tooth with BOP (0..63; almost all 0 in healthy charts!)
        if bmode > 0 {
            for t in &c.teeth {
                if let Some(bm) = t.bop_mask {
                    series.push(bm as i64);
                }
            }
        }
        // Mobility pairs
        if any_mob {
            let pairs: Vec<(usize, u8)> = c
                .teeth
                .iter()
                .enumerate()
                .filter_map(|(i, t)| t.mobility.map(|m| (i, m)))
                .collect();
            series.push(pairs.len() as i64);
            for (i, m) in pairs {
                series.push(i as i64);
                series.push(m as i64);
            }
        }
        // Furcation pairs
        if any_furc {
            let pairs: Vec<(usize, u8)> = c
                .teeth
                .iter()
                .enumerate()
                .filter_map(|(i, t)| t.furcation.map(|f| (i, f)))
                .collect();
            series.push(pairs.len() as i64);
            for (i, f) in pairs {
                series.push(i as i64);
                series.push(f as i64);
            }
        }

        let mut sd_data = String::with_capacity(series.len() * 2);
        for (i, &x) in series.iter().enumerate() {
            if i > 0 {
                sd_data.push(' ');
            }
            sd_data.push_str(&x.to_string());
        }
        obs_f.push(("valueSampledData", jobj(vec![("data", js(&sd_data))])));
    }

    // Caries & Restorations compact string in dataAbsentReason.text
    let mut caries_parts: Vec<String> = Vec::new();
    let mut rest_parts: Vec<String> = Vec::new();
    for (i, t) in c.teeth.iter().enumerate() {
        let u = i + 1;
        if !t.caries.is_empty() {
            let st = encode_surf_token(&t.caries, &mut custom_comps, "cc");
            caries_parts.push(format!("{u}:{st}"));
        }
        if !t.restorations.is_empty() {
            let mut rlist: Vec<String> = Vec::new();
            for r in &t.restorations {
                let kch = match r.kind {
                    RestKind::Amalgam => 'a',
                    RestKind::Composite => 'b',
                    RestKind::Crown => 'c',
                    RestKind::Veneer => 'v',
                    RestKind::Pontic => 'p',
                    RestKind::RootCanal => 'r',
                    RestKind::Sealant => 's',
                    RestKind::Custom => {
                        if let Some(cc) = &r.kind_cc {
                            custom_comps.push(jobj(vec![
                                ("code", jobj(vec![("text", js("rk"))])),
                                ("valueCodeableConcept", cc.to_json()),
                            ]));
                        }
                        'x'
                    }
                };
                let st = encode_surf_token(&r.surfaces, &mut custom_comps, "rs");
                rlist.push(format!("{kch}{st}"));
            }
            rest_parts.push(format!("{u}:{}", rlist.join(",")));
        }
    }
    if !caries_parts.is_empty() || !rest_parts.is_empty() {
        let cr_str = format!("{}|{}", caries_parts.join(";"), rest_parts.join(";"));
        obs_f.push(("dataAbsentReason", jobj(vec![("text", js(&cr_str))])));
    }

    if !custom_comps.is_empty() {
        obs_f.push(("component", JsonValue::Array(custom_comps)));
    }

    push_entry(jobj(obs_f));

    jobj(vec![
        ("resourceType", js("Bundle")),
        ("entry", JsonValue::Array(entries)),
    ])
}

fn lean_to_closed(lean: &JsonValue) -> Result<DentalClosed> {
    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean Bundle.entry missing"))?;
    if entries.len() < 2 {
        return Err(EngineError::Malformed("lean dental Bundle needs >= 2 entries"));
    }

    let mut family = None;
    let mut given = Vec::new();
    let mut birth_date_days = None;
    let mut provider = None;
    let mut exam_date_days = 0u16;
    let mut note = None;
    let mut teeth: Vec<ToothVal> = vec![ToothVal::default(); 32];
    let mut saw_obs = false;

    for e in entries {
        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("lean entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("lean resource missing resourceType"))?;
        match rt {
            "Patient" => {
                if let Some(n0) = res
                    .get("name")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                {
                    family = n0.get("family").and_then(|v| v.as_str()).map(String::from);
                    if let Some(ga) = n0.get("given").and_then(|v| v.as_array()) {
                        for g in ga {
                            if let Some(gs) = g.as_str() {
                                given.push(String::from(gs));
                            }
                        }
                    }
                }
                if let Some(bd) = res.get("birthDate").and_then(|v| v.as_str()) {
                    birth_date_days = Some(parse_date_in_range(bd, 1900, 2099, EPOCH_1900)?);
                }
            }
            "Practitioner" => {
                provider = res
                    .get("name")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|n| n.get("text"))
                    .and_then(|v| v.as_str())
                    .map(String::from);
            }
            "Observation" => {
                saw_obs = true;
                let eff = res
                    .get("effectiveDateTime")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("lean obs missing effectiveDateTime"))?;
                exam_date_days = parse_date_in_range(eff, 2000, 2099, EPOCH_2000)? as u16;
                note = res
                    .get("note")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|n| n.get("text"))
                    .and_then(|v| v.as_str())
                    .map(String::from);

                let mut cs_list: Vec<CcVal> = Vec::new();
                let mut cc_list: Vec<CcVal> = Vec::new();
                let mut rk_list: Vec<CcVal> = Vec::new();
                let mut rs_list: Vec<CcVal> = Vec::new();
                if let Some(comps) = res.get("component").and_then(|v| v.as_array()) {
                    for c in comps {
                        let tag = c
                            .get("code")
                            .and_then(|x| x.get("text"))
                            .and_then(|x| x.as_str());
                        let vcc = c
                            .get("valueCodeableConcept")
                            .ok_or(EngineError::Malformed("lean custom component missing CC"))?;
                        let parsed = parse_closed_cc(vcc, MAX_CC_CODINGS)?;
                        match tag {
                            Some("cs") => cs_list.push(parsed),
                            Some("cc") => cc_list.push(parsed),
                            Some("rk") => rk_list.push(parsed),
                            Some("rs") => rs_list.push(parsed),
                            _ => return Err(EngineError::Malformed("unknown lean component tag")),
                        }
                    }
                }

                // Tooth statuses
                let mut cs_pos = 0usize;
                if let Some(st_str) = res.get("valueString").and_then(|v| v.as_str()) {
                    let b = st_str.as_bytes();
                    if b.len() != 32 {
                        return Err(EngineError::Malformed("lean tooth status len != 32"));
                    }
                    for i in 0..32 {
                        teeth[i].status = match b[i] {
                            b'o' => ToothStatusKind::Omitted,
                            b'p' => ToothStatusKind::Present,
                            b'm' => ToothStatusKind::Missing,
                            b'i' => ToothStatusKind::Implant,
                            b'u' => ToothStatusKind::Unerupted,
                            b'r' => ToothStatusKind::RootTip,
                            b'c' => {
                                let cc = cs_list
                                    .get(cs_pos)
                                    .ok_or(EngineError::Malformed("custom status CC underflow"))?
                                    .clone();
                                cs_pos += 1;
                                teeth[i].status_cc = Some(cc);
                                ToothStatusKind::Custom
                            }
                            _ => return Err(EngineError::Malformed("invalid tooth status char")),
                        };
                    }
                }

                // Perio SampledData series
                if let Some(sd_s) = res
                    .get("valueSampledData")
                    .and_then(|v| v.get("data"))
                    .and_then(|v| v.as_str())
                {
                    let mut series: Vec<i64> = Vec::new();
                    for tok in sd_s.split_whitespace() {
                        let x: i64 = tok
                            .parse()
                            .map_err(|_| EngineError::Malformed("invalid perio int"))?;
                        series.push(x);
                    }
                    let mut pos = 0usize;
                    let next_i64 = |pos: &mut usize| -> Result<i64> {
                        let v = *series
                            .get(*pos)
                            .ok_or(EngineError::Malformed("perio series underflow"))?;
                        *pos += 1;
                        Ok(v)
                    };
                    let flags = next_i64(&mut pos)?;
                    let pmode = flags & 3;
                    let mmode = (flags >> 2) & 3;
                    let bmode = (flags >> 4) & 3;
                    let any_mob = (flags & (1 << 6)) != 0;
                    let any_furc = (flags & (1 << 7)) != 0;

                    let mut elig_mask = 0u32;
                    for (i, t) in teeth.iter().enumerate() {
                        if matches!(
                            t.status,
                            ToothStatusKind::Present
                                | ToothStatusKind::Implant
                                | ToothStatusKind::Custom
                        ) {
                            elig_mask |= 1u32 << i;
                        }
                    }

                    let probe_mask: u32 = match pmode {
                        0 => 0,
                        1 => elig_mask,
                        2 => next_i64(&mut pos)? as u32,
                        _ => return Err(EngineError::Malformed("invalid pmode")),
                    };
                    let margin_mask: u32 = match mmode {
                        0 => 0,
                        1 => probe_mask,
                        2 => next_i64(&mut pos)? as u32,
                        _ => return Err(EngineError::Malformed("invalid mmode")),
                    };
                    let bop_teeth_mask: u32 = match bmode {
                        0 => 0,
                        1 => probe_mask,
                        2 => next_i64(&mut pos)? as u32,
                        _ => return Err(EngineError::Malformed("invalid bmode")),
                    };

                    if probe_mask != 0 {
                        for i in 0..32 {
                            if ((probe_mask >> i) & 1) != 0 {
                                teeth[i].probing = Some([0u8; 6]);
                            }
                        }
                        let mut prev = 2i64;
                        for step in &ARCH_WALK {
                            if step.arch_start {
                                prev = 2;
                            }
                            let ti = step.tooth_idx as usize;
                            if ((probe_mask >> ti) & 1) != 0 {
                                let delta = next_i64(&mut pos)?;
                                let val = prev + delta;
                                if !(0..=15).contains(&val) {
                                    return Err(EngineError::Malformed("probing depth out of 0..15"));
                                }
                                if let Some(ref mut p) = teeth[ti].probing {
                                    p[step.site_idx as usize] = val as u8;
                                }
                                prev = val;
                            }
                        }
                    }

                    if margin_mask != 0 {
                        for i in 0..32 {
                            if ((margin_mask >> i) & 1) != 0 {
                                teeth[i].margin = Some([0i8; 6]);
                            }
                        }
                        let mut prev = 0i64;
                        for step in &ARCH_WALK {
                            if step.arch_start {
                                prev = 0;
                            }
                            let ti = step.tooth_idx as usize;
                            if ((margin_mask >> ti) & 1) != 0 {
                                let delta = next_i64(&mut pos)?;
                                let val = prev + delta;
                                if !(-10..=10).contains(&val) {
                                    return Err(EngineError::Malformed("margin out of -10..10"));
                                }
                                if let Some(ref mut m) = teeth[ti].margin {
                                    m[step.site_idx as usize] = val as i8;
                                }
                                prev = val;
                            }
                        }
                    }

                    if bop_teeth_mask != 0 {
                        for i in 0..32 {
                            if ((bop_teeth_mask >> i) & 1) != 0 {
                                let bm = next_i64(&mut pos)?;
                                if !(0..=63).contains(&bm) {
                                    return Err(EngineError::Malformed("bop mask out of 0..63"));
                                }
                                teeth[i].bop_mask = Some(bm as u8);
                            }
                        }
                    }

                    if any_mob {
                        let cnt = next_i64(&mut pos)?;
                        if !(0..=32).contains(&cnt) {
                            return Err(EngineError::Malformed("invalid mobility count"));
                        }
                        for _ in 0..cnt {
                            let ti = next_i64(&mut pos)? as usize;
                            let m = next_i64(&mut pos)?;
                            if ti >= 32 || !(0..=3).contains(&m) {
                                return Err(EngineError::Malformed("invalid mobility entry"));
                            }
                            teeth[ti].mobility = Some(m as u8);
                        }
                    }

                    if any_furc {
                        let cnt = next_i64(&mut pos)?;
                        if !(0..=32).contains(&cnt) {
                            return Err(EngineError::Malformed("invalid furcation count"));
                        }
                        for _ in 0..cnt {
                            let ti = next_i64(&mut pos)? as usize;
                            let f = next_i64(&mut pos)?;
                            if ti >= 32 || !(0..=3).contains(&f) {
                                return Err(EngineError::Malformed("invalid furcation entry"));
                            }
                            teeth[ti].furcation = Some(f as u8);
                        }
                    }

                    if pos != series.len() {
                        return Err(EngineError::Malformed("trailing integers in perio series"));
                    }
                }

                // Caries & Restorations
                let mut cc_pos = 0usize;
                let mut rk_pos = 0usize;
                let mut rs_pos = 0usize;
                if let Some(cr_str) = res
                    .get("dataAbsentReason")
                    .and_then(|d| d.get("text"))
                    .and_then(|v| v.as_str())
                {
                    let (caries_s, rest_s) = cr_str
                        .split_once('|')
                        .ok_or(EngineError::Malformed("invalid caries|rest string"))?;
                    if !caries_s.is_empty() {
                        for item in caries_s.split(';') {
                            let (u_s, tok) = item
                                .split_once(':')
                                .ok_or(EngineError::Malformed("invalid caries item"))?;
                            let u: usize = u_s
                                .parse()
                                .map_err(|_| EngineError::Malformed("invalid caries tooth"))?;
                            if !(1..=32).contains(&u) {
                                return Err(EngineError::Malformed("caries tooth out of 1..32"));
                            }
                            teeth[u - 1].caries = decode_surf_token(tok, &cc_list, &mut cc_pos)?;
                        }
                    }
                    if !rest_s.is_empty() {
                        for item in rest_s.split(';') {
                            let (u_s, rlist) = item
                                .split_once(':')
                                .ok_or(EngineError::Malformed("invalid rest item"))?;
                            let u: usize = u_s
                                .parse()
                                .map_err(|_| EngineError::Malformed("invalid rest tooth"))?;
                            if !(1..=32).contains(&u) {
                                return Err(EngineError::Malformed("rest tooth out of 1..32"));
                            }
                            for rtok in rlist.split(',') {
                                let mut chars = rtok.chars();
                                let kch = chars
                                    .next()
                                    .ok_or(EngineError::Malformed("empty rest token"))?;
                                let surf_tok = chars.as_str();
                                let (kind, kind_cc) = match kch {
                                    'a' => (RestKind::Amalgam, None),
                                    'b' => (RestKind::Composite, None),
                                    'c' => (RestKind::Crown, None),
                                    'v' => (RestKind::Veneer, None),
                                    'p' => (RestKind::Pontic, None),
                                    'r' => (RestKind::RootCanal, None),
                                    's' => (RestKind::Sealant, None),
                                    'x' => {
                                        let cc = rk_list
                                            .get(rk_pos)
                                            .ok_or(EngineError::Malformed(
                                                "custom rest kind underflow",
                                            ))?
                                            .clone();
                                        rk_pos += 1;
                                        (RestKind::Custom, Some(cc))
                                    }
                                    _ => {
                                        return Err(EngineError::Malformed("invalid rest kind char"))
                                    }
                                };
                                let surfaces =
                                    decode_surf_token(surf_tok, &rs_list, &mut rs_pos)?;
                                teeth[u - 1].restorations.push(RestVal {
                                    kind,
                                    kind_cc,
                                    surfaces,
                                });
                            }
                        }
                    }
                }
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unexpected resourceType in lean dental Bundle",
                ))
            }
        }
    }

    if !saw_obs {
        return Err(EngineError::Malformed("lean dental Bundle missing Observation"));
    }

    Ok(DentalClosed {
        family,
        given,
        birth_date_days,
        provider,
        exam_date_days,
        note,
        teeth,
    })
}

// ---------------------------------------------------------------------------
// Canonical FHIR R4 Bundle Hydrator (Exact Key Order & Derived perio-summary)
// ---------------------------------------------------------------------------

fn ada_universal_display(tm: &ToothMeta) -> String {
    match tm.universal {
        // Exact literal displays from HL7 THO 7.5.0 CodeSystem/ADAUniversalToothDesignationSystem
        19 => String::from("Permanent mandibular left second molar tooth"),
        21 => String::from("Permanent mandibular lower left first premolar tooth"),
        _ => {
            let q = tm.fdi / 10;
            let pos = (tm.fdi % 10).saturating_sub(1) as usize;
            let arch = if q <= 2 { "maxillary " } else { "mandibular " };
            let side = if q == 1 || q == 4 { "right " } else { "left " };
            let kind = core::str::from_utf8(TOOTH_KINDS[pos]).unwrap_or("tooth");
            format!("Permanent {arch}{side}{kind} tooth")
        }
    }
}

fn build_tooth_body_site(tm: &ToothMeta) -> JsonValue {
    let q = tm.fdi / 10;
    let pos = (tm.fdi % 10).saturating_sub(1) as usize;
    let arch = if q <= 2 { "maxillary " } else { "mandibular " };
    let side = if q == 1 || q == 4 { "right " } else { "left " };
    let kind = core::str::from_utf8(TOOTH_KINDS[pos]).unwrap_or("tooth");
    let snomed_disp = format!("Structure of permanent {arch}{side}{kind} tooth");
    let ada_disp = ada_universal_display(tm);
    let fdi_s = tm.fdi.to_string();
    let univ_s = tm.universal.to_string();
    jobj(vec![
        (
            "coding",
            JsonValue::Array(vec![
                jcoding(CS_SNOMED, &tm.sctid.to_string(), &snomed_disp),
                jcoding(CS_EX_TOOTH, &fdi_s, &fdi_s),
                jcoding(CS_ADA_UNIV, &univ_s, &ada_disp),
            ]),
        ),
        ("text", js(&format!("Tooth #{} (FDI {})", tm.universal, tm.fdi))),
    ])
}

fn build_surface_vcc(set: &SurfaceSetVal) -> JsonValue {
    if set.mask == 0 && set.custom.len() == 1 {
        return set.custom[0].to_json();
    }
    let has_any_coding = set.mask != 0 || set.custom.iter().any(|c| !c.codings.is_empty());
    let mut fields = Vec::new();
    if has_any_coding {
        let mut codings = Vec::new();
        for i in 0..8 {
            if ((set.mask >> i) & 1) != 0 {
                codings.push(jcoding(CS_DENTAL, SURF_CODES[i], SURF_DISPLAYS[i]));
            }
        }
        for cc in &set.custom {
            for c in &cc.codings {
                let mut cf = Vec::new();
                if let Some(s) = &c.system {
                    cf.push(("system", js(s)));
                }
                if let Some(code) = &c.code {
                    cf.push(("code", js(code)));
                }
                if let Some(d) = &c.display {
                    cf.push(("display", js(d)));
                }
                codings.push(jobj(cf));
            }
        }
        fields.push(("coding", JsonValue::Array(codings)));
    }
    let mut txt_parts: Vec<String> = Vec::new();
    for (i, &ch) in SURF_LETTERS.iter().enumerate() {
        if ((set.mask >> i) & 1) != 0 {
            txt_parts.push(ch.to_string());
        }
    }
    for cc in &set.custom {
        txt_parts.push(String::from(cc.summary()));
    }
    fields.push(("text", js(&txt_parts.join(","))));
    jobj(fields)
}

fn ucum_qty_val(val: String, unit: &str) -> JsonValue {
    jobj(vec![
        ("value", jnum(val)),
        ("unit", js(unit)),
        ("system", js(CS_UCUM)),
        ("code", js(unit)),
    ])
}

fn build_dental_obs(
    res_idx: usize,
    id: String,
    meta: JsonValue,
    has_provider: bool,
    exam_date: &str,
    extra: Vec<(&str, JsonValue)>,
) -> JsonValue {
    let mut rf = vec![
        ("resourceType", js("Observation")),
        ("id", js(&id)),
        ("meta", meta),
        ("status", js("final")),
        (
            "category",
            JsonValue::Array(vec![jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(CS_OBS_CAT, "exam", "Exam")]),
            )])]),
        ),
        ("subject", jref("resource:0")),
    ];
    if has_provider {
        rf.push(("performer", JsonValue::Array(vec![jref("resource:1")])));
    }
    rf.push(("effectiveDateTime", js(exam_date)));
    rf.extend(extra);
    jobj(vec![
        ("fullUrl", js(&format!("resource:{res_idx}"))),
        ("resource", jobj(rf)),
    ])
}

fn closed_to_canonical_bundle(c: &DentalClosed) -> JsonValue {
    let exam_date = fmt_date_since(c.exam_date_days as u32, EPOCH_2000);
    let has_provider = c.provider.is_some();
    let mut entries: Vec<JsonValue> = Vec::new();

    // 1. Patient (resource:0)
    {
        let mut rf = vec![
            ("resourceType", js("Patient")),
            ("id", js("0")),
            ("meta", jmeta_prof(PROF_PATIENT)),
        ];
        let has_name = c.family.is_some() || !c.given.is_empty();
        if !has_name && c.birth_date_days.is_none() {
            rf.push(("active", JsonValue::Bool(true)));
        } else {
            if has_name {
                let mut nf = Vec::new();
                if let Some(f) = &c.family {
                    nf.push(("family", js(f)));
                }
                if !c.given.is_empty() {
                    nf.push((
                        "given",
                        JsonValue::Array(c.given.iter().map(|g| js(g)).collect()),
                    ));
                }
                rf.push(("name", JsonValue::Array(vec![jobj(nf)])));
            }
            if let Some(bd) = c.birth_date_days {
                rf.push(("birthDate", js(&fmt_date_since(bd, EPOCH_1900))));
            }
        }
        entries.push(jobj(vec![("fullUrl", js("resource:0")), ("resource", jobj(rf))]));
    }

    // 2. Optional Practitioner (resource:1)
    if let Some(prov) = &c.provider {
        entries.push(jobj(vec![
            ("fullUrl", js("resource:1")),
            (
                "resource",
                jobj(vec![
                    ("resourceType", js("Practitioner")),
                    ("id", js("1")),
                    ("meta", jmeta_prof(PROF_PRACTITIONER)),
                    ("name", JsonValue::Array(vec![jobj(vec![("text", js(prov))])])),
                ]),
            ),
        ]));
    }

    // 3. Deterministic codec-derived perio-summary Observation
    {
        let s = compute_summary(&c.teeth);
        let summary_meta = jobj(vec![
            ("profile", JsonValue::Array(vec![js(PROF_PERIO_SUMMARY)])),
            (
                "tag",
                JsonValue::Array(vec![jcoding(
                    CS_PROVENANCE,
                    "codec-derived",
                    "Computed deterministically by WASM codec from charted tooth findings",
                )]),
            ),
        ]);
        let mut extra = vec![(
            "code",
            jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        CS_DENTAL,
                        "perio-summary",
                        "Periodontal examination summary",
                    )]),
                ),
                ("text", js("Periodontal examination summary")),
            ]),
        )];
        if let Some(n) = &c.note {
            extra.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(n))])])));
        }
        let mk_comp = |code: &str, disp: &str, val: String, unit: &str| {
            jobj(vec![
                (
                    "code",
                    jobj(vec![("coding", JsonValue::Array(vec![jcoding(CS_DENTAL, code, disp)]))]),
                ),
                ("valueQuantity", ucum_qty_val(val, unit)),
            ])
        };
        extra.push((
            "component",
            JsonValue::Array(vec![
                mk_comp("teeth-present", "Teeth present", s.teeth_present.to_string(), "{teeth}"),
                mk_comp("teeth-missing", "Teeth missing", s.teeth_missing.to_string(), "{teeth}"),
                mk_comp("teeth-implants", "Dental implants", s.teeth_implants.to_string(), "{teeth}"),
                mk_comp("sites-probed", "Periodontal sites probed", s.sites_probed.to_string(), "{sites}"),
                mk_comp("bop-percent", "Bleeding on probing percentage", fmt_tenths_u64(s.bop_tenths), "%"),
                mk_comp("sites-ge-4mm", "Probing sites >= 4 mm", s.sites_ge4.to_string(), "{sites}"),
                mk_comp("sites-ge-6mm", "Probing sites >= 6 mm", s.sites_ge6.to_string(), "{sites}"),
                mk_comp("max-probing-depth", "Maximum probing depth", s.max_depth.to_string(), "mm"),
                mk_comp("active-caries-teeth", "Teeth with active caries", s.active_caries_teeth.to_string(), "{teeth}"),
            ]),
        ));
        let idx = entries.len();
        entries.push(build_dental_obs(
            idx,
            String::from("perio-summary"),
            summary_meta,
            has_provider,
            &exam_date,
            extra,
        ));
    }

    // 4. Per-tooth Observations (Universal 1..=32)
    for (i, t) in c.teeth.iter().enumerate() {
        if t.status == ToothStatusKind::Omitted {
            continue;
        }
        let tm = &TEETH[i];
        let u_num = tm.universal;
        let bs = build_tooth_body_site(tm);

        // 4a. Tooth status
        {
            let vcc = if t.status == ToothStatusKind::Custom {
                t.status_cc
                    .as_ref()
                    .map(|cc| cc.to_json())
                    .unwrap_or_else(|| jobj(vec![]))
            } else {
                let (sc, sd) = match t.status {
                    ToothStatusKind::Present => ("present", "Present"),
                    ToothStatusKind::Missing => ("missing", "Missing"),
                    ToothStatusKind::Implant => ("implant", "Dental implant"),
                    ToothStatusKind::Unerupted => ("unerupted", "Unerupted"),
                    ToothStatusKind::RootTip => ("root-tip", "Retained root tip"),
                    _ => ("present", "Present"),
                };
                jobj(vec![
                    ("coding", JsonValue::Array(vec![jcoding(CS_DENTAL, sc, sd)])),
                    ("text", js(sd)),
                ])
            };
            let idx = entries.len();
            entries.push(build_dental_obs(
                idx,
                format!("tooth-{u_num}"),
                jmeta_prof(PROF_TOOTH_STATUS),
                has_provider,
                &exam_date,
                vec![
                    (
                        "code",
                        jobj(vec![
                            (
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_DENTAL,
                                    "tooth-status",
                                    "Tooth status",
                                )]),
                            ),
                            ("text", js("Tooth status")),
                        ]),
                    ),
                    ("bodySite", bs.clone()),
                    ("valueCodeableConcept", vcc),
                ],
            ));
        }

        // 4b. Periodontal examination
        if t.probing.is_some()
            || t.margin.is_some()
            || t.bop_mask.is_some()
            || t.mobility.is_some()
            || t.furcation.is_some()
        {
            let mut comps = Vec::new();
            if let Some(p) = t.probing {
                for s in 0..6 {
                    comps.push(jobj(vec![
                        (
                            "code",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_DENTAL,
                                    &format!("probing-{}", SITE_CODES[s]),
                                    &format!("Periodontal pocket depth - {}", SITE_DISPLAYS[s]),
                                )]),
                            )]),
                        ),
                        ("valueQuantity", ucum_qty_val(p[s].to_string(), "mm")),
                    ]));
                }
            }
            if let Some(m) = t.margin {
                for s in 0..6 {
                    comps.push(jobj(vec![
                        (
                            "code",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_DENTAL,
                                    &format!("margin-{}", SITE_CODES[s]),
                                    &format!("Gingival margin - {}", SITE_DISPLAYS[s]),
                                )]),
                            )]),
                        ),
                        ("valueQuantity", ucum_qty_val(m[s].to_string(), "mm")),
                    ]));
                }
            }
            if let Some(bm) = t.bop_mask {
                for s in 0..6 {
                    comps.push(jobj(vec![
                        (
                            "code",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_DENTAL,
                                    &format!("bop-{}", SITE_CODES[s]),
                                    &format!("Bleeding on probing - {}", SITE_DISPLAYS[s]),
                                )]),
                            )]),
                        ),
                        ("valueBoolean", JsonValue::Bool(((bm >> s) & 1) != 0)),
                    ]));
                }
            }
            if let Some(mob) = t.mobility {
                comps.push(jobj(vec![
                    (
                        "code",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                CS_DENTAL,
                                "mobility",
                                "Tooth mobility (Miller grade)",
                            )]),
                        )]),
                    ),
                    ("valueInteger", jnum(mob.to_string())),
                ]));
            }
            if let Some(furc) = t.furcation {
                comps.push(jobj(vec![
                    (
                        "code",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                CS_DENTAL,
                                "furcation",
                                "Furcation involvement grade",
                            )]),
                        )]),
                    ),
                    ("valueInteger", jnum(furc.to_string())),
                ]));
            }
            let idx = entries.len();
            entries.push(build_dental_obs(
                idx,
                format!("perio-{u_num}"),
                jmeta_prof(PROF_PERIO),
                has_provider,
                &exam_date,
                vec![
                    (
                        "code",
                        jobj(vec![
                            (
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_SNOMED,
                                    "286546002",
                                    "Depth of periodontal pocket",
                                )]),
                            ),
                            ("text", js("Periodontal examination")),
                        ]),
                    ),
                    ("bodySite", bs.clone()),
                    ("component", JsonValue::Array(comps)),
                ],
            ));
        }

        // 4c. Active Caries
        if !t.caries.is_empty() {
            let idx = entries.len();
            entries.push(build_dental_obs(
                idx,
                format!("caries-{u_num}"),
                jmeta_prof(PROF_CARIES),
                has_provider,
                &exam_date,
                vec![
                    (
                        "code",
                        jobj(vec![
                            (
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_SNOMED,
                                    "80967001",
                                    "Dental caries",
                                )]),
                            ),
                            ("text", js("Active dental caries")),
                        ]),
                    ),
                    ("bodySite", bs.clone()),
                    ("valueCodeableConcept", build_surface_vcc(&t.caries)),
                ],
            ));
        }

        // 4d. Restorations
        for (r_idx, r) in t.restorations.iter().enumerate() {
            let code_j = if r.kind == RestKind::Custom {
                r.kind_cc
                    .as_ref()
                    .map(|cc| cc.to_json())
                    .unwrap_or_else(|| jobj(vec![]))
            } else {
                let (rc, rd) = match r.kind {
                    RestKind::Amalgam => ("restoration-amalgam", "Amalgam restoration"),
                    RestKind::Composite => ("restoration-composite", "Composite restoration"),
                    RestKind::Crown => ("restoration-crown", "Dental crown"),
                    RestKind::Veneer => ("restoration-veneer", "Dental veneer"),
                    RestKind::Pontic => ("restoration-pontic", "Bridge pontic"),
                    RestKind::RootCanal => ("restoration-root-canal", "Root canal therapy"),
                    RestKind::Sealant => ("restoration-sealant", "Dental sealant"),
                    RestKind::Custom => ("restoration-composite", "Composite restoration"),
                };
                jobj(vec![
                    ("coding", JsonValue::Array(vec![jcoding(CS_DENTAL, rc, rd)])),
                    ("text", js(rd)),
                ])
            };
            let vcc = if !r.surfaces.is_empty() {
                build_surface_vcc(&r.surfaces)
            } else {
                jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            CS_DENTAL,
                            "full-tooth",
                            "Whole tooth / unspecified surfaces",
                        )]),
                    ),
                    ("text", js("Whole tooth")),
                ])
            };
            let idx = entries.len();
            entries.push(build_dental_obs(
                idx,
                format!("restoration-{u_num}-{r_idx}"),
                jmeta_prof(PROF_RESTORATION),
                has_provider,
                &exam_date,
                vec![
                    ("code", code_j),
                    ("bodySite", bs.clone()),
                    ("valueCodeableConcept", vcc),
                ],
            ));
        }
    }

    jobj(vec![
        ("resourceType", js("Bundle")),
        ("meta", jmeta_prof(SHC2_DENTAL_BUNDLE_PROFILE)),
        ("type", js("collection")),
        ("entry", JsonValue::Array(entries)),
    ])
}

// ---------------------------------------------------------------------------
// Open-World Mode Marker Escaping (0 bytes overhead on closed-profile bundles)
// ---------------------------------------------------------------------------

fn is_closed_dental_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|u| u.as_str() == Some(SHC2_DENTAL_BUNDLE_PROFILE))
        })
}

fn strip_open_world(bundle: &JsonValue) -> JsonValue {
    let mut b = bundle.clone();
    if b.get("meta").is_none() {
        b.obj_set(String::from("meta"), jobj(vec![("versionId", js("@ow"))]));
    } else if let Some(meta) = b.get_mut("meta") {
        if let Some(JsonValue::String(vid)) = meta.get_mut("versionId") {
            if vid.starts_with("@ow") || vid.starts_with("@@") {
                vid.insert(0, '@');
            }
        }
    }
    b
}

fn hydrate_open_world(lean: &JsonValue) -> JsonValue {
    let mut b = lean.clone();
    if let Some(meta) = b.get("meta") {
        if json_eq(meta, &jobj(vec![("versionId", js("@ow"))])) {
            b.obj_remove("meta");
            return b;
        }
    }
    if let Some(meta) = b.get_mut("meta") {
        if let Some(JsonValue::String(vid)) = meta.get_mut("versionId") {
            if vid.starts_with("@@ow") || vid.starts_with("@@@") {
                vid.remove(0);
            }
        }
    }
    b
}

// ---------------------------------------------------------------------------
// DentalInvariantHook
// ---------------------------------------------------------------------------

pub struct DentalInvariantHook;

impl InvariantHook for DentalInvariantHook {
    fn id(&self) -> &'static str {
        "dental-chart-v3-archwalk"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        if !is_closed_dental_bundle(bundle) {
            return Ok(strip_open_world(bundle));
        }
        let closed = parse_closed_dental_bundle(bundle)?;
        Ok(closed_to_lean(&closed))
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        if lean.get("meta").is_some() {
            return Ok(hydrate_open_world(lean));
        }
        let closed = lean_to_closed(lean)?;
        Ok(closed_to_canonical_bundle(&closed))
    }
}
