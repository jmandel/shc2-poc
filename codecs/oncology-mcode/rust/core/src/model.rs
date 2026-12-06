//! Pure-integer data model & validation limits for `oncology-mcode`.

use crate::tables::BUILTIN_SYSTEMS;
use shc2_codec_kit::{days_in_month, is_valid_utf8, limit, malformed, Buf, Pod, ShlInput, StrRef, R};

pub const MAX_CARD_BYTES: usize = 4096;
pub const MAX_STR_POOL_BYTES: usize = 4096;

pub const MAX_GIVEN: usize = 6;
pub const MAX_METASTATIC_SITES: usize = 8;
pub const MAX_BIOMARKERS: usize = 24;
pub const MAX_REGIMENS: usize = 12;
pub const MAX_RADIATION: usize = 6;
pub const MAX_SURGERIES: usize = 6;
pub const MAX_CC_CODINGS: usize = 4;

pub const MAX_FAMILY_LEN: usize = 128;
pub const MAX_GIVEN_LEN: usize = 64;
pub const MAX_ONC_NAME_LEN: usize = 128;
pub const MAX_CENTER_NAME_LEN: usize = 160;
pub const MAX_PHONE_LEN: usize = 40;
pub const MAX_ICD10_LEN: usize = 16;
pub const MAX_SNOMED_LEN: usize = 20;
pub const MAX_HISTOLOGY_LEN: usize = 160;
pub const MAX_TNM_CAT_LEN: usize = 16;
pub const MAX_MET_SITE_LEN: usize = 64;
pub const MAX_MARKER_LEN: usize = 64;
pub const MAX_VARIANT_LEN: usize = 80;
pub const MAX_REGIMEN_NAME_LEN: usize = 160;
pub const MAX_CARDIOTOXIC_LEN: usize = 160;
pub const MAX_TARGET_SITE_LEN: usize = 128;
pub const MAX_PROCEDURE_LEN: usize = 160;
pub const MAX_CODING_SYSTEM_LEN: usize = 128;
pub const MAX_CODING_CODE_LEN: usize = 64;
pub const MAX_CODING_DISPLAY_LEN: usize = 160;
pub const MAX_CC_TEXT_LEN: usize = 160;

pub const MAX_DOSE_CGY: u32 = 50_000;
pub const MAX_FRACTIONS: u8 = 100;
pub const MAX_CYCLES: u8 = 99;

/// Calendar date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`, years `1900..=2155`).
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct OncDate {
    /// 0 = absent, 1 = YYYY, 2 = YYYY-MM, 3 = YYYY-MM-DD
    pub kind: u8,
    pub year_off: u8, // year - 1900 (0..=255 -> 1900..=2155)
    pub month: u8,    // 1..=12
    pub day: u8,      // 1..=31
}
impl Pod for OncDate {}

impl OncDate {
    pub fn is_present(&self) -> bool {
        self.kind != 0
    }
}

fn parse_u32_ascii(s: &[u8]) -> Option<u32> {
    let mut v = 0u32;
    for &b in s {
        if b < b'0' || b > b'9' {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((b - b'0') as u32)?;
    }
    Some(v)
}

pub fn parse_onc_date(s: &[u8]) -> R<OncDate> {
    if s.len() == 4 {
        let y = parse_u32_ascii(s).ok_or(malformed("invalid date year"))?;
        if !(1900..=2155).contains(&y) {
            return Err(malformed("date year out of range 1900..=2155"));
        }
        return Ok(OncDate { kind: 1, year_off: (y - 1900) as u8, month: 0, day: 0 });
    }
    if s.len() == 7 && s.get(4) == Some(&b'-') {
        let y = s.get(0..4).and_then(parse_u32_ascii).ok_or(malformed("invalid date year"))?;
        let mo = s.get(5..7).and_then(parse_u32_ascii).ok_or(malformed("invalid date month"))?;
        if !(1900..=2155).contains(&y) || !(1..=12).contains(&mo) {
            return Err(malformed("date out of range"));
        }
        return Ok(OncDate { kind: 2, year_off: (y - 1900) as u8, month: mo as u8, day: 0 });
    }
    if s.len() == 10 && s.get(4) == Some(&b'-') && s.get(7) == Some(&b'-') {
        let y = s.get(0..4).and_then(parse_u32_ascii).ok_or(malformed("invalid date year"))?;
        let mo = s.get(5..7).and_then(parse_u32_ascii).ok_or(malformed("invalid date month"))?;
        let d = s.get(8..10).and_then(parse_u32_ascii).ok_or(malformed("invalid date day"))?;
        if !(1900..=2155).contains(&y) || !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo) {
            return Err(malformed("invalid calendar date"));
        }
        return Ok(OncDate { kind: 3, year_off: (y - 1900) as u8, month: mo as u8, day: d as u8 });
    }
    Err(malformed("date must be YYYY, YYYY-MM, or YYYY-MM-DD in 1900..=2155"))
}

