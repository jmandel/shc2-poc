//! 2D Spatial Arch Differential Coding + Adaptive Range Coder for DentalChart.
//!
//! Wire format v1:
//!   Byte 0: version = 0x01
//!   Pool section: `shc2_codec_kit::strpool` (`PoolProfile::Deflate8k`: smallest of Raw, Static Huffman, or 8K-dict DEFLATE)
//!     containing all free-text strings (shlink text, metadata, and custom CodeableConcept strings) in canonical order
//!   Structured bytes: canonical 16-bit binary range-coded bitstream:
//!     0. Optional embedded SMART Health Link (`shlink`) + `has_clinical` flag (supports `{ shlink }`-only)
//!     1. Exam date + optional patient/provider/note presence flags & birthDate
//!     2. 32-tooth status vector (wisdom vs non-wisdom adaptive context; symbol 6 = CodeableConcept escape)
//!     3. Feature presence modes (probing, margin, bop, mobility, furcation, caries, restorations)
//!     4. 2D Spatial Arch Differential Coding for probing depths (0..15 mm)
//!     5. Same 2D arch differential coding for gingival margins (-10..+10 mm)
//!     6. Depth-bucket & previous-BOP conditioned adaptive BOP bits along the same arch walk
//!     7. Adaptive mobility, furcation, extended caries surfaces (`M/O/D/B/L/I/F/R` + CodeableConcept),
//!        and restorations (7 built-ins + sentinel 7 CodeableConcept + extended surfaces)

use crate::model::*;
use crate::rc::*;
use crate::tooth::{ARCH_WALK, TEETH};
use crate::util::*;
use core::cmp::Ordering;
use shc2_codec_kit::shlink::{ShlInput, MAX_SHL_FLAG_LEN, MAX_SHL_LABEL_LEN, MAX_SHL_URL_LEN};
use shc2_codec_kit::strpool::{
    read_pool_section, write_versioned_pooled_into, PoolProfile, StrPoolReader, StrPoolWriter,
};

pub const FORMAT_VERSION: u8 = 1;
const POOL_PROFILE: PoolProfile = PoolProfile::Deflate8k;
const MAX_POOL_RAW: usize = 4096;

#[inline]
fn can_probe_status(st: u8) -> bool {
    st == ST_PRESENT || st == ST_IMPLANT || st == ST_CUSTOM
}

#[inline]
fn can_caries_status(st: u8) -> bool {
    st == ST_PRESENT || st == ST_ROOT_TIP || st == ST_CUSTOM
}

#[inline]
fn can_rest_status(st: u8) -> bool {
    st != ST_OMITTED && st != ST_UNERUPTED
}

struct Models {
    // Tooth status: [0] = non-wisdom, [1] = wisdom; symbols 0..=6 (omitted..root-tip, 6=CodeableConcept escape)
    status: [FreqModel<7>; 2],
    // Probing delta [-15..=+15] shifted by +15 -> 0..31; 3 transition contexts
    probe_delta: [FreqModel<31>; 3],
    // Margin delta [-20..=+20] shifted by +20 -> 0..41; 3 transition contexts
    margin_delta: [FreqModel<41>; 3],
    // BOP bit conditioned on (depth_bucket 0..3) * 2 + prev_bop (0..2)
    bop: [BitModel; 6],
    // Mobility 0..5 (0=omitted, 1..4=grade 0..3)
    mobility: FreqModel<5>,
    // Furcation 0..5 conditioned on [0]=single-rooted, [1]=multi-rooted
    furcation: [FreqModel<5>; 2],
    // Caries presence + extended flag + 8 individual surface bits (M, O, D, B, L, I, F, R)
    caries_present: BitModel,
    caries_surf_ext: BitModel,
    caries_surf: [BitModel; 8],
    // Restoration count 0..7 + kind 0..8 ([0]=missing tooth, [1]=other; 7=CodeableConcept) + has_surfaces + 8 surface bits
    rest_count: FreqModel<7>,
    rest_kind: [FreqModel<8>; 2],
    rest_has_surf: [BitModel; 8],
    rest_surf_ext: BitModel,
    rest_surf: [BitModel; 8],
}

