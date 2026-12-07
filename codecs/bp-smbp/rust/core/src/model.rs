//! Domain model, constants, validation helpers, and pure-integer calendar/timestamp utilities.

use shc2_codec_kit::date::{civil_from_days, days_from_civil, days_in_month};
use shc2_codec_kit::mem::*;
use shc2_codec_kit::shlink::ShlInput;

pub const MAX_CARD: usize = 4096;
pub const MAX_READINGS: usize = 512;
pub const MAX_GIVEN: usize = 4;
pub const MAX_STR_POOL_BYTES: usize = 4096;
pub const MAX_CC_CODINGS: usize = 4;

pub const MIN_SYS: u16 = 50;
pub const MAX_SYS: u16 = 300;
pub const MIN_DIA: u16 = 30;
pub const MAX_DIA: u16 = 200;
pub const MIN_HR: u16 = 30;
pub const MAX_HR: u16 = 250;
pub const MAX_SUMMARY_MEASUREMENTS: u16 = 65_535;

pub const MIN_TARGET_SYS: u16 = 80;
pub const MAX_TARGET_SYS: u16 = 200;
pub const MIN_TARGET_DIA: u16 = 40;
pub const MAX_TARGET_DIA: u16 = 120;

pub const MAX_NAME_LEN: usize = 64;
pub const MAX_IDENT_LEN: usize = 128;
pub const MAX_INSTANT_LEN: usize = 64;
pub const MAX_DEVICE_NAME_LEN: usize = 80;
pub const MAX_DEVICE_FIELD_LEN: usize = 64;
pub const MAX_UDI_LEN: usize = 128;
pub const MAX_NOTE_LEN: usize = 160;
pub const MAX_CC_SYSTEM_LEN: usize = 128;
pub const MAX_CC_CODE_LEN: usize = 64;
pub const MAX_CC_DISPLAY_LEN: usize = 128;
pub const MAX_CC_TEXT_LEN: usize = 240;
pub const MAX_SHL_URL_LEN: usize = 512;
pub const MAX_SHL_FLAG_LEN: usize = 16;
pub const MAX_SHL_LABEL_LEN: usize = 80;
pub const MAX_SAFE_INT: u64 = 9_007_199_254_740_991;

pub const DAYS_1900_TO_1970: i64 = 25_567;
pub const MAX_DAYS_FROM_1900: u32 = 73_048; // 2099-12-31
pub const BIRTH_DATE_NONE: u32 = u32::MAX;
pub const MAX_MINUTE_1970: u32 = 68_374_079; // 2099-12-31T23:59

pub const UTC_OFFSET_MIN: i16 = -720; // -12:00
pub const UTC_OFFSET_MAX: i16 = 840; // +14:00

// Patient administrative gender codes
pub const GENDER_NONE: u8 = 0;
pub const GENDER_MALE: u8 = 1;
pub const GENDER_FEMALE: u8 = 2;
pub const GENDER_OTHER: u8 = 3;
pub const GENDER_UNKNOWN: u8 = 4;

// Arm codes (2-bit header: 0=none, 1=left, 2=right, 3=CodeableConcept escape)
pub const ARM_NONE: u8 = 0;
pub const ARM_LEFT: u8 = 1;
pub const ARM_RIGHT: u8 = 2;
pub const ARM_CUSTOM: u8 = 3;

// Posture codes (3-bit header: 0=none, 1=sitting, 2=standing, 3=supine, 7=CodeableConcept escape;
// 2-bit per-reading override: 0=sitting, 1=standing, 2=supine, 3=CodeableConcept escape)
pub const POSTURE_NONE: u8 = 0;
pub const POSTURE_SITTING: u8 = 1;
pub const POSTURE_STANDING: u8 = 2;
pub const POSTURE_SUPINE: u8 = 3;
pub const POSTURE_CUSTOM: u8 = 7;

