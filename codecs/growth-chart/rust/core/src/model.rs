//! Data structures, clinical bounds, date arithmetic, and pure-integer BMI derivation
//! for `growth-chart` (Pediatric Growth Curves & Child Health Passports, 0–21 years).

use shc2_codec_kit::{
    at, civil_from_days, days_from_civil, days_in_month, is_valid_utf8, limit, malformed, put, Pod,
    ShlInput, StrRef, R,
};

pub const FORMAT_VERSION: u8 = 1;
pub const MAX_CARD_BYTES: usize = 4096;
pub const MAX_STR_POOL_BYTES: usize = 2048;

pub const MAX_GIVEN_NAMES: usize = 4;
pub const MAX_NAME_LEN: usize = 64;
pub const MAX_PROVIDER_LEN: usize = 80;
pub const MAX_NOTE_LEN: usize = 160;
pub const MAX_VISITS: usize = 128;

/// Inclusive birthDate calendar span: 1900-01-01..=2099-12-31.
/// Days from 1970-01-01 to 1900-01-01 = -25567.
pub const EPOCH_1900_DAYS: i64 = days_from_civil(1900, 1, 1);
pub const MAX_BIRTH_DAYS_1900: u32 = (days_from_civil(2099, 12, 31) - EPOCH_1900_DAYS) as u32; // 73049

/// Maximum age in days after birthDate (~21.0 years).
pub const MAX_AGE_DAYS: u16 = 7670;
/// Age threshold in days for default standing height & derived BMI-for-age (24 months = 730 days).
pub const AGE_24_MONTHS_DAYS: u16 = 730;

pub const MIN_GA_WEEKS: u8 = 22;
pub const MAX_GA_WEEKS: u8 = 44;
pub const MAX_GA_DAYS: u8 = 6;
pub const MIN_GA_TOTAL_DAYS: u16 = (MIN_GA_WEEKS as u16) * 7; // 154
pub const MAX_GA_TOTAL_DAYS: u16 = (MAX_GA_WEEKS as u16) * 7 + (MAX_GA_DAYS as u16); // 314

pub const MIN_MPH_MM: u16 = 1200;
pub const MAX_MPH_MM: u16 = 2100;

pub const MIN_HEIGHT_MM: u16 = 200;
pub const MAX_HEIGHT_MM: u16 = 2300;

pub const MIN_WEIGHT_DAG: u16 = 30;
pub const MAX_WEIGHT_DAG: u16 = 25000;

pub const MIN_HC_MM: u16 = 200;
pub const MAX_HC_MM: u16 = 700;

pub const MAX_BONE_AGE_MONTHS: u8 = 240;

pub const MAX_SAFE_INT: u64 = (1u64 << 53) - 1;

pub const SEX_MALE: u8 = 0;
pub const SEX_FEMALE: u8 = 1;
pub const SEX_OTHER: u8 = 2;
pub const SEX_UNKNOWN: u8 = 3;

pub fn parse_sex(s: &[u8]) -> R<u8> {
    match s {
        b"male" => Ok(SEX_MALE),
        b"female" => Ok(SEX_FEMALE),
        b"other" => Ok(SEX_OTHER),
        b"unknown" => Ok(SEX_UNKNOWN),
        _ => Err(malformed("Patient.gender must be \"male\", \"female\", \"other\", or \"unknown\"")),
    }
}

pub fn sex_str(code: u8) -> &'static [u8] {
    match code {
        SEX_MALE => b"male",
        SEX_FEMALE => b"female",
        SEX_OTHER => b"other",
        _ => b"unknown",
    }
}

pub const POS_RECUMBENT: u8 = 0;
pub const POS_STANDING: u8 = 1;

#[derive(Clone, Copy, Default)]
pub struct Patient {
    pub family: StrRef,
    pub ngiven: u8,
    pub given: [StrRef; MAX_GIVEN_NAMES],
    /// Days since 1900-01-01 (0..=73049, covering 1900-01-01..=2099-12-31).
    pub birth_days: u32,
    /// 0 = male, 1 = female, 2 = other, 3 = unknown (`http://hl7.org/fhir/administrative-gender`).
    pub sex: u8,
    pub has_ga_weeks: bool,
    pub ga_weeks: u8,
    pub has_ga_days: bool,
    pub ga_days: u8,
    pub has_mph: bool,
    pub mph_mm: u16,
}

#[derive(Clone, Copy, Default)]
pub struct Provider {
    pub name: StrRef,
    pub clinic_name: StrRef,
}

impl Provider {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.name.is_empty() && self.clinic_name.is_empty()
    }
}

#[derive(Clone, Copy, Default)]
pub struct Visit {
    /// Age in days since `patient.birth_days` (0..=7670).
    pub age_days: u16,
    pub has_height: bool,
    /// Height/length in integer millimeters (200..=2300; 0.1 cm precision).
    pub height_mm: u16,
    /// Resolved height position (0 = recumbent, 1 = standing).
    pub height_pos: u8,
    pub height_note: StrRef,
    pub has_weight: bool,
    /// Weight in integer decagrams (30..=25000; 10 g / 0.01 kg precision).
    pub weight_dag: u16,
    pub weight_note: StrRef,
    pub has_hc: bool,
    /// Head occipital-frontal circumference in integer millimeters (200..=700).
    pub hc_mm: u16,
    pub hc_note: StrRef,
    pub has_bone_age: bool,
    /// Greulich-Pyle radiographic bone age in whole months (0..=240).
    pub bone_age_months: u8,
    pub bone_age_note: StrRef,
}
impl Pod for Visit {}