impl Models {
    #[inline(never)]
    fn new() -> Self {
        // Priors for status: [omitted, present, missing, implant, unerupted, root-tip, custom]
        let st_regular = FreqModel::from_init([4, 96, 8, 4, 2, 2, 1]);
        let st_wisdom = FreqModel::from_init([4, 36, 48, 2, 8, 2, 1]);

        let mut pd0 = [1u16; 31];
        put(&mut pd0, 13, 6);
        put(&mut pd0, 14, 24);
        put(&mut pd0, 15, 96);
        put(&mut pd0, 16, 24);
        put(&mut pd0, 17, 6);
        let mut pd1 = [1u16; 31];
        put(&mut pd1, 13, 18);
        put(&mut pd1, 14, 72);
        put(&mut pd1, 15, 48);
        put(&mut pd1, 16, 8);
        put(&mut pd1, 17, 3);
        let mut pd2 = [1u16; 31];
        put(&mut pd2, 13, 3);
        put(&mut pd2, 14, 8);
        put(&mut pd2, 15, 48);
        put(&mut pd2, 16, 72);
        put(&mut pd2, 17, 18);

        let mut md0 = [1u16; 41];
        put(&mut md0, 18, 6);
        put(&mut md0, 19, 28);
        put(&mut md0, 20, 110);
        put(&mut md0, 21, 28);
        put(&mut md0, 22, 6);
        let mut md1 = [1u16; 41];
        put(&mut md1, 18, 8);
        put(&mut md1, 19, 48);
        put(&mut md1, 20, 72);
        put(&mut md1, 21, 14);
        put(&mut md1, 22, 4);
        let mut md2 = [1u16; 41];
        put(&mut md2, 18, 4);
        put(&mut md2, 19, 14);
        put(&mut md2, 20, 72);
        put(&mut md2, 21, 48);
        put(&mut md2, 22, 8);

        let bop = [
            BitModel::new(60000),
            BitModel::new(48000),
            BitModel::new(40000),
            BitModel::new(26000),
            BitModel::new(18000),
            BitModel::new(10000),
        ];

        Self {
            status: [st_regular, st_wisdom],
            probe_delta: [
                FreqModel::from_init(pd0),
                FreqModel::from_init(pd1),
                FreqModel::from_init(pd2),
            ],
            margin_delta: [
                FreqModel::from_init(md0),
                FreqModel::from_init(md1),
                FreqModel::from_init(md2),
            ],
            bop,
            mobility: FreqModel::from_init([64, 4, 16, 12, 4]),
            furcation: [
                FreqModel::from_init([96, 2, 2, 2, 1]),
                FreqModel::from_init([48, 4, 14, 12, 4]),
            ],
            caries_present: BitModel::new(54000),
            caries_surf_ext: BitModel::new(62000),
            caries_surf: [
                BitModel::new(28000), // M
                BitModel::new(28000), // O
                BitModel::new(28000), // D
                BitModel::new(50000), // B
                BitModel::new(54000), // L
                BitModel::new(56000), // I
                BitModel::new(56000), // F
                BitModel::new(56000), // R
            ],
            rest_count: FreqModel::from_init([64, 24, 8, 2, 1, 1, 1]),
            rest_kind: [
                FreqModel::from_init([1, 1, 2, 1, 90, 1, 1, 1]),
                FreqModel::from_init([16, 36, 20, 4, 1, 10, 8, 1]),
            ],
            rest_has_surf: [
                BitModel::new(4000),  // amalgam
                BitModel::new(4000),  // composite
                BitModel::new(62000), // crown
                BitModel::new(54000), // veneer
                BitModel::new(63000), // pontic
                BitModel::new(63000), // root-canal
                BitModel::new(6000),  // sealant
                BitModel::new(32768), // custom CodeableConcept
            ],
            rest_surf_ext: BitModel::new(62000),
            rest_surf: [
                BitModel::new(30000), // M
                BitModel::new(16000), // O
                BitModel::new(30000), // D
                BitModel::new(52000), // B
                BitModel::new(56000), // L
                BitModel::new(56000), // I
                BitModel::new(56000), // F
                BitModel::new(56000), // R
            ],
        }
    }
}

#[inline]
fn depth_bucket(mm: u8) -> usize {
    if mm <= 3 {
        0
    } else if mm <= 5 {
        1
    } else {
        2
    }
}

#[inline]
fn transition_ctx(prev_mid: bool, cur_mid: bool) -> usize {
    if !prev_mid && cur_mid {
        1
    } else if prev_mid && !cur_mid {
        2
    } else {
        0
    }
}

fn pull_text<M: Mem>(
    m: &mut M,
    pool: &mut StrPoolReader<'_>,
    text: &mut Buf,
    max_len: usize,
    strict: bool,
) -> R<StrRef> {
    let s = pool.next()?;
    if s.is_empty() || s.len() > max_len {
        return Err(malformed("decoded string length out of bounds"));
    }
    if strict {
        if !is_valid_strict_text(s, max_len) {
            return Err(malformed("decoded string is not valid text"));
        }
    } else if !is_valid_text(s) {
        return Err(malformed("decoded string is not valid UTF-8"));
    }
    text.push_str(m, s)
}

#[inline(never)]
fn enc_shlink_rc(
    e: &mut Enc,
    pool: &mut StrPoolWriter,
    text: &Buf,
    shl: &ShlInput,
) -> R<()> {
    let url = text.slice_ref(shl.url);
    if !is_valid_strict_text(url, MAX_SHL_URL_LEN) {
        return Err(malformed("invalid shlink.url"));
    }
    let is_https = url.len() > 8 && url.get(..8) == Some(b"https://");
    let url_rest = if is_https { url.get(8..).unwrap_or(&[]) } else { url };
    e.bit(8192, is_https);
    pool.push(url_rest)?;
    for &b in &shl.key {
        e.uniform(b as u32, 256);
    }
    e.bit(32768, shl.has_exp);
    e.bit(32768, shl.has_flag);
    e.bit(32768, shl.has_label);
    if shl.has_exp {
        if shl.exp > MAX_SAFE_INT {
            return Err(malformed("shlink.exp out of range"));
        }
        let mut v = shl.exp;
        loop {
            let mut byte = (v & 0x7F) as u32;
            v >>= 7;
            if v != 0 {
                byte |= 0x80;
            }
            e.uniform(byte, 256);
            if v == 0 {
                break;
            }
        }
    }
    if shl.has_flag {
        let fl = text.slice_ref(shl.flag);
        match fl {
            b"L" => e.uniform(0, 4),
            b"P" => e.uniform(1, 4),
            b"LP" => e.uniform(2, 4),
            _ => {
                if !is_valid_strict_text(fl, MAX_SHL_FLAG_LEN) {
                    return Err(malformed("invalid shlink.flag"));
                }
                e.uniform(3, 4);
                pool.push(fl)?;
            }
        }
    }
    if shl.has_label {
        let lb = text.slice_ref(shl.label);
        if !is_valid_strict_text(lb, MAX_SHL_LABEL_LEN) {
            return Err(malformed("invalid shlink.label"));
        }
        pool.push(lb)?;
    }
    Ok(())
}

