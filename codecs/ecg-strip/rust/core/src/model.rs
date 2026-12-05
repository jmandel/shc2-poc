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

pub const NUM_LEAD_KINDS: usize = 14;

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
}

#[derive(Clone, Copy)]
pub struct LeadSeries {
    pub lead_id: u8,
    pub samples: &'static [i16],
}

impl LeadSeries {
    pub const fn empty() -> Self {
        Self { lead_id: 0, samples: &[] }
    }
}

pub struct EcgStrip {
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
}

impl EcgStrip {
    pub fn validate(&self) -> R<()> {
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
        let mut seen_mask = 0u32;
        for i in 0..self.leads_len {
            let Some(ls) = self.leads.get(i) else {
                return Err(malformed("invalid lead index"));
            };
            if (ls.lead_id as usize) >= NUM_LEAD_KINDS {
                return Err(malformed("unknown lead id"));
            }
            let bit = 1u32 << ls.lead_id;
            if (seen_mask & bit) != 0 {
                return Err(malformed("duplicate lead in strip"));
            }
            seen_mask |= bit;
            if ls.samples.len() != self.num_samples {
                return Err(malformed("all leads must have the same sample count"));
            }
        }
        if let Some(p) = &self.patient {
            if p.is_empty() {
                return Err(malformed("patient object must not be empty"));
            }
            if let Some(f) = p.family {
                if f.is_empty() || f.len() > MAX_STR_SHORT || !is_valid_utf8(f) {
                    return Err(malformed("invalid patient.family"));
                }
            }
            if p.given_len > MAX_GIVEN {
                return Err(malformed("too many patient.given names"));
            }
            for i in 0..p.given_len {
                let g = p.given.get(i).copied().unwrap_or(&[]);
                if g.is_empty() || g.len() > MAX_STR_SHORT || !is_valid_utf8(g) {
                    return Err(malformed("invalid patient.given"));
                }
            }
            if let Some(bd) = p.birth_date {
                if !is_valid_fhir_date(bd) {
                    return Err(malformed("invalid patient.birthDate"));
                }
            }
        }
        if let Some(s) = &self.source {
            if s.name.is_empty() || s.name.len() > MAX_STR_MED || !is_valid_utf8(s.name) {
                return Err(malformed("invalid source.name"));
            }
            if let Some(v) = s.version {
                if v.is_empty() || v.len() > MAX_STR_SHORT || !is_valid_utf8(v) {
                    return Err(malformed("invalid source.version"));
                }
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
                if sys.is_empty() || sys.len() > MAX_STR_MED || !is_valid_utf8(sys) {
                    return Err(malformed("invalid interpretation.system"));
                }
            }
            if let Some(code) = it.code {
                if code.is_empty() || code.len() > MAX_STR_SHORT || !is_valid_utf8(code) {
                    return Err(malformed("invalid interpretation.code"));
                }
            }
            if let Some(disp) = it.display {
                if disp.is_empty() || disp.len() > MAX_STR_MED || !is_valid_utf8(disp) {
                    return Err(malformed("invalid interpretation.display"));
                }
            }
            if let Some(txt) = it.text {
                if txt.is_empty() || txt.len() > MAX_STR_LONG || !is_valid_utf8(txt) {
                    return Err(malformed("invalid interpretation.text"));
                }
            }
        }
        if let Some(n) = self.note {
            if n.is_empty() || n.len() > MAX_STR_LONG || !is_valid_utf8(n) {
                return Err(malformed("invalid note"));
            }
        }
        Ok(())
    }
}
