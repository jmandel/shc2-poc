//! Input model types, standard ECG leads (ISO/IEEE 11073-10101 MDC), and bounds.

use crate::util::*;

pub const MIN_SAMPLE_RATE_HZ: u32 = 50;
pub const MAX_SAMPLE_RATE_HZ: u32 = 1000;
pub const MIN_UV_PER_UNIT: u32 = 1;
pub const MAX_UV_PER_UNIT: u32 = 1000;
pub const MAX_LEADS: usize = 12;
pub const MAX_SAMPLES_PER_LEAD: usize = 12_000;
pub const MAX_TOTAL_SAMPLES: usize = 24_000;
pub const MAX_GIVEN: usize = 4;
pub const MAX_STR_SHORT: usize = 80;
pub const MAX_STR_MED: usize = 160;
pub const MAX_STR_LONG: usize = 240;

pub const SYS_SNOMED: &[u8] = b"http://snomed.info/sct";
pub const SYS_LOINC: &[u8] = b"http://loinc.org";
pub const SYS_MDC: &[u8] = b"urn:iso:std:iso:11073:10101";

pub const NUM_LEAD_KINDS: usize = 14;
pub const LEAD_CUSTOM: u8 = 15;
pub const MAX_CC_CODINGS: usize = 4;
/// Built-in lead IDs synthesized deterministically from simultaneous `I` (0) and `II` (1)
/// when `deriveLimbLeads` is `true`: `III` (2), `aVR` (3), `aVL` (4), `aVF` (5).
pub const DERIVED_LIMB_LEAD_IDS: [u8; 4] = [2, 3, 4, 5];

pub fn validate_no_ctrl_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() || s.len() > max_len || !is_valid_utf8(s) {
        return Err(malformed("text length or UTF-8 out of bounds"));
    }
    for &b in s {
        if b < 0x20 || b == 0x7f {
            return Err(malformed("control character in text"));
        }
    }
    Ok(())
}

pub fn validate_multiline_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() || s.len() > max_len || !is_valid_utf8(s) {
        return Err(malformed("text length or UTF-8 out of bounds"));
    }
    for &b in s {
        if (b < 0x20 && !matches!(b, b'\n' | b'\r' | b'\t')) || b == 0x7f {
            return Err(malformed("control character in text"));
        }
    }
    Ok(())
}

/// Deterministic pure-integer Einthoven & Goldberger limb-lead reconstruction from simultaneous
/// leads `I` and `II` (zero floats, zero overflow on `i16` inputs, truncating division toward zero):
/// - `III[n] = II[n] - I[n]`
/// - `aVR[n] = -(I[n] + II[n]) / 2`
/// - `aVL[n] = (2 * I[n] - II[n]) / 2`
/// - `aVF[n] = (2 * II[n] - I[n]) / 2`
#[inline]
pub fn derive_limb_sample(lead_id: u8, l1: i32, l2: i32) -> i32 {
    match lead_id {
        2 => l2 - l1,           // III
        3 => -(l1 + l2) / 2,    // aVR
        4 => (2 * l1 - l2) / 2, // aVL
        _ => (2 * l2 - l1) / 2, // aVF (5)
    }
}

#[derive(Clone, Copy)]
pub struct Coding {
    pub system: Option<&'static [u8]>,
    pub code: Option<&'static [u8]>,
    pub display: Option<&'static [u8]>,
}

impl Coding {
    pub const fn empty() -> Self {
        Self { system: None, code: None, display: None }
    }
    pub fn is_empty(&self) -> bool {
        self.system.is_none() && self.code.is_none() && self.display.is_none()
    }
    pub fn eq_coding(&self, other: &Self) -> bool {
        self.system == other.system && self.code == other.code && self.display == other.display
    }
}

#[derive(Clone, Copy)]
pub struct CodeableConcept {
    pub codings: [Coding; MAX_CC_CODINGS],
    pub ncodings: usize,
    pub text: Option<&'static [u8]>,
}

