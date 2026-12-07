//! Domain structs, enums, bounds, calendar math, and zero-float helpers for `cied-implant`.

use shc2_codec_kit::{
    at, civil_from_days, days_from_civil, days_in_month, is_valid_utf8, limit, malformed, Av, Buf,
    Decimal, Mem, Pod, ShlInput, StrRef, R,
};

pub const MAX_GIVEN: usize = 4;
pub const MAX_LEADS: usize = 6;
pub const MAX_LEAD_MEASUREMENTS: usize = 6;
pub const MAX_CC_CODINGS: usize = 4;

pub const MAX_IDENT_LEN: usize = 128;
pub const MAX_TIMESTAMP_LEN: usize = 64;
pub const MAX_NAME_LEN: usize = 64;
pub const MAX_MFR_LEN: usize = 64;
pub const MAX_MODEL_LEN: usize = 64;
pub const MAX_SERIAL_LEN: usize = 48;
pub const MAX_DISTINCT_ID_LEN: usize = 64;
pub const MAX_LOT_LEN: usize = 48;
pub const MAX_UDI_DI_LEN: usize = 48;
pub const MAX_UDI_HR_LEN: usize = 128;
pub const MAX_CENTER_LEN: usize = 96;
pub const MAX_PHONE_LEN: usize = 32;
pub const MAX_NOTE_LEN: usize = 160;
pub const MAX_CC_SYSTEM_LEN: usize = 128;
pub const MAX_CC_CODE_LEN: usize = 64;
pub const MAX_CC_DISPLAY_LEN: usize = 128;
pub const MAX_CC_TEXT_LEN: usize = 240;

pub const EPOCH_1900_DAYS: i64 = days_from_civil(1900, 1, 1);
pub const MAX_DATE_DAYS: u32 = 93_501; // 2155-12-31

pub const MFR_CUSTOM: u8 = 5;

// Sentinel code points (2^k - 1) for CodeableConcept escapes
pub const DEVICE_TYPE_MAX_BUILTIN: u8 = 6;
pub const DEVICE_TYPE_CUSTOM: u8 = 7;

pub const IMPLANT_SITE_MAX_BUILTIN: u8 = 4;
pub const IMPLANT_SITE_CUSTOM: u8 = 7;

pub const MRI_CONDITIONAL: u8 = 0;
pub const MRI_UNSAFE: u8 = 1;
pub const MRI_UNKNOWN: u8 = 2;
pub const MRI_MR_SAFE: u8 = 3;
pub const MRI_CUSTOM: u8 = 7;

pub const CHAMBER_MAX_BUILTIN: u8 = 5;
pub const CHAMBER_CUSTOM: u8 = 7;

pub const LEAD_FUNC_MAX_BUILTIN: u8 = 2;
pub const LEAD_FUNC_CUSTOM: u8 = 3;

pub const LEAD_STATUS_ACTIVE: u8 = 0;
pub const LEAD_STATUS_ABANDONED: u8 = 1;
pub const LEAD_STATUS_CAPPED: u8 = 2;
pub const LEAD_STATUS_EXTRACTED: u8 = 3;
pub const LEAD_STATUS_UNKNOWN: u8 = 4;
pub const LEAD_STATUS_CUSTOM: u8 = 7;

pub const POLARITY_NONE: u8 = 0;
pub const POLARITY_BIPOLAR: u8 = 1;
pub const POLARITY_UNIPOLAR: u8 = 2;
pub const POLARITY_INTEGRATED_BIPOLAR: u8 = 3;
pub const POLARITY_QUADRIPOLAR: u8 = 4;
pub const POLARITY_CUSTOM: u8 = 7;

pub const PACING_MODE_MAX_BUILTIN: u8 = 11;
pub const PACING_MODE_CUSTOM: u8 = 15;

pub const MAGNET_NONE: u8 = 0;
pub const MAGNET_ASYNC_PACING: u8 = 1;
pub const MAGNET_TACHY_INHIBIT: u8 = 2;
pub const MAGNET_MONITOR_ONLY: u8 = 3;
pub const MAGNET_OFF: u8 = 4;
pub const MAGNET_CUSTOM: u8 = 7;

