//! Data structures, exact domain bounds, and calendar/text helpers for `eye-exam`.

use shc2_codec_kit::{
    at, civil_from_days, days_from_civil, days_in_month, is_valid_utf8, malformed, put, Av, Buf,
    Mem, Pod, ShlInput, StrRef, R,
};

pub const FORMAT_VERSION: u8 = 1;
pub const MAX_CARD_BYTES: usize = 4096;
pub const MAX_STR_POOL_BYTES: usize = 2048;

pub const MIN_YEAR: i32 = 1900;
pub const MAX_YEAR: i32 = 2155;
/// Days from `1900-01-01` to `2155-12-31` inclusive (93,501).
pub const MAX_DATE_DAYS: u32 = 93_501;
/// Unix epoch day offset for `1900-01-01` (-25,567).
pub const EPOCH_1900_DAYS: i64 = days_from_civil(1900, 1, 1);

/// UTC offset in 15-minute increments: `-48..=+56` (`-12:00..=+14:00`).
pub const TZ_Q15_MIN: i8 = -48;
pub const TZ_Q15_MAX: i8 = 56;
pub const TZ_Q15_RANGE: u8 = (TZ_Q15_MAX - TZ_Q15_MIN) as u8; // 104

pub const MAX_GIVEN: usize = 4;
pub const MAX_PRACTITIONERS: usize = 5;
pub const MAX_VISITS: usize = 64;
pub const MAX_PRESCRIPTIONS: usize = 4;
pub const MAX_LENS_SPECS: usize = 4;
pub const MAX_PRISM: usize = 2;
pub const MAX_EXPIRES_OFFSET: u16 = 4095;
pub const MAX_NPI: u64 = 9_999_999_999;

pub const MAX_NAME_PART_LEN: usize = 64;
pub const MAX_CLINICIAN_NAME_LEN: usize = 80;
pub const MAX_CLINIC_NAME_LEN: usize = 96;
pub const MAX_PHONE_LEN: usize = 32;
pub const MAX_DROP_REGIMEN_LEN: usize = 160;
pub const MAX_VISIT_NOTE_LEN: usize = 160;
pub const MAX_LENS_COLOR_LEN: usize = 32;
pub const MAX_LENS_BRAND_LEN: usize = 64;
pub const MAX_LENS_NOTE_LEN: usize = 128;
pub const MAX_METHOD_SYSTEM_LEN: usize = 128;
pub const MAX_METHOD_CODE_LEN: usize = 64;
pub const MAX_METHOD_DISPLAY_LEN: usize = 80;
pub const MAX_METHOD_TEXT_LEN: usize = 80;

pub const MAX_CC_CODINGS: usize = 4;
pub const MAX_CC_SYSTEM_LEN: usize = 128;
pub const MAX_CC_CODE_LEN: usize = 64;
pub const MAX_CC_DISPLAY_LEN: usize = 128;
pub const MAX_CC_TEXT_LEN: usize = 160;

// Exam measurement inclusive bounds
pub const TARGET_IOP_MIN: u8 = 5;
pub const TARGET_IOP_MAX: u8 = 40;
pub const PACHY_MIN: u16 = 350;
pub const PACHY_MAX: u16 = 750;
pub const IOP_TENTHS_MIN: u16 = 30;
pub const IOP_TENTHS_MAX: u16 = 800;
pub const VA_LOGMAR_MIN: i16 = -30;
pub const VA_LOGMAR_MAX: i16 = 300;
pub const CD_TENTHS_MIN: u8 = 1;
pub const CD_TENTHS_MAX: u8 = 10;
pub const VF_MD_MIN: i16 = -350;
pub const VF_MD_MAX: i16 = 100;
pub const VF_PSD_MIN: u16 = 0;
pub const VF_PSD_MAX: u16 = 200;
pub const RNFL_MIN: u16 = 30;
pub const RNFL_MAX: u16 = 150;

