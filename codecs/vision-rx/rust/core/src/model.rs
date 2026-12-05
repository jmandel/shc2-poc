//! Fixed-size `#![no_std]` data model for `VisionRx` (zero heap allocation, zero floats).

use crate::util::*;

#[derive(Clone, Copy)]
pub struct StrBuf<const N: usize> {
    pub bytes: [u8; N],
    pub len: u8,
}

impl<const N: usize> StrBuf<N> {
    pub const fn empty() -> Self {
        Self { bytes: [0u8; N], len: 0 }
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn as_slice(&self) -> &[u8] {
        self.bytes.get(..self.len as usize).unwrap_or(&[])
    }

    pub fn set(&mut self, src: &[u8]) -> R<()> {
        validate_text(src, N)?;
        for (i, &b) in src.iter().enumerate() {
            put(&mut self.bytes, i, b);
        }
        self.len = src.len() as u8;
        Ok(())
    }

    pub fn eq_buf(&self, other: &Self) -> bool {
        self.as_slice() == other.as_slice()
    }
}

#[derive(Clone, Copy)]
pub struct Prism {
    /// Quarter-diopters 1..=80 (representing 0.25..=20.00).
    pub amount_q: u8,
    /// 0=up, 1=down, 2=in, 3=out.
    pub base: u8,
}

impl Prism {
    pub const fn empty() -> Self {
        Self { amount_q: 0, base: 0 }
    }
}

#[derive(Clone, Copy)]
pub struct LensDuration {
    /// 1..=365
    pub value: u16,
    /// 0="d", 1="wk", 2="mo"
    pub unit: u8,
}

impl LensDuration {
    pub const fn empty() -> Self {
        Self { value: 0, unit: 0 }
    }
}

#[derive(Clone, Copy)]
pub struct LensSpec {
    /// 0="lens", 1="contact"
    pub product: u8,
    /// 0="right", 1="left"
    pub eye: u8,

    pub has_sphere: bool,
    /// Quarter-diopters -100..=100 (-25.00..=+25.00)
    pub sphere_q: i16,

    pub has_cylinder: bool,
    /// Quarter-diopters -48..=48 (-12.00..=+12.00)
    pub cylinder_q: i16,

    pub has_axis: bool,
    /// 1..=180
    pub axis: u8,

    pub has_add: bool,
    /// Quarter-diopters 1..=20 (+0.25..=+5.00)
    pub add_q: u8,

    pub nprism: u8,
    pub prism: [Prism; 2],

    pub has_power: bool,
    /// Quarter-diopters -100..=100 (-25.00..=+25.00)
    pub power_q: i16,

    pub has_back_curve: bool,
    /// Hundredths of mm: 600..=1100 (6.00..=11.00)
    pub back_curve_c: u16,

    pub has_diameter: bool,
    /// Tenths of mm: 80..=180 (8.0..=18.0)
    pub diameter_t: u8,

    pub has_duration: bool,
    pub duration: LensDuration,

    pub color: StrBuf<32>,
    pub brand: StrBuf<64>,
    pub note: StrBuf<128>,
}

impl LensSpec {
    pub const fn empty() -> Self {
        Self {
            product: 0,
            eye: 0,
            has_sphere: false,
            sphere_q: 0,
            has_cylinder: false,
            cylinder_q: 0,
            has_axis: false,
            axis: 0,
            has_add: false,
            add_q: 0,
            nprism: 0,
            prism: [Prism::empty(); 2],
            has_power: false,
            power_q: 0,
            has_back_curve: false,
            back_curve_c: 0,
            has_diameter: false,
            diameter_t: 0,
            has_duration: false,
            duration: LensDuration::empty(),
            color: StrBuf::empty(),
            brand: StrBuf::empty(),
            note: StrBuf::empty(),
        }
    }
}

#[derive(Clone, Copy)]
pub struct VisionPatient {
    pub family: StrBuf<64>,
    pub ngiven: u8,
    pub given: [StrBuf<64>; 4],
    pub has_birth_date: bool,
    pub birth_days: u32,
}

impl VisionPatient {
    pub const fn empty() -> Self {
        Self {
            family: StrBuf::empty(),
            ngiven: 0,
            given: [StrBuf::empty(); 4],
            has_birth_date: false,
            birth_days: 0,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.family.is_empty() && self.ngiven == 0 && !self.has_birth_date
    }
}

#[derive(Clone, Copy)]
pub struct VisionPrescriber {
    pub family: StrBuf<64>,
    pub ngiven: u8,
    pub given: [StrBuf<64>; 4],
    pub qualification: StrBuf<32>,
    pub has_npi: bool,
    /// 0..=9_999_999_999
    pub npi: u64,
}

impl VisionPrescriber {
    pub const fn empty() -> Self {
        Self {
            family: StrBuf::empty(),
            ngiven: 0,
            given: [StrBuf::empty(); 4],
            qualification: StrBuf::empty(),
            has_npi: false,
            npi: 0,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.family.is_empty() && self.ngiven == 0 && self.qualification.is_empty() && !self.has_npi
    }
}

#[derive(Clone, Copy)]
pub struct VisionRx {
    pub patient: VisionPatient,
    pub has_prescriber: bool,
    pub prescriber: VisionPrescriber,
    pub date_written_days: u32,
    pub has_expires: bool,
    /// Offset days after date_written: 1..=4095
    pub expires_offset: u16,

    pub has_pd: bool,
    /// Half-mm: 90..=160 (45.0..=80.0)
    pub pd_h: u8,
    pub has_pd_right: bool,
    /// Half-mm: 40..=90 (20.0..=45.0)
    pub pd_right_h: u8,
    pub has_pd_left: bool,
    /// Half-mm: 40..=90 (20.0..=45.0)
    pub pd_left_h: u8,

    pub nspecs: u8,
    pub specs: [LensSpec; 4],
}

impl VisionRx {
    pub const fn empty() -> Self {
        Self {
            patient: VisionPatient::empty(),
            has_prescriber: false,
            prescriber: VisionPrescriber::empty(),
            date_written_days: 0,
            has_expires: false,
            expires_offset: 0,
            has_pd: false,
            pd_h: 0,
            has_pd_right: false,
            pd_right_h: 0,
            has_pd_left: false,
            pd_left_h: 0,
            nspecs: 0,
            specs: [LensSpec::empty(); 4],
        }
    }

    pub fn has_any_pd(&self) -> bool {
        self.has_pd || self.has_pd_right || self.has_pd_left
    }
}
