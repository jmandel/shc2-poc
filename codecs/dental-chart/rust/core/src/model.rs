//! In-memory DentalChart model and strict zero-panic JSON parser for shc_encode.

use crate::util::*;
use core::cmp::Ordering;
use shc2_codec_kit::json::JsonReader;
use shc2_codec_kit::shlink::{
    parse_shlink_json, ShlInput, MAX_SHL_FLAG_LEN, MAX_SHL_LABEL_LEN, MAX_SHL_URL_LEN,
};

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

// --- Strict zero-panic JSON parser using shc2_codec_kit::JsonReader ---

fn mark_seen(seen: &mut u32, bit: u32) -> R<()> {
    if (*seen & bit) != 0 {
        return Err(malformed("duplicate JSON field"));
    }
    *seen |= bit;
    Ok(())
}

fn parse_text_field<M: Mem>(
    jr: &mut JsonReader<'_>,
    m: &mut M,
    buf: &mut Buf,
    max_len: usize,
    strict: bool,
) -> R<StrRef> {
    let s = jr.parse_str(m, buf, max_len + 1).map_err(|e| {
        if e.st == St::Limit {
            malformed("string exceeds field length limit")
        } else {
            e
        }
    })?;
    let slice = buf.slice_ref(s);
    if slice.is_empty() || slice.len() > max_len {
        return Err(malformed("string length out of bounds"));
    }
    if strict {
        if !is_valid_strict_text(slice, max_len) {
            return Err(malformed("invalid UTF-8 or control char in string"));
        }
    } else if !is_valid_text(slice) {
        return Err(malformed("invalid UTF-8 or control char in string"));
    }
    Ok(s)
}

fn parse_i32_exact(jr: &mut JsonReader<'_>) -> R<i32> {
    let neg = if jr.peek() == Some(b'-') {
        jr.expect(b'-')?;
        true
    } else {
        false
    };
    let v = jr.parse_u64()?;
    if neg && v == 0 {
        return Err(malformed("negative zero not allowed"));
    }
    if v > i32::MAX as u64 {
        return Err(malformed("integer overflow"));
    }
    Ok(if neg { -(v as i32) } else { v as i32 })
}

fn parse_coding<M: Mem>(jr: &mut JsonReader<'_>, m: &mut M, buf: &mut Buf) -> R<Coding> {
    let mut c = Coding::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"system" {
            mark_seen(&mut seen, 1)?;
            c.system = parse_text_field(r, m, buf, MAX_CC_SYSTEM_LEN, true)?;
            c.has_system = true;
        } else if key == b"code" {
            mark_seen(&mut seen, 2)?;
            c.code = parse_text_field(r, m, buf, MAX_CC_CODE_LEN, true)?;
            c.has_code = true;
        } else if key == b"display" {
            mark_seen(&mut seen, 4)?;
            c.display = parse_text_field(r, m, buf, MAX_CC_DISPLAY_LEN, true)?;
            c.has_display = true;
        } else {
            return Err(malformed("unknown field in Coding"));
        }
        Ok(())
    })?;
    if !c.has_system && !c.has_code && !c.has_display {
        return Err(malformed("Coding requires at least one of system, code, or display"));
    }
    Ok(c)
}

#[inline(never)]
fn parse_cc<M: Mem>(
    jr: &mut JsonReader<'_>,
    m: &mut M,
    buf: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    let mut cc = CustomCc::default();
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"coding" {
            mark_seen(&mut seen, 1)?;
            if codings.n > u16::MAX as usize {
                return Err(limit("too many codings in card"));
            }
            cc.coding_start = codings.n as u16;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= MAX_CC_CODINGS {
                    return Err(limit("CodeableConcept.coding exceeds 4 entries"));
                }
                let c = parse_coding(ra, m, buf)?;
                codings.push(m, c)?;
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("CodeableConcept.coding must not be empty"));
            }
            cc.coding_len = count as u8;
        } else if key == b"text" {
            mark_seen(&mut seen, 2)?;
            cc.text = parse_text_field(r, m, buf, MAX_CC_TEXT_LEN, true)?;
            cc.has_text = true;
        } else {
            return Err(malformed("unknown field in CodeableConcept"));
        }
        Ok(())
    })?;
    if cc.coding_len == 0 && !cc.has_text {
        return Err(malformed("CodeableConcept requires non-empty coding or text"));
    }
    Ok(cc)
}