// Cuff size codes (3-bit header: 0=none, 1..=5=pediatric..xl, 7=CodeableConcept escape;
// 3-bit per-reading override: 0..=4=pediatric..xl, 7=CodeableConcept escape)
pub const CUFF_NONE: u8 = 0;
pub const CUFF_PEDIATRIC: u8 = 1;
pub const CUFF_SMALL: u8 = 2;
pub const CUFF_STANDARD: u8 = 3;
pub const CUFF_LARGE: u8 = 4;
pub const CUFF_XL: u8 = 5;
pub const CUFF_CUSTOM: u8 = 7;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Coding {
    pub has_system: bool,
    pub system: StrRef,
    pub has_code: bool,
    pub code: StrRef,
    pub has_display: bool,
    pub display: StrRef,
}
impl Pod for Coding {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct CustomCc {
    pub coding_start: u16,
    pub coding_len: u8,
    pub has_text: bool,
    pub text: StrRef,
}
impl Pod for CustomCc {}

pub fn cc_equal(buf: &Buf, codings: &Av<Coding>, a: CustomCc, b: CustomCc) -> bool {
    if a.coding_len != b.coding_len || a.has_text != b.has_text {
        return false;
    }
    if a.has_text && buf.slice_ref(a.text) != buf.slice_ref(b.text) {
        return false;
    }
    let n = a.coding_len as usize;
    let sa = a.coding_start as usize;
    let sb = b.coding_start as usize;
    for i in 0..n {
        let ca = codings.get(sa + i);
        let cb = codings.get(sb + i);
        if ca.has_system != cb.has_system
            || ca.has_code != cb.has_code
            || ca.has_display != cb.has_display
        {
            return false;
        }
        if ca.has_system && buf.slice_ref(ca.system) != buf.slice_ref(cb.system) {
            return false;
        }
        if ca.has_code && buf.slice_ref(ca.code) != buf.slice_ref(cb.code) {
            return false;
        }
        if ca.has_display && buf.slice_ref(ca.display) != buf.slice_ref(cb.display) {
            return false;
        }
    }
    true
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Reading {
    pub time_min: u32,
    pub systolic: u16,
    pub diastolic: u16,
    /// `0` means not recorded; otherwise `30..=250`.
    pub heart_rate: u16,
    /// Effective arm (`0` = none, `1` = left, `2` = right, `3` = custom CodeableConcept).
    pub arm: u8,
    pub arm_cc: CustomCc,
    /// Effective posture (`0` = none, `1` = sitting, `2` = standing, `3` = supine, `7` = custom CodeableConcept).
    pub posture: u8,
    pub posture_cc: CustomCc,
    /// Effective cuff size (`0` = none, `1..=5` = pediatric..xl, `7` = custom CodeableConcept).
    pub cuff_size: u8,
    pub cuff_cc: CustomCc,
    /// `1` if irregular pulse detected, `0` otherwise.
    pub irregular_pulse: u8,
    /// Optional note in `Record.text`.
    pub note: StrRef,
}
impl Pod for Reading {}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct ExplicitBpSummary {
    pub start_min: u32,
    pub end_min: u32,
    pub num_measurements: u16,
    pub avg_sys: u16,
    pub avg_dia: u16,
    /// `0` means not recorded; otherwise `30..=250`.
    pub avg_hr: u16,
}

pub struct Record {
    pub text: Buf,
    pub codings: Av<Coding>,

    pub has_identifier: bool,
    pub ident_system: StrRef,
    pub ident_value: StrRef,
    pub has_timestamp: bool,
    pub timestamp: StrRef,

    pub has_patient: bool,
    pub pat_family: StrRef,
    pub pat_given: [StrRef; MAX_GIVEN],
    pub pat_ngiven: usize,
    pub pat_birth_day: u32,
    pub pat_gender: u8,
    pub has_pat_identifier: bool,
    pub pat_ident_system: StrRef,
    pub pat_ident_value: StrRef,

    pub has_device: bool,
    pub dev_name: StrRef,
    pub dev_manufacturer: StrRef,
    pub dev_model: StrRef,
    pub dev_serial: StrRef,
    pub dev_udi: StrRef,

    pub has_target: bool,
    pub target_sys: u16,
    pub target_dia: u16,

    pub default_arm: u8,
    pub default_arm_cc: CustomCc,
    pub default_posture: u8,
    pub default_posture_cc: CustomCc,
    pub default_cuff: u8,
    pub default_cuff_cc: CustomCc,

    pub utc_offset_min: i16,
    pub readings: Av<Reading>,
    /// Present iff summary-only wire mode is active (`readings.n == 0`).
    pub summary_only: Option<ExplicitBpSummary>,
    pub shlink: ShlInput,
}

impl Record {
    pub fn new<M: Mem>(mem: &mut M) -> R<Self> {
        Ok(Self {
            text: Buf::new(mem, 512)?,
            codings: Av::empty(),
            has_identifier: false,
            ident_system: StrRef::EMPTY,
            ident_value: StrRef::EMPTY,
            has_timestamp: false,
            timestamp: StrRef::EMPTY,
            has_patient: false,
            pat_family: StrRef::EMPTY,
            pat_given: [StrRef::EMPTY; MAX_GIVEN],
            pat_ngiven: 0,
            pat_birth_day: BIRTH_DATE_NONE,
            pat_gender: GENDER_NONE,
            has_pat_identifier: false,
            pat_ident_system: StrRef::EMPTY,
            pat_ident_value: StrRef::EMPTY,
            has_device: false,
            dev_name: StrRef::EMPTY,
            dev_manufacturer: StrRef::EMPTY,
            dev_model: StrRef::EMPTY,
            dev_serial: StrRef::EMPTY,
            dev_udi: StrRef::EMPTY,
            has_target: false,
            target_sys: 0,
            target_dia: 0,
            default_arm: ARM_NONE,
            default_arm_cc: CustomCc::default(),
            default_posture: POSTURE_NONE,
            default_posture_cc: CustomCc::default(),
            default_cuff: CUFF_NONE,
            default_cuff_cc: CustomCc::default(),
            utc_offset_min: 0,
            readings: Av::empty(),
            summary_only: None,
            shlink: ShlInput::default(),
        })
    }
}

/// Validates non-empty UTF-8 text within `1..=max_len` bytes with no ASCII control chars (`< 0x20` or `0x7F`).
pub fn valid_text(s: &[u8], max_len: usize) -> bool {
    if s.is_empty() || s.len() > max_len || !is_valid_utf8(s) {
        return false;
    }
    for &b in s {
        if b < 0x20 || b == 0x7F {
            return false;
        }
    }
    true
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

/// Parse `±HH:MM` UTC offset in `-12:00..=+14:00` (`-00:00` rejected).
pub fn parse_utc_offset(s: &[u8]) -> Option<i16> {
    if s.len() != 6 || at(s, 3) != b':' {
        return None;
    }
    let sign = match at(s, 0) {
        b'+' => 1i16,
        b'-' => -1i16,
        _ => return None,
    };
    let hh = parse_digits(s.get(1..3)?)? as i16;
    let mm = parse_digits(s.get(4..6)?)? as i16;
    if hh > 14 || mm >= 60 {
        return None;
    }
    if sign < 0 && hh == 0 && mm == 0 {
        return None; // reject -00:00
    }
    let total = sign * (hh * 60 + mm);
    if total < UTC_OFFSET_MIN || total > UTC_OFFSET_MAX {
        return None;
    }
    Some(total)
}

/// Format UTC offset as `±HH:MM` (6 bytes).
pub fn fmt_utc_offset(off: i16, dst: &mut [u8; 6]) {
    let (sign, abs) = if off < 0 {
        (b'-', (-off) as u32)
    } else {
        (b'+', off as u32)
    };
    let hh = abs / 60;
    let mm = abs % 60;
    put(dst, 0, sign);
    put(dst, 1, b'0' + ((hh / 10) % 10) as u8);
    put(dst, 2, b'0' + (hh % 10) as u8);
    put(dst, 3, b':');
    put(dst, 4, b'0' + ((mm / 10) % 10) as u8);
    put(dst, 5, b'0' + (mm % 10) as u8);
}

/// Parse `YYYY-MM-DD` birth date in `1900-01-01..=2099-12-31` -> days since `1900-01-01`.
pub fn parse_birth_date(s: &[u8]) -> Option<u32> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return None;
    }
    let y = parse_digits(s.get(0..4)?)?;
    let m = parse_digits(s.get(5..7)?)?;
    let d = parse_digits(s.get(8..10)?)?;
    if y < 1900 || y > 2099 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    let days_unix = days_from_civil(y as i32, m, d);
    let days_1900 = days_unix + DAYS_1900_TO_1970;
    if days_1900 < 0 || days_1900 > MAX_DAYS_FROM_1900 as i64 {
        return None;
    }
    Some(days_1900 as u32)
}

/// Format days since `1900-01-01` as `YYYY-MM-DD`.
pub fn fmt_birth_date(days_1900: u32, dst: &mut [u8; 10]) {
    let (y, m, d) = civil_from_days((days_1900 as i64) - DAYS_1900_TO_1970);
    let yu = y as u32;
    put(dst, 0, b'0' + ((yu / 1000) % 10) as u8);
    put(dst, 1, b'0' + ((yu / 100) % 10) as u8);
    put(dst, 2, b'0' + ((yu / 10) % 10) as u8);
    put(dst, 3, b'0' + (yu % 10) as u8);
    put(dst, 4, b'-');
    put(dst, 5, b'0' + ((m / 10) % 10) as u8);
    put(dst, 6, b'0' + (m % 10) as u8);
    put(dst, 7, b'-');
    put(dst, 8, b'0' + ((d / 10) % 10) as u8);
    put(dst, 9, b'0' + (d % 10) as u8);
}

/// Validate FHIR R4 `instant`: `YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)` in `1900..=2099`.
pub fn valid_instant(s: &[u8]) -> bool {
    if s.len() < 20 || s.len() > MAX_INSTANT_LEN {
        return false;
    }
    if at(s, 4) != b'-'
        || at(s, 7) != b'-'
        || at(s, 10) != b'T'
        || at(s, 13) != b':'
        || at(s, 16) != b':'
    {
        return false;
    }
    let (y, m, d, hh, mm, ss) = match (
        s.get(0..4).and_then(parse_digits),
        s.get(5..7).and_then(parse_digits),
        s.get(8..10).and_then(parse_digits),
        s.get(11..13).and_then(parse_digits),
        s.get(14..16).and_then(parse_digits),
        s.get(17..19).and_then(parse_digits),
    ) {
        (Some(y), Some(m), Some(d), Some(hh), Some(mm), Some(ss)) => (y, m, d, hh, mm, ss),
        _ => return false,
    };
    if y < 1900 || y > 2099 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m) {
        return false;
    }
    if hh >= 24 || mm >= 60 || ss >= 60 {
        return false;
    }
    let mut pos = 19usize;
    if pos < s.len() && at(s, pos) == b'.' {
        pos += 1;
        let fstart = pos;
        while pos < s.len() && at(s, pos) >= b'0' && at(s, pos) <= b'9' {
            pos += 1;
        }
        if pos == fstart || pos - fstart > 9 {
            return false;
        }
    }
    let tz = match s.get(pos..) {
        Some(t) => t,
        None => return false,
    };
    if tz == b"Z" {
        return true;
    }
    parse_utc_offset(tz).is_some()
}