// Optical prescription fixed-point inclusive bounds
/// Binocular PD in half-mm: `90..=160` (`45.0..=80.0` mm).
pub const PD_BINOC_H_MIN: u8 = 90;
pub const PD_BINOC_H_MAX: u8 = 160;
/// Monocular PD in half-mm: `40..=90` (`20.0..=45.0` mm).
pub const PD_MONO_H_MIN: u8 = 40;
pub const PD_MONO_H_MAX: u8 = 90;
/// Sphere / contact lens power in quarter-diopters: `-100..=100` (`-25.00..=+25.00` D).
pub const SPHERE_Q_MIN: i16 = -100;
pub const SPHERE_Q_MAX: i16 = 100;
pub const POWER_Q_MIN: i16 = -100;
pub const POWER_Q_MAX: i16 = 100;
/// Cylinder in quarter-diopters: `-48..=48` (`-12.00..=+12.00` D).
pub const CYL_Q_MIN: i16 = -48;
pub const CYL_Q_MAX: i16 = 48;
/// Cylinder axis in integer degrees: `1..=180`.
pub const AXIS_MIN: u8 = 1;
pub const AXIS_MAX: u8 = 180;
/// Near reading add in quarter-diopters: `1..=20` (`+0.25..=+5.00` D).
pub const ADD_Q_MIN: u8 = 1;
pub const ADD_Q_MAX: u8 = 20;
/// Prism amount in quarter-prism-diopters: `1..=80` (`0.25..=20.00` Δ).
pub const PRISM_Q_MIN: u8 = 1;
pub const PRISM_Q_MAX: u8 = 80;
/// Contact lens base curve in hundredths of mm: `600..=1100` (`6.00..=11.00` mm).
pub const BACK_CURVE_C_MIN: u16 = 600;
pub const BACK_CURVE_C_MAX: u16 = 1100;
/// Contact lens diameter in tenths of mm: `80..=180` (`8.0..=18.0` mm).
pub const DIAMETER_T_MIN: u8 = 80;
pub const DIAMETER_T_MAX: u8 = 180;
/// Contact lens wear duration integer count: `1..=365`.
pub const DURATION_MIN: u16 = 1;
pub const DURATION_MAX: u16 = 365;

// Gender wire codes (0 = omitted)
pub const GENDER_NONE: u8 = 0;
pub const GENDER_MALE: u8 = 1;
pub const GENDER_FEMALE: u8 = 2;
pub const GENDER_OTHER: u8 = 3;
pub const GENDER_UNKNOWN: u8 = 4;

// Exam observation performer wire codes
pub const EXAM_PERF_NONE: u8 = 0;
pub const EXAM_PERF_PRAC0: u8 = 1;
pub const EXAM_PERF_ORG: u8 = 2;

// Sentinel for VisionPrescription without an explicit Practitioner (emits DAR unknown)
pub const PRESCRIBER_NONE: u8 = 0xFF;

// Glaucoma diagnosis codes (when has_dx == true: 0..=7; 7 = CodeableConcept escape)
pub const DX_NONE: u8 = 0;
pub const DX_SUSPECT: u8 = 1;
pub const DX_POAG: u8 = 2;
pub const DX_PACG: u8 = 3;
pub const DX_NTG: u8 = 4;
pub const DX_SECONDARY: u8 = 5;
pub const DX_OHT: u8 = 6;
pub const DX_CUSTOM: u8 = 7;
pub const DX_MAX: u8 = 7;

// Tonometry method codes (when has_method == true: 0..=7)
pub const TONO_GOLDMANN: u8 = 0;
pub const TONO_ICARE_REBOUND: u8 = 1;
pub const TONO_TONOPEN: u8 = 2;
pub const TONO_NON_CONTACT_AIR: u8 = 3;
pub const TONO_PNEUMATONOMETRY: u8 = 4;
pub const TONO_PERKINS: u8 = 5;
pub const TONO_OTHER: u8 = 6;
pub const TONO_CUSTOM: u8 = 7;
pub const TONO_MAX: u8 = 7;

