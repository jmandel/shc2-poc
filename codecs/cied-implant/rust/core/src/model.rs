//! Domain structs, enums, bounds, calendar math, and zero-float helpers for `cied-implant`.

use shc2_codec_kit::{
    at, civil_from_days, days_from_civil, days_in_month, is_valid_utf8, limit, malformed, Buf,
    Mem, ShlInput, StrRef, R,
};

pub const MAX_GIVEN: usize = 4;
pub const MAX_LEADS: usize = 6;
pub const MAX_LEAD_MEASUREMENTS: usize = 6;

pub const MAX_NAME_LEN: usize = 64;
pub const MAX_MFR_LEN: usize = 64;
pub const MAX_MODEL_LEN: usize = 64;
pub const MAX_SERIAL_LEN: usize = 48;
pub const MAX_UDI_DI_LEN: usize = 48;
pub const MAX_UDI_HR_LEN: usize = 128;
pub const MAX_CENTER_LEN: usize = 96;
pub const MAX_PHONE_LEN: usize = 32;
pub const MAX_NOTE_LEN: usize = 160;

pub const EPOCH_1900_DAYS: i64 = days_from_civil(1900, 1, 1);
pub const MAX_DATE_DAYS: u32 = 93_501; // 2155-12-31

pub const MFR_CUSTOM: u8 = 5;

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
pub struct Patient {
    pub family: StrRef,
    pub ngiven: u8,
    pub given: [StrRef; MAX_GIVEN],
    pub birth_days: u32,
    /// 0 = omitted, 1 = male, 2 = female, 3 = other, 4 = unknown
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
    /// 0=pacemaker, 1=icd, 2=crt-d, 3=crt-p, 4=leadless-pacemaker, 5=s-icd, 6=ilr
    pub device_type: u8,
    /// 0..=4 known enum, 5 = custom (stored in `mfr_custom`)
    pub mfr_code: u8,
    pub mfr_custom: StrRef,
    pub model: StrRef,
    pub serial_number: StrRef,
    pub has_udi_di: bool,
    pub udi_di: StrRef,
    pub has_udi_hr: bool,
    pub udi_hr: StrRef,
    pub implant_days: u32,
    /// 0=left-pectoral, 1=right-pectoral, 2=abdominal, 3=left-midaxillary, 4=intracardiac-rv
    pub implant_site: u8,
    pub has_center: bool,
    pub implanting_center: StrRef,
    pub ep: Electrophysiologist,
}

#[derive(Clone, Copy, Default)]
pub struct MriSafety {
    /// 0=conditional, 1=unsafe, 2=unknown
    pub status: u8,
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
    /// 0=ra, 1=rv, 2=lv-cs, 3=his-bundle, 4=lbbap, 5=subcutaneous
    pub chamber: u8,
    /// 0=pacing-sensing, 1=defibrillation, 2=sensing-only
    pub function: u8,
    /// 0=active, 1=abandoned, 2=capped, 3=extracted
    pub status: u8,
    /// 0..=4 known enum, 5 = custom
    pub mfr_code: u8,
    pub mfr_custom: StrRef,
    pub model: StrRef,
    pub serial_number: StrRef,
    pub implant_days: u32,
    /// 0=omitted, 1=bipolar, 2=unipolar, 3=integrated-bipolar
    pub polarity: u8,
}

#[derive(Clone, Copy, Default)]
pub struct ProgrammedSettings {
    pub present: bool,
    /// 0=DDD, 1=DDDR, 2=VVI, 3=VVIR, 4=AAI, 5=AAIR, 6=DDI, 7=VOO, 8=DOO, 9=ODO, 10=CRT-DDD, 11=CRT-DDDR
    pub pacing_mode: u8,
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
    /// 0=omitted, 1=async-pacing, 2=tachy-inhibit, 3=monitor-only
    pub magnet_response: u8,
    /// TriBool
    pub pacemaker_dependent: u8,
}

#[derive(Clone, Copy, Default)]
pub struct LeadMeasurement {
    /// 0=ra, 1=rv, 2=lv-cs, 3=his-bundle, 4=lbbap, 5=subcutaneous
    pub chamber: u8,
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
    /// 0=ok, 1=eri, 2=eol
    pub battery_status: u8,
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