impl CodeableConcept {
    pub const fn empty() -> Self {
        Self { codings: [Coding::empty(); MAX_CC_CODINGS], ncodings: 0, text: None }
    }
    pub fn eq_cc(&self, other: &Self) -> bool {
        if self.ncodings != other.ncodings || self.text != other.text {
            return false;
        }
        let mut i = 0;
        while i < self.ncodings {
            let a = self.codings.get(i).copied().unwrap_or(Coding::empty());
            let b = other.codings.get(i).copied().unwrap_or(Coding::empty());
            if !a.eq_coding(&b) {
                return false;
            }
            i += 1;
        }
        true
    }
    pub fn validate(&self) -> R<()> {
        if self.ncodings > MAX_CC_CODINGS || (self.ncodings == 0 && self.text.is_none()) {
            return Err(malformed("CodeableConcept requires coding or text"));
        }
        for i in 0..self.ncodings {
            let c = self.codings.get(i).copied().unwrap_or(Coding::empty());
            if c.is_empty() {
                return Err(malformed("Coding must not be empty"));
            }
            if let Some(sys) = c.system {
                validate_no_ctrl_text(sys, MAX_STR_MED)?;
            }
            if let Some(code) = c.code {
                validate_no_ctrl_text(code, MAX_STR_SHORT)?;
            }
            if let Some(disp) = c.display {
                validate_no_ctrl_text(disp, MAX_STR_MED)?;
            }
        }
        if let Some(txt) = self.text {
            validate_no_ctrl_text(txt, MAX_STR_LONG)?;
        }
        Ok(())
    }
}

/// Matches `cc` to one of the 14 built-in leads if it canonically represents that lead's
/// ISO/IEEE 11073-10101 MDC `Observation.code`.
///
/// Accepts `coding` of length 1 with `system == urn:iso:std:iso:11073:10101`, matching `code`,
/// optional matching `display`, and either `text == "ECG Lead <name>"` or omitted `text` (which
/// maps to the primary 12-lead entry `I`..`V6`, e.g., `131330` -> `II`, `131389` -> `III`).
pub fn match_canonical_builtin_lead_cc(cc: &CodeableConcept) -> Option<u8> {
    if cc.ncodings != 1 {
        return None;
    }
    let c0 = cc.codings.first().copied().unwrap_or(Coding::empty());
    if c0.system != Some(SYS_MDC) {
        return None;
    }
    let code = c0.code?;
    if let Some(txt) = cc.text {
        let rest = txt.strip_prefix(b"ECG Lead ")?;
        let mut i = 0;
        while i < NUM_LEAD_KINDS {
            if let Some(m) = LEADS.get(i) {
                if m.name == rest
                    && m.mdc_code == code
                    && (c0.display.is_none() || c0.display == Some(m.mdc_display))
                {
                    return Some(i as u8);
                }
            }
            i += 1;
        }
        None
    } else {
        // Without text, match the 12 primary standard leads (0..12) by MDC code + optional display.
        let mut i = 0;
        while i < 12 {
            if let Some(m) = LEADS.get(i) {
                if m.mdc_code == code
                    && (c0.display.is_none() || c0.display == Some(m.mdc_display))
                {
                    return Some(i as u8);
                }
            }
            i += 1;
        }
        None
    }
}

/// Returns `true` if `cc` canonically duplicates one of the 14 built-in leads' emitted `Observation.code`.
pub fn is_canonical_builtin_lead_cc(cc: &CodeableConcept) -> bool {
    match_canonical_builtin_lead_cc(cc).is_some()
}

pub struct LeadMeta {
    pub name: &'static [u8],
    pub mdc_code: &'static [u8],
    pub mdc_display: &'static [u8],
}

pub const LEADS: [LeadMeta; NUM_LEAD_KINDS] = [
    LeadMeta { name: b"I", mdc_code: b"131329", mdc_display: b"MDC_ECG_ELEC_POTL_I" },
    LeadMeta { name: b"II", mdc_code: b"131330", mdc_display: b"MDC_ECG_ELEC_POTL_II" },
    LeadMeta { name: b"III", mdc_code: b"131389", mdc_display: b"MDC_ECG_ELEC_POTL_III" },
    LeadMeta { name: b"aVR", mdc_code: b"131390", mdc_display: b"MDC_ECG_ELEC_POTL_AVR" },
    LeadMeta { name: b"aVL", mdc_code: b"131391", mdc_display: b"MDC_ECG_ELEC_POTL_AVL" },
    LeadMeta { name: b"aVF", mdc_code: b"131392", mdc_display: b"MDC_ECG_ELEC_POTL_AVF" },
    LeadMeta { name: b"V1", mdc_code: b"131331", mdc_display: b"MDC_ECG_ELEC_POTL_V1" },
    LeadMeta { name: b"V2", mdc_code: b"131332", mdc_display: b"MDC_ECG_ELEC_POTL_V2" },
    LeadMeta { name: b"V3", mdc_code: b"131333", mdc_display: b"MDC_ECG_ELEC_POTL_V3" },
    LeadMeta { name: b"V4", mdc_code: b"131334", mdc_display: b"MDC_ECG_ELEC_POTL_V4" },
    LeadMeta { name: b"V5", mdc_code: b"131335", mdc_display: b"MDC_ECG_ELEC_POTL_V5" },
    LeadMeta { name: b"V6", mdc_code: b"131336", mdc_display: b"MDC_ECG_ELEC_POTL_V6" },
    LeadMeta { name: b"MLII", mdc_code: b"131330", mdc_display: b"MDC_ECG_ELEC_POTL_II" },
    LeadMeta { name: b"MLIII", mdc_code: b"131389", mdc_display: b"MDC_ECG_ELEC_POTL_III" },
];

