//! In-memory data structures and calendar/text helpers for `adi-polst`.

use shc2_codec_kit::{
    at, civil_from_days, days_from_civil, days_in_month, is_valid_utf8, limit, malformed, Buf, Mem,
    Pod, ShlInput, StrRef, R,
};

pub const FORMAT_VERSION: u8 = 1;
pub const MAX_CARD_BYTES: usize = 4096;
pub const MAX_STR_POOL_BYTES: usize = 4096;

pub const EPOCH_1900_DAYS: i64 = days_from_civil(1900, 1, 1);
pub const MAX_DATE_DAYS: u32 = (days_from_civil(2155, 12, 31) - EPOCH_1900_DAYS) as u32;
pub const MAX_NPI: u64 = 9_999_999_999;

pub const MAX_GIVEN: usize = 4;
pub const MAX_PROXIES: usize = 4;
pub const MAX_WITNESSES: usize = 2;

pub const MAX_NAME_PART_LEN: usize = 64;
pub const MAX_FULL_NAME_LEN: usize = 96;
pub const MAX_ADDR_LEN: usize = 80;
pub const MAX_JURISDICTION_LEN: usize = 16;
pub const MAX_PHONE_LEN: usize = 32;
pub const MAX_EMAIL_LEN: usize = 96;
pub const MAX_ORDER_TEXT_LEN: usize = 240;
pub const MAX_RELIGIOUS_NOTE_LEN: usize = 240;
pub const MAX_WHAT_MATTERS_LEN: usize = 280;

// DocumentType codes (2 bits)
pub const DOC_POLST: u8 = 0;
pub const DOC_ADVANCE_DIRECTIVE: u8 = 1;
pub const DOC_COMBINED: u8 = 2;

// Patient gender codes (3 bits)
pub const GENDER_NONE: u8 = 0;
pub const GENDER_MALE: u8 = 1;
pub const GENDER_FEMALE: u8 = 2;
pub const GENDER_OTHER: u8 = 3;
pub const GENDER_UNKNOWN: u8 = 4;

// CPR codes (1 bit)
pub const CPR_ATTEMPT: u8 = 0;
pub const CPR_DNR: u8 = 1;

// Medical interventions codes (2 bits)
pub const INTERV_FULL: u8 = 0;
pub const INTERV_SELECTIVE: u8 = 1;
pub const INTERV_COMFORT: u8 = 2;

// Intubation codes (2 bits)
pub const INTUB_NONE: u8 = 0;
pub const INTUB_ALLOWED: u8 = 1;
pub const INTUB_TRIAL: u8 = 2;
pub const INTUB_DNI: u8 = 3;

// Artificial nutrition codes (2 bits)
pub const NUTR_UNSET: u8 = 0;
pub const NUTR_LONG_TERM: u8 = 1;
pub const NUTR_TRIAL: u8 = 2;
pub const NUTR_NONE: u8 = 3;

// IV fluids codes (2 bits)
pub const IV_UNSET: u8 = 0;
pub const IV_ALLOWED: u8 = 1;
pub const IV_COMFORT: u8 = 2;
pub const IV_NONE: u8 = 3;

// Antibiotics codes (2 bits)
pub const ABX_UNSET: u8 = 0;
pub const ABX_FULL: u8 = 1;
pub const ABX_COMFORT: u8 = 2;
pub const ABX_NONE: u8 = 3;

// Hospital transfer codes (2 bits)
pub const XFER_UNSET: u8 = 0;
pub const XFER_IF_NEEDED: u8 = 1;
pub const XFER_COMFORT: u8 = 2;
pub const XFER_DO_NOT: u8 = 3;

// Proxy relationship codes (4 bits)
pub const REL_SPOUSE: u8 = 0;
pub const REL_CHILD: u8 = 1;
pub const REL_PARENT: u8 = 2;
pub const REL_SIBLING: u8 = 3;
pub const REL_DOMESTIC_PARTNER: u8 = 4;
pub const REL_FRIEND: u8 = 5;
pub const REL_ATTORNEY: u8 = 6;
pub const REL_GUARDIAN: u8 = 7;
pub const REL_OTHER: u8 = 8;

// Proxy scope codes (2 bits)
pub const SCOPE_FULL: u8 = 0;
pub const SCOPE_EOL: u8 = 1;
pub const SCOPE_MENTAL_HEALTH: u8 = 2;