#[inline(never)]
fn dec_shlink_rc<M: Mem>(
    m: &mut M,
    d: &mut Dec<'_>,
    pool: &mut StrPoolReader<'_>,
    text: &mut Buf,
) -> R<ShlInput> {
    let mut shl = ShlInput {
        present: true,
        ..ShlInput::default()
    };
    let is_https = d.bit(8192);
    let max_rest = if is_https { MAX_SHL_URL_LEN - 8 } else { MAX_SHL_URL_LEN };
    let url_rest = pool.next()?;
    if !is_valid_strict_text(url_rest, max_rest) {
        return Err(malformed("invalid shlink.url"));
    }
    shl.url = if is_https {
        let off = text.n as u32;
        text.s(m, b"https://")?;
        text.s(m, url_rest)?;
        StrRef {
            off,
            len: (8 + url_rest.len()) as u32,
        }
    } else {
        if url_rest.len() > 8 && url_rest.get(..8) == Some(b"https://") {
            return Err(malformed("non-canonical https shlink.url"));
        }
        text.push_str(m, url_rest)?
    };
    for i in 0..32 {
        put(&mut shl.key, i, d.uniform(256) as u8);
    }
    shl.has_exp = d.bit(32768);
    shl.has_flag = d.bit(32768);
    shl.has_label = d.bit(32768);
    if shl.has_exp {
        let mut val = 0u64;
        let mut shift = 0u32;
        loop {
            if shift >= 56 {
                return Err(malformed("shlink.exp ULEB128 too long"));
            }
            let byte = d.uniform(256) as u8;
            if byte == 0 && shift > 0 {
                return Err(malformed("overlong shlink.exp ULEB128"));
            }
            val |= ((byte & 0x7F) as u64) << shift;
            if (byte & 0x80) == 0 {
                break;
            }
            shift += 7;
        }
        if val > MAX_SAFE_INT {
            return Err(malformed("shlink.exp exceeds safe integer range"));
        }
        shl.exp = val;
    }
    if shl.has_flag {
        match d.uniform(4) {
            0 => shl.flag = text.push_str(m, b"L")?,
            1 => shl.flag = text.push_str(m, b"P")?,
            2 => shl.flag = text.push_str(m, b"LP")?,
            _ => {
                let fl = pull_text(m, pool, text, MAX_SHL_FLAG_LEN, true)?;
                let fs = text.slice_ref(fl);
                if fs == b"L" || fs == b"P" || fs == b"LP" {
                    return Err(malformed("non-canonical custom shlink.flag"));
                }
                shl.flag = fl;
            }
        }
    }
    if shl.has_label {
        shl.label = pull_text(m, pool, text, MAX_SHL_LABEL_LEN, true)?;
    }
    Ok(shl)
}

#[inline(never)]
fn enc_cc_rc(
    e: &mut Enc,
    pool: &mut StrPoolWriter,
    text: &Buf,
    codings: &Av<Coding>,
    cc: CustomCc,
) -> R<()> {
    let n = cc.coding_len as usize;
    if n > MAX_CC_CODINGS || (n == 0 && !cc.has_text) {
        return Err(malformed("invalid CodeableConcept"));
    }
    e.uniform(n as u32, (MAX_CC_CODINGS + 1) as u32);
    if n > 0 {
        e.bit(32768, cc.has_text);
    }
    let start = cc.coding_start as usize;
    for i in 0..n {
        let c = codings.get(start + i);
        let flags = (c.has_system as u32)
            | ((c.has_code as u32) << 1)
            | ((c.has_display as u32) << 2);
        if flags == 0 {
            return Err(malformed("empty Coding"));
        }
        e.uniform(flags - 1, 7);
        if c.has_system {
            let s = text.slice_ref(c.system);
            if !is_valid_strict_text(s, MAX_CC_SYSTEM_LEN) {
                return Err(malformed("invalid Coding.system"));
            }
            pool.push(s)?;
        }
        if c.has_code {
            let s = text.slice_ref(c.code);
            if !is_valid_strict_text(s, MAX_CC_CODE_LEN) {
                return Err(malformed("invalid Coding.code"));
            }
            pool.push(s)?;
        }
        if c.has_display {
            let s = text.slice_ref(c.display);
            if !is_valid_strict_text(s, MAX_CC_DISPLAY_LEN) {
                return Err(malformed("invalid Coding.display"));
            }
            pool.push(s)?;
        }
    }
    if cc.has_text {
        let s = text.slice_ref(cc.text);
        if !is_valid_strict_text(s, MAX_CC_TEXT_LEN) {
            return Err(malformed("invalid CodeableConcept.text"));
        }
        pool.push(s)?;
    }
    Ok(())
}

#[inline(never)]
fn dec_cc_rc<M: Mem>(
    m: &mut M,
    d: &mut Dec<'_>,
    pool: &mut StrPoolReader<'_>,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    let n = d.uniform((MAX_CC_CODINGS + 1) as u32) as usize;
    let has_text = if n == 0 { true } else { d.bit(32768) };
    if codings.n > u16::MAX as usize {
        return Err(limit("too many codings in card"));
    }
    let coding_start = codings.n as u16;
    for _ in 0..n {
        let flags = d.uniform(7) + 1;
        let has_system = (flags & 1) != 0;
        let has_code = (flags & 2) != 0;
        let has_display = (flags & 4) != 0;
        let system = if has_system {
            pull_text(m, pool, text, MAX_CC_SYSTEM_LEN, true)?
        } else {
            StrRef::EMPTY
        };
        let code = if has_code {
            pull_text(m, pool, text, MAX_CC_CODE_LEN, true)?
        } else {
            StrRef::EMPTY
        };
        let display = if has_display {
            pull_text(m, pool, text, MAX_CC_DISPLAY_LEN, true)?
        } else {
            StrRef::EMPTY
        };
        codings.push(
            m,
            Coding {
                has_system,
                system,
                has_code,
                code,
                has_display,
                display,
            },
        )?;
    }
    let cc_text = if has_text {
        pull_text(m, pool, text, MAX_CC_TEXT_LEN, true)?
    } else {
        StrRef::EMPTY
    };
    Ok(CustomCc {
        coding_start,
        coding_len: n as u8,
        has_text,
        text: cc_text,
    })
}

