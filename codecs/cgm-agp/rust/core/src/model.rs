//! In-memory CGM record model and constants.

use crate::util::Av;

pub const MAX_READINGS: usize = 16_384;
pub const MIN_MGDL: u16 = 20;
pub const MAX_MGDL: u16 = 600;
pub const MIN_INTERVAL_MIN: u8 = 1;
pub const MAX_INTERVAL_MIN: u8 = 60;
pub const MAX_NAME_LEN: usize = 64;
pub const MAX_GIVEN: usize = 4;
pub const MAX_DEVICE_NAME_LEN: usize = 80;
pub const MAX_SERIAL_LEN: usize = 64;
pub const BIRTH_DATE_NONE: u32 = u32::MAX;

pub struct Record {
    pub has_patient: bool,
    pub pat_family: &'static [u8],
    pub pat_given: [&'static [u8]; MAX_GIVEN],
    pub pat_ngiven: usize,
    pub pat_birth_day: u32, // days since 1900-01-01, or BIRTH_DATE_NONE

    pub has_device: bool,
    pub dev_name: &'static [u8],
    pub dev_serial: &'static [u8],

    pub utc_offset_min: i16, // -720..=+840
    pub second_prec: bool,   // false = minute, true = second
    pub nominal_interval_min: u8,

    /// Local ticks since 1970-01-01 (minutes if !second_prec, seconds if second_prec).
    pub times: Av<u32>,
    /// Exact integer glucose readings in mg/dL (20..=600).
    pub values: Av<u16>,
}

impl Record {
    pub fn empty() -> Self {
        Self {
            has_patient: false,
            pat_family: &[],
            pat_given: [&[]; MAX_GIVEN],
            pat_ngiven: 0,
            pat_birth_day: BIRTH_DATE_NONE,
            has_device: false,
            dev_name: &[],
            dev_serial: &[],
            utc_offset_min: 0,
            second_prec: false,
            nominal_interval_min: 5,
            times: Av::empty(),
            values: Av::empty(),
        }
    }

    pub fn nominal_step(&self) -> u32 {
        if self.second_prec {
            (self.nominal_interval_min as u32) * 60
        } else {
            self.nominal_interval_min as u32
        }
    }
}
