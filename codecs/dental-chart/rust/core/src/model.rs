//! In-memory DentalChart model, canonical ordering helpers, and deterministic
//! pure-integer periodontal summary computation.

use crate::util::*;
use core::cmp::Ordering;
use shc2_codec_kit::shlink::ShlInput;

pub const MAX_FAMILY: usize = 64;
pub const MAX_GIVEN_COUNT: usize = 4;
pub const MAX_GIVEN_LEN: usize = 48;
pub const MAX_PROVIDER: usize = 80;
pub const MAX_NOTE: usize = 128;
pub const MAX_RESTORATIONS: usize = 6;

pub const MAX_CC_CODINGS: usize = 4;
pub const MAX_CUSTOM_SURFACES: usize = 4;
pub const MAX_CC_SYSTEM_LEN: usize = 128;
pub const MAX_CC_CODE_LEN: usize = 64;
pub const MAX_CC_DISPLAY_LEN: usize = 128;
pub const MAX_CC_TEXT_LEN: usize = 240;
pub const MAX_SAFE_INT: u64 = 9_007_199_254_740_991;

/// Tooth status code:
/// 0 = omitted (not charted), 1 = present, 2 = missing, 3 = implant, 4 = unerupted, 5 = root-tip,
/// 6 = CodeableConcept escape.
pub const ST_OMITTED: u8 = 0;
pub const ST_PRESENT: u8 = 1;
pub const ST_MISSING: u8 = 2;
pub const ST_IMPLANT: u8 = 3;
pub const ST_UNERUPTED: u8 = 4;
pub const ST_ROOT_TIP: u8 = 5;
pub const ST_CUSTOM: u8 = 6;

/// Restorative kind code (0..=7):
/// 0=amalgam, 1=composite, 2=crown, 3=veneer, 4=pontic, 5=root-canal, 6=sealant,
/// 7 = CodeableConcept escape (2^3 - 1 sentinel).
pub const RK_AMALGAM: u8 = 0;
pub const RK_COMPOSITE: u8 = 1;
pub const RK_CROWN: u8 = 2;
pub const RK_VENEER: u8 = 3;
pub const RK_PONTIC: u8 = 4;
pub const RK_ROOT_CANAL: u8 = 5;
pub const RK_SEALANT: u8 = 6;
pub const RK_CUSTOM: u8 = 7;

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

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct SurfaceSet {
    /// 8-bit built-in surface mask:
    /// bit0=M, bit1=O, bit2=D, bit3=B, bit4=L, bit5=I, bit6=F, bit7=R.
    pub mask: u8,
    /// Range into `Chart.custom_ccs` for custom `CodeableConcept` surface escapes (0..=4).
    pub custom_start: u16,
    pub custom_len: u8,
}
impl Pod for SurfaceSet {}

impl SurfaceSet {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.mask == 0 && self.custom_len == 0
    }

    #[inline]
    pub fn is_extended(&self) -> bool {
        (self.mask & 0xE0) != 0 || self.custom_len > 0
    }
}

#[derive(Clone, Copy, Default)]
pub struct Restoration {
    pub kind: u8,
    pub kind_cc: CustomCc,
    pub surfaces: SurfaceSet,
}

#[derive(Clone, Copy, Default)]
pub struct Tooth {
    pub status: u8,
    pub status_cc: CustomCc,
    pub has_probing: bool,
    pub probing: [u8; 6], // 0..=15
    pub has_margin: bool,
    pub margin: [i8; 6], // -10..=+10
    pub has_bop: bool,
    pub bop_mask: u8, // bit 0..5 for MB, B, DB, ML, L, DL
    /// 0 = omitted, 1..=4 = grade 0..=3.
    pub mobility: u8,
    /// 0 = omitted, 1..=4 = grade 0..=3.
    pub furcation: u8,
    pub caries: SurfaceSet,
    pub rest_count: u8,
    pub restorations: [Restoration; MAX_RESTORATIONS],
}

pub struct Chart {
    pub text: Buf,
    pub codings: Av<Coding>,
    pub custom_ccs: Av<CustomCc>,
    pub has_clinical: bool,
    pub family: StrRef,
    pub given: [StrRef; MAX_GIVEN_COUNT],
    pub given_count: u8,
    pub has_birth_date: bool,
    pub birth_date_days: u32, // days since 1900-01-01 (0..=73049)
    pub provider: StrRef,
    pub exam_date_days: u16, // days since 2000-01-01 (0..=36524)
    pub note: StrRef,
    pub teeth: [Tooth; 32],
    pub shlink: ShlInput,
}

impl Chart {
    pub fn new<M: Mem>(m: &mut M) -> R<Self> {
        Ok(Self {
            text: Buf::new(m, 512)?,
            codings: Av::empty(),
            custom_ccs: Av::empty(),
            has_clinical: false,
            family: StrRef::EMPTY,
            given: [StrRef::EMPTY; MAX_GIVEN_COUNT],
            given_count: 0,
            has_birth_date: false,
            birth_date_days: 0,
            provider: StrRef::EMPTY,
            exam_date_days: 0,
            note: StrRef::EMPTY,
            teeth: [Tooth::default(); 32],
            shlink: ShlInput::default(),
        })
    }
}