// VisionPrescription enum codes (2 bits: 0=lens, 1=contact, 2=reserved, 3=CodeableConcept escape)
pub const PROD_LENS: u8 = 0;
pub const PROD_CONTACT: u8 = 1;
pub const PROD_CUSTOM: u8 = 3;

pub const EYE_RIGHT: u8 = 0;
pub const EYE_LEFT: u8 = 1;

pub const BASE_UP: u8 = 0;
pub const BASE_DOWN: u8 = 1;
pub const BASE_IN: u8 = 2;
pub const BASE_OUT: u8 = 3;

pub const DUR_DAY: u8 = 0;
pub const DUR_WEEK: u8 = 1;
pub const DUR_MONTH: u8 = 2;
pub const DUR_YEAR: u8 = 3;

// Per-eye presence bitmask (10 bits, MSB to LSB)
pub const EYE_HAS_IOP: u16 = 0x0080;
pub const EYE_HAS_METHOD: u16 = 0x0040;
pub const EYE_HAS_VA_UNCORR: u16 = 0x0020;
pub const EYE_HAS_VA_CORR: u16 = 0x0010;
pub const EYE_HAS_CD: u16 = 0x0008;
pub const EYE_HAS_VF_MD: u16 = 0x0004;
pub const EYE_HAS_VF_PSD: u16 = 0x0002;
pub const EYE_HAS_RNFL: u16 = 0x0001;
pub const EYE_HAS_VA_HABITUAL: u16 = 0x0100;
pub const EYE_HAS_REFRACTION: u16 = 0x0200;

// Clinical refraction component presence bitmask (3 bits)
pub const REF_HAS_SPHERE: u8 = 0x01;
pub const REF_HAS_CYL: u8 = 0x02;
pub const REF_HAS_AXIS: u8 = 0x04;

pub const OTHER_TONOMETRY_TEXT: &[u8] = b"Other tonometry method";
pub const EYE_CS_BYTES: &[u8] = b"https://lab.smarthealth.cards/CodeSystem/eye-exam";

pub const PRODUCT_SYSTEM: &[u8] =
    b"http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct";

