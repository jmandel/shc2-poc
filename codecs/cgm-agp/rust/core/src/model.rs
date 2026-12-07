//! In-memory CGM record model and constants.

use crate::util::Av;

pub const MAX_READINGS: usize = 16_384;
pub const MIN_MGDL: u16 = 20;
pub const MAX_MGDL: u16 = 600;
pub const MIN_MEAN_TENTHS: u16 = 200;  // 20.0 mg/dL
pub const MAX_MEAN_TENTHS: u16 = 6000; // 600.0 mg/dL
pub const MAX_PCT_TENTHS: u16 = 1000;  // 100.0 %
pub const MAX_CV_TENTHS: u16 = 2000;   // 200.0 %
pub const MAX_DAYS_OF_WEAR: u16 = 3660;
pub const MIN_INTERVAL_MIN: u8 = 1;
pub const MAX_INTERVAL_MIN: u8 = 60;
pub const MAX_ID_LEN: usize = 256;
pub const MAX_TIMESTAMP_LEN: usize = 64;
pub const MAX_NAME_LEN: usize = 64;
pub const MAX_GIVEN: usize = 4;
pub const MAX_DEVICE_NAME_LEN: usize = 80;
pub const MAX_DEVICE_META_LEN: usize = 64;
pub const MAX_UDI_LEN: usize = 128;
pub const BIRTH_DATE_NONE: u32 = u32::MAX;
pub const MAX_SHL_URL: usize = 512;
pub const MAX_SHL_KEY: usize = 64;
pub const MAX_SHL_FLAG: usize = 16;
pub const MAX_SHL_LABEL: usize = 80;

pub const GENDER_NONE: u8 = 0;
pub const GENDER_MALE: u8 = 1;
pub const GENDER_FEMALE: u8 = 2;
pub const GENDER_OTHER: u8 = 3;
pub const GENDER_UNKNOWN: u8 = 4;

#[derive(Clone, Copy)]
pub struct ShLink {
    pub url: &'static [u8],
    pub key: &'static [u8],
    pub exp: Option<u64>,
    pub flag: Option<&'static [u8]>,
    pub label: Option<&'static [u8]>,
}

/// Wire-encoded ATTD 7-metric summary payload used when `summary_only` mode (`0` raw readings) is active.
#[derive(Clone, Copy, Default)]
pub struct ExplicitSummary {
    /// Local ticks since 1970-01-01 (minutes if `!second_prec`, seconds if `second_prec`).
    pub start_tick: u32,
    pub end_tick: u32,
    pub mean_tenths: u16,
    pub very_low_tenths: u16,
    pub low_tenths: u16,
    pub target_tenths: u16,
    pub high_tenths: u16,
    pub very_high_tenths: u16,
    pub gmi_tenths: u16,
    pub cv_tenths: u16,
    pub days_of_wear: u16,
    pub active_tenths: u16,
}

pub struct Record {
    pub bundle_id_sys: &'static [u8],
    pub bundle_id_val: &'static [u8],
    pub bundle_timestamp: &'static [u8],

    pub has_patient: bool,
    pub pat_id_sys: &'static [u8],
    pub pat_id_val: &'static [u8],
    pub pat_family: &'static [u8],
    pub pat_given: [&'static [u8]; MAX_GIVEN],
    pub pat_ngiven: usize,
    pub pat_gender: u8,     // 0=none, 1=male, 2=female, 3=other, 4=unknown
    pub pat_birth_day: u32, // days since 1900-01-01, or BIRTH_DATE_NONE

    pub has_device: bool,
    pub dev_id_sys: &'static [u8],
    pub dev_id_val: &'static [u8],
    pub dev_udi_di: &'static [u8],
    pub dev_udi_hrf: &'static [u8],
    pub dev_manufacturer: &'static [u8],
    pub dev_serial: &'static [u8],
    pub dev_model: &'static [u8],
    pub dev_name: &'static [u8],

    pub shlink: Option<ShLink>,

    pub utc_offset_min: i16, // -720..=+840
    pub second_prec: bool,   // false = minute, true = second
    pub nominal_interval_min: u8,

    /// Local ticks since 1970-01-01 (minutes if !second_prec, seconds if second_prec).
    pub times: Av<u32>,
    /// Exact integer glucose readings in mg/dL (20..=600).
    pub values: Av<u16>,
    /// Present iff summary-only wire mode is active (`values.n == 0`).
    pub summary_only: Option<ExplicitSummary>,
}

impl Record {
    pub fn empty() -> Self {
        Self {
            bundle_id_sys: &[],
            bundle_id_val: &[],
            bundle_timestamp: &[],
            has_patient: false,
            pat_id_sys: &[],
            pat_id_val: &[],
            pat_family: &[],
            pat_given: [&[]; MAX_GIVEN],
            pat_ngiven: 0,
            pat_gender: GENDER_NONE,
            pat_birth_day: BIRTH_DATE_NONE,
            has_device: false,
            dev_id_sys: &[],
            dev_id_val: &[],
            dev_udi_di: &[],
            dev_udi_hrf: &[],
            dev_manufacturer: &[],
            dev_serial: &[],
            dev_model: &[],
            dev_name: &[],
            shlink: None,
            utc_offset_min: 0,
            second_prec: false,
            nominal_interval_min: 5,
            times: Av::empty(),
            values: Av::empty(),
            summary_only: None,
        }
    }

    pub fn has_bundle_meta(&self) -> bool {
        !self.bundle_id_val.is_empty() || !self.bundle_timestamp.is_empty()
    }

    pub fn nominal_step(&self) -> u32 {
        if self.second_prec {
            (self.nominal_interval_min as u32) * 60
        } else {
            self.nominal_interval_min as u32
        }
    }
}