// Organ donation codes (2 bits)
pub const ORGAN_UNSPECIFIED: u8 = 0;
pub const ORGAN_YES_ANY: u8 = 1;
pub const ORGAN_YES_SPECIFIED: u8 = 2;
pub const ORGAN_NO: u8 = 3;

// Autopsy codes (2 bits)
pub const AUTOPSY_UNSPECIFIED: u8 = 0;
pub const AUTOPSY_ALLOWED: u8 = 1;
pub const AUTOPSY_NOT_WANTED: u8 = 2;

// Preferred place of care codes (2 bits)
pub const PLACE_NO_PREF: u8 = 0;
pub const PLACE_HOME: u8 = 1;
pub const PLACE_HOSPICE: u8 = 2;
pub const PLACE_HOSPITAL: u8 = 3;

// Clinician role codes (2 bits)
pub const ROLE_NONE: u8 = 0;
pub const ROLE_MD_DO: u8 = 1;
pub const ROLE_NP: u8 = 2;
pub const ROLE_PA: u8 = 3;

#[derive(Clone, Copy, Default)]
pub struct Patient {
    pub family: StrRef,
    pub given: [StrRef; MAX_GIVEN],
    pub ngiven: u8,
    pub birth_days: u32,
    pub gender: u8,
    pub has_address: bool,
    pub address_city_state: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct PolstOrders {
    pub present: bool,
    pub cpr: u8,
    pub medical_interventions: u8,
    pub intubation: u8,
    pub artificial_nutrition: u8,
    pub iv_fluids: u8,
    pub antibiotics: u8,
    pub hospital_transfer: u8,
    pub has_additional_text: bool,
    pub additional_text: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct HealthcareProxy {
    pub name: StrRef,
    pub relationship: u8,
    pub phone: StrRef,
    pub has_alt_phone: bool,
    pub alt_phone: StrRef,
    pub has_email: bool,
    pub email: StrRef,
    pub scope: u8,
}
impl Pod for HealthcareProxy {}

#[derive(Clone, Copy, Default)]
pub struct CarePreferences {
    pub present: bool,
    pub organ_donation: u8,
    pub autopsy: u8,
    pub preferred_place: u8,
    pub has_religious_note: bool,
    pub religious_note: StrRef,
    pub has_what_matters: bool,
    pub what_matters: StrRef,
}

impl CarePreferences {
    pub fn is_empty_values(&self) -> bool {
        self.organ_donation == ORGAN_UNSPECIFIED
            && self.autopsy == AUTOPSY_UNSPECIFIED
            && self.preferred_place == PLACE_NO_PREF
            && !self.has_religious_note
            && !self.has_what_matters
    }
}

#[derive(Clone, Copy, Default)]
pub struct Attestation {
    pub present: bool,
    pub has_patient_signed: bool,
    pub patient_signed_days: u32,
    pub has_clinician_name: bool,
    pub clinician_name: StrRef,
    pub clinician_role: u8,
    pub has_clinician_npi: bool,
    pub clinician_npi: u64,
    pub has_clinician_phone: bool,
    pub clinician_phone: StrRef,
    pub has_clinician_signed: bool,
    pub clinician_signed_days: u32,
    pub witnesses: [StrRef; MAX_WITNESSES],
    pub nwitnesses: u8,
    pub notarized: bool,
}

impl Attestation {
    pub fn has_clinician_identity(&self) -> bool {
        self.has_clinician_name
            || self.clinician_role != ROLE_NONE
            || self.has_clinician_npi
            || self.has_clinician_phone
    }

    pub fn is_empty_values(&self) -> bool {
        !self.has_patient_signed
            && !self.has_clinician_name
            && self.clinician_role == ROLE_NONE
            && !self.has_clinician_npi
            && !self.has_clinician_phone
            && !self.has_clinician_signed
            && self.nwitnesses == 0
            && !self.notarized
    }
}

pub struct AdiPolstModel {
    pub pool: Buf,
    pub patient: Patient,
    pub document_type: u8,
    pub effective_days: u32,
    pub has_review_date: bool,
    pub review_days: u32,
    pub has_jurisdiction: bool,
    pub jurisdiction: StrRef,
    pub orders: PolstOrders,
    pub proxies: [HealthcareProxy; MAX_PROXIES],
    pub nproxies: u8,
    pub preferences: CarePreferences,
    pub attestation: Attestation,
    pub shlink: ShlInput,
}

impl AdiPolstModel {
    pub fn new<M: Mem>(m: &mut M) -> R<Self> {
        Ok(Self {
            pool: Buf::new(m, 1024)?,
            patient: Patient::default(),
            document_type: DOC_POLST,
            effective_days: 0,
            has_review_date: false,
            review_days: 0,
            has_jurisdiction: false,
            jurisdiction: StrRef::EMPTY,
            orders: PolstOrders::default(),
            proxies: [HealthcareProxy::default(); MAX_PROXIES],
            nproxies: 0,
            preferences: CarePreferences::default(),
            attestation: Attestation::default(),
            shlink: ShlInput::default(),
        })
    }
}

/// Validate a non-empty UTF-8 string with no ASCII control characters (`< 0x20` or `0x7F`).
pub fn validate_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() {
        return Err(malformed("text field must not be empty"));
    }
    if s.len() > max_len {
        return Err(limit("text field exceeds maximum UTF-8 byte length"));
    }
    if !is_valid_utf8(s) {
        return Err(malformed("invalid UTF-8 string"));
    }
    for &b in s {
        if b < 0x20 || b == 0x7f {
            return Err(malformed("control character not allowed in text field"));
        }
    }
    Ok(())
}

fn parse_u32_digits(s: &[u8]) -> Option<u32> {
    let mut v = 0u32;
    for &c in s {
        if c < b'0' || c > b'9' {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(v)
}

/// Parse strict `YYYY-MM-DD` date in `1900-01-01..=2155-12-31` into days since `1900-01-01`.
pub fn parse_iso_date(s: &[u8]) -> R<u32> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return Err(malformed("date must be YYYY-MM-DD"));
    }
    let y = s
        .get(0..4)
        .and_then(parse_u32_digits)
        .ok_or(malformed("invalid date year"))?;
    let mo = s
        .get(5..7)
        .and_then(parse_u32_digits)
        .ok_or(malformed("invalid date month"))?;
    let d = s
        .get(8..10)
        .and_then(parse_u32_digits)
        .ok_or(malformed("invalid date day"))?;
    if !(1900..=2155).contains(&y) || !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo) {
        return Err(malformed("date out of valid Gregorian range (1900-01-01..=2155-12-31)"));
    }
    let delta = days_from_civil(y as i32, mo, d) - EPOCH_1900_DAYS;
    if delta < 0 || delta > MAX_DATE_DAYS as i64 {
        return Err(malformed("date out of range"));
    }
    Ok(delta as u32)
}