/// Parse `YYYY-MM-DDTHH:MM±HH:MM` (22 bytes), `YYYY-MM-DDTHH:MM:00±HH:MM` (25 bytes),
/// or `YYYY-MM-DDTHH:MM:00Z` (20 bytes) -> `(local_minutes_since_1970, utc_offset_min)`.
/// Non-zero seconds are rejected.
pub fn parse_local_ts(s: &[u8]) -> Option<(u32, i16)> {
    let off = if s.len() == 22 {
        parse_utc_offset(s.get(16..22)?)?
    } else if s.len() == 25 {
        if at(s, 16) != b':' || at(s, 17) != b'0' || at(s, 18) != b'0' {
            return None;
        }
        parse_utc_offset(s.get(19..25)?)?
    } else if s.len() == 20 {
        if at(s, 16) != b':' || at(s, 17) != b'0' || at(s, 18) != b'0' || at(s, 19) != b'Z' {
            return None;
        }
        0i16
    } else {
        return None;
    };
    if at(s, 4) != b'-'
        || at(s, 7) != b'-'
        || at(s, 10) != b'T'
        || at(s, 13) != b':'
    {
        return None;
    }
    let y = parse_digits(s.get(0..4)?)?;
    let m = parse_digits(s.get(5..7)?)?;
    let d = parse_digits(s.get(8..10)?)?;
    let hh = parse_digits(s.get(11..13)?)?;
    let mm = parse_digits(s.get(14..16)?)?;
    if y < 1970 || y > 2099 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    if hh >= 24 || mm >= 60 {
        return None;
    }
    let days = days_from_civil(y as i32, m, d);
    if days < 0 {
        return None;
    }
    let mins = (days as u64) * 1440 + (hh as u64) * 60 + (mm as u64);
    if mins > MAX_MINUTE_1970 as u64 {
        return None;
    }
    Some((mins as u32, off))
}