pub const BATTERY_MAX_BUILTIN: u8 = 2;
pub const BATTERY_CUSTOM: u8 = 3;

pub const KNOWN_MANUFACTURERS: [&[u8]; 5] = [
    b"Medtronic",
    b"Abbott",
    b"Boston Scientific",
    b"Biotronik",
    b"MicroPort",
];

pub const TRI_NONE: u8 = 0;
pub const TRI_FALSE: u8 = 1;
pub const TRI_TRUE: u8 = 2;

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

pub fn chambers_equal(
    buf: &Buf,
    codings: &Av<Coding>,
    ch_a: u8,
    cc_a: CustomCc,
    ch_b: u8,
    cc_b: CustomCc,
) -> bool {
    if ch_a != ch_b {
        return false;
    }
    if ch_a == CHAMBER_CUSTOM {
        cc_equal(buf, codings, cc_a, cc_b)
    } else {
        true
    }
}

#[derive(Clone, Copy, Default)]
pub struct DeviceUsCoreExtra {
    pub has_udi: bool,
    pub udi_di: StrRef,
    pub has_udi_hr: bool,
    pub udi_hr: StrRef,
    pub has_distinct_id: bool,
    pub distinct_id: StrRef,
    pub has_mfr_date: bool,
    pub mfr_date_days: u32,
    pub has_exp_date: bool,
    pub exp_date_days: u32,
    pub has_lot_number: bool,
    pub lot_number: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct Patient {
    pub ident_system: StrRef,
    pub ident_value: StrRef,
    pub family: StrRef,
    pub ngiven: u8,
    pub given: [StrRef; MAX_GIVEN],
    pub birth_days: u32,
    pub has_gender: bool,
    /// 0 = male, 1 = female, 2 = other, 3 = unknown (optional in US Core 7.0.0 Patient)
    pub gender: u8,
}

#[derive(Clone, Copy, Default)]
pub struct Electrophysiologist {
    pub present: bool,
    pub name: StrRef,
    pub has_phone: bool,
    pub phone: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct PulseGenerator {
    /// 0..=6 built-in, 7 = CodeableConcept escape
    pub device_type: u8,
    pub device_type_cc: CustomCc,
    /// 0..=4 known enum, 5 = custom (stored in `mfr_custom`)
    pub mfr_code: u8,
    pub mfr_custom: StrRef,
    pub model: StrRef,
    pub serial_number: StrRef,
    pub extra: DeviceUsCoreExtra,
    pub has_implant_date: bool,
    pub implant_days: u32,
    pub has_implant_site: bool,
    /// 0..=4 built-in, 7 = CodeableConcept escape (only valid when `has_implant_site`)
    pub implant_site: u8,
    pub implant_site_cc: CustomCc,
    pub has_center: bool,
    pub implanting_center: StrRef,
    pub ep: Electrophysiologist,
}

#[derive(Clone, Copy, Default)]
pub struct MriSafety {
    /// 0=conditional, 1=unsafe, 2=unknown, 3=mr-safe, 7=CodeableConcept escape
    pub status: u8,
    pub status_cc: CustomCc,
    pub has_max_field: bool,
    /// 1..=70 (tenths of Tesla; 15 = 1.5 T, 30 = 3.0 T)
    pub max_field_tenths: u8,
    /// TriBool (0=omitted, 1=false, 2=true)
    pub whole_body_allowed: u8,
    pub has_max_sar: bool,
    /// 1..=100 (tenths of W/kg; 20 = 2.0 W/kg, 40 = 4.0 W/kg)
    pub max_sar_tenths: u8,
    /// TriBool
    pub mri_mode_required: u8,
    /// TriBool
    pub abandoned_leads_present: u8,
    pub has_note: bool,
    pub conditions_note: StrRef,
}

#[derive(Clone, Copy, Default)]
pub struct CiedLead {
    pub has_chamber: bool,
    /// 0..=5 built-in, 7 = CodeableConcept escape (only valid when `has_chamber`)
    pub chamber: u8,
    pub chamber_cc: CustomCc,
    /// 0..=2 built-in, 3 = CodeableConcept escape
    pub function: u8,
    pub function_cc: CustomCc,
    /// 0=active, 1=abandoned, 2=capped, 3=extracted, 4=unknown, 7=CodeableConcept escape
    pub status: u8,
    pub status_cc: CustomCc,
    /// 0..=4 known enum, 5 = custom
    pub mfr_code: u8,
    pub mfr_custom: StrRef,
    pub model: StrRef,
    pub serial_number: StrRef,
    pub extra: DeviceUsCoreExtra,
    pub has_implant_date: bool,
    pub implant_days: u32,
    /// 0=omitted, 1=bipolar, 2=unipolar, 3=integrated-bipolar, 4=quadripolar, 7=CodeableConcept escape
    pub polarity: u8,
    pub polarity_cc: CustomCc,
}

#[derive(Clone, Copy, Default)]
pub struct ProgrammedSettings {
    pub present: bool,
    /// 0..=11 built-in, 15 = CodeableConcept escape
    pub pacing_mode: u8,
    pub pacing_mode_cc: CustomCc,
    /// 30..=150 bpm
    pub lower_rate_bpm: u8,
    pub has_upper_track: bool,
    /// 80..=220 bpm
    pub upper_track_bpm: u8,
    pub has_upper_sensor: bool,
    /// 80..=220 bpm
    pub upper_sensor_bpm: u8,
    pub has_vt_zone: bool,
    /// 100..=260 bpm
    pub vt_zone_bpm: u16,
    pub has_vf_zone: bool,
    /// 150..=300 bpm
    pub vf_zone_bpm: u16,
    /// 0=omitted, 1=async-pacing, 2=tachy-inhibit, 3=monitor-only, 4=off, 7=CodeableConcept escape
    pub magnet_response: u8,
    pub magnet_response_cc: CustomCc,
    /// TriBool
    pub pacemaker_dependent: u8,
}

#[derive(Clone, Copy, Default)]
pub struct LeadMeasurement {
    /// 0..=5 built-in, 7 = CodeableConcept escape
    pub chamber: u8,
    pub chamber_cc: CustomCc,
    pub has_impedance: bool,
    /// 100..=3000 Ohm
    pub impedance_ohms: u16,
    pub has_threshold: bool,
    /// 1..=100 (tenths of V; 8 = 0.8 V)
    pub threshold_tenths_v: u8,
    pub has_sensing: bool,
    /// 1..=350 (tenths of mV; 124 = 12.4 mV)
    pub sensing_tenths_mv: u16,
}

#[derive(Clone, Copy, Default)]
pub struct Interrogation {
    pub present: bool,
    pub date_days: u32,
    /// 0=ok(BOS), 1=eri(RRT), 2=eol(EOS), 3=CodeableConcept escape
    pub battery_status: u8,
    pub battery_status_cc: CustomCc,
    pub has_battery_pct: bool,
    /// 0..=100
    pub battery_pct: u8,
    pub has_battery_yr: bool,
    /// 0..=250 (tenths of years; 65 = 6.5 yr)
    pub battery_yr_tenths: u8,
    pub has_atrial_burden: bool,
    /// 0..=100
    pub atrial_burden_pct: u8,
    pub has_shock_count: bool,
    /// 0..=255
    pub shock_count_12m: u8,
    pub nmeas: u8,
    pub measurements: [LeadMeasurement; MAX_LEAD_MEASUREMENTS],
}

pub struct CiedModel {
    pub text: Buf,
    pub codings: Av<Coding>,
    pub has_bundle_ident: bool,
    pub has_bundle_ident_system: bool,
    pub bundle_ident_system: StrRef,
    pub bundle_ident_value: StrRef,
    pub has_bundle_timestamp: bool,
    pub bundle_timestamp: StrRef,
    pub patient: Patient,
    pub generator: PulseGenerator,
    pub mri_safety: MriSafety,
    pub nleads: u8,
    pub leads: [CiedLead; MAX_LEADS],
    pub settings: ProgrammedSettings,
    pub interrogation: Interrogation,
    pub shlink: ShlInput,
}

impl CiedModel {
    pub fn new<M: Mem>(m: &mut M) -> R<Self> {
        Ok(Self {
            text: Buf::new(m, 1024)?,
            codings: Av::empty(),
            has_bundle_ident: false,
            has_bundle_ident_system: false,
            bundle_ident_system: StrRef::EMPTY,
            bundle_ident_value: StrRef::EMPTY,
            has_bundle_timestamp: false,
            bundle_timestamp: StrRef::EMPTY,
            patient: Patient::default(),
            generator: PulseGenerator::default(),
            mri_safety: MriSafety::default(),
            nleads: 0,
            leads: [CiedLead::default(); MAX_LEADS],
            settings: ProgrammedSettings::default(),
            interrogation: Interrogation::default(),
            shlink: ShlInput::default(),
        })
    }