#[derive(Clone, Copy, Default)]
pub struct Coding {
    pub system: StrRef,
    pub code: StrRef,
    pub display: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct CodeableConcept {
    pub ncodings: u8,
    pub codings: [Coding; MAX_CC_CODINGS],
    pub text: StrRef,
}

/// Returns `true` if `cc` duplicates one of the 5 built-in confirmed SNOMED CT glaucomaDiagnosis codes.
pub fn is_canonical_builtin_confirmed_dx_cc(cc: &CodeableConcept, text: &Buf) -> bool {
    if cc.ncodings != 1 || !cc.text.is_empty() {
        return false;
    }
    let c0 = at(&cc.codings, 0);
    if text.slice_ref(c0.system) != b"http://snomed.info/sct" {
        return false;
    }
    let code = text.slice_ref(c0.code);
    let disp = text.slice_ref(c0.display);
    match code {
        b"77075001" => disp.is_empty() || disp == b"Primary open angle glaucoma",
        b"392288006" => disp.is_empty() || disp == b"Primary angle-closure glaucoma",
        b"50485007" => disp.is_empty() || disp == b"Low tension glaucoma",
        b"95717004" => disp.is_empty() || disp == b"Secondary glaucoma",
        b"4210003" => disp.is_empty() || disp == b"Ocular hypertension",
        _ => false,
    }
}

/// Returns `true` if `cc` duplicates one of the 2 built-in `ex-visionprescriptionproduct` keywords.
pub fn is_canonical_builtin_product_cc(cc: &CodeableConcept, text: &Buf) -> bool {
    if cc.ncodings != 1 || !cc.text.is_empty() {
        return false;
    }
    let c0 = at(&cc.codings, 0);
    if text.slice_ref(c0.system) != PRODUCT_SYSTEM {
        return false;
    }
    let code = text.slice_ref(c0.code);
    let disp = text.slice_ref(c0.display);
    (code == b"lens" && (disp.is_empty() || disp == b"Lens"))
        || (code == b"contact" && (disp.is_empty() || disp == b"Contact Lens"))
}

/// Returns `true` if `(system, code)` matches one of the built-in tonometry methods (6 SNOMED CT + other-tonometry).
pub fn is_builtin_tonometry_coding(system: &[u8], code: &[u8]) -> bool {
    (system == b"http://snomed.info/sct"
        && matches!(
            code,
            b"389152008"
                | b"1286870002"
                | b"252803002"
                | b"389150000"
                | b"252804008"
                | b"389151001"
        ))
        || (system == EYE_CS_BYTES && code == b"other-tonometry")
}

#[derive(Clone, Copy, Default)]
pub struct Patient {
    pub family: StrRef,
    pub ngiven: u8,
    pub given: [StrRef; MAX_GIVEN],
    pub has_birth_date: bool,
    pub birth_days: u32,
    pub gender: u8, // 0=none, 1..=4
}

impl Patient {
    pub fn is_empty(&self) -> bool {
        self.family.is_empty() && self.ngiven == 0 && !self.has_birth_date && self.gender == 0
    }
}

#[derive(Clone, Copy, Default)]
pub struct Practitioner {
    pub name: StrRef,
    pub has_npi: bool,
    pub npi: u64,
    pub phone: StrRef,
}

impl Practitioner {
    pub fn is_empty(&self) -> bool {
        self.name.is_empty() && !self.has_npi && self.phone.is_empty()
    }
}

#[derive(Clone, Copy, Default)]
pub struct Organization {
    pub present: bool,
    pub name: StrRef,
    pub phone: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct Baseline {
    pub has_target_od: bool,
    pub target_od: u8,
    pub has_target_os: bool,
    pub target_os: u8,
    pub has_pachy_od: bool,
    pub pachy_od: u16,
    pub has_pachy_os: bool,
    pub pachy_os: u16,
    pub has_dx: bool,
    pub dx: u8,
    pub dx_unconfirmed: bool,
    pub dx_cc: CodeableConcept,
    pub drop_regimen: StrRef,
}

impl Baseline {
    pub fn is_empty(&self) -> bool {
        !self.has_target_od
            && !self.has_target_os
            && !self.has_pachy_od
            && !self.has_pachy_os
            && !self.has_dx
            && self.drop_regimen.is_empty()
    }
}

#[derive(Clone, Copy, Default)]
pub struct EyeMeasurement {
    pub mask: u16,
    pub iop_tenths: u16,
    pub method: u8,
    pub method_system: StrRef,
    pub method_code: StrRef,
    pub method_display: StrRef,
    pub method_text: StrRef,
    pub va_uncorr: i16,
    pub va_corr: i16,
    pub va_habitual: i16,
    pub cd_tenths: u8,
    pub vf_md_tenths: i16,
    pub vf_psd_tenths: u16,
    pub rnfl_um: u16,
    pub ref_mask: u8,
    pub ref_sphere_q: i16,
    pub ref_cyl_q: i16,
    pub ref_axis: u8,
}

impl Pod for EyeMeasurement {}

#[derive(Clone, Copy, Default)]
pub struct Visit {
    pub date_days: u32,
    pub has_time: bool,
    pub time_min: u16, // 0..=1439
    pub tz_q15: i8,    // -48..=+56 (-12:00..=+14:00 in 15-min increments)
    pub has_od: bool,
    pub has_os: bool,
    pub od: EyeMeasurement,
    pub os: EyeMeasurement,
    pub note: StrRef,
}

impl Pod for Visit {}

impl Visit {
    /// Strict canonical ordering key `(date_days, has_time, time_min, tz_q15)`.
    pub fn strictly_after(&self, prev: &Visit) -> bool {
        if self.date_days != prev.date_days {
            return self.date_days > prev.date_days;
        }
        if self.has_time != prev.has_time {
            return self.has_time;
        }
        if !self.has_time {
            return false;
        }
        if self.time_min != prev.time_min {
            return self.time_min > prev.time_min;
        }
        self.tz_q15 > prev.tz_q15
    }
}

#[derive(Clone, Copy, Default)]
pub struct Prism {
    /// Quarter-prism-diopters `1..=80` (`0.25..=20.00`).
    pub amount_q: u8,
    /// `0=up`, `1=down`, `2=in`, `3=out`.
    pub base: u8,
}

#[derive(Clone, Copy, Default)]
pub struct LensDuration {
    /// `1..=365`
    pub value: u16,
    /// `0="d"`, `1="wk"`, `2="mo"`, `3="a"`
    pub unit: u8,
}

#[derive(Clone, Copy, Default)]
pub struct LensSpec {
    /// `0="lens"`, `1="contact"`, `3=custom CodeableConcept`
    pub product: u8,
    pub product_cc: CodeableConcept,
    /// `0="right"`, `1="left"`
    pub eye: u8,
    pub has_sphere: bool,
    pub sphere_q: i16,
    pub has_cylinder: bool,
    pub cylinder_q: i16,
    pub has_axis: bool,
    pub axis: u8,
    pub has_add: bool,
    pub add_q: u8,
    pub nprism: u8,
    pub prism: [Prism; MAX_PRISM],
    pub has_power: bool,
    pub power_q: i16,
    pub has_back_curve: bool,
    pub back_curve_c: u16,
    pub has_diameter: bool,
    pub diameter_t: u8,
    pub has_duration: bool,
    pub duration: LensDuration,
    pub color: StrRef,
    pub brand: StrRef,
    pub note: StrRef,
}

#[derive(Clone, Copy)]
pub struct EyePrescription {
    pub date_written_days: u32,
    pub has_expires: bool,
    /// Strict day offset after `date_written_days`: `1..=4095`.
    pub expires_offset: u16,
    /// Index into `EyeExamRecord.practitioners[0..npractitioners]`, or `PRESCRIBER_NONE`.
    pub prescriber_idx: u8,
    pub has_pd: bool,
    pub pd_h: u8,
    pub has_pd_right: bool,
    pub pd_right_h: u8,
    pub has_pd_left: bool,
    pub pd_left_h: u8,
    pub nspecs: u8,
    pub specs: [LensSpec; MAX_LENS_SPECS],
}

impl Default for EyePrescription {
    fn default() -> Self {
        Self {
            date_written_days: 0,
            has_expires: false,
            expires_offset: 0,
            prescriber_idx: PRESCRIBER_NONE,
            has_pd: false,
            pd_h: 0,
            has_pd_right: false,
            pd_right_h: 0,
            has_pd_left: false,
            pd_left_h: 0,
            nspecs: 0,
            specs: [LensSpec::default(); MAX_LENS_SPECS],
        }
    }
}

impl EyePrescription {
    pub fn has_any_pd(&self) -> bool {
        self.has_pd || self.has_pd_right || self.has_pd_left
    }
}

impl Pod for EyePrescription {}

pub struct EyeExamRecord {
    pub patient: Patient,
    pub npractitioners: u8,
    pub practitioners: [Practitioner; MAX_PRACTITIONERS],
    pub organization: Organization,
    pub exam_perf: u8, // EXAM_PERF_NONE | EXAM_PERF_PRAC0 | EXAM_PERF_ORG
    pub baseline: Baseline,
    pub visits: Av<Visit>,
    pub prescriptions: Av<EyePrescription>,
    pub shlink: ShlInput,
}

impl EyeExamRecord {
    pub fn empty() -> Self {
        Self {
            patient: Patient::default(),
            npractitioners: 0,
            practitioners: [Practitioner::default(); MAX_PRACTITIONERS],
            organization: Organization::default(),
            exam_perf: EXAM_PERF_NONE,
            baseline: Baseline::default(),
            visits: Av::empty(),
            prescriptions: Av::empty(),
            shlink: ShlInput::default(),
        }
    }