/// Format local minutes since `1970-01-01T00:00` + `utc_offset_min` as
/// RFC 3339 / FHIR R4 `YYYY-MM-DDTHH:MM:00±HH:MM` (25 bytes).
pub fn fmt_local_ts(time_min: u32, utc_offset_min: i16, dst: &mut [u8; 25]) {
    let days = (time_min / 1440) as i64;
    let rem = time_min % 1440;
    let hh = rem / 60;
    let mm = rem % 60;
    let (y, m, d) = civil_from_days(days);
    let yu = y as u32;
    put(dst, 0, b'0' + ((yu / 1000) % 10) as u8);
    put(dst, 1, b'0' + ((yu / 100) % 10) as u8);
    put(dst, 2, b'0' + ((yu / 10) % 10) as u8);
    put(dst, 3, b'0' + (yu % 10) as u8);
    put(dst, 4, b'-');
    put(dst, 5, b'0' + ((m / 10) % 10) as u8);
    put(dst, 6, b'0' + (m % 10) as u8);
    put(dst, 7, b'-');
    put(dst, 8, b'0' + ((d / 10) % 10) as u8);
    put(dst, 9, b'0' + (d % 10) as u8);
    put(dst, 10, b'T');
    put(dst, 11, b'0' + ((hh / 10) % 10) as u8);
    put(dst, 12, b'0' + (hh % 10) as u8);
    put(dst, 13, b':');
    put(dst, 14, b'0' + ((mm / 10) % 10) as u8);
    put(dst, 15, b'0' + (mm % 10) as u8);
    put(dst, 16, b':');
    put(dst, 17, b'0');
    put(dst, 18, b'0');
    let mut off_buf = [0u8; 6];
    fmt_utc_offset(utc_offset_min, &mut off_buf);
    for k in 0..6 {
        put(dst, 19 + k, at(&off_buf, k));
    }
}