fn enc_surf_mask5(e: &mut Enc, ms: &mut [BitModel; 8], mask: u8) {
    let mut any = false;
    for i in 0..4 {
        let bit = ((mask >> i) & 1) != 0;
        if let Some(m) = ms.get_mut(i) {
            m.enc(e, bit, 4);
        }
        any |= bit;
    }
    if any {
        let bit = ((mask >> 4) & 1) != 0;
        if let Some(m) = ms.get_mut(4) {
            m.enc(e, bit, 4);
        }
    }
}

fn dec_surf_mask5(d: &mut Dec<'_>, ms: &mut [BitModel; 8]) -> u8 {
    let mut mask = 0u8;
    for i in 0..4 {
        let bit = match ms.get_mut(i) {
            Some(m) => m.dec(d, 4),
            None => false,
        };
        if bit {
            mask |= 1u8 << i;
        }
    }
    if mask == 0 {
        mask |= 1u8 << 4;
    } else if let Some(m) = ms.get_mut(4) {
        if m.dec(d, 4) {
            mask |= 1u8 << 4;
        }
    }
    mask
}

#[inline(never)]
fn enc_surf_set(
    e: &mut Enc,
    pool: &mut StrPoolWriter,
    text: &Buf,
    codings: &Av<Coding>,
    custom_ccs: &Av<CustomCc>,
    ext_bm: &mut BitModel,
    ms: &mut [BitModel; 8],
    set: SurfaceSet,
) -> R<()> {
    let ext = set.is_extended();
    ext_bm.enc(e, ext, 4);
    if !ext {
        enc_surf_mask5(e, ms, set.mask);
        return Ok(());
    }
    for i in 0..8 {
        let bit = ((set.mask >> i) & 1) != 0;
        if let Some(bm) = ms.get_mut(i) {
            bm.enc(e, bit, 4);
        }
    }
    e.uniform(set.custom_len as u32, (MAX_CUSTOM_SURFACES + 1) as u32);
    let start = set.custom_start as usize;
    for i in 0..(set.custom_len as usize) {
        enc_cc_rc(e, pool, text, codings, custom_ccs.get(start + i))?;
    }
    Ok(())
}

#[inline(never)]
fn dec_surf_set<M: Mem>(
    m: &mut M,
    d: &mut Dec<'_>,
    pool: &mut StrPoolReader<'_>,
    text: &mut Buf,
    codings: &mut Av<Coding>,
    custom_ccs: &mut Av<CustomCc>,
    ext_bm: &mut BitModel,
    ms: &mut [BitModel; 8],
) -> R<SurfaceSet> {
    let ext = ext_bm.dec(d, 4);
    if !ext {
        let mask = dec_surf_mask5(d, ms);
        return Ok(SurfaceSet {
            mask,
            custom_start: 0,
            custom_len: 0,
        });
    }
    let mut mask = 0u8;
    for i in 0..8 {
        let bit = match ms.get_mut(i) {
            Some(bm) => bm.dec(d, 4),
            None => false,
        };
        if bit {
            mask |= 1u8 << i;
        }
    }
    let custom_len = d.uniform((MAX_CUSTOM_SURFACES + 1) as u32) as u8;
    if (mask & 0xE0) == 0 && custom_len == 0 {
        return Err(malformed("non-canonical extended surface set"));
    }
    if mask == 0 && custom_len == 0 {
        return Err(malformed("empty surface set"));
    }
    if custom_ccs.n > u16::MAX as usize {
        return Err(limit("too many custom CodeableConcepts in card"));
    }
    let custom_start = custom_ccs.n as u16;
    for _ in 0..(custom_len as usize) {
        let cc = dec_cc_rc(m, d, pool, text, codings)?;
        custom_ccs.push(m, cc)?;
    }
    Ok(SurfaceSet {
        mask,
        custom_start,
        custom_len,
    })
}

