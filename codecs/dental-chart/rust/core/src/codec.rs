//! 2D Spatial Arch Differential Coding + Adaptive Range Coder for DentalChart.
//!
//! Wire format v1:
//!   Byte 0: version = 0x01
//!   Pool section: `shc2_codec_kit::strpool` (`PoolProfile::Deflate8k`: smallest of Raw, Static Huffman, or 8K-dict DEFLATE)
//!     containing all free-text metadata strings in canonical order (family, given[], provider, note)
//!   Structured bytes: canonical 16-bit binary range-coded bitstream:
//!     1. Exam date + optional patient/provider/note presence flags & birthDate
//!     2. 32-tooth status vector (wisdom vs non-wisdom adaptive context)
//!     3. Feature presence modes (probing, margin, bop, mobility, furcation, caries, restorations)
//!     4. 2D Spatial Arch Differential Coding for probing depths (0..15 mm) along the 4 continuous
//!        arch walks (Max Buccal 1->16, Max Lingual 16->1, Mand Buccal 17->32, Mand Lingual 32->17),
//!        conditioned on anatomical transition (interprox->interprox, interprox->mid, mid->interprox)
//!     5. Same 2D arch differential coding for gingival margins (-10..+10 mm)
//!     6. Depth-bucket & previous-BOP conditioned adaptive BOP bits along the same arch walk
//!     7. Adaptive mobility, furcation, caries surface bitmasks, and restorations

use crate::model::*;
use crate::rc::*;
use crate::tooth::{ARCH_WALK, TEETH};
use crate::util::*;
use shc2_codec_kit::mem::{E as KitE, St as KitSt};
use shc2_codec_kit::strpool::{
    read_pool_section, write_versioned_pooled_into, PoolProfile, StrPoolReader, StrPoolWriter,
};

pub const FORMAT_VERSION: u8 = 1;
const POOL_PROFILE: PoolProfile = PoolProfile::Deflate8k;
/// Upper bound on uncompressed NUL-terminated string pool:
/// (64+1) + 4*(48+1) + (80+1) + (128+1) = 471 bytes <= 512.
const MAX_POOL_RAW: usize = 512;

fn kit_err(e: KitE) -> E {
    let st = match e.st {
        KitSt::Ok | KitSt::Malformed => St::Malformed,
        KitSt::Unsupported => St::Unsupported,
        KitSt::Limit => St::Limit,
    };
    E { st, msg: e.msg }
}

struct Models {
    // Tooth status: [0] = non-wisdom, [1] = wisdom; symbols 0..6 (omitted, present, missing, implant, unerupted, root-tip)
    status: [FreqModel<6>; 2],
    // Probing delta [-15..=+15] shifted by +15 -> 0..31; 3 transition contexts:
    // 0 = interprox -> interprox, 1 = interprox -> mid, 2 = mid -> interprox
    probe_delta: [FreqModel<31>; 3],
    // Margin delta [-20..=+20] shifted by +20 -> 0..41; 3 transition contexts
    margin_delta: [FreqModel<41>; 3],
    // BOP bit conditioned on (depth_bucket 0..3) * 2 + prev_bop (0..2)
    bop: [BitModel; 6],
    // Mobility 0..5 (0=omitted, 1..4=grade 0..3)
    mobility: FreqModel<5>,
    // Furcation 0..5 conditioned on [0]=single-rooted, [1]=multi-rooted
    furcation: [FreqModel<5>; 2],
    // Caries presence + 5 individual surface bits (M, O, D, B, L)
    caries_present: BitModel,
    caries_surf: [BitModel; 5],
    // Restoration count 0..7 + kind 0..7 ([0]=missing tooth, [1]=other) + has_surfaces per kind + 5 surface bits
    rest_count: FreqModel<7>,
    rest_kind: [FreqModel<7>; 2],
    rest_has_surf: [BitModel; 7],
    rest_surf: [BitModel; 5],
}