    pub fn has_providers(&self) -> bool {
        self.npractitioners > 0 || self.organization.present
    }

    pub fn has_exams(&self) -> bool {
        self.visits.n > 0 || self.baseline.has_pachy_od || self.baseline.has_pachy_os
    }
}

/// Validate a clinical free-text string: non-empty, <= `max_len` UTF-8 bytes,
/// valid UTF-8, no ASCII control bytes (`< 0x20` or `0x7F`).
pub fn validate_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() || s.len() > max_len {
        return Err(malformed("text length out of range"));
    }
    if !is_valid_utf8(s) {
        return Err(malformed("invalid UTF-8 text"));
    }
    for &b in s {
        if b < 0x20 || b == 0x7f {
            return Err(malformed("control character in text"));
        }
    }
    Ok(())
}

/// Parse strict `YYYY-MM-DD` date in `1900-01-01..=2155-12-31` -> days since `1900-01-01`.
pub fn parse_iso_date(s: &[u8]) -> R<u32> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return Err(malformed("expected YYYY-MM-DD date"));
    }
    let y = parse_digits_u32(s.get(0..4).unwrap_or(&[]))? as i32;
    let mo = parse_digits_u32(s.get(5..7).unwrap_or(&[]))?;
    let d = parse_digits_u32(s.get(8..10).unwrap_or(&[]))?;
    if !(MIN_YEAR..=MAX_YEAR).contains(&y)
        || !(1..=12).contains(&mo)
        || d < 1
        || d > days_in_month(y as u32, mo)
    {
        return Err(malformed("calendar date out of range"));
    }
    let days = days_from_civil(y, mo, d) - EPOCH_1900_DAYS;
    if days < 0 || days > MAX_DATE_DAYS as i64 {
        return Err(malformed("date offset out of range"));
    }
    Ok(days as u32)
}