/// Format days since `1900-01-01` as `YYYY-MM-DD` into `out` (unquoted).
pub fn write_iso_date<M: Mem>(m: &mut M, out: &mut Buf, days: u32) {
    let (y, mo, d) = civil_from_days(EPOCH_1900_DAYS + days as i64);
    if out.u_pad4(m, y as u32).is_err()
        || out.byte(m, b'-').is_err()
        || out.u_pad2(m, mo).is_err()
        || out.byte(m, b'-').is_err()
        || out.u_pad2(m, d).is_err()
    {
        out.oom = true;
    }
}

/// Parse strict 10-digit US NPI string into `u64`.
pub fn parse_npi(s: &[u8]) -> R<u64> {
    if s.len() != 10 {
        return Err(malformed("clinicianNpi must be exactly 10 ASCII digits"));
    }
    let mut v = 0u64;
    for &c in s {
        if c < b'0' || c > b'9' {
            return Err(malformed("clinicianNpi must contain only ASCII digits"));
        }
        v = v * 10 + (c - b'0') as u64;
    }
    Ok(v)
}

/// Format 10-digit zero-padded US NPI into `out` (unquoted).
pub fn write_npi<M: Mem>(m: &mut M, out: &mut Buf, mut npi: u64) {
    let mut buf = [b'0'; 10];
    let mut i = 10usize;
    while i > 0 {
        i -= 1;
        if let Some(slot) = buf.get_mut(i) {
            *slot = b'0' + (npi % 10) as u8;
        }
        npi /= 10;
    }
    out.ws(m, &buf);
}