impl Models {
    #[inline(never)]
    fn new() -> Self {
        // Priors for status: [omitted, present, missing, implant, unerupted, root-tip]
        let st_regular = FreqModel::from_init([4, 96, 8, 4, 2, 2]);
        let st_wisdom = FreqModel::from_init([4, 36, 48, 2, 8, 2]);

        // Priors for probing delta: peak at 0 (idx 15), asymmetric for interprox<->mid contour!
        // ctx 0 (interprox -> interprox): symmetric sharp peak at 0
        let mut pd0 = [1u16; 31];
        put(&mut pd0, 13, 6);
        put(&mut pd0, 14, 24);
        put(&mut pd0, 15, 96);
        put(&mut pd0, 16, 24);
        put(&mut pd0, 17, 6);
        // ctx 1 (interprox -> mid): tends to drop by -1 (idx 14) or stay 0 (idx 15)
        let mut pd1 = [1u16; 31];
        put(&mut pd1, 13, 18);
        put(&mut pd1, 14, 72);
        put(&mut pd1, 15, 48);
        put(&mut pd1, 16, 8);
        put(&mut pd1, 17, 3);
        // ctx 2 (mid -> interprox): tends to rise by +1 (idx 16) or stay 0 (idx 15)
        let mut pd2 = [1u16; 31];
        put(&mut pd2, 13, 3);
        put(&mut pd2, 14, 8);
        put(&mut pd2, 15, 48);
        put(&mut pd2, 16, 72);
        put(&mut pd2, 17, 18);

        // Priors for margin delta: peak at 0 (idx 20)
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

        // BOP priors (p0 = P(no bleeding)):
        // depth <= 3 mm: mostly false; depth 4..5: mixed; depth >= 6: mostly true
        let bop = [
            BitModel::new(60000), // d<=3, prev=false
            BitModel::new(48000), // d<=3, prev=true
            BitModel::new(40000), // d=4..5, prev=false
            BitModel::new(26000), // d=4..5, prev=true
            BitModel::new(18000), // d>=6, prev=false
            BitModel::new(10000), // d>=6, prev=true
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
            caries_surf: [
                BitModel::new(28000), // M
                BitModel::new(28000), // O
                BitModel::new(28000), // D
                BitModel::new(50000), // B
                BitModel::new(54000), // L
            ],
            rest_count: FreqModel::from_init([64, 24, 8, 2, 1, 1, 1]),
            rest_kind: [
                FreqModel::from_init([1, 1, 2, 1, 90, 1, 1]),   // missing tooth -> pontic!
                FreqModel::from_init([16, 36, 20, 4, 1, 10, 8]), // present/implant/root-tip
            ],
            // p0 = P(no surfaces): amalgam/composite/sealant usually HAVE surfaces; crown/veneer/pontic/root-canal usually OMIT
            rest_has_surf: [
                BitModel::new(4000),  // amalgam
                BitModel::new(4000),  // composite
                BitModel::new(62000), // crown
                BitModel::new(54000), // veneer
                BitModel::new(63000), // pontic
                BitModel::new(63000), // root-canal
                BitModel::new(6000),  // sealant
            ],
            rest_surf: [
                BitModel::new(30000), // M
                BitModel::new(16000), // O
                BitModel::new(30000), // D
                BitModel::new(52000), // B
                BitModel::new(56000), // L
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
        1 // interprox -> mid
    } else if prev_mid && !cur_mid {
        2 // mid -> interprox
    } else {
        0 // interprox -> interprox (or start)
    }
}

fn dec_pool_text(pool: &mut StrPoolReader<'_>, out: &mut [u8], max_len: usize) -> R<usize> {
    let s = pool.next().map_err(kit_err)?;
    if s.is_empty() || s.len() > max_len || s.len() > out.len() {
        return Err(malformed("decoded string length out of bounds"));
    }
    if !is_valid_text(s) {
        return Err(malformed("decoded string is not valid UTF-8"));
    }
    if let Some(dst) = out.get_mut(..s.len()) {
        for (d, &b) in dst.iter_mut().zip(s.iter()) {
            *d = b;
        }
    }
    Ok(s.len())
}

fn enc_surf_mask(e: &mut Enc, ms: &mut [BitModel; 5], mask: u8) {
    // mask is guaranteed 1..=31. Encode bits 0..4; if bits 0..3 are all 0, bit 4 MUST be 1 (0 bits!).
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

fn dec_surf_mask(d: &mut Dec<'_>, ms: &mut [BitModel; 5]) -> u8 {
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

/// Encodes `chart` into a freshly allocated buffer (`[FORMAT_VERSION, ...pool_section, ...rc_bytes]`).
pub fn encode_chart<M: Mem>(m: &mut M, c: &Chart) -> R<&'static [u8]> {
    let pool_raw = alloc::<M, u8>(m, MAX_POOL_RAW)?;
    let mut pool = StrPoolWriter::new(pool_raw);
    let rc_raw = alloc::<M, u8>(m, MAX_CARD)?;
    let mut e = Enc::new(rc_raw);
    let mut md = Models::new();

    // 1. Metadata
    e.uniform(c.exam_date_days as u32, DAYS_2000_TO_2099 + 1);
    let has_family = c.family_len > 0;
    e.bit(8192, has_family);
    if has_family {
        pool.push(c.family.get(..c.family_len as usize).unwrap_or(&[]))
            .map_err(kit_err)?;
    }
    e.uniform(c.given_count as u32, (MAX_GIVEN_COUNT + 1) as u32);
    for i in 0..(c.given_count as usize).min(MAX_GIVEN_COUNT) {
        let gl = at(&c.given_lens, i) as usize;
        if let Some(g) = c.given.get(i) {
            pool.push(g.get(..gl).unwrap_or(&[])).map_err(kit_err)?;
        }
    }
    e.bit(8192, c.has_birth_date);
    if c.has_birth_date {
        e.uniform(c.birth_date_days, DAYS_1900_TO_2099 + 1);
    }
    let has_provider = c.provider_len > 0;
    e.bit(16384, has_provider);
    if has_provider {
        pool.push(c.provider.get(..c.provider_len as usize).unwrap_or(&[]))
            .map_err(kit_err)?;
    }
    let has_note = c.note_len > 0;
    e.bit(24576, has_note);
    if has_note {
        pool.push(c.note.get(..c.note_len as usize).unwrap_or(&[]))
            .map_err(kit_err)?;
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
            fm.enc_range(&mut e, t.status as usize, status_lo, 6, 6);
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
        let can_probe = t.status == ST_PRESENT || t.status == ST_IMPLANT;
        if can_probe {
            eligible_probe += 1;
            if t.has_probing { have_probe += 1; }
            if t.has_margin { have_margin += 1; }
            if t.has_margin != t.has_probing { margin_matches_probe = false; }
            if t.has_bop { have_bop += 1; }
            if t.has_bop != t.has_probing { bop_matches_probe = false; }
            if t.mobility != 0 { any_mob = true; }
            if t.furcation != 0 { any_furc = true; }
        }
        if t.caries_mask != 0 { any_caries = true; }
        if t.rest_count != 0 { any_rest = true; }
    }

    // Probing presence mode: 0=none, 1=all eligible, 2=per-tooth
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
                if t.status == ST_PRESENT || t.status == ST_IMPLANT {
                    bm.enc(&mut e, t.has_probing, 4);
                }
            }
        }

        // Margin presence mode: 0=none, 1=same as probing, 2=per-tooth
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
                if t.status == ST_PRESENT || t.status == ST_IMPLANT {
                    bm.enc(&mut e, t.has_margin, 4);
                }
            }
        }

        // BOP presence mode: 0=none, 1=same as probing, 2=per-tooth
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
                if t.status == ST_PRESENT || t.status == ST_IMPLANT {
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
            // Valid v in 0..=15 => delta = v - prev in [-prev ..= 15 - prev] => sym = delta + 15 in [15 - prev ..= 30 - prev]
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
            // Valid v in -10..=+10 => delta = v - prev in [-10 - prev ..= 10 - prev]
            // sym = delta + 20 in [10 - prev ..= 30 - prev]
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

    // 6. Depth-conditioned & spatially-correlated BOP along the same continuous arch walk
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
            if t.status == ST_PRESENT || t.status == ST_IMPLANT {
                md.mobility.enc(&mut e, t.mobility as usize, 6);
            }
        }
    }
    if any_furc {
        for i in 0..32 {
            let t = at(&c.teeth, i);
            if t.status == ST_PRESENT || t.status == ST_IMPLANT {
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
            if t.status == ST_PRESENT || t.status == ST_ROOT_TIP {
                let has = t.caries_mask != 0;
                md.caries_present.enc(&mut e, has, 4);
                if has {
                    enc_surf_mask(&mut e, &mut md.caries_surf, t.caries_mask);
                }
            }
        }
    }

    // 9. Restorations
    if any_rest {
        for i in 0..32 {
            let t = at(&c.teeth, i);
            if t.status == ST_PRESENT || t.status == ST_IMPLANT || t.status == ST_MISSING || t.status == ST_ROOT_TIP {
                md.rest_count.enc(&mut e, t.rest_count as usize, 6);
                let kctx = if t.status == ST_MISSING { 0 } else { 1 };
                for r_idx in 0..(t.rest_count as usize).min(MAX_RESTORATIONS) {
                    let r = at(&t.restorations, r_idx);
                    if let Some(fm) = md.rest_kind.get_mut(kctx) {
                        fm.enc(&mut e, r.kind as usize, 6);
                    }
                    let has_s = r.surfaces != 0;
                    if let Some(bm) = md.rest_has_surf.get_mut(r.kind as usize) {
                        bm.enc(&mut e, has_s, 4);
                    }
                    if has_s {
                        enc_surf_mask(&mut e, &mut md.rest_surf, r.surfaces);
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
    )
    .map_err(kit_err)?;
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
    )
    .map_err(kit_err)?;
    let mut d = Dec::new(body)?;
    let mut md = Models::new();
    let mut c = Chart::default();

    // 1. Metadata
    c.exam_date_days = d.uniform(DAYS_2000_TO_2099 + 1) as u16;
    if d.bit(8192) {
        c.family_len = dec_pool_text(&mut pool, &mut c.family, MAX_FAMILY)? as u8;
    }
    c.given_count = d.uniform((MAX_GIVEN_COUNT + 1) as u32) as u8;
    for i in 0..(c.given_count as usize).min(MAX_GIVEN_COUNT) {
        let mut gb = [0u8; MAX_GIVEN_LEN];
        let gl = dec_pool_text(&mut pool, &mut gb, MAX_GIVEN_LEN)?;
        if let Some(slot) = c.given.get_mut(i) {
            *slot = gb;
        }
        put(&mut c.given_lens, i, gl as u8);
    }
    c.has_birth_date = d.bit(8192);
    if c.has_birth_date {
        c.birth_date_days = d.uniform(DAYS_1900_TO_2099 + 1);
    }
    if d.bit(16384) {
        c.provider_len = dec_pool_text(&mut pool, &mut c.provider, MAX_PROVIDER)? as u8;
    }
    if d.bit(24576) {
        c.note_len = dec_pool_text(&mut pool, &mut c.note, MAX_NOTE)? as u8;
    }
    pool.finish().map_err(kit_err)?;

    // 2. 32-tooth status vector
    let all_32 = d.bit(12000);
    let status_lo = if all_32 { 1usize } else { 0usize };
    let mut eligible_probe = 0usize;
    for i in 0..32 {
        let ctx = if TEETH.get(i).map(|x| x.is_wisdom).unwrap_or(false) { 1 } else { 0 };
        let st = match md.status.get_mut(ctx) {
            Some(fm) => fm.dec_range(&mut d, status_lo, 6, 6) as u8,
            None => ST_OMITTED,
        };
        if let Some(t) = c.teeth.get_mut(i) {
            t.status = st;
        }
        if st == ST_PRESENT || st == ST_IMPLANT {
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
                    if t.status == ST_PRESENT || t.status == ST_IMPLANT {
                        t.has_probing = true;
                        have_probe = true;
                    }
                }
            }
        } else if pmode == 2 {
            let mut bm = BitModel::new(16384);
            for i in 0..32 {
                if let Some(t) = c.teeth.get_mut(i) {
                    if t.status == ST_PRESENT || t.status == ST_IMPLANT {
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
                    if t.status == ST_PRESENT || t.status == ST_IMPLANT {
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
                    if t.status == ST_PRESENT || t.status == ST_IMPLANT {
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
                if t.status == ST_PRESENT || t.status == ST_IMPLANT {
                    t.mobility = md.mobility.dec(&mut d, 6) as u8;
                }
            }
        }
    }
    if any_furc {
        for i in 0..32 {
            if let Some(t) = c.teeth.get_mut(i) {
                if t.status == ST_PRESENT || t.status == ST_IMPLANT {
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
            if let Some(t) = c.teeth.get_mut(i) {
                if t.status == ST_PRESENT || t.status == ST_ROOT_TIP {
                    if md.caries_present.dec(&mut d, 4) {
                        t.caries_mask = dec_surf_mask(&mut d, &mut md.caries_surf);
                    }
                }
            }
        }
    }

    // 9. Restorations
    if any_rest {
        for i in 0..32 {
            if let Some(t) = c.teeth.get_mut(i) {
                if t.status == ST_PRESENT || t.status == ST_IMPLANT || t.status == ST_MISSING || t.status == ST_ROOT_TIP {
                    let rc = md.rest_count.dec(&mut d, 6);
                    t.rest_count = rc as u8;
                    let kctx = if t.status == ST_MISSING { 0 } else { 1 };
                    for r_idx in 0..rc.min(MAX_RESTORATIONS) {
                        let kind = match md.rest_kind.get_mut(kctx) {
                            Some(fm) => fm.dec(&mut d, 6) as u8,
                            None => 0,
                        };
                        let has_s = match md.rest_has_surf.get_mut(kind as usize) {
                            Some(bm) => bm.dec(&mut d, 4),
                            None => false,
                        };
                        let surfaces = if has_s {
                            dec_surf_mask(&mut d, &mut md.rest_surf)
                        } else {
                            0
                        };
                        put(&mut t.restorations, r_idx, Restoration { kind, surfaces });
                    }
                    // Verify canonical ordering of restorations before re-encode check
                    for r_idx in 1..rc.min(MAX_RESTORATIONS) {
                        let prev = at(&t.restorations, r_idx - 1);
                        let cur = at(&t.restorations, r_idx);
                        if cur.kind < prev.kind || (cur.kind == prev.kind && cur.surfaces < prev.surfaces) {
                            return Err(malformed("restorations not in canonical order"));
                        }
                    }
                }
            }
        }
    }

    // Canonicality check: re-encoding the decoded chart must reproduce `inp` byte-for-byte.
    let re = encode_chart(m, &c)?;
    if re != inp {
        return Err(malformed("non-canonical or corrupted dental-chart stream"));
    }
    Ok(c)
}