pub fn write_onc_date<M: shc2_codec_kit::Mem>(m: &mut M, out: &mut Buf, d: OncDate) -> R<()> {
    match d.kind {
        1 => out.u_pad4(m, 1900 + d.year_off as u32),
        2 => {
            out.u_pad4(m, 1900 + d.year_off as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.month as u32)
        }
        3 => {
            out.u_pad4(m, 1900 + d.year_off as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.month as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.day as u32)
        }
        _ => Err(malformed("missing date")),
    }
}

/// Validate non-empty UTF-8 text without ASCII control characters (`< 0x20` or `0x7F`).
pub fn validate_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() {
        return Err(malformed("text string must not be empty"));
    }
    if s.len() > max_len {
        return Err(limit("text string exceeds maximum length"));
    }
    if !is_valid_utf8(s) {
        return Err(malformed("invalid UTF-8 string"));
    }
    for &b in s {
        if b < 0x20 || b == 0x7f {
            return Err(malformed("control character not allowed in string"));
        }
    }
    Ok(())
}

/// Validate a FHIR URI string (non-empty UTF-8, no control characters, no ASCII space).
pub fn validate_uri(s: &[u8], max_len: usize) -> R<()> {
    validate_text(s, max_len)?;
    for &b in s {
        if b == b' ' {
            return Err(malformed("whitespace not allowed in URI"));
        }
    }
    Ok(())
}

/// Validate an ASCII digits-only SNOMED CT code (`1..=20` digits).
pub fn validate_snomed_digits(s: &[u8]) -> R<()> {
    if s.is_empty() || s.len() > MAX_SNOMED_LEN {
        return Err(malformed("snomedCode must be 1..=20 ASCII digits"));
    }
    for &b in s {
        if b < b'0' || b > b'9' {
            return Err(malformed("snomedCode must contain ASCII digits only"));
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Default)]
pub struct Coding {
    /// 0 = custom URI in `system`; 1..=7 = index into `BUILTIN_SYSTEMS` (`system_kind - 1`)
    pub system_kind: u8,
    pub system: StrRef,
    pub code: StrRef,
    pub display: StrRef,
}
impl Pod for Coding {}

impl Coding {
    pub fn system_bytes<'a>(&self, text: &'a Buf) -> &'a [u8] {
        if self.system_kind > 0 {
            BUILTIN_SYSTEMS
                .get((self.system_kind - 1) as usize)
                .copied()
                .unwrap_or(b"")
        } else {
            text.slice_ref(self.system)
        }
    }
}

#[derive(Clone, Copy, Default)]
pub struct CodeableConcept {
    pub codings: [Coding; MAX_CC_CODINGS],
    pub coding_len: u8,
    pub text: StrRef,
}
impl Pod for CodeableConcept {}

impl CodeableConcept {
    pub fn is_present(&self) -> bool {
        self.coding_len > 0 || !self.text.is_empty()
    }

    /// Best offline human label: `text` -> `coding[0].display` -> `coding[0].code`.
    pub fn label<'a>(&self, text: &'a Buf) -> &'a [u8] {
        if !self.text.is_empty() {
            return text.slice_ref(self.text);
        }
        if self.coding_len > 0 {
            if let Some(c) = self.codings.first() {
                if !c.display.is_empty() {
                    return text.slice_ref(c.display);
                }
                return text.slice_ref(c.code);
            }
        }
        b""
    }
}

#[derive(Clone, Copy, Default)]
pub struct Patient {
    pub family: StrRef,
    pub given: [StrRef; MAX_GIVEN],
    pub given_len: u8,
    pub birth_date: OncDate,
    pub has_gender: bool,
    pub gender: u8, // 0..=3
}