/// Encodes `chart` into a freshly allocated buffer (`[FORMAT_VERSION, ...pool_section, ...rc_bytes]`).
pub fn encode_chart<M: Mem>(m: &mut M, c: &Chart) -> R<&'static [u8]> {
    let pool_raw = alloc::<M, u8>(m, MAX_POOL_RAW)?;
    let mut pool = StrPoolWriter::new(pool_raw);
    let rc_raw = alloc::<M, u8>(m, MAX_CARD)?;
    let mut e = Enc::new(rc_raw);
    let mut md = Models::new();

    // 0. Optional embedded SMART Health Link + clinical-body presence
    e.bit(60000, c.shlink.present);
    if c.shlink.present {
        e.bit(8192, c.has_clinical);
        enc_shlink_rc(&mut e, &mut pool, &c.text, &c.shlink)?;
    }

    if c.has_clinical {
        // 1. Metadata
        e.uniform(c.exam_date_days as u32, DAYS_2000_TO_2099 + 1);
        let has_family = !c.family.is_empty();
        e.bit(8192, has_family);
        if has_family {
            pool.push(c.text.slice_ref(c.family))?;
        }
        e.uniform(c.given_count as u32, (MAX_GIVEN_COUNT + 1) as u32);
        for i in 0..(c.given_count as usize).min(MAX_GIVEN_COUNT) {
            pool.push(c.text.slice_ref(at(&c.given, i)))?;
        }
        e.bit(8192, c.has_birth_date);
        if c.has_birth_date {
            e.uniform(c.birth_date_days, DAYS_1900_TO_2099 + 1);
        }
        let has_provider = !c.provider.is_empty();
        e.bit(16384, has_provider);
        if has_provider {
            pool.push(c.text.slice_ref(c.provider))?;
        }
        let has_note = !c.note.is_empty();
        e.bit(24576, has_note);
        if has_note {
            pool.push(c.text.slice_ref(c.note))?;
        }

        // 2. 32-tooth status vector
        let mut all_32 = true;
        for i in 0..32 {
            if at(&c.teeth, i).status == ST_OMITTED {
                all_32 = false;
                break;
            }
        }
        e.bit(12000, all_32);
        let status_lo = if all_32 { 1usize } else { 0usize };
        for i in 0..32 {
            let t = at(&c.teeth, i);
            let ctx = if TEETH.get(i).map(|x| x.is_wisdom).unwrap_or(false) { 1 } else { 0 };
            if let Some(fm) = md.status.get_mut(ctx) {
                fm.enc_range(&mut e, t.status as usize, status_lo, 7, 6);
            }
            if t.status == ST_CUSTOM {
                enc_cc_rc(&mut e, &mut pool, &c.text, &c.codings, t.status_cc)?;
            }
        }

        // 3. Feature presence modes
        let mut eligible_probe = 0usize;
        let mut have_probe = 0usize;
        let mut have_margin = 0usize;
        let mut margin_matches_probe = true;
        let mut have_bop = 0usize;
        let mut bop_matches_probe = true;
        let mut any_mob = false;
        let mut any_furc = false;
        let mut any_caries = false;
        let mut any_rest = false;

        for i in 0..32 {
            let t = at(&c.teeth, i);
            if can_probe_status(t.status) {
                eligible_probe += 1;
                if t.has_probing { have_probe += 1; }
                if t.has_margin { have_margin += 1; }
                if t.has_margin != t.has_probing { margin_matches_probe = false; }
                if t.has_bop { have_bop += 1; }
                if t.has_bop != t.has_probing { bop_matches_probe = false; }
                if t.mobility != 0 { any_mob = true; }
                if t.furcation != 0 { any_furc = true; }
            }
            if !t.caries.is_empty() { any_caries = true; }
            if t.rest_count != 0 { any_rest = true; }
        }

        if eligible_probe > 0 {
            let pmode: u32 = if have_probe == 0 {
                0
            } else if have_probe == eligible_probe {
                1
            } else {
                2
            };
            e.uniform(pmode, 3);
            if pmode == 2 {
                let mut bm = BitModel::new(16384);
                for i in 0..32 {
                    let t = at(&c.teeth, i);
                    if can_probe_status(t.status) {
                        bm.enc(&mut e, t.has_probing, 4);
                    }
                }
            }

            let mmode: u32 = if have_margin == 0 {
                0
            } else if have_probe > 0 && margin_matches_probe {
                1
            } else {
                2
            };
            e.uniform(mmode, 3);
            if mmode == 2 {
                let mut bm = BitModel::new(32768);
                for i in 0..32 {
                    let t = at(&c.teeth, i);
                    if can_probe_status(t.status) {
                        bm.enc(&mut e, t.has_margin, 4);
                    }
                }
            }

            let bmode: u32 = if have_bop == 0 {
                0
            } else if have_probe > 0 && bop_matches_probe {
                1
            } else {
                2
            };
            e.uniform(bmode, 3);
            if bmode == 2 {
                let mut bm = BitModel::new(16384);
                for i in 0..32 {
                    let t = at(&c.teeth, i);
                    if can_probe_status(t.status) {
                        bm.enc(&mut e, t.has_bop, 4);
                    }
                }
            }

            e.bit(48000, any_mob);
            e.bit(48000, any_furc);
        }
        e.bit(40000, any_caries);
        e.bit(24000, any_rest);

        // 4. 2D Spatial Arch Differential Coding for Probing Depths (0..=15)
        if have_probe > 0 {
            let mut prev: i32 = 2;
            let mut prev_mid = false;
            let mut have_prev = false;
            for step in ARCH_WALK.iter() {
                if step.arch_start {
                    prev = 2;
                    prev_mid = false;
                    have_prev = false;
                }
                let t = at(&c.teeth, step.tooth_idx as usize);
                if !t.has_probing {
                    continue;
                }
                let val = at(&t.probing, step.site_idx as usize) as i32;
                let ctx = if have_prev { transition_ctx(prev_mid, step.is_mid) } else { 0 };
                let lo = (15 - prev) as usize;
                let hi = (31 - prev) as usize;
                let sym = (val - prev + 15) as usize;
                if let Some(fm) = md.probe_delta.get_mut(ctx) {
                    fm.enc_range(&mut e, sym, lo, hi, 8);
                }
                prev = val;
                prev_mid = step.is_mid;
                have_prev = true;
            }
        }

        // 5. 2D Spatial Arch Differential Coding for Gingival Margins (-10..=+10)
        if have_margin > 0 {
            let mut prev: i32 = 0;
            let mut prev_mid = false;
            let mut have_prev = false;
            for step in ARCH_WALK.iter() {
                if step.arch_start {
                    prev = 0;
                    prev_mid = false;
                    have_prev = false;
                }
                let t = at(&c.teeth, step.tooth_idx as usize);
                if !t.has_margin {
                    continue;
                }
                let val = at(&t.margin, step.site_idx as usize) as i32;
                let ctx = if have_prev { transition_ctx(prev_mid, step.is_mid) } else { 0 };
                let lo = (10 - prev) as usize;
                let hi = (31 - prev) as usize;
                let sym = (val - prev + 20) as usize;
                if let Some(fm) = md.margin_delta.get_mut(ctx) {
                    fm.enc_range(&mut e, sym, lo, hi, 8);
                }
                prev = val;
                prev_mid = step.is_mid;
                have_prev = true;
            }
        }

        // 6. BOP
        if have_bop > 0 {
            let mut prev_bop = false;
            for step in ARCH_WALK.iter() {
                if step.arch_start {
                    prev_bop = false;
                }
                let t = at(&c.teeth, step.tooth_idx as usize);
                if !t.has_bop {
                    continue;
                }
                let mm = if t.has_probing { at(&t.probing, step.site_idx as usize) } else { 3 };
                let ctx = depth_bucket(mm) * 2 + if prev_bop { 1 } else { 0 };
                let b = ((t.bop_mask >> step.site_idx) & 1) != 0;
                if let Some(bm) = md.bop.get_mut(ctx) {
                    bm.enc(&mut e, b, 4);
                }
                prev_bop = b;
            }
        }

        // 7. Mobility & Furcation
        if any_mob {
            for i in 0..32 {
                let t = at(&c.teeth, i);
                if can_probe_status(t.status) {
                    md.mobility.enc(&mut e, t.mobility as usize, 6);
                }
            }
        }
        if any_furc {
            for i in 0..32 {
                let t = at(&c.teeth, i);
                if can_probe_status(t.status) {
                    let ctx = if TEETH.get(i).map(|x| x.is_multi_rooted).unwrap_or(false) { 1 } else { 0 };
                    if let Some(fm) = md.furcation.get_mut(ctx) {
                        fm.enc(&mut e, t.furcation as usize, 6);
                    }
                }
            }
        }

        // 8. Caries
        if any_caries {
            for i in 0..32 {
                let t = at(&c.teeth, i);
                if can_caries_status(t.status) {
                    let has = !t.caries.is_empty();
                    md.caries_present.enc(&mut e, has, 4);
                    if has {
                        enc_surf_set(
                            &mut e,
                            &mut pool,
                            &c.text,
                            &c.codings,
                            &c.custom_ccs,
                            &mut md.caries_surf_ext,
                            &mut md.caries_surf,
                            t.caries,
                        )?;
                    }
                }
            }
        }

        // 9. Restorations
        if any_rest {
            for i in 0..32 {
                let t = at(&c.teeth, i);
                if can_rest_status(t.status) {
                    md.rest_count.enc(&mut e, t.rest_count as usize, 6);
                    let kctx = if t.status == ST_MISSING { 0 } else { 1 };
                    for r_idx in 0..(t.rest_count as usize).min(MAX_RESTORATIONS) {
                        let r = at(&t.restorations, r_idx);
                        if let Some(fm) = md.rest_kind.get_mut(kctx) {
                            fm.enc(&mut e, r.kind as usize, 6);
                        }
                        if r.kind == RK_CUSTOM {
                            enc_cc_rc(&mut e, &mut pool, &c.text, &c.codings, r.kind_cc)?;
                        }
                        let has_s = !r.surfaces.is_empty();
                        if let Some(bm) = md.rest_has_surf.get_mut(r.kind as usize) {
                            bm.enc(&mut e, has_s, 4);
                        }
                        if has_s {
                            enc_surf_set(
                                &mut e,
                                &mut pool,
                                &c.text,
                                &c.codings,
                                &c.custom_ccs,
                                &mut md.rest_surf_ext,
                                &mut md.rest_surf,
                                r.surfaces,
                            )?;
                        }
                    }
                }
            }
        }
    }

    let nz = e.finish();
    if e.over || nz > MAX_CARD {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    let rc_bytes = e.out.get(..nz).unwrap_or(&[]);
    let out = alloc::<M, u8>(m, MAX_CARD)?;
    let scratch = alloc::<M, u8>(m, POOL_PROFILE.encode_scratch_bytes(MAX_POOL_RAW))?;
    let total = write_versioned_pooled_into(
        out,
        FORMAT_VERSION,
        &pool,
        rc_bytes,
        POOL_PROFILE,
        scratch,
    )?;
    if total > MAX_CARD {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    Ok(out.get(..total).unwrap_or(&[]))
}

/// Decodes a binary codec payload into a canonical `Chart`, verifying version,
/// complete string-pool consumption, and bijective canonicality (`encode_chart(decoded) == inp`).
pub fn decode_chart<M: Mem>(m: &mut M, inp: &[u8]) -> R<Chart> {
    if inp.is_empty() {
        return Err(malformed("empty codec input"));
    }
    if inp.len() > MAX_CARD {
        return Err(limit("input exceeds 4096 bytes"));
    }
    let ver = at(inp, 0);
    if ver == 0 {
        return Err(malformed("invalid format version 0"));
    }
    if ver != FORMAT_VERSION {
        return Err(unsupported("unsupported dental-chart format version"));
    }
    let pool_out = alloc::<M, u8>(m, MAX_POOL_RAW)?;
    let scratch = alloc::<M, u8>(m, POOL_PROFILE.decode_scratch_bytes())?;
    let (mut pool, body) = read_pool_section(
        inp.get(1..).unwrap_or(&[]),
        POOL_PROFILE,
        pool_out,
        scratch,
    )?;
    let mut d = Dec::new(body)?;
    let mut md = Models::new();
    let mut c = Chart::new(m)?;

    // 0. Optional embedded SMART Health Link + clinical-body presence
    let has_shlink = d.bit(60000);
    if has_shlink {
        c.has_clinical = d.bit(8192);
        c.shlink = dec_shlink_rc(m, &mut d, &mut pool, &mut c.text)?;
    } else {
        c.has_clinical = true;
    }

    if c.has_clinical {
        // 1. Metadata
        c.exam_date_days = d.uniform(DAYS_2000_TO_2099 + 1) as u16;
        if d.bit(8192) {
            c.family = pull_text(m, &mut pool, &mut c.text, MAX_FAMILY, false)?;
        }
        c.given_count = d.uniform((MAX_GIVEN_COUNT + 1) as u32) as u8;
        for i in 0..(c.given_count as usize).min(MAX_GIVEN_COUNT) {
            let g = pull_text(m, &mut pool, &mut c.text, MAX_GIVEN_LEN, false)?;
            put(&mut c.given, i, g);
        }
        c.has_birth_date = d.bit(8192);
        if c.has_birth_date {
            c.birth_date_days = d.uniform(DAYS_1900_TO_2099 + 1);
        }
        if d.bit(16384) {
            c.provider = pull_text(m, &mut pool, &mut c.text, MAX_PROVIDER, false)?;
        }
        if d.bit(24576) {
            c.note = pull_text(m, &mut pool, &mut c.text, MAX_NOTE, false)?;
        }

        // 2. 32-tooth status vector
        let all_32 = d.bit(12000);
        let status_lo = if all_32 { 1usize } else { 0usize };
        let mut eligible_probe = 0usize;
        for i in 0..32 {
            let ctx = if TEETH.get(i).map(|x| x.is_wisdom).unwrap_or(false) { 1 } else { 0 };
            let st = match md.status.get_mut(ctx) {
                Some(fm) => fm.dec_range(&mut d, status_lo, 7, 6) as u8,
                None => ST_OMITTED,
            };
            let st_cc = if st == ST_CUSTOM {
                dec_cc_rc(m, &mut d, &mut pool, &mut c.text, &mut c.codings)?
            } else {
                CustomCc::default()
            };
            if let Some(t) = c.teeth.get_mut(i) {
                t.status = st;
                t.status_cc = st_cc;
            }
            if can_probe_status(st) {
                eligible_probe += 1;
            }
        }

        // 3. Feature presence modes
        let mut have_probe = false;
        let mut have_margin = false;
        let mut have_bop = false;
        let mut any_mob = false;
        let mut any_furc = false;

        if eligible_probe > 0 {
            let pmode = d.uniform(3);
            if pmode == 1 {
                for i in 0..32 {
                    if let Some(t) = c.teeth.get_mut(i) {
                        if can_probe_status(t.status) {
                            t.has_probing = true;
                            have_probe = true;
                        }
                    }
                }
            } else if pmode == 2 {
                let mut bm = BitModel::new(16384);
                for i in 0..32 {
                    if let Some(t) = c.teeth.get_mut(i) {
                        if can_probe_status(t.status) {
                            t.has_probing = bm.dec(&mut d, 4);
                            if t.has_probing { have_probe = true; }
                        }
                    }
                }
            }

            let mmode = d.uniform(3);
            if mmode == 1 {
                for i in 0..32 {
                    if let Some(t) = c.teeth.get_mut(i) {
                        if t.has_probing {
                            t.has_margin = true;
                            have_margin = true;
                        }
                    }
                }
            } else if mmode == 2 {
                let mut bm = BitModel::new(32768);
                for i in 0..32 {
                    if let Some(t) = c.teeth.get_mut(i) {
                        if can_probe_status(t.status) {
                            t.has_margin = bm.dec(&mut d, 4);
                            if t.has_margin { have_margin = true; }
                        }
                    }
                }
            }

            let bmode = d.uniform(3);
            if bmode == 1 {
                for i in 0..32 {
                    if let Some(t) = c.teeth.get_mut(i) {
                        if t.has_probing {
                            t.has_bop = true;
                            have_bop = true;
                        }
                    }
                }
            } else if bmode == 2 {
                let mut bm = BitModel::new(16384);
                for i in 0..32 {
                    if let Some(t) = c.teeth.get_mut(i) {
                        if can_probe_status(t.status) {
                            t.has_bop = bm.dec(&mut d, 4);
                            if t.has_bop { have_bop = true; }
                        }
                    }
                }
            }

            any_mob = d.bit(48000);
            any_furc = d.bit(48000);
        }
        let any_caries = d.bit(40000);
        let any_rest = d.bit(24000);

        // 4. Probing depths
        if have_probe {
            let mut prev: i32 = 2;
            let mut prev_mid = false;
            let mut have_prev = false;
            for step in ARCH_WALK.iter() {
                if step.arch_start {
                    prev = 2;
                    prev_mid = false;
                    have_prev = false;
                }
                let has_p = c.teeth.get(step.tooth_idx as usize).map(|t| t.has_probing).unwrap_or(false);
                if !has_p {
                    continue;
                }
                let ctx = if have_prev { transition_ctx(prev_mid, step.is_mid) } else { 0 };
                let lo = (15 - prev) as usize;
                let hi = (31 - prev) as usize;
                let sym = match md.probe_delta.get_mut(ctx) {
                    Some(fm) => fm.dec_range(&mut d, lo, hi, 8),
                    None => 15,
                };
                let val = prev + sym as i32 - 15;
                if let Some(t) = c.teeth.get_mut(step.tooth_idx as usize) {
                    put(&mut t.probing, step.site_idx as usize, val as u8);
                }
                prev = val;
                prev_mid = step.is_mid;
                have_prev = true;
            }
        }

        // 5. Gingival margins
        if have_margin {
            let mut prev: i32 = 0;
            let mut prev_mid = false;
            let mut have_prev = false;
            for step in ARCH_WALK.iter() {
                if step.arch_start {
                    prev = 0;
                    prev_mid = false;
                    have_prev = false;
                }
                let has_m = c.teeth.get(step.tooth_idx as usize).map(|t| t.has_margin).unwrap_or(false);
                if !has_m {
                    continue;
                }
                let ctx = if have_prev { transition_ctx(prev_mid, step.is_mid) } else { 0 };
                let lo = (10 - prev) as usize;
                let hi = (31 - prev) as usize;
                let sym = match md.margin_delta.get_mut(ctx) {
                    Some(fm) => fm.dec_range(&mut d, lo, hi, 8),
                    None => 20,
                };
                let val = prev + sym as i32 - 20;
                if let Some(t) = c.teeth.get_mut(step.tooth_idx as usize) {
                    put(&mut t.margin, step.site_idx as usize, val as i8);
                }
                prev = val;
                prev_mid = step.is_mid;
                have_prev = true;
            }
        }

        // 6. BOP
        if have_bop {
            let mut prev_bop = false;
            for step in ARCH_WALK.iter() {
                if step.arch_start {
                    prev_bop = false;
                }
                let t_copy = at(&c.teeth, step.tooth_idx as usize);
                if !t_copy.has_bop {
                    continue;
                }
                let mm = if t_copy.has_probing { at(&t_copy.probing, step.site_idx as usize) } else { 3 };
                let ctx = depth_bucket(mm) * 2 + if prev_bop { 1 } else { 0 };
                let b = match md.bop.get_mut(ctx) {
                    Some(bm) => bm.dec(&mut d, 4),
                    None => false,
                };
                if b {
                    if let Some(t) = c.teeth.get_mut(step.tooth_idx as usize) {
                        t.bop_mask |= 1u8 << step.site_idx;
                    }
                }
                prev_bop = b;
            }
        }

        // 7. Mobility & Furcation
        if any_mob {
            for i in 0..32 {
                if let Some(t) = c.teeth.get_mut(i) {
                    if can_probe_status(t.status) {
                        t.mobility = md.mobility.dec(&mut d, 6) as u8;
                    }
                }
            }
        }
        if any_furc {
            for i in 0..32 {
                if let Some(t) = c.teeth.get_mut(i) {
                    if can_probe_status(t.status) {
                        let ctx = if TEETH.get(i).map(|x| x.is_multi_rooted).unwrap_or(false) { 1 } else { 0 };
                        t.furcation = match md.furcation.get_mut(ctx) {
                            Some(fm) => fm.dec(&mut d, 6) as u8,
                            None => 0,
                        };
                    }
                }
            }
        }

        // 8. Caries
        if any_caries {
            for i in 0..32 {
                let st = at(&c.teeth, i).status;
                if can_caries_status(st) && md.caries_present.dec(&mut d, 4) {
                    let set = dec_surf_set(
                        m,
                        &mut d,
                        &mut pool,
                        &mut c.text,
                        &mut c.codings,
                        &mut c.custom_ccs,
                        &mut md.caries_surf_ext,
                        &mut md.caries_surf,
                    )?;
                    if let Some(t) = c.teeth.get_mut(i) {
                        t.caries = set;
                    }
                }
            }
        }

        // 9. Restorations
        if any_rest {
            for i in 0..32 {
                let st = at(&c.teeth, i).status;
                if can_rest_status(st) {
                    let rc = md.rest_count.dec(&mut d, 6);
                    let kctx = if st == ST_MISSING { 0 } else { 1 };
                    let mut rests = [Restoration::default(); MAX_RESTORATIONS];
                    for r_idx in 0..rc.min(MAX_RESTORATIONS) {
                        let kind = match md.rest_kind.get_mut(kctx) {
                            Some(fm) => fm.dec(&mut d, 6) as u8,
                            None => 0,
                        };
                        let kind_cc = if kind == RK_CUSTOM {
                            dec_cc_rc(m, &mut d, &mut pool, &mut c.text, &mut c.codings)?
                        } else {
                            CustomCc::default()
                        };
                        let has_s = match md.rest_has_surf.get_mut(kind as usize) {
                            Some(bm) => bm.dec(&mut d, 4),
                            None => false,
                        };
                        let surfaces = if has_s {
                            dec_surf_set(
                                m,
                                &mut d,
                                &mut pool,
                                &mut c.text,
                                &mut c.codings,
                                &mut c.custom_ccs,
                                &mut md.rest_surf_ext,
                                &mut md.rest_surf,
                            )?
                        } else {
                            SurfaceSet::default()
                        };
                        put(
                            &mut rests,
                            r_idx,
                            Restoration {
                                kind,
                                kind_cc,
                                surfaces,
                            },
                        );
                    }
                    // Verify canonical ordering of restorations before re-encode check
                    for r_idx in 1..rc.min(MAX_RESTORATIONS) {
                        let prev = at(&rests, r_idx - 1);
                        let cur = at(&rests, r_idx);
                        if rest_cmp(&c.text, &c.codings, &c.custom_ccs, cur, prev) == Ordering::Less
                        {
                            return Err(malformed("restorations not in canonical order"));
                        }
                    }
                    if let Some(t) = c.teeth.get_mut(i) {
                        t.rest_count = rc as u8;
                        t.restorations = rests;
                    }
                }
            }
        }
    }

    pool.finish()?;

    // Canonicality check: re-encoding the decoded chart must reproduce `inp` byte-for-byte.
    let re = encode_chart(m, &c)?;
    if re != inp {
        return Err(malformed("non-canonical or corrupted dental-chart stream"));
    }
    Ok(c)
}