/// Format day offset since `1900-01-01` as `YYYY-MM-DD` into `out`.
pub fn write_iso_date<M: Mem>(m: &mut M, out: &mut Buf, days: u32) -> R<()> {
    let (y, mo, d) = civil_from_days(EPOCH_1900_DAYS + days as i64);
    out.u_pad4(m, y as u32)?;
    out.byte(m, b'-')?;
    out.u_pad2(m, mo)?;
    out.byte(m, b'-')?;
    out.u_pad2(m, d)
}

/// Parse FHIR R4 visit `effectiveDateTime`:
/// - Date-only `YYYY-MM-DD` -> `(date_days, false, 0, 0)`
/// - Timed `YYYY-MM-DDTHH:MM:00Z` -> `(date_days, true, time_min, 0)`
/// - Timed `YYYY-MM-DDTHH:MM:00±HH:MM` (15-min offset in `-12:00..=+14:00`, `-00:00` rejected)
pub fn parse_visit_effective(s: &[u8]) -> R<(u32, bool, u16, i8)> {
    if s.len() == 10 {
        let days = parse_iso_date(s)?;
        return Ok((days, false, 0, 0));
    }
    if s.len() != 20 && s.len() != 25 {
        return Err(malformed("expected YYYY-MM-DD or YYYY-MM-DDTHH:MM:00±HH:MM"));
    }
    let days = parse_iso_date(s.get(0..10).unwrap_or(&[]))?;
    if at(s, 10) != b'T'
        || at(s, 13) != b':'
        || at(s, 16) != b':'
        || at(s, 17) != b'0'
        || at(s, 18) != b'0'
    {
        return Err(malformed("invalid visit effectiveDateTime format"));
    }
    let hh = parse_digits_u32(s.get(11..13).unwrap_or(&[]))?;
    let mm = parse_digits_u32(s.get(14..16).unwrap_or(&[]))?;
    if hh > 23 || mm > 59 {
        return Err(malformed("visit time out of range"));
    }
    let time_min = (hh * 60 + mm) as u16;
    if s.len() == 20 {
        if at(s, 19) != b'Z' {
            return Err(malformed("expected Z or ±HH:MM timezone offset"));
        }
        return Ok((days, true, time_min, 0));
    }
    let sign_b = at(s, 19);
    if (sign_b != b'+' && sign_b != b'-') || at(s, 22) != b':' {
        return Err(malformed("invalid timezone offset in effectiveDateTime"));
    }
    let oh = parse_digits_u32(s.get(20..22).unwrap_or(&[]))?;
    let om = parse_digits_u32(s.get(23..25).unwrap_or(&[]))?;
    if oh > 14 || om >= 60 || om % 15 != 0 {
        return Err(malformed("timezone offset must be a 15-minute multiple in -12:00..=+14:00"));
    }
    if sign_b == b'-' && oh == 0 && om == 0 {
        return Err(malformed("negative zero timezone offset -00:00 is not allowed"));
    }
    let abs_q15 = (oh * 4 + om / 15) as i32;
    let q15 = if sign_b == b'-' { -abs_q15 } else { abs_q15 };
    if q15 < TZ_Q15_MIN as i32 || q15 > TZ_Q15_MAX as i32 {
        return Err(malformed("timezone offset out of -12:00..=+14:00 range"));
    }
    Ok((days, true, time_min, q15 as i8))
}