fn parse_surface_set<M: Mem>(
    jr: &mut JsonReader<'_>,
    m: &mut M,
    c: &mut Chart,
) -> R<SurfaceSet> {
    let mut set = SurfaceSet::default();
    if c.custom_ccs.n > u16::MAX as usize {
        return Err(limit("too many custom CodeableConcepts in card"));
    }
    set.custom_start = c.custom_ccs.n as u16;
    let mut total = 0usize;
    let mut custom_count = 0usize;
    let mut sb = [0u8; 8];
    jr.read_array(|ra| {
        match ra.peek() {
            Some(b'"') => {
                let s = ra.parse_key(&mut sb)?;
                let bit = match s {
                    b"M" => 1u8 << 0,
                    b"O" => 1u8 << 1,
                    b"D" => 1u8 << 2,
                    b"B" => 1u8 << 3,
                    b"L" => 1u8 << 4,
                    b"I" => 1u8 << 5,
                    b"F" => 1u8 << 6,
                    b"R" => 1u8 << 7,
                    _ => return Err(malformed("invalid tooth surface")),
                };
                if (set.mask & bit) != 0 {
                    return Err(malformed("duplicate tooth surface"));
                }
                set.mask |= bit;
            }
            Some(b'{') => {
                if custom_count >= MAX_CUSTOM_SURFACES {
                    return Err(limit("custom surfaces exceed 4 entries"));
                }
                let cc = parse_cc(ra, m, &mut c.text, &mut c.codings)?;
                c.custom_ccs.push(m, cc)?;
                custom_count += 1;
            }
            _ => return Err(malformed("expected surface code or CodeableConcept")),
        }
        total += 1;
        Ok(())
    })?;
    if total == 0 {
        return Err(malformed("surfaces array must not be empty"));
    }
    set.custom_len = custom_count as u8;
    Ok(set)
}

pub fn parse_model_json<M: Mem>(m: &mut M, inp: &[u8]) -> R<Chart> {
    let mut jr = JsonReader::new(inp);
    let mut c = Chart::new(m)?;
    let mut seen = 0u32;
    let mut tmp = Buf::new(m, 32)?;

    jr.read_object(|r, key| {
        if key == b"patient" {
            mark_seen(&mut seen, 1)?;
            parse_patient(r, m, &mut c, &mut tmp)?;
        } else if key == b"provider" {
            mark_seen(&mut seen, 2)?;
            parse_provider(r, m, &mut c)?;
        } else if key == b"examDate" {
            mark_seen(&mut seen, 4)?;
            tmp.n = 0;
            let sr = r.parse_str(m, &mut tmp, 16)?;
            let days = parse_date_since(tmp.slice_ref(sr), 2000, 2099, EPOCH2000)
                .ok_or(malformed("invalid examDate (expected YYYY-MM-DD in 2000..2099)"))?;
            c.exam_date_days = days as u16;
        } else if key == b"teeth" {
            mark_seen(&mut seen, 8)?;
            parse_teeth(r, m, &mut c)?;
        } else if key == b"note" {
            mark_seen(&mut seen, 16)?;
            c.note = parse_text_field(r, m, &mut c.text, MAX_NOTE, false)?;
        } else if key == b"shlink" {
            mark_seen(&mut seen, 32)?;
            let shl = parse_shlink_json(r, m, &mut c.text)?;
            if !is_valid_strict_text(c.text.slice_ref(shl.url), MAX_SHL_URL_LEN) {
                return Err(malformed("invalid shlink.url"));
            }
            if shl.has_exp && shl.exp > MAX_SAFE_INT {
                return Err(malformed("shlink.exp exceeds safe integer range"));
            }
            if shl.has_flag && !is_valid_strict_text(c.text.slice_ref(shl.flag), MAX_SHL_FLAG_LEN) {
                return Err(malformed("invalid shlink.flag"));
            }
            if shl.has_label
                && !is_valid_strict_text(c.text.slice_ref(shl.label), MAX_SHL_LABEL_LEN)
            {
                return Err(malformed("invalid shlink.label"));
            }
            c.shlink = shl;
        } else {
            return Err(malformed("unknown top-level field in DentalChart"));
        }
        Ok(())
    })?;

    jr.ensure_eof()?;

    let clinical_bits = seen & 31;
    if clinical_bits == 0 {
        if c.shlink.present {
            c.has_clinical = false;
            return Ok(c);
        }
        return Err(malformed("DentalChart requires patient, examDate, and teeth (or shlink)"));
    }
    if (seen & (1 | 4 | 8)) != (1 | 4 | 8) {
        return Err(malformed("DentalChart requires patient, examDate, and teeth"));
    }
    c.has_clinical = true;
    Ok(c)
}