pub fn lead_id_from_name(s: &[u8]) -> Option<u8> {
    let mut i = 0usize;
    while i < NUM_LEAD_KINDS {
        if let Some(m) = LEADS.get(i) {
            if m.name == s {
                return Some(i as u8);
            }
        }
        i += 1;
    }
    None
}

pub fn lead_meta(id: u8) -> Option<&'static LeadMeta> {
    LEADS.get(id as usize)
}

#[derive(Clone, Copy)]
pub struct Patient {
    pub family: Option<&'static [u8]>,
    pub given: [&'static [u8]; MAX_GIVEN],
    pub given_len: usize,
    pub birth_date: Option<&'static [u8]>,
}

impl Patient {
    pub fn empty() -> Self {
        Self { family: None, given: [&[]; MAX_GIVEN], given_len: 0, birth_date: None }
    }
    pub fn is_empty(&self) -> bool {
        self.family.is_none() && self.given_len == 0 && self.birth_date.is_none()
    }
}

#[derive(Clone, Copy)]
pub struct Source {
    pub name: &'static [u8],
    pub version: Option<&'static [u8]>,
}

#[derive(Clone, Copy)]
pub struct Interpretation {
    pub system: Option<&'static [u8]>,
    pub code: Option<&'static [u8]>,
    pub display: Option<&'static [u8]>,
    pub text: Option<&'static [u8]>,
}

impl Interpretation {
    pub fn empty() -> Self {
        Self { system: None, code: None, display: None, text: None }
    }
    pub fn is_empty(&self) -> bool {
        self.system.is_none() && self.code.is_none() && self.display.is_none() && self.text.is_none()
    }
    pub fn eq_interp(&self, other: &Self) -> bool {
        self.system == other.system
            && self.code == other.code
            && self.display == other.display
            && self.text == other.text
    }
}

#[derive(Clone, Copy)]
pub struct LeadSeries {
    pub lead_id: u8,
    pub custom_code: Option<CodeableConcept>,
    pub samples: &'static [Sample],
}

impl LeadSeries {
    pub const fn empty() -> Self {
        Self { lead_id: 0, custom_code: None, samples: &[] }
    }
}

pub struct EcgStrip {
    pub has_clinical: bool,
    pub derive_limb_leads: bool,
    pub patient: Option<Patient>,
    pub source: Option<Source>,
    pub recorded_at: &'static [u8],
    pub sample_rate_hz: u32,
    pub uv_per_unit: u32,
    pub interpretation: Option<Interpretation>,
    pub note: Option<&'static [u8]>,
    pub leads: [LeadSeries; MAX_LEADS],
    pub leads_len: usize,
    pub num_samples: usize,
    pub shlink: shc2_codec_kit::ShlInput,
}

impl EcgStrip {
    pub fn shlink_only(shlink: shc2_codec_kit::ShlInput) -> Self {
        Self {
            has_clinical: false,
            derive_limb_leads: false,
            patient: None,
            source: None,
            recorded_at: &[],
            sample_rate_hz: 0,
            uv_per_unit: 0,
            interpretation: None,
            note: None,
            leads: [LeadSeries::empty(); MAX_LEADS],
            leads_len: 0,
            num_samples: 0,
            shlink,
        }
    }