#[derive(Clone, Copy, Default)]
pub struct Oncologist {
    pub present: bool,
    pub name: StrRef,
    pub center_name: StrRef,
    pub phone: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct Staging {
    pub present: bool,
    pub stage_group: u8, // 0..=14 built-in, 15 = stage_group_cc
    pub stage_group_cc: CodeableConcept,
    pub t_category: StrRef,
    pub n_category: StrRef,
    pub m_category: StrRef,
    pub staging_kind: u8, // 0 = clinical, 1 = pathologic
    pub staging_date: OncDate,
}

#[derive(Clone, Copy, Default)]
pub struct MetastaticSite {
    pub code: u8, // 0..=8 built-in, 9 = custom
    pub custom: StrRef,
}
impl Pod for MetastaticSite {}

#[derive(Clone, Copy, Default)]
pub struct PrimaryCancer {
    pub site: u8, // 0..=23 built-in, 31 = site_cc
    pub site_cc: CodeableConcept,
    pub has_body_site: bool,
    pub body_site_cc: CodeableConcept,
    pub icd10: StrRef,
    pub snomed: StrRef,
    pub histology: StrRef,
    pub laterality: u8, // 0 = none, 1..=4 = left|right|bilateral|midline, 7 = laterality_cc
    pub laterality_cc: CodeableConcept,
    pub diagnosis_date: OncDate,
    pub clinical_status: u8, // 0..=5
    pub staging: Staging,
    pub metastatic: [MetastaticSite; MAX_METASTATIC_SITES],
    pub metastatic_len: u8,
}

#[derive(Clone, Copy, Default)]
pub struct Biomarker {
    pub marker_code: u8, // 0..=19 built-in, 20 = custom
    pub custom_marker: StrRef,
    pub status: u8, // 0..=14 built-in, 15 = status_cc
    pub status_cc: CodeableConcept,
    pub variant_or_value: StrRef,
    pub test_date: OncDate,
}
impl Pod for Biomarker {}

#[derive(Clone, Copy, Default)]
pub struct Regimen {
    pub name: StrRef,
    pub intent: u8, // 0..=4 built-in, 7 = intent_cc
    pub intent_cc: CodeableConcept,
    pub status: u8, // 0..=7 FHIR R4 medication-statement-status
    pub has_status_reason: bool,
    pub status_reason: u8, // 0..=4 built-in, 7 = status_reason_cc
    pub status_reason_cc: CodeableConcept,
    pub start_date: OncDate,
    pub end_date: OncDate,
    pub has_cycles_completed: bool,
    pub cycles_completed: u8, // 0..=99
    pub has_cycles_planned: bool,
    pub cycles_planned: u8, // 0..=99
    pub cardiotoxic_note: StrRef,
    pub immunotherapy_alert: bool,
}
impl Pod for Regimen {}

#[derive(Clone, Copy, Default)]
pub struct RadiationCourse {
    pub target_site: StrRef,
    pub modality: u8, // 0..=4 built-in, 7 = modality_cc
    pub modality_cc: CodeableConcept,
    pub total_dose_cgy: u32, // 1..=50000
    pub fractions: u8, // 1..=100
    pub start_date: OncDate,
    pub end_date: OncDate,
}
impl Pod for RadiationCourse {}

#[derive(Clone, Copy, Default)]
pub struct Surgery {
    pub procedure: StrRef,
    pub date: OncDate,
    pub margins: u8, // 0 = none, 1..=4 = built-in, 7 = margins_cc
    pub margins_cc: CodeableConcept,
}
impl Pod for Surgery {}

#[derive(Clone, Copy, Default)]
pub struct OncologySummary {
    pub patient: Patient,
    pub oncologist: Oncologist,
    pub primary_cancer: PrimaryCancer,
    pub has_ecog: bool,
    pub ecog: u8, // 0..=4
    pub ecog_date: OncDate,
    pub has_karnofsky: bool,
    pub karnofsky: u8, // 10..=100 step 10
    pub biomarkers: [Biomarker; MAX_BIOMARKERS],
    pub biomarkers_len: u8,
    pub regimens: [Regimen; MAX_REGIMENS],
    pub regimens_len: u8,
    pub radiation: [RadiationCourse; MAX_RADIATION],
    pub radiation_len: u8,
    pub surgeries: [Surgery; MAX_SURGERIES],
    pub surgeries_len: u8,
    pub shlink: ShlInput,
}