/// Pure-integer periodontal & caries summary computed deterministically from `Chart.teeth`.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct PerioSummary {
    pub teeth_present: u64,
    pub teeth_missing: u64,
    pub teeth_implants: u64,
    pub sites_probed: u64,
    pub bop_tenths: u64,
    pub sites_ge4: u64,
    pub sites_ge6: u64,
    pub max_depth: u64,
    pub active_caries_teeth: u64,
}

pub fn compute_summary(c: &Chart) -> PerioSummary {
    let mut s = PerioSummary::default();
    let mut bop_sites = 0u64;
    let mut bop_eval = 0u64;

    for i in 0..32 {
        let t = at(&c.teeth, i);
        match t.status {
            ST_PRESENT => s.teeth_present += 1,
            ST_MISSING => s.teeth_missing += 1,
            ST_IMPLANT => s.teeth_implants += 1,
            _ => {}
        }
        if t.has_probing {
            for k in 0..6 {
                let mm = at(&t.probing, k) as u64;
                s.sites_probed += 1;
                if mm >= 4 {
                    s.sites_ge4 += 1;
                }
                if mm >= 6 {
                    s.sites_ge6 += 1;
                }
                if mm > s.max_depth {
                    s.max_depth = mm;
                }
            }
        }
        if t.has_bop {
            bop_eval += 6;
            for k in 0..6 {
                if ((t.bop_mask >> k) & 1) != 0 {
                    bop_sites += 1;
                }
            }
        }
        if !t.caries.is_empty() {
            s.active_caries_teeth += 1;
        }
    }

    s.bop_tenths = if bop_eval > 0 {
        (bop_sites * 1000 + bop_eval / 2) / bop_eval
    } else {
        0
    };
    s
}

fn opt_bytes_cmp(a_has: bool, a: &[u8], b_has: bool, b: &[u8]) -> Ordering {
    match a_has.cmp(&b_has) {
        Ordering::Equal => {
            if a_has {
                a.cmp(b)
            } else {
                Ordering::Equal
            }
        }
        ord => ord,
    }
}

pub fn cc_cmp(text: &Buf, codings: &Av<Coding>, a: CustomCc, b: CustomCc) -> Ordering {
    match a.coding_len.cmp(&b.coding_len) {
        Ordering::Equal => {}
        ord => return ord,
    }
    let n = a.coding_len as usize;
    let sa = a.coding_start as usize;
    let sb = b.coding_start as usize;
    for i in 0..n {
        let ca = codings.get(sa + i);
        let cb = codings.get(sb + i);
        let o = opt_bytes_cmp(
            ca.has_system,
            text.slice_ref(ca.system),
            cb.has_system,
            text.slice_ref(cb.system),
        );
        if o != Ordering::Equal {
            return o;
        }
        let o = opt_bytes_cmp(
            ca.has_code,
            text.slice_ref(ca.code),
            cb.has_code,
            text.slice_ref(cb.code),
        );
        if o != Ordering::Equal {
            return o;
        }
        let o = opt_bytes_cmp(
            ca.has_display,
            text.slice_ref(ca.display),
            cb.has_display,
            text.slice_ref(cb.display),
        );
        if o != Ordering::Equal {
            return o;
        }
    }
    opt_bytes_cmp(
        a.has_text,
        text.slice_ref(a.text),
        b.has_text,
        text.slice_ref(b.text),
    )
}

pub fn surf_set_cmp(
    text: &Buf,
    codings: &Av<Coding>,
    custom_ccs: &Av<CustomCc>,
    a: SurfaceSet,
    b: SurfaceSet,
) -> Ordering {
    match a.mask.cmp(&b.mask) {
        Ordering::Equal => {}
        ord => return ord,
    }
    match a.custom_len.cmp(&b.custom_len) {
        Ordering::Equal => {}
        ord => return ord,
    }
    let n = a.custom_len as usize;
    let sa = a.custom_start as usize;
    let sb = b.custom_start as usize;
    for i in 0..n {
        let o = cc_cmp(text, codings, custom_ccs.get(sa + i), custom_ccs.get(sb + i));
        if o != Ordering::Equal {
            return o;
        }
    }
    Ordering::Equal
}

pub fn rest_cmp(
    text: &Buf,
    codings: &Av<Coding>,
    custom_ccs: &Av<CustomCc>,
    a: Restoration,
    b: Restoration,
) -> Ordering {
    match a.kind.cmp(&b.kind) {
        Ordering::Equal => {}
        ord => return ord,
    }
    if a.kind == RK_CUSTOM {
        let o = cc_cmp(text, codings, a.kind_cc, b.kind_cc);
        if o != Ordering::Equal {
            return o;
        }
    }
    surf_set_cmp(text, codings, custom_ccs, a.surfaces, b.surfaces)
}

pub fn sort_restorations(
    t: &mut Tooth,
    text: &Buf,
    codings: &Av<Coding>,
    custom_ccs: &Av<CustomCc>,
) {
    let n = (t.rest_count as usize).min(MAX_RESTORATIONS);
    let mut i = 1usize;
    while i < n {
        let key = at(&t.restorations, i);
        let mut j = i;
        while j > 0 {
            let prev = at(&t.restorations, j - 1);
            if rest_cmp(text, codings, custom_ccs, key, prev) == Ordering::Less {
                put(&mut t.restorations, j, prev);
                j -= 1;
            } else {
                break;
            }
        }
        put(&mut t.restorations, j, key);
        i += 1;
    }
}