    pub fn mfr_slice(&self, code: u8, custom: StrRef) -> &[u8] {
        if let Some(&known) = KNOWN_MANUFACTURERS.get(code as usize) {
            known
        } else {
            self.text.slice_ref(custom)
        }
    }
}

pub fn validate_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() {
        return Err(malformed("text field must not be empty"));
    }
    if s.len() > max_len {
        return Err(limit("text field exceeds maximum UTF-8 byte length"));
    }
    if !is_valid_utf8(s) {
        return Err(malformed("text field is not valid UTF-8"));
    }
    for &b in s {
        if b < 0x20 || b == 0x7f {
            return Err(malformed("text field contains disallowed ASCII control character"));
        }
    }
    Ok(())
}

pub fn lookup_manufacturer(s: &[u8]) -> Option<u8> {
    for (i, &known) in KNOWN_MANUFACTURERS.iter().enumerate() {
        if s == known {
            return Some(i as u8);
        }
    }
    None
}

fn parse_u32_digits(s: &[u8]) -> Option<u32> {
    if s.is_empty() {
        return None;
    }
    let mut v = 0u32;
    for &c in s {
        if !c.is_ascii_digit() {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(v)
}

/// Strictly parse an ISO 8601 date `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
pub fn parse_iso_date_days(s: &[u8]) -> R<u32> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return Err(malformed("expected YYYY-MM-DD date"));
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
        return Err(malformed("calendar date out of range (1900-01-01..=2155-12-31)"));
    }
    let rel = days_from_civil(y as i32, mo, d) - EPOCH_1900_DAYS;
    if rel < 0 || rel > MAX_DATE_DAYS as i64 {
        return Err(malformed("date out of range"));
    }
    Ok(rel as u32)
}

/// Strictly validate a FHIR R4 `instant`: `YYYY-MM-DDTHH:MM:SS(.frac)?(Z|[+-]HH:MM)`.
pub fn validate_fhir_instant(s: &[u8]) -> R<()> {
    validate_text(s, MAX_TIMESTAMP_LEN)?;
    if s.len() < 20 || at(s, 4) != b'-' || at(s, 7) != b'-' || at(s, 10) != b'T' || at(s, 13) != b':' || at(s, 16) != b':' {
        return Err(malformed("invalid FHIR instant format"));
    }
    let y = s.get(0..4).and_then(parse_u32_digits).ok_or(malformed("invalid instant year"))?;
    let mo = s.get(5..7).and_then(parse_u32_digits).ok_or(malformed("invalid instant month"))?;
    let d = s.get(8..10).and_then(parse_u32_digits).ok_or(malformed("invalid instant day"))?;
    let hh = s.get(11..13).and_then(parse_u32_digits).ok_or(malformed("invalid instant hour"))?;
    let mm = s.get(14..16).and_then(parse_u32_digits).ok_or(malformed("invalid instant minute"))?;
    let ss = s.get(17..19).and_then(parse_u32_digits).ok_or(malformed("invalid instant second"))?;
    if !(1900..=2155).contains(&y)
        || !(1..=12).contains(&mo)
        || d < 1
        || d > days_in_month(y, mo)
        || hh > 23
        || mm > 59
        || ss > 59
    {
        return Err(malformed("invalid FHIR instant calendar/time value"));
    }
    let mut p = 19usize;
    if p < s.len() && at(s, p) == b'.' {
        p += 1;
        let fstart = p;
        while p < s.len() && at(s, p).is_ascii_digit() {
            p += 1;
        }
        if p == fstart || p - fstart > 9 {
            return Err(malformed("invalid FHIR instant fractional seconds"));
        }
    }
    if p >= s.len() {
        return Err(malformed("FHIR instant requires timezone"));
    }
    let tz = at(s, p);
    if tz == b'Z' {
        if p + 1 != s.len() {
            return Err(malformed("trailing bytes after Z in FHIR instant"));
        }
        return Ok(());
    }
    if (tz == b'+' || tz == b'-') && p + 6 == s.len() && at(s, p + 3) == b':' {
        let tzh = s.get(p + 1..p + 3).and_then(parse_u32_digits).ok_or(malformed("invalid tz hour"))?;
        let tzm = s.get(p + 4..p + 6).and_then(parse_u32_digits).ok_or(malformed("invalid tz min"))?;
        if tzh > 14 || tzm > 59 || (tzh == 14 && tzm > 0) || (tz == b'-' && tzh == 0 && tzm == 0) {
            return Err(malformed("FHIR instant timezone out of range"));
        }
        return Ok(());
    }
    Err(malformed("invalid timezone in FHIR instant"))
}

/// Format days since `1900-01-01` as `YYYY-MM-DD` directly into `out`.
pub fn write_iso_date_days<M: Mem>(m: &mut M, out: &mut Buf, days: u32) {
    let (y, mo, d) = civil_from_days(EPOCH_1900_DAYS + days as i64);
    if out.u_pad4(m, y as u32).is_err() {
        out.oom = true;
    }
    out.wb(m, b'-');
    if out.u_pad2(m, mo).is_err() {
        out.oom = true;
    }
    out.wb(m, b'-');
    if out.u_pad2(m, d).is_err() {
        out.oom = true;
    }
}

/// Format an integer representing tenths (`v / 10`) in exact minimal decimal JSON (zero floats).
pub fn write_tenths<M: Mem>(m: &mut M, out: &mut Buf, tenths: u32) {
    let whole = tenths / 10;
    let frac = tenths % 10;
    out.wu(m, whole as u64);
    if frac != 0 {
        out.wb(m, b'.');
        out.wb(m, b'0' + frac as u8);
    }
}

/// Parse an exact zero-float `Decimal` with at most 1 fractional digit into tenths in `[min_tenths, max_tenths]`.
pub fn decimal_to_tenths(dec: Decimal, min_tenths: u32, max_tenths: u32) -> R<u32> {
    let d = dec.normalize();
    if d.neg {
        return Err(malformed("negative quantity value not allowed"));
    }
    let tenths: u64 = match d.scale {
        0 => d.mantissa.checked_mul(10).ok_or(malformed("quantity overflow"))?,
        1 => d.mantissa,
        _ => return Err(malformed("quantity exceeds 0.1 resolution")),
    };
    if tenths < min_tenths as u64 || tenths > max_tenths as u64 {
        return Err(malformed("quantity value out of allowed range"));
    }
    Ok(tenths as u32)
}

/// Parse an exact zero-float non-negative integer `Decimal` in `[min, max]`.
pub fn decimal_to_int(dec: Decimal, min: u32, max: u32) -> R<u32> {
    let d = dec.normalize();
    if d.neg || d.scale != 0 {
        return Err(malformed("expected non-negative integer quantity value"));
    }
    if d.mantissa < min as u64 || d.mantissa > max as u64 {
        return Err(malformed("integer quantity value out of allowed range"));
    }
    Ok(d.mantissa as u32)
}