pub fn parse_gender(s: &[u8]) -> Option<u8> {
    match s {
        b"male" => Some(GENDER_MALE),
        b"female" => Some(GENDER_FEMALE),
        b"other" => Some(GENDER_OTHER),
        b"unknown" => Some(GENDER_UNKNOWN),
        _ => None,
    }
}

pub fn gender_str(g: u8) -> Option<&'static [u8]> {
    match g {
        GENDER_MALE => Some(b"male"),
        GENDER_FEMALE => Some(b"female"),
        GENDER_OTHER => Some(b"other"),
        GENDER_UNKNOWN => Some(b"unknown"),
        _ => None,
    }
}

pub fn parse_arm(s: &[u8]) -> Option<u8> {
    match s {
        b"left" => Some(ARM_LEFT),
        b"right" => Some(ARM_RIGHT),
        _ => None,
    }
}

pub fn parse_posture(s: &[u8]) -> Option<u8> {
    match s {
        b"sitting" => Some(POSTURE_SITTING),
        b"standing" => Some(POSTURE_STANDING),
        b"supine" => Some(POSTURE_SUPINE),
        _ => None,
    }
}

pub fn parse_cuff_size(s: &[u8]) -> Option<u8> {
    match s {
        b"pediatric" => Some(CUFF_PEDIATRIC),
        b"small" => Some(CUFF_SMALL),
        b"standard" => Some(CUFF_STANDARD),
        b"large" => Some(CUFF_LARGE),
        b"xl" => Some(CUFF_XL),
        _ => None,
    }
}

