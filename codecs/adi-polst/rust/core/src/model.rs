//! In-memory data structures and calendar/text helpers for `adi-polst`.

use shc2_codec_kit::{
    at, civil_from_days, days_from_civil, days_in_month, is_valid_utf8, limit, malformed, Av, Buf,
    Mem, Pod, ShlInput, StrRef, R,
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
pub const MAX_CC_CODINGS: usize = 4;

pub const MAX_NAME_PART_LEN: usize = 64;
pub const MAX_FULL_NAME_LEN: usize = 96;
pub const MAX_ADDR_LEN: usize = 80;
pub const MAX_JURISDICTION_LEN: usize = 16;
pub const MAX_PHONE_LEN: usize = 32;
pub const MAX_EMAIL_LEN: usize = 96;
pub const MAX_ORDER_TEXT_LEN: usize = 240;
pub const MAX_RELIGIOUS_NOTE_LEN: usize = 240;
pub const MAX_WHAT_MATTERS_LEN: usize = 280;
pub const MAX_CC_SYSTEM_LEN: usize = 128;
pub const MAX_CC_CODE_LEN: usize = 64;
pub const MAX_CC_DISPLAY_LEN: usize = 128;
pub const MAX_CC_TEXT_LEN: usize = 240;
pub const MAX_BUNDLE_IDENT_LEN: usize = 128;
pub const MAX_BUNDLE_TS_LEN: usize = 64;

/// Canonical `Consent.policyRule.text` emitted when no explicit jurisdiction is encoded (24 bytes > `MAX_JURISDICTION_LEN`, collision-free).
pub const UNSPECIFIED_JURISDICTION: &str = "Unspecified jurisdiction";

/// PACIO ADI 2.0 safety extension URLs natively represented by `adi-polst`.
pub const PACIO_REVOKE_STATUS_EXT: &str =
    "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status";
pub const PACIO_ENCLOSED_PRECONDITION_EXT: &str =
    "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension";

// Document revoke status codes (2 bits; 0 = active / no revoke extension)
pub const REVOKE_NONE: u8 = 0;
pub const REVOKE_CANCELLED: u8 = 1;
pub const REVOKE_ENTERED_IN_ERROR: u8 = 2;
pub const REVOKE_DEPRECATED: u8 = 3;

// DocumentType codes (2 bits; 3 = CodeableConcept escape)
pub const DOC_POLST: u8 = 0;
pub const DOC_ADVANCE_DIRECTIVE: u8 = 1;
pub const DOC_COMBINED: u8 = 2;
pub const DOC_CUSTOM: u8 = 3;

// Patient gender codes (3 bits)
pub const GENDER_NONE: u8 = 0;
pub const GENDER_MALE: u8 = 1;
pub const GENDER_FEMALE: u8 = 2;
pub const GENDER_OTHER: u8 = 3;
pub const GENDER_UNKNOWN: u8 = 4;

// CPR codes (2 bits; 3 = CodeableConcept escape)
pub const CPR_ATTEMPT: u8 = 0;
pub const CPR_DNR: u8 = 1;
pub const CPR_CUSTOM: u8 = 3;

// Optional tri-state doNotPerform for custom CPR orders (2 bits)
pub const DNP_OMITTED: u8 = 0;
pub const DNP_FALSE: u8 = 1;
pub const DNP_TRUE: u8 = 2;

// Medical interventions codes (2 bits; 3 = CodeableConcept escape)
pub const INTERV_FULL: u8 = 0;
pub const INTERV_SELECTIVE: u8 = 1;
pub const INTERV_COMFORT: u8 = 2;
pub const INTERV_CUSTOM: u8 = 3;

// Intubation codes (3 bits; 7 = CodeableConcept escape)
pub const INTUB_NONE: u8 = 0;
pub const INTUB_ALLOWED: u8 = 1;
pub const INTUB_TRIAL: u8 = 2;
pub const INTUB_DNI: u8 = 3;
pub const INTUB_CUSTOM: u8 = 7;

// Artificial nutrition codes (3 bits; 7 = CodeableConcept escape)
pub const NUTR_UNSET: u8 = 0;
pub const NUTR_LONG_TERM: u8 = 1;
pub const NUTR_TRIAL: u8 = 2;
pub const NUTR_NONE: u8 = 3;
pub const NUTR_CUSTOM: u8 = 7;

// IV fluids codes (3 bits; 7 = CodeableConcept escape)
pub const IV_UNSET: u8 = 0;
pub const IV_ALLOWED: u8 = 1;
pub const IV_COMFORT: u8 = 2;
pub const IV_NONE: u8 = 3;
pub const IV_CUSTOM: u8 = 7;

// Antibiotics codes (3 bits; 7 = CodeableConcept escape)
pub const ABX_UNSET: u8 = 0;
pub const ABX_FULL: u8 = 1;
pub const ABX_COMFORT: u8 = 2;
pub const ABX_NONE: u8 = 3;
pub const ABX_CUSTOM: u8 = 7;

// Hospital transfer codes (3 bits; 7 = CodeableConcept escape)
pub const XFER_UNSET: u8 = 0;
pub const XFER_IF_NEEDED: u8 = 1;
pub const XFER_COMFORT: u8 = 2;
pub const XFER_DO_NOT: u8 = 3;
pub const XFER_CUSTOM: u8 = 7;

// Proxy relationship codes (4 bits; 15 = CodeableConcept escape)
pub const REL_SPOUSE: u8 = 0;
pub const REL_CHILD: u8 = 1;
pub const REL_PARENT: u8 = 2;
pub const REL_SIBLING: u8 = 3;
pub const REL_DOMESTIC_PARTNER: u8 = 4;
pub const REL_FRIEND: u8 = 5;
pub const REL_ATTORNEY: u8 = 6;
pub const REL_GUARDIAN: u8 = 7;
pub const REL_OTHER: u8 = 8;
pub const REL_CUSTOM: u8 = 15;

// Proxy scope codes (2 bits; 3 = CodeableConcept escape)
pub const SCOPE_FULL: u8 = 0;
pub const SCOPE_EOL: u8 = 1;
pub const SCOPE_MENTAL_HEALTH: u8 = 2;
pub const SCOPE_CUSTOM: u8 = 3;

// Organ donation codes (3 bits; 7 = CodeableConcept escape)
pub const ORGAN_UNSPECIFIED: u8 = 0;
pub const ORGAN_YES_ANY: u8 = 1;
pub const ORGAN_YES_SPECIFIED: u8 = 2;
pub const ORGAN_NO: u8 = 3;
pub const ORGAN_CUSTOM: u8 = 7;

// Autopsy codes (2 bits; 3 = CodeableConcept escape)
pub const AUTOPSY_UNSPECIFIED: u8 = 0;
pub const AUTOPSY_ALLOWED: u8 = 1;
pub const AUTOPSY_NOT_WANTED: u8 = 2;
pub const AUTOPSY_CUSTOM: u8 = 3;

// Preferred place of care codes (3 bits; 7 = CodeableConcept escape)
pub const PLACE_NO_PREF: u8 = 0;
pub const PLACE_HOME: u8 = 1;
pub const PLACE_HOSPICE: u8 = 2;
pub const PLACE_HOSPITAL: u8 = 3;
pub const PLACE_CUSTOM: u8 = 7;

// Goal.lifecycleStatus codes (3 bits — real FHIR R4 goal-status enum, excluding entered-in-error)
pub const GOAL_STATUS_ACTIVE: u8 = 0;
pub const GOAL_STATUS_PROPOSED: u8 = 1;
pub const GOAL_STATUS_PLANNED: u8 = 2;
pub const GOAL_STATUS_ACCEPTED: u8 = 3;
pub const GOAL_STATUS_ON_HOLD: u8 = 4;
pub const GOAL_STATUS_COMPLETED: u8 = 5;
pub const GOAL_STATUS_CANCELLED: u8 = 6;
pub const GOAL_STATUS_REJECTED: u8 = 7;

// Clinician role codes (3 bits; 7 = CodeableConcept escape)
pub const ROLE_NONE: u8 = 0;
pub const ROLE_MD_DO: u8 = 1;
pub const ROLE_NP: u8 = 2;
pub const ROLE_PA: u8 = 3;
pub const ROLE_CUSTOM: u8 = 7;

#[derive(Clone, Copy, Default)]
pub struct Coding {
    pub has_system: bool,
    pub system: StrRef,
    pub has_code: bool,
    pub code: StrRef,
    pub has_display: bool,
    pub display: StrRef,
}
impl Pod for Coding {}

#[derive(Clone, Copy, Default)]
pub struct CustomCc {
    pub coding_start: u16,
    pub coding_len: u8,
    pub has_text: bool,
    pub text: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct Patient {
    pub has_identifier: bool,
    pub identifier_system: StrRef,
    pub identifier_value: StrRef,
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
    pub has_cpr: bool,
    pub cpr: u8,
    pub cpr_dnp: u8,
    pub cpr_cc: CustomCc,
    pub cpr_directive: bool,
    pub has_medical_interventions: bool,
    pub medical_interventions: u8,
    pub medical_interventions_cc: CustomCc,
    pub interv_directive: bool,
    pub intubation: u8,
    pub intubation_cc: CustomCc,
    pub intub_directive: bool,
    pub artificial_nutrition: u8,
    pub artificial_nutrition_cc: CustomCc,
    pub nutr_directive: bool,
    pub iv_fluids: u8,
    pub iv_fluids_cc: CustomCc,
    pub iv_directive: bool,
    pub antibiotics: u8,
    pub antibiotics_cc: CustomCc,
    pub abx_directive: bool,
    pub hospital_transfer: u8,
    pub hospital_transfer_cc: CustomCc,
    pub xfer_directive: bool,
    pub has_additional_text: bool,
    pub additional_text: StrRef,
}

impl PolstOrders {
    pub fn is_empty_slots(&self) -> bool {
        !self.has_cpr
            && !self.has_medical_interventions
            && self.intubation == INTUB_NONE
            && self.artificial_nutrition == NUTR_UNSET
            && self.iv_fluids == IV_UNSET
            && self.antibiotics == ABX_UNSET
            && self.hospital_transfer == XFER_UNSET
    }
}

#[derive(Clone, Copy, Default)]
pub struct HealthcareProxy {
    pub name: StrRef,
    pub relationship: u8,
    pub relationship_cc: CustomCc,
    pub has_phone: bool,
    pub phone: StrRef,
    pub has_alt_phone: bool,
    pub alt_phone: StrRef,
    pub has_email: bool,
    pub email: StrRef,
    pub scope: u8,
    pub scope_cc: CustomCc,
}
impl Pod for HealthcareProxy {}

#[derive(Clone, Copy, Default)]
pub struct CarePreferences {
    pub present: bool,
    pub organ_donation: u8,
    pub organ_donation_cc: CustomCc,
    pub has_organ_precond: bool,
    pub organ_precond_cc: CustomCc,
    pub autopsy: u8,
    pub autopsy_cc: CustomCc,
    pub has_autopsy_precond: bool,
    pub autopsy_precond_cc: CustomCc,
    pub preferred_place: u8,
    pub preferred_place_cc: CustomCc,
    pub has_place_precond: bool,
    pub place_precond_cc: CustomCc,
    pub has_religious_note: bool,
    pub religious_note: StrRef,
    pub has_religious_precond: bool,
    pub religious_precond_cc: CustomCc,
    pub has_what_matters: bool,
    pub what_matters: StrRef,
    pub goal_lifecycle_status: u8,
    pub has_goal_precond: bool,
    pub goal_precond_cc: CustomCc,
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
    pub clinician_role_cc: CustomCc,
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
    pub codings: Av<Coding>,
    pub has_bundle_identifier: bool,
    pub bundle_identifier_system: StrRef,
    pub bundle_identifier_value: StrRef,
    pub has_bundle_timestamp: bool,
    pub bundle_timestamp: StrRef,
    pub revoke_status: u8,
    pub patient: Patient,
    pub document_type: u8,
    pub document_type_cc: CustomCc,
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
            codings: Av::empty(),
            has_bundle_identifier: false,
            bundle_identifier_system: StrRef::EMPTY,
            bundle_identifier_value: StrRef::EMPTY,
            has_bundle_timestamp: false,
            bundle_timestamp: StrRef::EMPTY,
            revoke_status: REVOKE_NONE,
            patient: Patient::default(),
            document_type: DOC_POLST,
            document_type_cc: CustomCc::default(),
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

/// Compute the deterministic RFC 4122 UUID v5 string bytes for a Patient's default US Core identifier.
pub fn patient_default_uuid<M: Mem>(m: &mut M, pool: &Buf, p: &Patient) -> R<[u8; 36]> {
    let mut tmp = Buf::new(m, 192)?;
    tmp.ws(m, b"shc2-adi-patient\0");
    tmp.ws(m, pool.slice_ref(p.family));
    tmp.wb(m, 0);
    for i in 0..p.ngiven as usize {
        if let Some(&g) = p.given.get(i) {
            tmp.ws(m, pool.slice_ref(g));
            tmp.wb(m, 0);
        }
    }
    tmp.ws(m, &p.birth_days.to_le_bytes());
    if tmp.oom {
        return Err(limit("out of memory"));
    }
    let digest = crate::sha256::sha256(tmp.as_slice());
    Ok(crate::sha256::format_uuid_v5(&digest))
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
    if s.is_empty() {
        return None;
    }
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

/// Validate a strict FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.fff...)?(Z|[+-]HH:MM)`), returning its `YYYY-MM-DD` day offset if within `1900-01-01..=2155-12-31`.
pub fn parse_fhir_instant_days(s: &[u8]) -> R<u32> {
    validate_text(s, MAX_BUNDLE_TS_LEN)?;
    if s.len() < 20 {
        return Err(malformed("invalid FHIR instant"));
    }
    let days = parse_iso_date(s.get(0..10).unwrap_or(&[]))?;
    if at(s, 10) != b'T' || at(s, 13) != b':' || at(s, 16) != b':' {
        return Err(malformed("invalid FHIR instant separator"));
    }
    let hh = s.get(11..13).and_then(parse_u32_digits).ok_or(malformed("invalid instant hour"))?;
    let mm = s.get(14..16).and_then(parse_u32_digits).ok_or(malformed("invalid instant minute"))?;
    let ss = s.get(17..19).and_then(parse_u32_digits).ok_or(malformed("invalid instant second"))?;
    if hh > 23 || mm > 59 || ss > 60 {
        return Err(malformed("FHIR instant time out of range"));
    }
    let mut pos = 19usize;
    if s.get(pos) == Some(&b'.') {
        pos += 1;
        let frac_start = pos;
        while pos < s.len() && at(s, pos).is_ascii_digit() {
            pos += 1;
        }
        if pos == frac_start {
            return Err(malformed("FHIR instant fractional seconds empty"));
        }
    }
    match s.get(pos) {
        Some(&b'Z') => {
            if pos + 1 != s.len() {
                return Err(malformed("trailing characters after Z in FHIR instant"));
            }
        }
        Some(&b'+') | Some(&b'-') => {
            if pos + 6 != s.len() || at(s, pos + 3) != b':' {
                return Err(malformed("invalid timezone offset in FHIR instant"));
            }
            let tzh = s
                .get(pos + 1..pos + 3)
                .and_then(parse_u32_digits)
                .ok_or(malformed("invalid timezone hour"))?;
            let tzm = s
                .get(pos + 4..pos + 6)
                .and_then(parse_u32_digits)
                .ok_or(malformed("invalid timezone minute"))?;
            if (tzh > 14) || (tzh == 14 && tzm != 0) || tzm > 59 {
                return Err(malformed("timezone offset out of range"));
            }
        }
        _ => return Err(malformed("FHIR instant missing timezone")),
    }
    Ok(days)
}

/// Check whether `ts` equals `<days>T00:00:00Z`.
pub fn is_default_day_instant(ts: &[u8], days: u32) -> bool {
    if ts.len() != 20 {
        return false;
    }
    if ts.get(10..20) != Some(b"T00:00:00Z".as_slice()) {
        return false;
    }
    matches!(parse_iso_date(ts.get(0..10).unwrap_or(&[])), Ok(d) if d == days)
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

pub fn goal_lifecycle_str(code: u8) -> &'static [u8] {
    match code {
        GOAL_STATUS_PROPOSED => b"proposed",
        GOAL_STATUS_PLANNED => b"planned",
        GOAL_STATUS_ACCEPTED => b"accepted",
        GOAL_STATUS_ON_HOLD => b"on-hold",
        GOAL_STATUS_COMPLETED => b"completed",
        GOAL_STATUS_CANCELLED => b"cancelled",
        GOAL_STATUS_REJECTED => b"rejected",
        _ => b"active",
    }
}

pub fn parse_goal_lifecycle(s: &str) -> R<u8> {
    match s {
        "active" => Ok(GOAL_STATUS_ACTIVE),
        "proposed" => Ok(GOAL_STATUS_PROPOSED),
        "planned" => Ok(GOAL_STATUS_PLANNED),
        "accepted" => Ok(GOAL_STATUS_ACCEPTED),
        "on-hold" => Ok(GOAL_STATUS_ON_HOLD),
        "completed" => Ok(GOAL_STATUS_COMPLETED),
        "cancelled" => Ok(GOAL_STATUS_CANCELLED),
        "rejected" => Ok(GOAL_STATUS_REJECTED),
        _ => Err(malformed("unsupported Goal.lifecycleStatus (entered-in-error forbidden)")),
    }
}

pub fn revoke_status_str(code: u8) -> Option<&'static [u8]> {
    match code {
        REVOKE_CANCELLED => Some(b"cancelled"),
        REVOKE_ENTERED_IN_ERROR => Some(b"entered-in-error"),
        REVOKE_DEPRECATED => Some(b"deprecated"),
        _ => None,
    }
}

pub fn parse_revoke_status(s: &str) -> R<u8> {
    match s {
        "cancelled" => Ok(REVOKE_CANCELLED),
        "entered-in-error" => Ok(REVOKE_ENTERED_IN_ERROR),
        "deprecated" => Ok(REVOKE_DEPRECATED),
        _ => Err(malformed("unsupported adi-document-revoke-status valueCode")),
    }
}