/// Format visit `effectiveDateTime` (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:00±HH:MM`) into `out`.
pub fn write_visit_effective<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    date_days: u32,
    has_time: bool,
    time_min: u16,
    tz_q15: i8,
) -> R<()> {
    write_iso_date(m, out, date_days)?;
    if has_time {
        let hh = (time_min / 60) as u32;
        let mm = (time_min % 60) as u32;
        out.byte(m, b'T')?;
        out.u_pad2(m, hh)?;
        out.byte(m, b':')?;
        out.u_pad2(m, mm)?;
        out.s(m, b":00")?;
        if tz_q15 < 0 {
            out.byte(m, b'-')?;
        } else {
            out.byte(m, b'+')?;
        }
        let abs_min = (tz_q15.unsigned_abs() as u32) * 15;
        out.u_pad2(m, abs_min / 60)?;
        out.byte(m, b':')?;
        out.u_pad2(m, abs_min % 60)?;
    }
    Ok(())
}

/// Parse exact 10-digit US NPI string into `u64`.
pub fn parse_npi(s: &[u8]) -> R<u64> {
    if s.len() != 10 {
        return Err(malformed("npi must be 10 ASCII digits"));
    }
    let mut v = 0u64;
    for &c in s {
        if !c.is_ascii_digit() {
            return Err(malformed("npi must contain only ASCII digits"));
        }
        v = v * 10 + (c - b'0') as u64;
    }
    Ok(v)
}

/// Format `u64` NPI as exact 10 zero-padded ASCII digits.
pub fn write_npi<M: Mem>(m: &mut M, out: &mut Buf, mut npi: u64) -> R<()> {
    let mut tmp = [b'0'; 10];
    let mut i = 10usize;
    while i > 0 {
        i -= 1;
        put(&mut tmp, i, b'0' + (npi % 10) as u8);
        npi /= 10;
    }
    out.s(m, &tmp)
}

fn parse_digits_u32(s: &[u8]) -> R<u32> {
    if s.is_empty() {
        return Err(malformed("expected digits"));
    }
    let mut v = 0u32;
    for &c in s {
        if !c.is_ascii_digit() {
            return Err(malformed("expected ASCII digit"));
        }
        v = v
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as u32))
            .ok_or(malformed("digit overflow"))?;
    }
    Ok(v)
}