    pub fn validate(&self, kit_text: &shc2_codec_kit::Buf) -> R<()> {
        if self.shlink.present {
            validate_no_ctrl_text(
                kit_text.slice_ref(self.shlink.url),
                shc2_codec_kit::shlink::MAX_SHL_URL_LEN,
            )?;
            if self.shlink.has_flag {
                validate_no_ctrl_text(
                    kit_text.slice_ref(self.shlink.flag),
                    shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN,
                )?;
            }
            if self.shlink.has_label {
                validate_no_ctrl_text(
                    kit_text.slice_ref(self.shlink.label),
                    shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
                )?;
            }
        }
        if !self.has_clinical {
            if !self.shlink.present {
                return Err(malformed("record must contain clinical ECG strip or shlink"));
            }
            return Ok(());
        }
        if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&self.sample_rate_hz) {
            return Err(malformed("sampleRateHz out of range 50..1000"));
        }
        if !(MIN_UV_PER_UNIT..=MAX_UV_PER_UNIT).contains(&self.uv_per_unit) {
            return Err(malformed("microvoltsPerUnit out of range 1..1000"));
        }
        if !is_valid_fhir_datetime(self.recorded_at) {
            return Err(malformed("invalid recordedAt FHIR dateTime"));
        }
        if self.leads_len == 0 || self.leads_len > MAX_LEADS {
            return Err(malformed("leads count must be 1..12"));
        }
        if self.num_samples == 0 || self.num_samples > MAX_SAMPLES_PER_LEAD {
            return Err(malformed("samples per lead must be 1..12000"));
        }
        if self.leads_len.saturating_mul(self.num_samples) > MAX_TOTAL_SAMPLES {
            return Err(limit("total samples exceed 24000"));
        }
        if self.derive_limb_leads {
            let l0_ok = self
                .leads
                .first()
                .map(|l| l.lead_id == 0 && l.custom_code.is_none())
                .unwrap_or(false);
            let l1_ok = self
                .leads
                .get(1)
                .map(|l| l.lead_id == 1 && l.custom_code.is_none())
                .unwrap_or(false);
            if self.leads_len != 2 || !l0_ok || !l1_ok {
                return Err(malformed(
                    "deriveLimbLeads requires leads [\"I\", \"II\"] in exact order",
                ));
            }
        }
        let mut seen_mask = 0u32;
        for i in 0..self.leads_len {
            let Some(ls) = self.leads.get(i) else {
                return Err(malformed("invalid lead index"));
            };
            if ls.lead_id == LEAD_CUSTOM {
                let Some(cc) = &ls.custom_code else {
                    return Err(malformed("custom lead missing CodeableConcept"));
                };
                cc.validate()?;
                if is_canonical_builtin_lead_cc(cc) {
                    return Err(malformed("use built-in lead name instead of CodeableConcept escape"));
                }
                for prev_idx in 0..i {
                    if let Some(prev_ls) = self.leads.get(prev_idx) {
                        if prev_ls.lead_id == LEAD_CUSTOM {
                            if let Some(prev_cc) = &prev_ls.custom_code {
                                if cc.eq_cc(prev_cc) {
                                    return Err(malformed("duplicate custom lead in strip"));
                                }
                            }
                        }
                    }
                }
            } else if (ls.lead_id as usize) < NUM_LEAD_KINDS {
                if ls.custom_code.is_some() {
                    return Err(malformed("built-in lead must not carry custom CodeableConcept"));
                }
                let bit = 1u32 << ls.lead_id;
                if (seen_mask & bit) != 0 {
                    return Err(malformed("duplicate lead in strip"));
                }
                seen_mask |= bit;
            } else {
                return Err(malformed("unknown lead id"));
            }
            if ls.samples.len() != self.num_samples {
                return Err(malformed("all leads must have the same sample count"));
            }
        }
        if let Some(p) = &self.patient {
            if p.is_empty() {
                return Err(malformed("patient object must not be empty"));
            }
            if let Some(f) = p.family {
                validate_no_ctrl_text(f, MAX_STR_SHORT)?;
            }
            if p.given_len > MAX_GIVEN {
                return Err(malformed("too many patient.given names"));
            }
            for i in 0..p.given_len {
                let g = p.given.get(i).copied().unwrap_or(&[]);
                validate_no_ctrl_text(g, MAX_STR_SHORT)?;
            }
            if let Some(bd) = p.birth_date {
                if !is_valid_fhir_date(bd) {
                    return Err(malformed("invalid patient.birthDate"));
                }
            }
        }
        if let Some(s) = &self.source {
            validate_no_ctrl_text(s.name, MAX_STR_MED)?;
            if let Some(v) = s.version {
                validate_no_ctrl_text(v, MAX_STR_SHORT)?;
            }
        }
        if let Some(it) = &self.interpretation {
            if it.is_empty() {
                return Err(malformed("interpretation must not be empty"));
            }
            if it.code.is_none() && it.text.is_none() {
                return Err(malformed("interpretation requires code or text"));
            }
            if let Some(sys) = it.system {
                validate_no_ctrl_text(sys, MAX_STR_MED)?;
            }
            if let Some(code) = it.code {
                validate_no_ctrl_text(code, MAX_STR_SHORT)?;
            }
            if let Some(disp) = it.display {
                validate_no_ctrl_text(disp, MAX_STR_MED)?;
            }
            if let Some(txt) = it.text {
                validate_multiline_text(txt, MAX_STR_LONG)?;
            }
        }
        if let Some(n) = self.note {
            validate_multiline_text(n, MAX_STR_LONG)?;
        }
        Ok(())
    }
}