impl Visit {
    #[inline]
    pub fn has_any_measurement(&self) -> bool {
        self.has_height || self.has_weight || self.has_hc || self.has_bone_age
    }

    #[inline]
    pub fn has_any_note(&self) -> bool {
        !self.height_note.is_empty()
            || !self.weight_note.is_empty()
            || !self.hc_note.is_empty()
            || !self.bone_age_note.is_empty()
    }

    #[inline]
    pub fn default_height_pos(age_days: u16) -> u8 {
        if age_days < AGE_24_MONTHS_DAYS {
            POS_RECUMBENT
        } else {
            POS_STANDING
        }
    }

    #[inline]
    pub fn is_pos_override(&self) -> bool {
        self.has_height && self.height_pos != Self::default_height_pos(self.age_days)
    }

    #[inline]
    pub fn derives_bmi(&self) -> bool {
        self.has_height && self.has_weight && self.age_days >= AGE_24_MONTHS_DAYS
    }
}

pub struct GrowthChart {
    pub patient: Patient,
    pub provider: Provider,
    pub visits: &'static mut [Visit],
    pub nvisits: usize,
    pub shlink: ShlInput,
}

/// Pure-integer BMI in tenths of kg/m2 (half-up rounded):
/// `weight_kg = weight_dag / 100`, `height_m = height_mm / 1000`,
/// `BMI = (weight_dag * 10_000) / (height_mm^2)`,
/// `BMI_tenths = (weight_dag * 100_000 + height_mm^2 / 2) / (height_mm^2)`.
#[inline]
pub const fn compute_bmi_tenths(weight_dag: u16, height_mm: u16) -> u64 {
    let h = height_mm as u64;
    let denom = h * h;
    if denom == 0 {
        return 0;
    }
    let num = (weight_dag as u64) * 100_000 + denom / 2;
    num / denom
}

/// Validate a non-empty UTF-8 text string with no ASCII control characters (`< 0x20` or `0x7F`).
pub fn validate_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() {
        return Err(malformed("text field must not be empty"));
    }
    if s.len() > max_len {
        return Err(limit("text field exceeds maximum UTF-8 byte length"));
    }
    if !is_valid_utf8(s) {
        return Err(malformed("invalid UTF-8 text"));
    }
    for &b in s {
        if b < 0x20 || b == 0x7F {
            return Err(malformed("control character not allowed in text field"));
        }
    }
    Ok(())
}

fn parse_digits(s: &[u8]) -> Option<u32> {
    let mut v = 0u32;
    for &c in s {
        if c < b'0' || c > b'9' {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(v)
}

/// Strictly parse an ISO `YYYY-MM-DD` calendar date into days since Unix epoch (1970-01-01).
pub fn parse_iso_date_epoch_days(s: &[u8]) -> R<i64> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return Err(malformed("date must be YYYY-MM-DD"));
    }
    let y = s
        .get(0..4)
        .and_then(parse_digits)
        .ok_or(malformed("invalid date year"))?;
    let m = s
        .get(5..7)
        .and_then(parse_digits)
        .ok_or(malformed("invalid date month"))?;
    let d = s
        .get(8..10)
        .and_then(parse_digits)
        .ok_or(malformed("invalid date day"))?;
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return Err(malformed("invalid calendar date"));
    }
    Ok(days_from_civil(y as i32, m, d))
}

/// Strictly parse a `birthDate` in `1900-01-01..=2099-12-31` into days since `1900-01-01`.
pub fn parse_birth_days(s: &[u8]) -> R<u32> {
    let epoch_days = parse_iso_date_epoch_days(s)?;
    let off = epoch_days - EPOCH_1900_DAYS;
    if off < 0 || off > MAX_BIRTH_DAYS_1900 as i64 {
        return Err(malformed("birthDate must be in 1900-01-01..=2099-12-31"));
    }
    Ok(off as u32)
}

/// Format days since `1900-01-01` (including offsets up to +7670 days into 2120) as `YYYY-MM-DD`.
pub fn format_date_from_1900(days_1900: u32, out: &mut [u8; 10]) {
    let (y, m, d) = civil_from_days(EPOCH_1900_DAYS + days_1900 as i64);
    let y = y as u32;
    put(out, 0, b'0' + ((y / 1000) % 10) as u8);
    put(out, 1, b'0' + ((y / 100) % 10) as u8);
    put(out, 2, b'0' + ((y / 10) % 10) as u8);
    put(out, 3, b'0' + (y % 10) as u8);
    put(out, 4, b'-');
    put(out, 5, b'0' + ((m / 10) % 10) as u8);
    put(out, 6, b'0' + (m % 10) as u8);
    put(out, 7, b'-');
    put(out, 8, b'0' + ((d / 10) % 10) as u8);
    put(out, 9, b'0' + (d % 10) as u8);
}