fn parse_patient<M: Mem>(
    jr: &mut JsonReader<'_>,
    m: &mut M,
    c: &mut Chart,
    tmp: &mut Buf,
) -> R<()> {
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"family" {
            mark_seen(&mut seen, 1)?;
            c.family = parse_text_field(r, m, &mut c.text, MAX_FAMILY, false)?;
        } else if key == b"given" {
            mark_seen(&mut seen, 2)?;
            let mut gc = 0usize;
            r.read_array(|ra| {
                if gc >= MAX_GIVEN_COUNT {
                    return Err(malformed("patient.given exceeds 4 entries"));
                }
                let g = parse_text_field(ra, m, &mut c.text, MAX_GIVEN_LEN, false)?;
                put(&mut c.given, gc, g);
                gc += 1;
                Ok(())
            })?;
            if gc == 0 {
                return Err(malformed("patient.given must not be empty when present"));
            }
            c.given_count = gc as u8;
        } else if key == b"birthDate" {
            mark_seen(&mut seen, 4)?;
            tmp.n = 0;
            let sr = r.parse_str(m, tmp, 16)?;
            let days = parse_date_since(tmp.slice_ref(sr), 1900, 2099, EPOCH1900)
                .ok_or(malformed("invalid patient.birthDate"))?;
            c.has_birth_date = true;
            c.birth_date_days = days;
        } else {
            return Err(malformed("unknown field in patient"));
        }
        Ok(())
    })
}

fn parse_provider<M: Mem>(jr: &mut JsonReader<'_>, m: &mut M, c: &mut Chart) -> R<()> {
    let mut seen = 0u32;
    jr.read_object(|r, key| {
        if key == b"name" {
            mark_seen(&mut seen, 1)?;
            c.provider = parse_text_field(r, m, &mut c.text, MAX_PROVIDER, false)?;
        } else {
            return Err(malformed("unknown field in provider"));
        }
        Ok(())
    })?;
    if seen == 0 {
        return Err(malformed("provider requires name"));
    }
    Ok(())
}

fn parse_teeth<M: Mem>(jr: &mut JsonReader<'_>, m: &mut M, c: &mut Chart) -> R<()> {
    let mut seen_mask = 0u32;
    jr.read_array(|ra| {
        let (tooth_num, mut tooth) = parse_tooth(ra, m, c)?;
        let idx = (tooth_num - 1) as usize;
        let bit = 1u32 << idx;
        if (seen_mask & bit) != 0 {
            return Err(malformed("duplicate tooth number"));
        }
        seen_mask |= bit;
        if tooth.rest_count > 1 {
            sort_restorations(&mut tooth, &c.text, &c.codings, &c.custom_ccs);
        }
        put(&mut c.teeth, idx, tooth);
        Ok(())
    })
}