/// Deterministically infer canonical `(default_code, default_cc)` for one per-reading coded
/// attribute across `rec.readings`.
///
/// Rules:
/// - If any reading omits the attribute (`code == 0`), default MUST be `0` (wire overrides
///   cannot encode "absent").
/// - Otherwise, pick the mode (highest frequency) across all readings. Ties break
///   deterministically: built-in codes in ascending order (`1..=max_builtin`), then the
///   earliest chronological custom `CodeableConcept`.
fn infer_single_default<F>(
    rec: &Record,
    max_builtin: u8,
    custom_code: u8,
    get: F,
) -> (u8, CustomCc)
where
    F: Fn(&Reading) -> (u8, CustomCc),
{
    let n = rec.readings.n;
    if n == 0 {
        return (0, CustomCc::default());
    }
    let mut builtin_counts = [0usize; 6];
    let mut any_custom = false;
    for i in 0..n {
        let rd = rec.readings.get(i);
        let (code, _) = get(&rd);
        if code == 0 {
            return (0, CustomCc::default());
        } else if code <= max_builtin {
            let idx = code as usize;
            let cur = at(&builtin_counts, idx);
            put(&mut builtin_counts, idx, cur + 1);
        } else if code == custom_code {
            any_custom = true;
        }
    }

    let mut best_code: u8 = 0;
    let mut best_cc = CustomCc::default();
    let mut best_count: usize = 0;

    for code in 1..=max_builtin {
        let c = at(&builtin_counts, code as usize);
        if c > best_count {
            best_count = c;
            best_code = code;
            best_cc = CustomCc::default();
        }
    }

    if any_custom {
        for i in 0..n {
            let rdi = rec.readings.get(i);
            let (ci, cci) = get(&rdi);
            if ci != custom_code {
                continue;
            }
            // Skip if an earlier identical custom CC was already counted
            let mut seen_earlier = false;
            for p in 0..i {
                let rdp = rec.readings.get(p);
                let (cp, ccp) = get(&rdp);
                if cp == custom_code && cc_equal(&rec.text, &rec.codings, ccp, cci) {
                    seen_earlier = true;
                    break;
                }
            }
            if seen_earlier {
                continue;
            }
            let mut cnt = 1usize;
            for j in (i + 1)..n {
                let rdj = rec.readings.get(j);
                let (cj, ccj) = get(&rdj);
                if cj == custom_code && cc_equal(&rec.text, &rec.codings, ccj, cci) {
                    cnt += 1;
                }
            }
            if cnt > best_count {
                best_count = cnt;
                best_code = custom_code;
                best_cc = cci;
            }
        }
    }

    (best_code, best_cc)
}

/// Populate `default_arm`, `default_posture`, and `default_cuff` deterministically from `readings`.
pub fn infer_defaults(rec: &mut Record) {
    let (arm, arm_cc) = infer_single_default(rec, ARM_RIGHT, ARM_CUSTOM, |r| (r.arm, r.arm_cc));
    let (pos, pos_cc) =
        infer_single_default(rec, POSTURE_SUPINE, POSTURE_CUSTOM, |r| (r.posture, r.posture_cc));
    let (cuff, cuff_cc) =
        infer_single_default(rec, CUFF_XL, CUFF_CUSTOM, |r| (r.cuff_size, r.cuff_cc));
    rec.default_arm = arm;
    rec.default_arm_cc = arm_cc;
    rec.default_posture = pos;
    rec.default_posture_cc = pos_cc;
    rec.default_cuff = cuff;
    rec.default_cuff_cc = cuff_cc;
}

/// Returns `true` iff `rec`'s header defaults match `infer_defaults` (required for bit-for-bit
/// `shc_encode(shc_decode(wire)) === wire` canonicality across all valid wire payloads).
pub fn has_canonical_defaults(rec: &Record) -> bool {
    let (arm, arm_cc) = infer_single_default(rec, ARM_RIGHT, ARM_CUSTOM, |r| (r.arm, r.arm_cc));
    if rec.default_arm != arm
        || (arm == ARM_CUSTOM && !cc_equal(&rec.text, &rec.codings, rec.default_arm_cc, arm_cc))
    {
        return false;
    }
    let (pos, pos_cc) =
        infer_single_default(rec, POSTURE_SUPINE, POSTURE_CUSTOM, |r| (r.posture, r.posture_cc));
    if rec.default_posture != pos
        || (pos == POSTURE_CUSTOM
            && !cc_equal(&rec.text, &rec.codings, rec.default_posture_cc, pos_cc))
    {
        return false;
    }
    let (cuff, cuff_cc) =
        infer_single_default(rec, CUFF_XL, CUFF_CUSTOM, |r| (r.cuff_size, r.cuff_cc));
    if rec.default_cuff != cuff
        || (cuff == CUFF_CUSTOM && !cc_equal(&rec.text, &rec.codings, rec.default_cuff_cc, cuff_cc))
    {
        return false;
    }
    true
}