fn parse_tooth<M: Mem>(jr: &mut JsonReader<'_>, m: &mut M, c: &mut Chart) -> R<(u8, Tooth)> {
    let mut t = Tooth::default();
    let mut tooth_num = 0u8;
    let mut seen = 0u32;
    let mut sb = [0u8; 24];

    jr.read_object(|r, key| {
        if key == b"tooth" {
            mark_seen(&mut seen, 1)?;
            let n = r.parse_u64()?;
            if !(1..=32).contains(&n) {
                return Err(malformed("tooth number must be in 1..32"));
            }
            tooth_num = n as u8;
        } else if key == b"status" {
            mark_seen(&mut seen, 2)?;
            match r.peek() {
                Some(b'{') => {
                    t.status = ST_CUSTOM;
                    t.status_cc = parse_cc(r, m, &mut c.text, &mut c.codings)?;
                }
                Some(b'"') => {
                    let s = r.parse_key(&mut sb)?;
                    t.status = match s {
                        b"present" => ST_PRESENT,
                        b"missing" => ST_MISSING,
                        b"implant" => ST_IMPLANT,
                        b"unerupted" => ST_UNERUPTED,
                        b"root-tip" => ST_ROOT_TIP,
                        _ => return Err(malformed("invalid tooth status")),
                    };
                }
                _ => return Err(malformed("invalid tooth status")),
            }
        } else if key == b"probingMm" {
            mark_seen(&mut seen, 4)?;
            t.has_probing = true;
            let mut idx = 0usize;
            r.read_array(|ra| {
                if idx >= 6 {
                    return Err(malformed("probingMm must have exactly 6 values"));
                }
                let v = ra.parse_u64()?;
                if v > 15 {
                    return Err(malformed("probingMm values must be 0..15"));
                }
                put(&mut t.probing, idx, v as u8);
                idx += 1;
                Ok(())
            })?;
            if idx != 6 {
                return Err(malformed("probingMm must have exactly 6 values"));
            }
        } else if key == b"marginMm" {
            mark_seen(&mut seen, 8)?;
            t.has_margin = true;
            let mut idx = 0usize;
            r.read_array(|ra| {
                if idx >= 6 {
                    return Err(malformed("marginMm must have exactly 6 values"));
                }
                let v = parse_i32_exact(ra)?;
                if !(-10..=10).contains(&v) {
                    return Err(malformed("marginMm values must be -10..10"));
                }
                put(&mut t.margin, idx, v as i8);
                idx += 1;
                Ok(())
            })?;
            if idx != 6 {
                return Err(malformed("marginMm must have exactly 6 values"));
            }
        } else if key == b"bop" {
            mark_seen(&mut seen, 16)?;
            t.has_bop = true;
            let mut idx = 0usize;
            let mut bm = 0u8;
            r.read_array(|ra| {
                if idx >= 6 {
                    return Err(malformed("bop must have exactly 6 values"));
                }
                if ra.parse_bool()? {
                    bm |= 1u8 << idx;
                }
                idx += 1;
                Ok(())
            })?;
            if idx != 6 {
                return Err(malformed("bop must have exactly 6 values"));
            }
            t.bop_mask = bm;
        } else if key == b"mobility" {
            mark_seen(&mut seen, 32)?;
            let v = r.parse_u64()?;
            if v > 3 {
                return Err(malformed("mobility must be 0..3"));
            }
            t.mobility = (v + 1) as u8;
        } else if key == b"furcation" {
            mark_seen(&mut seen, 64)?;
            let v = r.parse_u64()?;
            if v > 3 {
                return Err(malformed("furcation must be 0..3"));
            }
            t.furcation = (v + 1) as u8;
        } else if key == b"caries" {
            mark_seen(&mut seen, 128)?;
            t.caries = parse_surface_set(r, m, c)?;
        } else if key == b"restorations" {
            mark_seen(&mut seen, 256)?;
            let mut rc = 0usize;
            r.read_array(|ra| {
                if rc >= MAX_RESTORATIONS {
                    return Err(malformed("too many restorations on one tooth (max 6)"));
                }
                let rest = parse_restoration(ra, m, c)?;
                put(&mut t.restorations, rc, rest);
                rc += 1;
                Ok(())
            })?;
            if rc == 0 {
                return Err(malformed("restorations array must not be empty when present"));
            }
            t.rest_count = rc as u8;
        } else {
            return Err(malformed("unknown field in ToothFinding"));
        }
        Ok(())
    })?;

    if tooth_num == 0 || (seen & 2) == 0 {
        return Err(malformed("ToothFinding requires tooth and status"));
    }
    let can_probe = t.status == ST_PRESENT || t.status == ST_IMPLANT || t.status == ST_CUSTOM;
    if !can_probe
        && (t.has_probing || t.has_margin || t.has_bop || t.mobility != 0 || t.furcation != 0)
    {
        return Err(malformed("periodontal findings not allowed for this tooth status"));
    }
    let can_caries = t.status == ST_PRESENT || t.status == ST_ROOT_TIP || t.status == ST_CUSTOM;
    if !t.caries.is_empty() && !can_caries {
        return Err(malformed("caries not allowed for this tooth status"));
    }
    if t.rest_count != 0 && t.status == ST_UNERUPTED {
        return Err(malformed("restorations not allowed on unerupted teeth"));
    }
    Ok((tooth_num, t))
}

fn parse_restoration<M: Mem>(
    jr: &mut JsonReader<'_>,
    m: &mut M,
    c: &mut Chart,
) -> R<Restoration> {
    let mut rest = Restoration::default();
    let mut seen = 0u32;
    let mut sb = [0u8; 24];
    jr.read_object(|r, key| {
        if key == b"kind" {
            mark_seen(&mut seen, 1)?;
            match r.peek() {
                Some(b'{') => {
                    rest.kind = RK_CUSTOM;
                    rest.kind_cc = parse_cc(r, m, &mut c.text, &mut c.codings)?;
                }
                Some(b'"') => {
                    let s = r.parse_key(&mut sb)?;
                    rest.kind = match s {
                        b"amalgam" => RK_AMALGAM,
                        b"composite" => RK_COMPOSITE,
                        b"crown" => RK_CROWN,
                        b"veneer" => RK_VENEER,
                        b"pontic" => RK_PONTIC,
                        b"root-canal" => RK_ROOT_CANAL,
                        b"sealant" => RK_SEALANT,
                        _ => return Err(malformed("invalid restoration kind")),
                    };
                }
                _ => return Err(malformed("invalid restoration kind")),
            }
        } else if key == b"surfaces" {
            mark_seen(&mut seen, 2)?;
            rest.surfaces = parse_surface_set(r, m, c)?;
        } else {
            return Err(malformed("unknown field in restoration"));
        }
        Ok(())
    })?;
    if (seen & 1) == 0 {
        return Err(malformed("restoration requires kind"));
    }
    Ok(rest)
}
