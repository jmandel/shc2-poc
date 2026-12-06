//! Bidirectional canonical codec walk for cycle-log-v2 (bit-identical to src/codec.ts).
//! Zero unsafe, zero floats, zero panics.

use crate::cm::*;
use crate::model::*;
use crate::util::*;
use crate::vocab::*;
use shc2_codec_kit::StrPoolReader;

pub enum PoolState<'p> {
    /// Encoder collects `\0`-terminated UTF-8 strings into a growable Buf (or skips if `record == false`).
    Enc { buf: Buf, record: bool },
    /// Decoder streams `\0`-terminated UTF-8 strings from `StrPoolReader`.
    Dec(StrPoolReader<'p>),
}

impl<'p> PoolState<'p> {
    pub fn code<M: Mem, I: Io>(
        &mut self,
        mem: &mut M,
        c: &mut Coder<I>,
        src: &[u8],
        out: &mut Buf,
        max_bytes: usize,
    ) -> R<()> {
        out.n = 0;
        match self {
            PoolState::Enc { buf, record } => {
                out.s(mem, src)?;
                if *record {
                    buf.s(mem, src)?;
                    buf.byte(mem, 0)?;
                }
                Ok(())
            }
            PoolState::Dec(reader) => {
                let s = reader.next_with_max(max_bytes)?;
                c.work = c.work.saturating_add(s.len() as u64);
                out.s(mem, s)?;
                Ok(())
            }
        }
    }
    pub fn raw_bytes(&self) -> &[u8] {
        match self {
            PoolState::Enc { buf, .. } => buf.as_slice(),
            PoolState::Dec(_) => &[],
        }
    }
    pub fn finish(&self) -> R<()> {
        match self {
            PoolState::Enc { .. } => Ok(()),
            PoolState::Dec(reader) => reader.finish(),
        }
    }
}

const NUM_GRIDS: [i64; 10] = [1, 2, 5, 10, 15, 25, 30, 50, 60, 100];
const TIME_GRIDS: [u32; 6] = [1, 5, 10, 15, 30, 60];

fn choose_dom_num_grid(vals: &[i64], v0: i64) -> (usize, i64, bool) {
    if vals.len() <= 1 { return (0, 1, true); }
    for idx in (1..NUM_GRIDS.len()).rev() {
        let g = at(&NUM_GRIDS, idx).max(1);
        let mut hits = 0usize;
        for &v in vals {
            if (v.wrapping_sub(v0)).checked_rem(g).unwrap_or(1) == 0 { hits += 1; }
        }
        if hits * 4 >= vals.len() * 3 {
            return (idx, g, hits == vals.len());
        }
    }
    (0, 1, true)
}

fn choose_dom_time_grid(mins: &[u16]) -> (usize, u32, bool) {
    if mins.is_empty() { return (0, 1, true); }
    for idx in (1..TIME_GRIDS.len()).rev() {
        let g = at(&TIME_GRIDS, idx).max(1);
        let mut hits = 0usize;
        for &m in mins {
            if (m as u32).checked_rem(g).unwrap_or(1) == 0 { hits += 1; }
        }
        if hits * 4 >= mins.len() * 3 {
            return (idx, g, hits == mins.len());
        }
    }
    (0, 1, true)
}

#[inline]
fn wrap_delta_1440(m: i32, r: i32) -> i32 {
    let mut d = (m - r) % 1440;
    if d < -720 { d += 1440; } else if d >= 720 { d -= 1440; }
    d
}

/// Exact integer match to JS `Math.round(num / g)` for `g > 0`.
#[inline]
fn js_round_div(num: i64, g: i64) -> i64 {
    if g <= 1 { return num; }
    let fl = num.checked_div_euclid(g).unwrap_or(0);
    let rem = num.checked_rem_euclid(g).unwrap_or(0);
    if rem * 2 >= g { fl + 1 } else { fl }
}

#[inline]
fn pack_off(idx: u32) -> u64 { if idx > 60 { (idx - 1) as u64 } else { idx as u64 } }
#[inline]
fn unpack_off(p: u64) -> u32 { if p >= 60 { (p + 1) as u32 } else { p as u32 } }

#[derive(Clone, Copy, Default)]
struct NumMeta {
    g: i64,
    v0: i64,
}
impl Pod for NumMeta {}

#[derive(Clone, Copy, Default)]
struct DoseRec {
    val: i64,
    scale: u8,
    unit: Sref,
}
impl Pod for DoseRec {}

/// Tracks each active per-day series in exact walk order for further entries & times.
#[derive(Clone, Copy, Default)]
struct ActiveSer {
    /// 0=bleed, 1=vol, 2=pain, 3=symp, 4=bbt, 5=skin, 6..12=coded 0..6, 13=sleep, 14=pill, 15=meds, 16..=custom
    id: u8,
    cat: u8,
    has_any_excl: bool,
    has_any_dose: bool,
    lo: i64,
    hi: i64,
    meta: NumMeta,
}
impl Pod for ActiveSer {}

pub struct Walk<'a, 'p, M: Mem, I: Io> {
    pub c: Coder<I>,
    pub mem: &'a mut M,
    pub m: &'a mut Model,
    pub cs: &'a mut Concepts,
    pub pool: PoolState<'p>,
    pres_ch: Chain,
    count_im: IntModel,
    int_im: IntModel,
    seen_c: Av<u32>,
    decl_sys: Av<u16>,
    c_choice4: Chain,
    c_choice3: Chain,
    c_sys: Chain,
    c_wk: Chain,
    c_sct_part: Chain,
    c_form: Chain,
    c_luhn: Chain,
    c_has_lbl: Chain,
    c_has_text: Chain,
    day_act: &'static mut [u8],
    // Dose state
    dose_seen: Av<DoseRec>,
    med_last_cid: Av<u32>,
    med_last_dose: Av<DoseRec>,
    dose_has_ch: Chain,
    dose_same_ch: Chain,
    dose_seen_ch: Chain,
    dose_im: IntModel,
    // Temp exclusion state
    excl_ch: Chain,
    excl_has_r_ch: Chain,
    excl_r_ch: Chain,
    // Scratch
    active: [ActiveSer; 64],
    nactive: usize,
    comp_meta: [[NumMeta; MAX_COMP]; MAX_CUSTOM],
}

impl<'a, 'p, M: Mem, I: Io> Walk<'a, 'p, M, I> {
    pub fn new(c: Coder<I>, mem: &'a mut M, m: &'a mut Model, cs: &'a mut Concepts, pool: PoolState<'p>) -> R<Self> {
        let pl = c.plain;
        Ok(Self {
            pres_ch: Chain::new(mem, pl, 0, 1)?,
            count_im: IntModel::new(mem, pl, 16, 16)?,
            int_im: IntModel::new(mem, pl, 32, 56)?,
            pool,
            seen_c: Av::with_cap(mem, 64)?,
            decl_sys: Av::with_cap(mem, 8)?,
            c_choice4: Chain::new(mem, pl, 12, tree_nodes(4))?,
            c_choice3: Chain::new(mem, pl, 12, tree_nodes(3))?,
            c_sys: Chain::new(mem, pl, 12, tree_nodes(4))?,
            c_wk: Chain::new(mem, pl, 0, tree_nodes(8))?,
            c_sct_part: Chain::new(mem, pl, 0, 1)?,
            c_form: Chain::new(mem, pl, 4, tree_nodes(3))?,
            c_luhn: Chain::new(mem, pl, 0, 1)?,
            c_has_lbl: Chain::new(mem, pl, 12, 1)?,
            c_has_text: Chain::new(mem, pl, 12, 1)?,
            day_act: &mut [],
            dose_seen: Av::empty(),
            med_last_cid: Av::empty(),
            med_last_dose: Av::empty(),
            dose_has_ch: Chain::new(mem, pl, 2, 1)?,
            dose_same_ch: Chain::new(mem, pl, 0, 1)?,
            dose_seen_ch: Chain::new(mem, pl, 0, 1)?,
            dose_im: IntModel::new(mem, pl, 2, 56)?,
            excl_ch: Chain::new(mem, pl, 2, 1)?,
            excl_has_r_ch: Chain::new(mem, pl, 0, 1)?,
            excl_r_ch: Chain::new(mem, pl, 0, tree_nodes(9))?,
            active: [ActiveSer::default(); 64],
            nactive: 0,
            comp_meta: [[NumMeta::default(); MAX_COMP]; MAX_CUSTOM],
            c,
            mem,
            m,
            cs,
        })
    }

    fn present(&mut self, val: bool) -> R<bool> {
        self.c.bit(&mut self.pres_ch, 0, val, 0)
    }
    fn count(&mut self, ctx: usize, max_bits: u32, val: usize) -> R<usize> {
        let any = self.present(val > 0)?;
        if !any { return Ok(0); }
        Ok(self.c.uint(&mut self.count_im, ctx, max_bits, (val.saturating_sub(1)) as u64)? as usize + 1)
    }

    fn concept(&mut self, slot_kind: usize, table: &[u32], val: u32) -> R<u32> {
        let prev_cat = self.c.cat;
        let has_tab = !table.is_empty();
        let (mut choice, mut t_idx, mut s_idx, mut b_idx) = (0usize, 0usize, 0usize, 0usize);
        if I::ENC {
            if let Some(i) = table.iter().position(|&x| x == val) {
                t_idx = i;
                choice = 0;
            } else if let Some(i) = self.seen_c.as_slice().iter().position(|&x| x == val) {
                s_idx = i;
                choice = if has_tab { 1 } else { 0 };
            } else if (val as usize) < self.cs.n_builtins {
                b_idx = val as usize;
                choice = if has_tab { 2 } else { 1 };
            } else {
                choice = if has_tab { 3 } else { 2 };
            }
        }
        choice = if has_tab {
            self.c.sym(&mut self.c_choice4, slot_kind, 4, choice)?
        } else {
            self.c.sym(&mut self.c_choice3, slot_kind, 3, choice)?
        };
        let eff = if has_tab { choice } else { choice + 1 };
        let out = if eff == 0 {
            let i = self.c.uni(table.len() as u64, t_idx as u64)? as usize;
            at(table, i)
        } else if eff == 1 {
            if self.seen_c.n == 0 { return Err(malformed("seen concept when none seen")); }
            let i = self.c.uni(self.seen_c.n as u64, s_idx as u64)? as usize;
            self.seen_c.get(i)
        } else if eff == 2 {
            self.c.uni(self.cs.n_builtins as u64, b_idx as u64)? as u32
        } else {
            self.c.cat = CAT_DECL;
            self.c.tr_begin(CAT_DECL, -1);
            let r = self.spell_concept(slot_kind, val)?;
            if self.c.tracer.is_some() {
                let mut tb = Buf::new(self.mem, 64)?;
                tb.s(self.mem, b"new concept ")?;
                tb.s(self.mem, self.cs.trace_bytes(r))?;
                self.c.tr_end(self.mem, tb.as_slice(), false)?;
            }
            self.c.cat = prev_cat;
            r
        };
        if !self.seen_c.as_slice().contains(&out) {
            self.seen_c.push(self.mem, out)?;
        }
        Ok(out)
    }

    fn spell_concept(&mut self, slot_kind: usize, val: u32) -> R<u32> {
        let mut sys_choice = 0usize;
        let mut wk_idx = 0usize;
        let mut dec_idx = 0usize;
        if I::ENC {
            let c = self.cs.list.get(val as usize);
            if c.is_text_only {
                sys_choice = 3;
            } else {
                let sid = c.sys;
                if (sid as usize) < WELL_KNOWN_SYSTEMS.len() {
                    sys_choice = 0;
                    wk_idx = sid as usize;
                } else if let Some(i) = self.decl_sys.as_slice().iter().position(|&x| x == sid) {
                    sys_choice = 1;
                    dec_idx = i;
                } else {
                    sys_choice = 2;
                }
            }
        }
        sys_choice = self.c.sym(&mut self.c_sys, slot_kind, 4, sys_choice)?;
        if sys_choice == 3 {
            let src = if I::ENC { self.cs.text_bytes(val) } else { &[] };
            let mut tb = Buf::new(self.mem, 128)?;
            self.pool.code(self.mem, &mut self.c, src, &mut tb, 800)?;
            if !I::ENC && !is_valid_text(tb.as_slice(), 128) {
                return Err(malformed("invalid decoded text-only concept"));
            }
            let cid = self.cs.intern_text_only(self.mem, tb.as_slice())?;
            return Ok(cid);
        }
        let sid: u16 = if sys_choice == 0 {
            wk_idx = self.c.sym(&mut self.c_wk, 0, WELL_KNOWN_SYSTEMS.len(), wk_idx)?;
            wk_idx as u16
        } else if sys_choice == 1 {
            if self.decl_sys.n == 0 { return Err(malformed("declared system when none")); }
            let i = self.c.uni(self.decl_sys.n as u64, dec_idx as u64)? as usize;
            self.decl_sys.get(i)
        } else {
            let src = if I::ENC { self.cs.sys_bytes(val) } else { &[] };
            let mut sb = Buf::new(self.mem, 128)?;
            self.pool.code(self.mem, &mut self.c, src, &mut sb, 255)?;
            if !I::ENC {
                if !is_valid_uri(sb.as_slice()) { return Err(malformed("invalid decoded URI")); }
                if well_known_idx(sb.as_slice()).is_some() { return Err(malformed("well-known system spelled as custom")); }
            }
            let id = self.cs.intern_sys(self.mem, sb.as_slice())?;
            if !I::ENC && self.decl_sys.as_slice().contains(&id) {
                return Err(malformed("duplicate custom system declaration"));
            }
            if !self.decl_sys.as_slice().contains(&id) {
                self.decl_sys.push(self.mem, id)?;
            }
            id
        };

        let mut cbuf = Buf::new(self.mem, 128)?;
        if sid == 0 {
            // SNOMED CT
            let code_b = if I::ENC { self.cs.code_bytes(val) } else { &[] };
            let part10_enc = I::ENC && code_b.len() >= 3 && at(code_b, code_b.len() - 3) == b'1';
            let part10 = self.c.bit(&mut self.c_sct_part, 0, part10_enc, 0)?;
            let item_enc = if I::ENC { parse_u64_ascii(code_b.get(..code_b.len().saturating_sub(3)).unwrap_or(&[])).unwrap_or(100).saturating_sub(100) } else { 0 };
            let item = self.c.uint(&mut self.int_im, 0, 50, item_enc)?.saturating_add(100);
            cbuf.u(self.mem, item)?;
            cbuf.s(self.mem, if part10 { b"10" } else { b"00" })?;
            let chk = verhoeff_check(cbuf.as_slice());
            cbuf.byte(self.mem, b'0' + chk)?;
            if !I::ENC && !is_valid_sctid(cbuf.as_slice()) {
                return Err(malformed("invalid decoded SNOMED CT id"));
            }
        } else {
            let sys_class = if sid == 1 { 0 } else if sid == 2 { 1 } else if (sid as usize) < WELL_KNOWN_SYSTEMS.len() { 2 } else { 3 };
            let code_b = if I::ENC { self.cs.code_bytes(val) } else { &[] };
            let mut form = 2usize;
            if I::ENC {
                if is_plain_num_code(code_b) { form = 0; }
                else if dash_code_split(code_b).is_some() { form = 1; }
                else { form = 2; }
            }
            form = self.c.sym(&mut self.c_form, sys_class, 3, form)?;
            if form == 0 {
                let n_enc = if I::ENC { parse_u64_ascii(code_b).unwrap_or(0) } else { 0 };
                let n = self.c.uint(&mut self.int_im, 1, 50, n_enc)?;
                cbuf.u(self.mem, n)?;
            } else if form == 1 {
                let (d_enc, c_enc) = if I::ENC { dash_code_split(code_b).unwrap_or((1, 0)) } else { (1, 0) };
                let num = self.c.uint(&mut self.int_im, 2, 48, d_enc.saturating_sub(1))?.saturating_add(1);
                cbuf.u(self.mem, num)?;
                let luhn = luhn_check(cbuf.as_slice());
                let is_luhn = self.c.bit(&mut self.c_luhn, 0, c_enc == luhn, 0)?;
                let chk = if is_luhn {
                    luhn
                } else {
                    let want = ((c_enc as i32 - luhn as i32 + 9).rem_euclid(10)) as u64;
                    let off = self.c.uni(9, want)? as u8;
                    (luhn + off + 1) % 10
                };
                cbuf.byte(self.mem, b'-')?;
                cbuf.byte(self.mem, b'0' + chk)?;
            } else {
                self.pool.code(self.mem, &mut self.c, code_b, &mut cbuf, 512)?;
                if !I::ENC && !is_valid_fhir_code(cbuf.as_slice()) { return Err(malformed("invalid decoded code")); }
            }
        }

        let sys_sr = self.cs.sys.get(sid as usize);
        let sys_slice = self.cs.st.get(sys_sr);
        let mut sys_copy = Buf::new(self.mem, sys_slice.len().max(1))?;
        sys_copy.s(self.mem, sys_slice)?;
        let cid = self.cs.intern(self.mem, sys_copy.as_slice(), cbuf.as_slice())?;

        if !self.cs.is_builtin_display(cid) {
            let lbl_enc = if I::ENC { self.cs.label_bytes(val) } else { &[] };
            let has_lbl = self.c.bit(&mut self.c_has_lbl, slot_kind, !lbl_enc.is_empty(), 0)?;
            if has_lbl {
                let mut lb = Buf::new(self.mem, 128)?;
                self.pool.code(self.mem, &mut self.c, lbl_enc, &mut lb, 800)?;
                if !I::ENC {
                    if !is_valid_text(lb.as_slice(), 128) { return Err(malformed("invalid decoded display")); }
                    let prev = self.cs.label_bytes(cid);
                    if !prev.is_empty() && prev != lb.as_slice() {
                        return Err(malformed("conflicting decoded display"));
                    }
                    self.cs.set_label(self.mem, cid, lb.as_slice())?;
                }
            }
            let txt_enc = if I::ENC { self.cs.text_bytes(val) } else { &[] };
            let has_txt = self.c.bit(&mut self.c_has_text, slot_kind, !txt_enc.is_empty(), 0)?;
            if has_txt {
                let mut tb = Buf::new(self.mem, 128)?;
                self.pool.code(self.mem, &mut self.c, txt_enc, &mut tb, 800)?;
                if !I::ENC {
                    if !is_valid_text(tb.as_slice(), 128) { return Err(malformed("invalid decoded text")); }
                    let prev = self.cs.text_bytes(cid);
                    if !prev.is_empty() && prev != tb.as_slice() {
                        return Err(malformed("conflicting decoded text"));
                    }
                    self.cs.set_text(self.mem, cid, tb.as_slice())?;
                }
            }
        }
        Ok(cid)
    }

    fn pdate(&mut self, fch: &mut Chain, yctx: usize, ref_year: i64, optional: bool, val: u32) -> R<u32> {
        let mut form = 0usize;
        if I::ENC {
            let f = pdate_form(val);
            form = if optional { f as usize } else { f.saturating_sub(1) as usize };
        }
        form = self.c.sym(fch, 0, if optional { 4 } else { 3 }, form)?;
        let kind = if optional { form } else { form + 1 };
        if kind == 0 { return Ok(PDATE_NONE); }
        let dy_enc = if I::ENC { ref_year - pdate_year(val) as i64 } else { 0 };
        let dy = self.c.sint(&mut self.int_im, yctx, 12, dy_enc)?;
        let y = ref_year.checked_sub(dy).ok_or(malformed("decoded year overflow"))?;
        if !(1900..=2150).contains(&y) { return Err(malformed("decoded year out of range")); }
        if kind == 1 { return Ok(pack_pdate(1, y as u32, 0, 0)); }
        let mo = self.c.uni(12, if I::ENC { pdate_month(val).saturating_sub(1) as u64 } else { 0 })? as u32 + 1;
        if kind == 2 { return Ok(pack_pdate(2, y as u32, mo, 0)); }
        let da = self.c.uni(31, if I::ENC { pdate_day(val).saturating_sub(1) as u64 } else { 0 })? as u32 + 1;
        if da > days_in_month(y as u32, mo) { return Err(malformed("impossible decoded date")); }
        Ok(pack_pdate(3, y as u32, mo, da))
    }

    fn code_med_dose(&mut self, cid: u32, has_any_dose: bool, has_enc: bool, d_enc: DoseRec) -> R<(bool, DoseRec)> {
        if !has_any_dose { return Ok((false, DoseRec::default())); }
        let last_pos = self.med_last_cid.as_slice().iter().position(|&x| x == cid);
        let has = self.c.bit(&mut self.dose_has_ch, if last_pos.is_some() { 1 } else { 0 }, has_enc, 0)?;
        if !has { return Ok((false, DoseRec::default())); }
        if let Some(lp) = last_pos {
            let last = self.med_last_dose.get(lp);
            let same_enc = I::ENC && d_enc.val == last.val && d_enc.scale == last.scale && self.cs.st.get(d_enc.unit) == self.cs.st.get(last.unit);
            if self.c.bit(&mut self.dose_same_ch, 0, same_enc, 0)? {
                return Ok((true, last));
            }
        }
        let mut seen_idx = usize::MAX;
        if I::ENC {
            let eu = self.cs.st.get(d_enc.unit);
            for i in 0..self.dose_seen.n {
                let s = self.dose_seen.get(i);
                if s.val == d_enc.val && s.scale == d_enc.scale && self.cs.st.get(s.unit) == eu {
                    seen_idx = i;
                    break;
                }
            }
        }
        let is_seen = if self.dose_seen.n > 0 { self.c.bit(&mut self.dose_seen_ch, 0, seen_idx != usize::MAX, 0)? } else { false };
        let out = if is_seen {
            let i = self.c.uni(self.dose_seen.n as u64, seen_idx as u64)? as usize;
            self.dose_seen.get(i)
        } else {
            let u_src = if I::ENC { self.cs.st.get(d_enc.unit) } else { &[] };
            let mut ub = Buf::new(self.mem, 32)?;
            self.pool.code(self.mem, &mut self.c, u_src, &mut ub, 64)?;
            if !I::ENC && !is_valid_unit(ub.as_slice()) { return Err(malformed("invalid decoded dose unit")); }
            let scale = self.c.uni(7, if I::ENC { d_enc.scale as u64 } else { 0 })? as u8;
            let val = self.c.uint(&mut self.dose_im, 0, 52, if I::ENC { (d_enc.val - 1) as u64 } else { 0 })? as i64 + 1;
            if val <= 0 || val > qty_max_for_scale(scale) { return Err(malformed("decoded dose out of bounds")); }
            let usr = self.cs.st.add(self.mem, ub.as_slice())?;
            let dr = DoseRec { val, scale, unit: usr };
            self.dose_seen.push(self.mem, dr)?;
            dr
        };
        if let Some(lp) = last_pos {
            self.med_last_dose.set(lp, out);
        } else {
            self.med_last_cid.push(self.mem, cid)?;
            self.med_last_dose.push(self.mem, out)?;
        }
        Ok((true, out))
    }

    fn code_temp_excl(&mut self, has_any_excl: bool, excl_enc: bool, reason_enc: i32) -> R<(u8, i32)> {
        if !has_any_excl { return Ok((0, -1)); }
        let ex = self.c.bit(&mut self.excl_ch, 0, excl_enc, 0)?;
        if !ex { return Ok((0, -1)); }
        let has_r = self.c.bit(&mut self.excl_has_r_ch, 0, reason_enc >= 0, 0)?;
        if !has_r { return Ok((1, -1)); }
        let sym_enc = if I::ENC { if (0..8).contains(&reason_enc) { reason_enc as usize } else { 8 } } else { 0 };
        let sym = self.c.sym(&mut self.excl_r_ch, 0, 9, sym_enc)?;
        if sym < 8 { return Ok((1, sym as i32)); }
        let cid = self.concept(2, &[], if I::ENC { (reason_enc - 8) as u32 } else { 0 })?;
        Ok((1, 8 + cid as i32))
    }

    /// Outlier-resilient numeric series (with per-day presence).
    fn code_num_series(
        &mut self,
        days: usize,
        ranged: bool,
        lo: i64,
        hi: i64,
        base_days: &[bool],
        base_vals: &[i64],
        out_has: &mut [bool],
        out_vals: &mut [i64],
        bleed_act: Option<&[u8]>,
    ) -> R<NumMeta> {
        let mut rec_ch = Chain::new(self.mem, self.c.plain, 12, 1)?;
        let mut pres_vals = Av::<i64>::empty();
        if I::ENC {
            for d in 0..days { if at(base_days, d) { pres_vals.push(self.mem, at(base_vals, d))?; } }
        }
        let v0_enc = if pres_vals.n > 0 { pres_vals.get(0) } else { lo };
        let is_const_enc = pres_vals.n <= 1 || pres_vals.as_slice().iter().all(|&x| x == v0_enc);
        let (gidx_enc, g_enc, all_g_enc) = if is_const_enc { (0, 1, true) } else { choose_dom_num_grid(pres_vals.as_slice(), v0_enc) };

        let (mut have, mut is_const, mut v0, mut g, mut all_on_grid) = (false, is_const_enc, v0_enc, g_enc, all_g_enc);
        let (mut last_q, mut ema_q, mut err_last, mut err_ema, mut act_mag) = (0i64, 0i64, 0i64, 0i64, 0i64);
        let mut on_grid_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut res_im = IntModel::new(self.mem, self.c.plain, 8, 56)?;
        let (mut prev, mut prev2) = (false, false);

        for d in 0..days {
            let cur_cat = self.c.cat;
            self.c.tr_begin(cur_cat, d as i16);
            let a = match bleed_act {
                Some(ba) => at(ba, d) as usize,
                None => (at(self.day_act, d) as usize).min(2),
            };
            let r_ctx = (prev as usize) + (prev2 as usize) * 2 + a.min(2) * 4;
            let r = self.c.bit(&mut rec_ch, r_ctx, I::ENC && at(base_days, d), 0)?;
            prev2 = prev;
            prev = r;
            put(out_has, d, r);
            if !r {
                self.c.tr_end(self.mem, b"", true)?;
                continue;
            }
            if let Some(x) = self.day_act.get_mut(d) { *x = x.saturating_add(1); }
            let day_val;
            if !have {
                is_const = self.c.flag(is_const)?;
                v0 = if ranged {
                    self.c.uni((hi - lo + 1) as u64, (v0 - lo) as u64)? as i64 + lo
                } else {
                    self.c.sint(&mut self.int_im, 5, 52, v0)?
                };
                if v0 < lo || v0 > hi { return Err(malformed("numeric v0 out of range")); }
                if !is_const {
                    let gi = self.c.uni(NUM_GRIDS.len() as u64, gidx_enc as u64)? as usize;
                    g = at(&NUM_GRIDS, gi);
                    all_on_grid = if g == 1 { true } else { self.c.flag(all_on_grid)? };
                } else {
                    g = 1;
                    all_on_grid = true;
                }
                have = true;
                put(out_vals, d, v0);
                day_val = v0;
            } else if is_const {
                put(out_vals, d, v0);
                day_val = v0;
            } else {
                let pred_q = if err_last <= err_ema { last_q } else { (ema_q + 128) >> 8 };
                let pred_v = v0.checked_add(pred_q.checked_mul(g).ok_or(malformed("num overflow"))?).ok_or(malformed("num overflow"))?;
                let ab = (bitlen((act_mag.max(0) as u64) + 1).saturating_sub(1) as usize).min(7);
                let cur_v = if I::ENC { at(base_vals, d) } else { 0 };
                let on_g = if all_on_grid { true } else { self.c.bit(&mut on_grid_ch, 0, (cur_v.wrapping_sub(v0)).checked_rem(g).unwrap_or(1) == 0, 0)? };
                let (v, q, mag) = if on_g {
                    let res_enc = if I::ENC { (cur_v.wrapping_sub(v0)).checked_div(g).unwrap_or(0) - pred_q } else { 0 };
                    let res = self.c.sint(&mut res_im, ab, 52, res_enc)?;
                    let q = pred_q.checked_add(res).ok_or(malformed("num overflow"))?;
                    let v = v0.checked_add(q.checked_mul(g).ok_or(malformed("num overflow"))?).ok_or(malformed("num overflow"))?;
                    (v, q, res.unsigned_abs())
                } else {
                    let res_enc = if I::ENC { cur_v - pred_v } else { 0 };
                    let res = self.c.sint(&mut res_im, ab, 52, res_enc)?;
                    let v = pred_v.checked_add(res).ok_or(malformed("num overflow"))?;
                    let q = js_round_div(v - v0, g);
                    (v, q, res.unsigned_abs())
                };
                if v < lo || v > hi { return Err(malformed("numeric value out of range")); }
                put(out_vals, d, v);
                day_val = v;
                let qf = q.saturating_mul(256);
                err_last = (err_last - (err_last >> 4)).saturating_add(qf.wrapping_sub(last_q.saturating_mul(256)).saturating_abs());
                err_ema = (err_ema - (err_ema >> 4)).saturating_add(qf.wrapping_sub(ema_q).saturating_abs());
                last_q = q;
                ema_q = ema_q.wrapping_add((qf.wrapping_sub(ema_q)) >> 3);
                act_mag = act_mag.wrapping_add(((mag.min(1 << 20) as i64) * 16 - act_mag) >> 3);
            }
            if self.c.tracer.is_some() {
                let mut tb = Buf::new(self.mem, 48)?;
                tb.s(self.mem, b"day ")?;
                tb.u(self.mem, d as u64)?;
                tb.byte(self.mem, b' ')?;
                tb.s(self.mem, cat_name(cur_cat).as_bytes())?;
                tb.s(self.mem, b": ")?;
                tb.i(self.mem, day_val)?;
                self.c.tr_end(self.mem, tb.as_slice(), false)?;
            }
        }
        Ok(NumMeta { g, v0 })
    }

    fn code_dense_num(&mut self, lo: i64, hi: i64, in_vals: &[i64], n: usize, out: &mut [i64]) -> R<NumMeta> {
        if n == 0 { return Ok(NumMeta { g: 1, v0: 0 }); }
        let v0_enc = if I::ENC { at(in_vals, 0) } else { lo };
        let is_const_enc = n <= 1 || (I::ENC && in_vals.iter().all(|&x| x == v0_enc));
        let (gidx_enc, _g_enc, all_g_enc) = if is_const_enc { (0, 1, true) } else { choose_dom_num_grid(in_vals, v0_enc) };

        let is_const = self.c.flag(is_const_enc)?;
        let v0 = self.c.sint(&mut self.int_im, 17, 52, v0_enc)?;
        if v0 < lo || v0 > hi { return Err(malformed("comp v0 out of range")); }
        let mut g = 1i64;
        let mut all_on_grid = true;
        if !is_const {
            let gi = self.c.uni(NUM_GRIDS.len() as u64, gidx_enc as u64)? as usize;
            g = at(&NUM_GRIDS, gi);
            all_on_grid = if g == 1 { true } else { self.c.flag(all_g_enc)? };
        }
        put(out, 0, v0);
        if is_const {
            for i in 1..n { put(out, i, v0); }
            return Ok(NumMeta { g: 1, v0 });
        }
        let mut on_grid_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut res_im = IntModel::new(self.mem, self.c.plain, 8, 56)?;
        let (mut last_q, mut ema_q, mut err_last, mut err_ema, mut act_mag) = (0i64, 0i64, 0i64, 0i64, 0i64);
        for i in 1..n {
            let pred_q = if err_last <= err_ema { last_q } else { (ema_q + 128) >> 8 };
            let pred_v = v0.checked_add(pred_q.checked_mul(g).ok_or(malformed("comp overflow"))?).ok_or(malformed("comp overflow"))?;
            let ab = (bitlen((act_mag.max(0) as u64) + 1).saturating_sub(1) as usize).min(7);
            let cur_v = if I::ENC { at(in_vals, i) } else { 0 };
            let on_g = if all_on_grid { true } else { self.c.bit(&mut on_grid_ch, 0, (cur_v.wrapping_sub(v0)).checked_rem(g).unwrap_or(1) == 0, 0)? };
            let (v, q, mag) = if on_g {
                let res = self.c.sint(&mut res_im, ab, 52, if I::ENC { (cur_v.wrapping_sub(v0)).checked_div(g).unwrap_or(0) - pred_q } else { 0 })?;
                let q = pred_q.checked_add(res).ok_or(malformed("comp overflow"))?;
                let v = v0.checked_add(q.checked_mul(g).ok_or(malformed("comp overflow"))?).ok_or(malformed("comp overflow"))?;
                (v, q, res.unsigned_abs())
            } else {
                let res = self.c.sint(&mut res_im, ab, 52, if I::ENC { cur_v - pred_v } else { 0 })?;
                let v = pred_v.checked_add(res).ok_or(malformed("comp overflow"))?;
                let q = js_round_div(v - v0, g);
                (v, q, res.unsigned_abs())
            };
            if v < lo || v > hi { return Err(malformed("comp val out of range")); }
            put(out, i, v);
            let qf = q.saturating_mul(256);
            err_last = (err_last - (err_last >> 4)).saturating_add(qf.wrapping_sub(last_q.saturating_mul(256)).saturating_abs());
            err_ema = (err_ema - (err_ema >> 4)).saturating_add(qf.wrapping_sub(ema_q).saturating_abs());
            last_q = q;
            ema_q = ema_q.wrapping_add((qf.wrapping_sub(ema_q)) >> 3);
            act_mag = act_mag.wrapping_add(((mag.min(1 << 20) as i64) * 16 - act_mag) >> 3);
        }
        Ok(NumMeta { g, v0 })
    }

    pub fn run(&mut self) -> R<()> {
        // ---- 1. Header ----
        self.c.cat = 0;
        self.c.tr_begin(0, -1);
        let has_dated = self.c.flag(self.m.has_dated)?;
        let (start, days) = if has_dated {
            let st = self.c.uni(36525, self.m.start as u64)? as u32;
            let max_span = (MAX_DAYS as u64).min(36525u64.saturating_sub(st as u64));
            let ds = self.c.uni(max_span, self.m.days.saturating_sub(1) as u64)? as usize + 1;
            (st, ds)
        } else {
            (0u32, 0usize)
        };
        let reduced = self.present(self.m.reduced)?;
        let has_exp = self.present(self.m.has_exp)?;
        let (exp_day, exp_tm) = if has_exp {
            let ed = self.c.uni(36525, self.m.exp_day as u64)? as u32;
            let em = self.c.uni(1440, if I::ENC { (tsecs(self.m.exp_tm) / 60) as u64 } else { 0 })? as u32;
            let es_enc = if I::ENC { tsecs(self.m.exp_tm) % 60 } else { 0 };
            let has_sec = self.c.flag(es_enc != 0)?;
            let es = if has_sec { self.c.uni(59, es_enc.saturating_sub(1) as u64)? as u32 + 1 } else { 0 };
            let eo = unpack_off(self.c.uni(119, if I::ENC { pack_off(toff(self.m.exp_tm)) } else { 0 })?);
            (ed, tpack(em * 60 + es, eo))
        } else {
            (0u32, TNONE)
        };
        if !I::ENC {
            self.m.has_dated = has_dated;
            self.m.start = start;
            self.m.days = days as u16;
            self.m.reduced = reduced;
            self.m.has_exp = has_exp;
            self.m.exp_day = exp_day;
            self.m.exp_tm = exp_tm;
        }
        self.day_act = if has_dated { alloc(self.mem, days)? } else { &mut [] };
        let ref_year = if has_dated { civil_from_days(start as i64 + EPOCH2000).0 as i64 } else { 2026 };
        let end_year = if has_dated { civil_from_days(start as i64 + days as i64 - 1 + EPOCH2000).0 as i64 } else { 2026 };

        self.c.tr_end(self.mem, b"card header and flags", false)?;
        let (any_time_enc, any_further_enc) = if I::ENC { self.scan_times_and_further() } else { (false, false) };
        self.c.cat = 24;
        self.c.tr_begin(24, -1);
        let has_times = self.present(any_time_enc)?;
        self.c.cat = 0;
        let has_further = if has_dated { self.present(any_further_enc)? } else { false };
        if !has_times && !has_further {
            self.c.tr_end(self.mem, b"no times of day and one entry per series per day on this card", false)?;
        } else {
            self.c.tr_end(self.mem, b"times of day flag", false)?;
        }

        // ---- 2. Patient ----
        self.c.cat = 1;
        self.c.tr_begin(1, -1);
        let pat_on = self.present(self.m.pat_on)?;
        if pat_on {
            self.m.pat_on = true;
            let has_f = self.c.flag(self.m.pat_family.len > 0)?;
            if has_f {
                let src = if I::ENC { self.cs.st.get(self.m.pat_family) } else { &[] };
                let mut fb = Buf::new(self.mem, 64)?;
                self.pool.code(self.mem, &mut self.c, src, &mut fb, 256)?;
                if !I::ENC {
                    if !is_valid_text(fb.as_slice(), 64) { return Err(malformed("invalid decoded family")); }
                    self.m.pat_family = self.cs.st.add(self.mem, fb.as_slice())?;
                }
            }
            let ng = self.c.uni(4, self.m.pat_ngiven as u64)? as usize;
            self.m.pat_ngiven = ng;
            for i in 0..ng {
                let src = if I::ENC { self.cs.st.get(at(&self.m.pat_given, i)) } else { &[] };
                let mut gb = Buf::new(self.mem, 64)?;
                self.pool.code(self.mem, &mut self.c, src, &mut gb, 256)?;
                if !I::ENC {
                    if !is_valid_text(gb.as_slice(), 64) { return Err(malformed("invalid decoded given")); }
                    let sr = self.cs.st.add(self.mem, gb.as_slice())?;
                    put(&mut self.m.pat_given, i, sr);
                }
            }
            let mut bd_ch = Chain::new(self.mem, self.c.plain, 0, tree_nodes(4))?;
            let bd = self.pdate(&mut bd_ch, 6, ref_year, true, self.m.pat_bd)?;
            if !I::ENC { self.m.pat_bd = bd; }
        }
        self.c.tr_end(self.mem, if pat_on { b"patient identity" } else { b"patient: absent" }, false)?;

        // ---- 3. Source ----
        self.c.cat = 2;
        self.c.tr_begin(2, -1);
        let src_on = self.present(self.m.src_on)?;
        if src_on {
            self.m.src_on = true;
            let ns = if I::ENC { self.cs.st.get(self.m.src_name) } else { &[] };
            let mut nb = Buf::new(self.mem, 64)?;
            self.pool.code(self.mem, &mut self.c, ns, &mut nb, 256)?;
            if !I::ENC {
                if !is_valid_text(nb.as_slice(), 64) { return Err(malformed("invalid decoded source.name")); }
                self.m.src_name = self.cs.st.add(self.mem, nb.as_slice())?;
            }
            let has_v = self.c.flag(self.m.src_ver.len > 0)?;
            if has_v {
                let vs = if I::ENC { self.cs.st.get(self.m.src_ver) } else { &[] };
                let mut vb = Buf::new(self.mem, 32)?;
                self.pool.code(self.mem, &mut self.c, vs, &mut vb, 128)?;
                if !I::ENC {
                    if !is_valid_text(vb.as_slice(), 32) { return Err(malformed("invalid decoded source.version")); }
                    self.m.src_ver = self.cs.st.add(self.mem, vb.as_slice())?;
                }
            }
        }
        self.c.tr_end(self.mem, if src_on { b"source application" } else { b"source: absent" }, false)?;

        // ---- 4. Conditions ----
        self.c.cat = 3;
        let n_cond = self.count(0, 15, self.m.conds.n)?;
        if n_cond > MAX_FACTS { return Err(malformed("too many conditions")); }
        if n_cond > 0 {
            let cond_tab = self.cs.cond_tab;
            let mut st_ch = Chain::new(self.mem, self.c.plain, 0, tree_nodes(7))?;
            let mut on_ch = Chain::new(self.mem, self.c.plain, 0, tree_nodes(4))?;
            for i in 0..n_cond {
                let cur = if I::ENC { self.m.conds.get(i) } else { Cond::default() };
                let code = self.concept(7, &cond_tab, cur.code)?;
                let st = self.c.sym(&mut st_ch, 0, 7, cur.status as usize)? as u8;
                let onset = self.pdate(&mut on_ch, 7, end_year, true, cur.onset)?;
                if !I::ENC { self.m.conds.push(self.mem, Cond { code, status: st, onset })?; }
            }
        }

        // ---- 5. Intervals ----
        if has_dated {
            self.c.cat = 4;
            let n_iv = self.count(2, 9, self.m.ivs.n)?;
            if n_iv > MAX_INTERVALS { return Err(malformed("too many intervals")); }
            if n_iv > 0 {
                let mut k_ch = Chain::new(self.mem, self.c.plain, 17, tree_nodes(16))?;
                let mut end_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
                let (mut prev_s, mut prev_k) = (0usize, 16usize);
                for i in 0..n_iv {
                    let cur = if I::ENC { self.m.ivs.get(i) } else { Iv::default() };
                    let s = prev_s + self.c.uint(&mut self.int_im, 11, 14, (cur.start as usize).saturating_sub(prev_s) as u64)? as usize;
                    if s >= days { return Err(malformed("interval start >= days")); }
                    let k_enc = if cur.kind >= 0 { cur.kind as usize } else { 15 };
                    let k = self.c.sym(&mut k_ch, prev_k, 16, k_enc)?;
                    let (kind, code, val) = if k < 15 {
                        (k as i8, 0, 0)
                    } else {
                        let co = self.concept(5, &[], cur.code)?;
                        let va = self.concept(5, &[], cur.val)?;
                        (-1i8, co, va)
                    };
                    let ends_last = self.c.bit(&mut end_ch, 0, cur.end as usize == days - 1, 0)?;
                    let e = if ends_last { days - 1 } else { s + self.c.uint(&mut self.int_im, 12, 14, (cur.end as usize).saturating_sub(s) as u64)? as usize };
                    if e >= days || e < s { return Err(malformed("interval end out of bounds")); }
                    if !I::ENC { self.m.ivs.push(self.mem, Iv { kind, code, val, start: s as u16, end: e as u16 })?; }
                    prev_s = s; prev_k = k;
                }
            }
        }

        // ---- 6. Procedures (unified list) ----
        self.c.cat = 5;
        let n_proc = self.count(3, 10, self.m.procs.n)?;
        if n_proc > MAX_PROCS { return Err(malformed("too many procedures")); }
        let mut timed_proc_idx = Av::<usize>::empty();
        if n_proc > 0 {
            let mut pd_ch = Chain::new(self.mem, self.c.plain, 0, tree_nodes(3))?;
            let mut pk_ch = Chain::new(self.mem, self.c.plain, 0, tree_nodes(14))?;
            for i in 0..n_proc {
                self.c.tr_begin(5, -1);
                let cur = if I::ENC { self.m.procs.get(i) } else { Proc { kind: -1, code: 0, date: 0, tm: TNONE } };
                let date = self.pdate(&mut pd_ch, 13, ref_year, false, cur.date)?;
                let k = self.c.sym(&mut pk_ch, 0, 14, if cur.kind >= 0 { cur.kind as usize } else { 13 })?;
                let (kind, code) = if k < 13 { (k as i8, 0) } else { (-1i8, self.concept(6, &[], cur.code)?) };
                if I::ENC {
                    if pdate_form(cur.date) == 3 { timed_proc_idx.push(self.mem, i)?; }
                } else {
                    let idx = self.m.procs.n;
                    self.m.procs.push(self.mem, Proc { kind, code, date, tm: TNONE })?;
                    if pdate_form(date) == 3 { timed_proc_idx.push(self.mem, idx)?; }
                }
                if self.c.tracer.is_some() {
                    let mut tb = Buf::new(self.mem, 64)?;
                    let mut db = [0u8; 10];
                    let dl = fmt_pdate(date, &mut db);
                    tb.s(self.mem, db.get(..dl).unwrap_or(&[]))?;
                    tb.s(self.mem, b" procedure: ")?;
                    if kind >= 0 { tb.s(self.mem, at(&PROCEDURE_NAMES, kind as usize).as_bytes())?; }
                    else { tb.s(self.mem, self.cs.trace_bytes(code))?; }
                    self.c.tr_end(self.mem, tb.as_slice(), false)?;
                }
            }
        }

        if has_dated {
            // ---- 7. Answers ----
            self.c.cat = 6;
            let n_ans = self.count(5, 15, self.m.ans.n)?;
            if n_ans > MAX_FACTS { return Err(malformed("too many answers")); }
            if n_ans > 0 {
                let mut sd_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
                let mut q_ch = Chain::new(self.mem, self.c.plain, 8, tree_nodes(7))?;
                let mut a0 = Chain::new(self.mem, self.c.plain, 0, tree_nodes(9))?;
                let mut a3 = Chain::new(self.mem, self.c.plain, 0, tree_nodes(3))?;
                let mut a4 = Chain::new(self.mem, self.c.plain, 0, tree_nodes(5))?;
                let (mut prev_d, mut prev_q) = (0usize, 0usize);
                for i in 0..n_ans {
                    self.c.tr_begin(6, -1);
                    let cur = if I::ENC { self.m.ans.get(i) } else { Ans { q: 0, day: 0, is_esc: false, val: 0, tm: TNONE } };
                    let d = if i == 0 {
                        self.c.uni(days as u64, cur.day as u64)? as usize
                    } else {
                        let same = self.c.bit(&mut sd_ch, 0, cur.day as usize == prev_d, 0)?;
                        if same { prev_d } else {
                            if prev_d + 1 >= days { return Err(malformed("answer day overflow")); }
                            prev_d + 1 + self.c.uni((days - prev_d - 1) as u64, (cur.day as usize).saturating_sub(prev_d + 1) as u64)? as usize
                        }
                    };
                    let q_ctx = if i > 0 && d == prev_d { prev_q + 1 } else { 0 };
                    let q = self.c.sym(&mut q_ch, q_ctx, 7, cur.q as usize)?;
                    let (is_esc, val) = if let Some((lo, hi, _)) = q_range(q) {
                        (false, self.c.uni((hi - lo + 1) as u64, (cur.val - lo) as u64)? as i64 + lo)
                    } else {
                        let n_a = q_answers(q).len();
                        let sym_enc = if I::ENC { if cur.is_esc { n_a } else { cur.val as usize } } else { 0 };
                        let ach = match q { 0 => &mut a0, 3 => &mut a3, _ => &mut a4 };
                        let sym = self.c.sym(ach, 0, n_a + 1, sym_enc)?;
                        if sym < n_a { (false, sym as i64) } else { (true, self.concept(9, &[], cur.val as u32)? as i64) }
                    };
                    if !I::ENC { self.m.ans.push(self.mem, Ans { q: q as u8, day: d as u16, is_esc, val, tm: TNONE })?; }
                    if self.c.tracer.is_some() {
                        if let Some(tr) = self.c.tracer.as_mut() { if tr.depth > 0 { tr.stack[(tr.depth - 1).min(7)].1 = d as i16; } }
                        let mut tb = Buf::new(self.mem, 64)?;
                        tb.s(self.mem, b"day ")?; tb.u(self.mem, d as u64)?; tb.s(self.mem, b" answer: ")?;
                        tb.s(self.mem, at(&QUESTION_NAMES, q).as_bytes())?;
                        tb.s(self.mem, b" = ")?;
                        if let Some((_, _, u)) = q_range(q) { tb.i(self.mem, val)?; tb.byte(self.mem, b' ')?; tb.s(self.mem, u.as_bytes())?; }
                        else if !is_esc { tb.s(self.mem, at(q_answers(q), val as usize).0.as_bytes())?; }
                        else { tb.s(self.mem, self.cs.trace_bytes(val as u32))?; }
                        self.c.tr_end(self.mem, tb.as_slice(), false)?;
                    }
                    prev_d = d; prev_q = q;
                }
            }

            // ---- 8..17 Built-in per-day series ----
            let bleed_act: &'static mut [u8] = alloc(self.mem, days)?;
            self.walk_cat_builtin(0, 7, days, 8, true)?;
            for i in 0..self.m.bleeding.n {
                let it = self.m.bleeding.get(i);
                let d = it.day as usize;
                if at(bleed_act, d) == 0 {
                    put(bleed_act, d, if it.val == 0 || it.val == 1 { 1 } else { 2 });
                }
            }
            self.walk_num_builtin(1, 8, days, 0, 500, Some(bleed_act))?;
            self.walk_cat_builtin(2, 9, days, 11, false)?;
            self.walk_set_builtin(3, 10, days, 0, false)?;
            self.walk_temp_builtin(4, 11, days, false)?;
            self.walk_temp_builtin(5, 12, days, true)?;
            for s in 0..7 {
                self.walk_cat_builtin(6 + s as u8, 13 + s, days, level_count(s) + 1, true)?;
            }
            self.walk_num_builtin(13, 20, days, 0, 1440, None)?;
            self.walk_cat_builtin(14, 21, days, 2, false)?;
            self.walk_set_builtin(15, 22, days, 1, true)?;

            // ---- 18. Custom Series ----
            self.c.cat = 23;
            let n_cust = self.count(6, 6, self.m.ncustom)?;
            if n_cust > MAX_CUSTOM { return Err(malformed("too many custom series")); }
            if !I::ENC { self.m.ncustom = n_cust; }
            let mut sh_ch = Chain::new(self.mem, self.c.plain, 0, tree_nodes(4))?;
            let mut csh_ch = Chain::new(self.mem, self.c.plain, 0, tree_nodes(3))?;
            for ci in 0..n_cust {
                self.c.cat = 23;
                let code_enc = if I::ENC { self.m.cust(ci).code } else { 0 };
                let code = self.concept(3, &[], code_enc)?;
                let sh_enc = if I::ENC { self.m.cust(ci).shape as usize } else { 0 };
                let sh = self.c.sym(&mut sh_ch, 0, 4, sh_enc)? as u8;
                if !I::ENC {
                    self.m.cust_mut(ci).code = code;
                    self.m.cust_mut(ci).shape = sh;
                }
                match sh {
                    0 => self.walk_custom_bool(ci, days)?,
                    1 => self.walk_custom_coded(ci, days)?,
                    2 => self.walk_custom_qty(ci, days)?,
                    _ => self.walk_custom_comp(ci, days, &mut csh_ch)?,
                }
            }

            // ---- 20. Further Entries ----
            if has_further {
                self.walk_further(days)?;
            }
        }

        // ---- 21. Times of Day ----
        if has_times {
            self.walk_times(days, &timed_proc_idx)?;
        }

        Ok(())
    }

    fn scan_times_and_further(&self) -> (bool, bool) {
        fn scan_sc(av: &Av<ScalarItem>, ht: &mut bool, hf: &mut bool) {
            let mut prev_d = u16::MAX;
            for i in 0..av.n {
                let x = av.get(i);
                if x.tm != TNONE { *ht = true; }
                if x.day == prev_d { *hf = true; }
                prev_d = x.day;
            }
        }
        fn scan_tm(av: &Av<TempItem>, ht: &mut bool, hf: &mut bool) {
            let mut prev_d = u16::MAX;
            for i in 0..av.n {
                let x = av.get(i);
                if x.tm != TNONE { *ht = true; }
                if x.day == prev_d { *hf = true; }
                prev_d = x.day;
            }
        }
        fn scan_set(av: &Av<SetItem>, ht: &mut bool, hf: &mut bool) {
            for i in 0..av.n {
                let x = av.get(i);
                if x.tm != TNONE { *ht = true; }
                for j in 0..i {
                    let y = av.get(j);
                    if y.day == x.day && y.concept == x.concept { *hf = true; break; }
                }
            }
        }
        let mut ht = false;
        let mut hf = false;
        for i in 0..self.m.ans.n { if self.m.ans.get(i).tm != TNONE { ht = true; } }
        for i in 0..self.m.procs.n { if self.m.procs.get(i).tm != TNONE { ht = true; } }
        scan_sc(&self.m.bleeding, &mut ht, &mut hf); scan_sc(&self.m.volume, &mut ht, &mut hf); scan_sc(&self.m.pain, &mut ht, &mut hf);
        scan_sc(&self.m.sleep, &mut ht, &mut hf); scan_sc(&self.m.pill, &mut ht, &mut hf);
        for k in 0..7 { scan_sc(&self.m.coded[k], &mut ht, &mut hf); }
        scan_tm(&self.m.bbt, &mut ht, &mut hf); scan_tm(&self.m.skin, &mut ht, &mut hf);
        scan_set(&self.m.symptoms, &mut ht, &mut hf);
        for i in 0..self.m.meds.n {
            let x = self.m.meds.get(i);
            if x.tm != TNONE { ht = true; }
            for j in 0..i {
                let y = self.m.meds.get(j);
                if y.day == x.day && y.concept == x.concept { hf = true; break; }
            }
        }
        for ci in 0..self.m.ncustom.min(MAX_CUSTOM) {
            let c = self.m.cust(ci);
            match c.shape {
                0 | 2 => scan_sc(&c.scalar, &mut ht, &mut hf),
                1 => scan_set(&c.set, &mut ht, &mut hf),
                _ => {
                    let mut prev_d = u16::MAX;
                    for i in 0..c.readings.n {
                        let x = c.readings.get(i);
                        if x.tm != TNONE { ht = true; }
                        if x.day == prev_d { hf = true; }
                        prev_d = x.day;
                    }
                }
            }
        }
        (ht, hf)
    }

    fn scalar_av(&self, sid: u8) -> &Av<ScalarItem> {
        model_scalar_av(self.m, sid)
    }
    fn scalar_av_mut(&mut self, sid: u8) -> &mut Av<ScalarItem> {
        model_scalar_av_mut(self.m, sid)
    }

    fn walk_cat_builtin(&mut self, sid: u8, cat: usize, days: usize, k_syms: usize, allow_esc: bool) -> R<()> {
        self.c.cat = cat;
        let used = self.present(I::ENC && self.scalar_av(sid).n > 0)?;
        if !used { return Ok(()); }
        let base_has: &'static mut [bool] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let base_val: &'static mut [i64] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        if I::ENC {
            let av = self.scalar_av(sid);
            for i in 0..av.n {
                let it = av.get(i);
                let d = it.day as usize;
                if !at(base_has, d) { put(base_has, d, true); put(base_val, d, it.val); }
            }
        }
        self.code_cat_days(sid, cat, days, k_syms, allow_esc, base_has, base_val)?;
        let n = self.nactive;
        put(&mut self.active, n, ActiveSer { id: sid, cat: cat as u8, lo: 0, hi: k_syms as i64, ..ActiveSer::default() });
        self.nactive += 1;
        Ok(())
    }

    fn walk_custom_bool(&mut self, ci: usize, days: usize) -> R<()> {
        let sid = 16 + ci as u8;
        let base_has: &'static mut [bool] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let base_val: &'static mut [i64] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        if I::ENC {
            let av = &self.m.cust(ci).scalar;
            for i in 0..av.n {
                let it = av.get(i);
                let d = it.day as usize;
                if !at(base_has, d) { put(base_has, d, true); put(base_val, d, it.val); }
            }
        }
        self.code_cat_days(sid, 23, days, 2, false, base_has, base_val)?;
        let n = self.nactive;
        put(&mut self.active, n, ActiveSer { id: sid, cat: 23, lo: 0, hi: 2, ..ActiveSer::default() });
        self.nactive += 1;
        Ok(())
    }

    fn code_cat_days(&mut self, sid: u8, cat: usize, days: usize, k_syms: usize, allow_esc: bool, base_has: &[bool], base_val: &[i64]) -> R<()> {
        let mut rec_ch = Chain::new(self.mem, self.c.plain, 12, 1)?;
        let mut val_ch = Chain::new(self.mem, self.c.plain, k_syms + 1, tree_nodes(k_syms))?;
        let mut new_esc_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut escapes = Av::<u32>::empty();
        let (mut prev, mut prev2, mut last_sym) = (false, false, k_syms);
        for d in 0..days {
            self.c.tr_begin(cat, d as i16);
            let a = (at(self.day_act, d) as usize).min(2);
            let r = self.c.bit(&mut rec_ch, (prev as usize) + (prev2 as usize) * 2 + a * 4, I::ENC && at(base_has, d), 0)?;
            prev2 = prev; prev = r;
            if !r {
                self.c.tr_end(self.mem, b"", true)?;
                continue;
            }
            if let Some(x) = self.day_act.get_mut(d) { *x = x.saturating_add(1); }
            let cv = if I::ENC { at(base_val, d) } else { 0 };
            let sym_enc = if I::ENC { if allow_esc && cv < 0 { k_syms - 1 } else { cv as usize } } else { 0 };
            let sym = self.c.sym(&mut val_ch, last_sym, k_syms, sym_enc)?;
            let out_v = if allow_esc && sym == k_syms - 1 {
                let cid_enc = if I::ENC { (-cv - 1) as u32 } else { 0 };
                let pos = if I::ENC { escapes.as_slice().iter().position(|&x| x == cid_enc) } else { None };
                let is_new = if escapes.n == 0 { true } else { self.c.bit(&mut new_esc_ch, 0, pos.is_none(), 0)? };
                let cid = if is_new {
                    let c = self.concept(2, &[], cid_enc)?;
                    escapes.push(self.mem, c)?;
                    c
                } else {
                    let i = self.c.uni(escapes.n as u64, pos.unwrap_or(0) as u64)? as usize;
                    escapes.get(i)
                };
                -(cid as i64) - 1
            } else {
                sym as i64
            };
            if !I::ENC {
                model_scalar_av_mut(self.m, sid).push(self.mem, ScalarItem { day: d as u16, val: out_v, tm: TNONE })?;
            }
            if self.c.tracer.is_some() {
                let mut tb = Buf::new(self.mem, 48)?;
                tb.s(self.mem, b"day ")?;
                tb.u(self.mem, d as u64)?;
                tb.byte(self.mem, b' ')?;
                tb.s(self.mem, cat_name(cat).as_bytes())?;
                tb.s(self.mem, b": ")?;
                if sid == 0 {
                    if sym < 7 {
                        tb.s(self.mem, at(&BLEEDING_NAMES, sym).as_bytes())?;
                    } else {
                        tb.s(self.mem, self.cs.trace_bytes((-out_v - 1) as u32))?;
                    }
                }
                else if sid == 14 { tb.s(self.mem, at(&PILL_NAMES, sym.min(1)).as_bytes())?; }
                else { tb.i(self.mem, sym as i64)?; }
                self.c.tr_end(self.mem, tb.as_slice(), false)?;
            }
            last_sym = sym;
        }
        Ok(())
    }

    fn walk_num_builtin(&mut self, sid: u8, cat: usize, days: usize, lo: i64, hi: i64, bleed_act: Option<&[u8]>) -> R<()> {
        self.c.cat = cat;
        let used = self.present(I::ENC && self.scalar_av(sid).n > 0)?;
        if !used { return Ok(()); }
        let base_has: &'static mut [bool] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let base_val: &'static mut [i64] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        if I::ENC {
            let av = self.scalar_av(sid);
            for i in 0..av.n {
                let it = av.get(i);
                let d = it.day as usize;
                if !at(base_has, d) { put(base_has, d, true); put(base_val, d, it.val); }
            }
        }
        let out_has: &'static mut [bool] = if !I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let out_val: &'static mut [i64] = if !I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let meta = self.code_num_series(days, true, lo, hi, base_has, base_val, out_has, out_val, bleed_act)?;
        if !I::ENC {
            for d in 0..days {
                if at(out_has, d) {
                    model_scalar_av_mut(self.m, sid).push(self.mem, ScalarItem { day: d as u16, val: at(out_val, d), tm: TNONE })?;
                }
            }
        }
        let n = self.nactive;
        put(&mut self.active, n, ActiveSer { id: sid, cat: cat as u8, lo, hi, meta, ..ActiveSer::default() });
        self.nactive += 1;
        Ok(())
    }

    fn walk_custom_qty(&mut self, ci: usize, days: usize) -> R<()> {
        let sid = 16 + ci as u8;
        let u_src = if I::ENC { self.cs.st.get(self.m.cust(ci).unit) } else { &[] };
        let mut ub = Buf::new(self.mem, 32)?;
        self.pool.code(self.mem, &mut self.c, u_src, &mut ub, 64)?;
        if !I::ENC {
            if !is_valid_unit(ub.as_slice()) { return Err(malformed("invalid decoded custom unit")); }
            self.m.cust_mut(ci).unit = self.cs.st.add(self.mem, ub.as_slice())?;
        }
        let sc = self.c.uni(7, if I::ENC { self.m.cust(ci).scale as u64 } else { 0 })? as u8;
        if !I::ENC { self.m.cust_mut(ci).scale = sc; }
        let max_abs = qty_max_for_scale(sc);
        let base_has: &'static mut [bool] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let base_val: &'static mut [i64] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        if I::ENC {
            let av = &self.m.cust(ci).scalar;
            for i in 0..av.n {
                let it = av.get(i);
                let d = it.day as usize;
                if !at(base_has, d) { put(base_has, d, true); put(base_val, d, it.val); }
            }
        }
        let out_has: &'static mut [bool] = if !I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let out_val: &'static mut [i64] = if !I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let meta = self.code_num_series(days, false, -max_abs, max_abs, base_has, base_val, out_has, out_val, None)?;
        if !I::ENC {
            for d in 0..days {
                if at(out_has, d) {
                    self.m.cust_mut(ci).scalar.push(self.mem, ScalarItem { day: d as u16, val: at(out_val, d), tm: TNONE })?;
                }
            }
        }
        let n = self.nactive;
        put(&mut self.active, n, ActiveSer { id: sid, cat: 23, lo: -max_abs, hi: max_abs, meta, ..ActiveSer::default() });
        self.nactive += 1;
        Ok(())
    }

    fn walk_temp_builtin(&mut self, sid: u8, cat: usize, days: usize, is_skin: bool) -> R<()> {
        self.c.cat = cat;
        let used_enc = if is_skin { self.m.skin_on && self.m.skin.n > 0 } else { self.m.bbt_on && self.m.bbt.n > 0 };
        if !self.present(used_enc)? { return Ok(()); }
        let skin_abs = if is_skin { self.c.flag(self.m.skin_abs)? } else { false };
        let degf = self.c.flag(if is_skin { self.m.skin_degf } else { self.m.bbt_degf })?;
        let any_excl_enc = I::ENC && {
            let av = if is_skin { &self.m.skin } else { &self.m.bbt };
            (0..av.n).any(|i| av.get(i).excluded != 0)
        };
        let has_any_excl = self.c.flag(any_excl_enc)?;
        if !I::ENC {
            if is_skin { self.m.skin_on = true; self.m.skin_abs = skin_abs; self.m.skin_degf = degf; }
            else { self.m.bbt_on = true; self.m.bbt_degf = degf; }
        }
        let kind_id = if !is_skin { 0 } else if skin_abs { 2 } else { 1 };
        let (lo, hi) = temp_bounds(kind_id, degf);
        let base_has: &'static mut [bool] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let base_val: &'static mut [i64] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let base_item: &'static mut [TempItem] = if I::ENC { alloc(self.mem, days)? } else { &mut [] };
        if I::ENC {
            let av = if is_skin { &self.m.skin } else { &self.m.bbt };
            for i in 0..av.n {
                let it = av.get(i);
                let d = it.day as usize;
                if !at(base_has, d) { put(base_has, d, true); put(base_val, d, it.val); put(base_item, d, it); }
            }
        }
        let out_has: &'static mut [bool] = alloc(self.mem, days)?;
        let out_val: &'static mut [i64] = if !I::ENC { alloc(self.mem, days)? } else { &mut [] };
        let meta = self.code_num_series(days, true, lo, hi, base_has, base_val, out_has, out_val, None)?;
        for d in 0..days {
            if !at(out_has, d) { continue; }
            let orig = at(base_item, d);
            let (ex, re) = self.code_temp_excl(has_any_excl, orig.excluded != 0, orig.reason)?;
            if !I::ENC {
                let av = if is_skin { &mut self.m.skin } else { &mut self.m.bbt };
                av.push(self.mem, TempItem { day: d as u16, val: at(out_val, d), tm: TNONE, excluded: ex, reason: re })?;
            }
        }
        let n = self.nactive;
        put(&mut self.active, n, ActiveSer { id: sid, cat: cat as u8, has_any_excl, lo, hi, meta, ..ActiveSer::default() });
        self.nactive += 1;
        Ok(())
    }

    fn walk_set_builtin(&mut self, sid: u8, cat: usize, days: usize, slot_kind: usize, is_med: bool) -> R<()> {
        self.c.cat = cat;
        let used_enc = I::ENC && if is_med { self.m.meds.n > 0 } else { self.m.symptoms.n > 0 };
        if !self.present(used_enc)? { return Ok(()); }
        let tab: &[u32] = if is_med { &self.cs.med_tab.clone() } else { &self.cs.sym_tab.clone() };
        self.code_set_days(sid, cat, days, slot_kind, tab, is_med)?;
        Ok(())
    }

    fn walk_custom_coded(&mut self, ci: usize, days: usize) -> R<()> {
        self.code_set_days(16 + ci as u8, 23, days, 4, &[], false)
    }

    fn code_set_days(&mut self, sid: u8, cat: usize, days: usize, slot_kind: usize, table: &[u32], is_med: bool) -> R<()> {
        let mut has_any_dose = false;
        if is_med {
            let enc_hd = I::ENC && (0..self.m.meds.n).any(|i| self.m.meds.get(i).has_dose != 0);
            has_any_dose = self.c.flag(enc_hd)?;
        }
        let mut rec_ch = Chain::new(self.mem, self.c.plain, 12, 1)?;
        const SCAN: usize = 24;
        let mut item_ch = Chain::new(self.mem, self.c.plain, SCAN * 9, 1)?;
        let mut miss_ch = Chain::new(self.mem, self.c.plain, SCAN * 3 + 1, 1)?;
        let mut vocab = Av::<u32>::with_cap(self.mem, 32)?;
        let mut prev_state = [0u8; SCAN];
        let (mut prev, mut prev2) = (false, false);

        for d in 0..days {
            // Collect encoder's unique base items for day d in canonical concept order
            let mut day_cids = Av::<u32>::empty();
            let mut day_meds = Av::<MedItem>::empty();
            if I::ENC {
                if is_med {
                    for i in 0..self.m.meds.n {
                        let it = self.m.meds.get(i);
                        if it.day as usize == d && !day_cids.as_slice().contains(&it.concept) {
                            day_cids.push(self.mem, it.concept)?;
                            day_meds.push(self.mem, it)?;
                        }
                    }
                    let cs = &*self.cs;
                    sort_by(self.mem, day_meds.as_mut_slice(), |a, b| cs.cmp_with_table(a.concept, b.concept, &cs.med_tab))?;
                    day_cids.n = 0;
                    for i in 0..day_meds.n { day_cids.push(self.mem, day_meds.get(i).concept)?; }
                } else {
                    let av = if sid == 3 { &self.m.symptoms } else { &self.m.cust(sid.saturating_sub(16) as usize).set };
                    for i in 0..av.n {
                        let it = av.get(i);
                        if it.day as usize == d && !day_cids.as_slice().contains(&it.concept) {
                            day_cids.push(self.mem, it.concept)?;
                        }
                    }
                    let cs = &*self.cs;
                    if sid == 3 {
                        sort_by(self.mem, day_cids.as_mut_slice(), |a, b| cs.cmp_with_table(a, b, &cs.sym_tab))?;
                    } else {
                        sort_by(self.mem, day_cids.as_mut_slice(), |a, b| cs.cmp_any(a, b))?;
                    }
                }
            }
            self.c.tr_begin(cat, d as i16);
            let a = (at(self.day_act, d) as usize).min(2);
            let r = self.c.bit(&mut rec_ch, (prev as usize) + (prev2 as usize) * 2 + a * 4, I::ENC && day_cids.n > 0, 0)?;
            prev2 = prev; prev = r;
            if !r {
                self.c.tr_end(self.mem, b"", true)?;
                prev_state = [0; SCAN];
                continue;
            }
            if let Some(x) = self.day_act.get_mut(d) { *x = x.saturating_add(1); }

            let mut today_cnt = 0usize;
            let mut next_state = [0u8; SCAN];
            let scan_len = vocab.n.min(SCAN);
            for s in 0..scan_len {
                let ck = vocab.get(s);
                let pos_enc = if I::ENC { day_cids.as_slice().iter().position(|&x| x == ck) } else { None };
                let cnt_b = today_cnt.min(2);
                let pres = self.c.bit(&mut item_ch, (s * 3 + at(&prev_state, s) as usize) * 3 + cnt_b, pos_enc.is_some(), 0)?;
                if pres {
                    today_cnt += 1;
                    if is_med {
                        let orig = pos_enc.map(|p| day_meds.get(p)).unwrap_or_default();
                        let miss = self.c.bit(&mut miss_ch, s * 3 + at(&prev_state, s) as usize, orig.missed != 0, 0)?;
                        let (hd, dr) = self.code_med_dose(ck, has_any_dose, orig.has_dose != 0, DoseRec { val: orig.dose_val, scale: orig.dose_scale, unit: orig.dose_unit })?;
                        put(&mut next_state, s, if miss { 2 } else { 1 });
                        if !I::ENC {
                            self.m.meds.push(self.mem, MedItem { day: d as u16, concept: ck, missed: miss as u8, tm: TNONE, has_dose: hd as u8, dose_val: dr.val, dose_scale: dr.scale, dose_unit: dr.unit })?;
                        }
                    } else {
                        put(&mut next_state, s, 1);
                        if !I::ENC {
                            let av = if sid == 3 { &mut self.m.symptoms } else { &mut self.m.cust_mut(sid.saturating_sub(16) as usize).set };
                            av.push(self.mem, SetItem { day: d as u16, concept: ck, tm: TNONE })?;
                        }
                    }
                }
            }

            // Known beyond SCAN
            if vocab.n > SCAN {
                let mut extra_enc = Av::<usize>::empty();
                if I::ENC {
                    for s in SCAN..vocab.n {
                        if day_cids.as_slice().contains(&vocab.get(s)) { extra_enc.push(self.mem, s)?; }
                    }
                }
                let n_ex = self.c.uint(&mut self.int_im, 14, 15, extra_enc.n as u64)? as usize;
                let mut cur_pos = SCAN;
                for j in 0..n_ex {
                    if cur_pos >= vocab.n { return Err(malformed("extra known index overflow")); }
                    let rem = (vocab.n - cur_pos) as u64;
                    let gap = self.c.uni(rem, if I::ENC { (extra_enc.get(j) - cur_pos) as u64 } else { 0 })? as usize;
                    let idx = cur_pos + gap;
                    cur_pos = idx + 1;
                    let ck = vocab.get(idx);
                    today_cnt += 1;
                    if is_med {
                        let pos_enc = if I::ENC { day_cids.as_slice().iter().position(|&x| x == ck) } else { None };
                        let orig = pos_enc.map(|p| day_meds.get(p)).unwrap_or_default();
                        let miss = self.c.bit(&mut miss_ch, SCAN * 3, orig.missed != 0, 0)?;
                        let (hd, dr) = self.code_med_dose(ck, has_any_dose, orig.has_dose != 0, DoseRec { val: orig.dose_val, scale: orig.dose_scale, unit: orig.dose_unit })?;
                        if !I::ENC {
                            self.m.meds.push(self.mem, MedItem { day: d as u16, concept: ck, missed: miss as u8, tm: TNONE, has_dose: hd as u8, dose_val: dr.val, dose_scale: dr.scale, dose_unit: dr.unit })?;
                        }
                    } else if !I::ENC {
                        let av = if sid == 3 { &mut self.m.symptoms } else { &mut self.m.cust_mut(sid.saturating_sub(16) as usize).set };
                        av.push(self.mem, SetItem { day: d as u16, concept: ck, tm: TNONE })?;
                    }
                }
            }

            // New concepts introduced today
            let mut new_pos = Av::<usize>::empty();
            if I::ENC {
                for i in 0..day_cids.n {
                    if !vocab.as_slice().contains(&day_cids.get(i)) { new_pos.push(self.mem, i)?; }
                }
            }
            let n_new = if today_cnt == 0 {
                self.c.uint(&mut self.int_im, 15, 15, new_pos.n.saturating_sub(1) as u64)? as usize + 1
            } else {
                self.c.uint(&mut self.int_im, 16, 15, new_pos.n as u64)? as usize
            };
            if n_new > MAX_FACTS { return Err(malformed("too many new set items")); }
            for j in 0..n_new {
                let p_enc = if I::ENC { new_pos.get(j) } else { 0 };
                let ck = self.concept(slot_kind, table, if I::ENC { day_cids.get(p_enc) } else { 0 })?;
                let v_idx = vocab.n;
                vocab.push(self.mem, ck)?;
                if is_med {
                    let orig = if I::ENC { day_meds.get(p_enc) } else { MedItem::default() };
                    let miss = self.c.bit(&mut miss_ch, SCAN * 3, orig.missed != 0, 0)?;
                    let (hd, dr) = self.code_med_dose(ck, has_any_dose, orig.has_dose != 0, DoseRec { val: orig.dose_val, scale: orig.dose_scale, unit: orig.dose_unit })?;
                    if v_idx < SCAN { put(&mut next_state, v_idx, if miss { 2 } else { 1 }); }
                    if !I::ENC {
                        self.m.meds.push(self.mem, MedItem { day: d as u16, concept: ck, missed: miss as u8, tm: TNONE, has_dose: hd as u8, dose_val: dr.val, dose_scale: dr.scale, dose_unit: dr.unit })?;
                    }
                } else {
                    if v_idx < SCAN { put(&mut next_state, v_idx, 1); }
                    if !I::ENC {
                        let av = if sid == 3 { &mut self.m.symptoms } else { &mut self.m.cust_mut(sid.saturating_sub(16) as usize).set };
                        av.push(self.mem, SetItem { day: d as u16, concept: ck, tm: TNONE })?;
                    }
                }
            }
            if self.c.tracer.is_some() {
                let mut tb = Buf::new(self.mem, 48)?;
                tb.s(self.mem, b"day ")?;
                tb.u(self.mem, d as u64)?;
                tb.byte(self.mem, b' ')?;
                tb.s(self.mem, cat_name(cat).as_bytes())?;
                tb.s(self.mem, b": ")?;
                tb.u(self.mem, (today_cnt + n_new) as u64)?;
                tb.s(self.mem, b" item(s)")?;
                self.c.tr_end(self.mem, tb.as_slice(), false)?;
            }
            prev_state = next_state;
        }
        let n = self.nactive;
        put(&mut self.active, n, ActiveSer { id: sid, cat: cat as u8, has_any_dose, ..ActiveSer::default() });
        self.nactive += 1;
        Ok(())
    }

    fn walk_custom_comp(&mut self, ci: usize, days: usize, csh_ch: &mut Chain) -> R<()> {
        let nc = self.c.uni(MAX_COMP as u64, if I::ENC { self.m.cust(ci).ncomp.saturating_sub(1) as u64 } else { 0 })? as usize + 1;
        let nc = nc.min(MAX_COMP);
        if !I::ENC { self.m.cust_mut(ci).ncomp = nc; }
        for j in 0..nc {
            let kc_enc = if I::ENC { at(&self.m.cust(ci).comps, j) } else { CompDef::default() };
            let kcode = self.concept(10, &[], kc_enc.code)?;
            let ksh = self.c.sym(csh_ch, 0, 3, kc_enc.shape as usize)? as u8;
            let (mut unit, mut scale) = (Sref::default(), 0u8);
            if ksh == 2 {
                let u_src = if I::ENC { self.cs.st.get(kc_enc.unit) } else { &[] };
                let mut ub = Buf::new(self.mem, 32)?;
                self.pool.code(self.mem, &mut self.c, u_src, &mut ub, 64)?;
                if !I::ENC {
                    if !is_valid_unit(ub.as_slice()) { return Err(malformed("bad decoded comp unit")); }
                    unit = self.cs.st.add(self.mem, ub.as_slice())?;
                }
                scale = self.c.uni(7, kc_enc.scale as u64)? as u8;
            }
            if !I::ENC { put(&mut self.m.cust_mut(ci).comps, j, CompDef { code: kcode, shape: ksh, unit, scale }); }
        }

        // Collect first reading per day on encoder
        let base_ri: &'static mut [usize] = if I::ENC {
            let s = alloc::<M, usize>(self.mem, days)?;
            for x in s.iter_mut() { *x = usize::MAX; }
            s
        } else {
            &mut []
        };
        if I::ENC {
            let c = self.m.cust(ci);
            for ri in 0..c.readings.n {
                let d = c.readings.get(ri).day as usize;
                if at(base_ri, d) == usize::MAX { put(base_ri, d, ri); }
            }
        }
        let mut rec_ch = Chain::new(self.mem, self.c.plain, 12, 1)?;
        let mut r_days = Av::<u16>::empty();
        let (mut prev, mut prev2) = (false, false);
        for d in 0..days {
            self.c.tr_begin(23, d as i16);
            let a = (at(self.day_act, d) as usize).min(2);
            let r = self.c.bit(&mut rec_ch, (prev as usize) + (prev2 as usize) * 2 + a * 4, I::ENC && at(base_ri, d) != usize::MAX, 0)?;
            prev2 = prev; prev = r;
            if r {
                if let Some(x) = self.day_act.get_mut(d) { *x = x.saturating_add(1); }
                r_days.push(self.mem, d as u16)?;
                if self.c.tracer.is_some() {
                    let mut tb = Buf::new(self.mem, 48)?;
                    tb.s(self.mem, b"day ")?;
                    tb.u(self.mem, d as u64)?;
                    tb.s(self.mem, b" custom reading: present")?;
                    self.c.tr_end(self.mem, tb.as_slice(), false)?;
                }
            } else {
                self.c.tr_end(self.mem, b"", true)?;
            }
        }
        let nr = r_days.n;
        let pres_mat = alloc::<M, bool>(self.mem, nc * nr)?;
        let mut pres_ch = Chain::new(self.mem, self.c.plain, nc * 3, 1)?;
        for ri in 0..nr {
            let d = r_days.get(ri) as usize;
            let enc_off = if I::ENC { self.m.cust(ci).readings.get(at(base_ri, d)).vals_off as usize } else { 0 };
            let mut any = false;
            for j in 0..nc {
                let must = j == nc - 1 && !any;
                let p = if must {
                    true
                } else {
                    let prev_st = if ri == 0 { 0 } else if at(pres_mat, j * nr + ri - 1) { 1 } else { 2 };
                    let want = I::ENC && self.m.cust(ci).comp_vals.get(enc_off + j) != QNONE;
                    self.c.bit(&mut pres_ch, j * 3 + prev_st, want, 0)?
                };
                put(pres_mat, j * nr + ri, p);
                if p { any = true; }
            }
        }
        let vals_mat = alloc::<M, i64>(self.mem, nc * nr)?;
        for i in 0..nc * nr { put(vals_mat, i, QNONE); }
        for j in 0..nc {
            let comp = at(&self.m.cust(ci).comps, j);
            if comp.shape == 0 {
                let mut bch = Chain::new(self.mem, self.c.plain, 3, 1)?;
                let mut pb = 0usize;
                for ri in 0..nr {
                    if !at(pres_mat, j * nr + ri) { continue; }
                    let d = r_days.get(ri) as usize;
                    let want = I::ENC && self.m.cust(ci).comp_vals.get(self.m.cust(ci).readings.get(at(base_ri, d)).vals_off as usize + j) != 0;
                    let b = self.c.bit(&mut bch, pb, want, 0)?;
                    put(vals_mat, ri * nc + j, b as i64);
                    pb = if b { 2 } else { 1 };
                }
            } else if comp.shape == 1 {
                let mut same_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
                let mut new_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
                let mut seen = Av::<u32>::empty();
                let mut prev_v: Option<u32> = None;
                for ri in 0..nr {
                    if !at(pres_mat, j * nr + ri) { continue; }
                    let d = r_days.get(ri) as usize;
                    let cv = if I::ENC { self.m.cust(ci).comp_vals.get(self.m.cust(ci).readings.get(at(base_ri, d)).vals_off as usize + j) as u32 } else { 0 };
                    let v = if let Some(pv) = prev_v {
                        if self.c.bit(&mut same_ch, 0, cv == pv, 0)? { pv } else {
                            let pos = if I::ENC { seen.as_slice().iter().position(|&x| x == cv) } else { None };
                            let is_new = if seen.n == 0 { true } else { self.c.bit(&mut new_ch, 0, pos.is_none(), 0)? };
                            if is_new { let c = self.concept(11, &[], cv)?; seen.push(self.mem, c)?; c }
                            else { seen.get(self.c.uni(seen.n as u64, pos.unwrap_or(0) as u64)? as usize) }
                        }
                    } else {
                        let c = self.concept(11, &[], cv)?;
                        seen.push(self.mem, c)?;
                        c
                    };
                    put(vals_mat, ri * nc + j, v as i64);
                    prev_v = Some(v);
                }
            } else {
                let max_abs = qty_max_for_scale(comp.scale);
                let mut cnt = 0usize;
                for ri in 0..nr { if at(pres_mat, j * nr + ri) { cnt += 1; } }
                let in_sub = alloc::<M, i64>(self.mem, cnt)?;
                let out_sub = alloc::<M, i64>(self.mem, cnt)?;
                if I::ENC {
                    let mut k = 0usize;
                    for ri in 0..nr {
                        if !at(pres_mat, j * nr + ri) { continue; }
                        let d = r_days.get(ri) as usize;
                        let v = self.m.cust(ci).comp_vals.get(self.m.cust(ci).readings.get(at(base_ri, d)).vals_off as usize + j);
                        put(in_sub, k, v);
                        k += 1;
                    }
                }
                let meta = self.code_dense_num(-max_abs, max_abs, in_sub, cnt, out_sub)?;
                put(&mut self.comp_meta[ci.min(MAX_CUSTOM - 1)], j, meta);
                let mut k = 0usize;
                for ri in 0..nr {
                    if !at(pres_mat, j * nr + ri) { continue; }
                    put(vals_mat, ri * nc + j, at(out_sub, k));
                    k += 1;
                }
            }
        }
        if !I::ENC {
            for ri in 0..nr {
                let off = self.m.cust(ci).comp_vals.n as u32;
                for j in 0..nc {
                    self.m.cust_mut(ci).comp_vals.push(self.mem, at(vals_mat, ri * nc + j))?;
                }
                self.m.cust_mut(ci).readings.push(self.mem, CompReading { day: r_days.get(ri), tm: TNONE, vals_off: off })?;
            }
        }
        let n = self.nactive;
        put(&mut self.active, n, ActiveSer { id: 16 + ci as u8, cat: 23, ..ActiveSer::default() });
        self.nactive += 1;
        Ok(())
    }

    fn walk_further(&mut self, days: usize) -> R<()> {
        let mut has_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut more_ch = Chain::new(self.mem, self.c.plain, 9, 1)?;
        let mut cat_ex_ch = Chain::new(self.mem, self.c.plain, 16, tree_nodes(16))?;
        let mut num_ex_im = IntModel::new(self.mem, self.c.plain, 4, 56)?;
        let mut on_g_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut miss_ex_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut cpres_ch = Chain::new(self.mem, self.c.plain, MAX_COMP * 2, 1)?;
        let mut cbool_ch = Chain::new(self.mem, self.c.plain, 3, 1)?;

        for ai in 0..self.nactive {
            let st = at(&self.active, ai);
            self.c.cat = st.cat as usize;
            let sid = st.id;
            let is_custom = sid >= 16;
            let cust_sh = if is_custom { self.m.cust(sid.saturating_sub(16) as usize).shape } else { 255 };
            let is_set = sid == 3 || (is_custom && cust_sh == 1);
            let is_med = sid == 15;
            let is_temp = sid == 4 || sid == 5;
            let is_comp = is_custom && cust_sh == 3;
            let is_num = sid == 1 || sid == 13 || (is_custom && cust_sh == 2);
            let is_cat = !is_set && !is_med && !is_temp && !is_comp && !is_num;

            // Check if series has any further entries
            self.c.tr_begin(st.cat as usize, -1);
            let ser_has_enc = I::ENC && self.series_has_further(sid);
            if !self.c.bit(&mut has_ch, 0, ser_has_enc, 0)? {
                if self.c.tracer.is_some() {
                    let mut tb = Buf::new(self.mem, 48)?;
                    tb.s(self.mem, cat_name(st.cat as usize).as_bytes())?;
                    tb.s(self.mem, b": one entry a day")?;
                    self.c.tr_end(self.mem, tb.as_slice(), false)?;
                }
                continue;
            }

            let mut prev_cnt = 0usize;
            let mut tot_extra = 0usize;
            let mut extra_days = 0usize;
            for d in 0..days {
                if !self.series_has_day(sid, d) { continue; }
                let mut cnt = 0usize;

                if is_cat {
                    let allow_esc = sid == 0 || (6..=12).contains(&sid);
                    let k_syms = st.hi as usize;
                    let mut day_es = Av::<ScalarItem>::empty();
                    if I::ENC {
                        let av = model_scalar_av(self.m, sid);
                        for i in 0..av.n { let x = av.get(i); if x.day as usize == d { day_es.push(self.mem, x)?; } }
                    }
                    let mut prev_v = if I::ENC { day_es.get(0).val } else {
                        let av = model_scalar_av(self.m, sid);
                        let mut v0 = 0;
                        for i in 0..av.n { let x = av.get(i); if x.day as usize == d { v0 = x.val; break; } }
                        v0
                    };
                    loop {
                        let mctx = cnt.min(2) * 3 + prev_cnt.min(2);
                        if !self.c.bit(&mut more_ch, mctx, I::ENC && cnt + 1 < day_es.n, 0)? { break; }
                        let orig_v = if I::ENC { day_es.get(cnt + 1).val } else { 0 };
                        let p_sym = if allow_esc && prev_v < 0 { k_syms - 1 } else { prev_v as usize };
                        let s_enc = if I::ENC { if allow_esc && orig_v < 0 { k_syms - 1 } else { orig_v as usize } } else { 0 };
                        let sym = self.c.sym(&mut cat_ex_ch, p_sym.min(15), k_syms, s_enc)?;
                        let nv = if allow_esc && sym == k_syms - 1 {
                            -(self.concept(2, &[], if I::ENC { (-orig_v - 1) as u32 } else { 0 })? as i64) - 1
                        } else { sym as i64 };
                        if !I::ENC { model_scalar_av_mut(self.m, sid).push(self.mem, ScalarItem { day: d as u16, val: nv, tm: TNONE })?; }
                        prev_v = nv;
                        cnt += 1;
                        if cnt > MAX_FACTS { return Err(malformed("too many further entries")); }
                    }
                } else if is_num || is_temp {
                    let g = st.meta.g.max(1);
                    let mut day_sc = Av::<ScalarItem>::empty();
                    let mut day_tm = Av::<TempItem>::empty();
                    let mut prev_v: i64 = 0;
                    if is_temp {
                        let av = if sid == 4 { &self.m.bbt } else { &self.m.skin };
                        for i in 0..av.n { let x = av.get(i); if x.day as usize == d { day_tm.push(self.mem, x)?; } }
                        if day_tm.n > 0 { prev_v = day_tm.get(0).val; }
                    } else {
                        let av = model_scalar_av(self.m, sid);
                        for i in 0..av.n { let x = av.get(i); if x.day as usize == d { day_sc.push(self.mem, x)?; } }
                        if day_sc.n > 0 { prev_v = day_sc.get(0).val; }
                    }
                    let total_d = if is_temp { day_tm.n } else { day_sc.n };
                    loop {
                        let mctx = cnt.min(2) * 3 + prev_cnt.min(2);
                        if !self.c.bit(&mut more_ch, mctx, I::ENC && cnt + 1 < total_d, 0)? { break; }
                        let cur_v = if I::ENC { if is_temp { day_tm.get(cnt + 1).val } else { day_sc.get(cnt + 1).val } } else { 0 };
                        let on_g = if g == 1 { true } else { self.c.bit(&mut on_g_ch, 0, (cur_v.wrapping_sub(prev_v)).checked_rem(g).unwrap_or(1) == 0, 0)? };
                        let v = if on_g {
                            let dq = self.c.sint(&mut num_ex_im, 0, 52, if I::ENC { (cur_v.wrapping_sub(prev_v)).checked_div(g).unwrap_or(0) } else { 0 })?;
                            prev_v.checked_add(dq.checked_mul(g).ok_or(malformed("further overflow"))?).ok_or(malformed("further overflow"))?
                        } else {
                            let dv = self.c.sint(&mut num_ex_im, 1, 52, if I::ENC { cur_v - prev_v } else { 0 })?;
                            prev_v.checked_add(dv).ok_or(malformed("further overflow"))?
                        };
                        if v < st.lo || v > st.hi { return Err(malformed("further numeric out of range")); }
                        if is_temp {
                            let orig = if I::ENC { day_tm.get(cnt + 1) } else { TempItem::default() };
                            let (ex, re) = self.code_temp_excl(st.has_any_excl, orig.excluded != 0, orig.reason)?;
                            if !I::ENC {
                                let av = if sid == 4 { &mut self.m.bbt } else { &mut self.m.skin };
                                av.push(self.mem, TempItem { day: d as u16, val: v, tm: TNONE, excluded: ex, reason: re })?;
                            }
                        } else if !I::ENC {
                            model_scalar_av_mut(self.m, sid).push(self.mem, ScalarItem { day: d as u16, val: v, tm: TNONE })?;
                        }
                        prev_v = v;
                        cnt += 1;
                        if cnt > MAX_FACTS { return Err(malformed("too many further entries")); }
                    }
                } else if is_set || is_med {
                    // Base unique concepts in canonical order on day d
                    let mut base_cids = Av::<u32>::empty();
                    let mut fur_set = Av::<SetItem>::empty();
                    let mut fur_med = Av::<MedItem>::empty();
                    if is_med {
                        for i in 0..self.m.meds.n {
                            let it = self.m.meds.get(i);
                            if it.day as usize == d {
                                if !base_cids.as_slice().contains(&it.concept) { base_cids.push(self.mem, it.concept)?; }
                                else { fur_med.push(self.mem, it)?; }
                            }
                        }
                        let cs = &*self.cs;
                        sort_by(self.mem, base_cids.as_mut_slice(), |a, b| cs.cmp_with_table(a, b, &cs.med_tab))?;
                    } else {
                        let av = if sid == 3 { &self.m.symptoms } else { &self.m.cust(sid.saturating_sub(16) as usize).set };
                        for i in 0..av.n {
                            let it = av.get(i);
                            if it.day as usize == d {
                                if !base_cids.as_slice().contains(&it.concept) { base_cids.push(self.mem, it.concept)?; }
                                else { fur_set.push(self.mem, it)?; }
                            }
                        }
                        let cs = &*self.cs;
                        if sid == 3 { sort_by(self.mem, base_cids.as_mut_slice(), |a, b| cs.cmp_with_table(a, b, &cs.sym_tab))?; }
                        else { sort_by(self.mem, base_cids.as_mut_slice(), |a, b| cs.cmp_any(a, b))?; }
                    }
                    let n_fur = if is_med { fur_med.n } else { fur_set.n };
                    loop {
                        let mctx = cnt.min(2) * 3 + prev_cnt.min(2);
                        if !self.c.bit(&mut more_ch, mctx, I::ENC && cnt < n_fur, 0)? { break; }
                        let cid_enc = if I::ENC { if is_med { fur_med.get(cnt).concept } else { fur_set.get(cnt).concept } } else { 0 };
                        let idx_enc = if I::ENC { base_cids.as_slice().iter().position(|&x| x == cid_enc).unwrap_or(0) } else { 0 };
                        let idx = self.c.uni(base_cids.n as u64, idx_enc as u64)? as usize;
                        let ck = base_cids.get(idx);
                        if is_med {
                            let orig = if I::ENC { fur_med.get(cnt) } else { MedItem::default() };
                            let miss = self.c.bit(&mut miss_ex_ch, 0, orig.missed != 0, 0)?;
                            let (hd, dr) = self.code_med_dose(ck, st.has_any_dose, orig.has_dose != 0, DoseRec { val: orig.dose_val, scale: orig.dose_scale, unit: orig.dose_unit })?;
                            if !I::ENC {
                                self.m.meds.push(self.mem, MedItem { day: d as u16, concept: ck, missed: miss as u8, tm: TNONE, has_dose: hd as u8, dose_val: dr.val, dose_scale: dr.scale, dose_unit: dr.unit })?;
                            }
                        } else if !I::ENC {
                            let av = if sid == 3 { &mut self.m.symptoms } else { &mut self.m.cust_mut(sid.saturating_sub(16) as usize).set };
                            av.push(self.mem, SetItem { day: d as u16, concept: ck, tm: TNONE })?;
                        }
                        cnt += 1;
                        if cnt > MAX_FACTS { return Err(malformed("too many further set entries")); }
                    }
                } else {
                    // Components reading further entries
                    let ci = (sid.saturating_sub(16) as usize).min(MAX_CUSTOM - 1);
                    let nc = self.m.cust(ci).ncomp.min(MAX_COMP);
                    let mut day_r = Av::<CompReading>::empty();
                    for i in 0..self.m.cust(ci).readings.n {
                        let rd = self.m.cust(ci).readings.get(i);
                        if rd.day as usize == d { day_r.push(self.mem, rd)?; }
                    }
                    let mut prev_vals = [QNONE; MAX_COMP];
                    if day_r.n > 0 {
                        let off0 = day_r.get(0).vals_off as usize;
                        for j in 0..nc { put(&mut prev_vals, j, self.m.cust(ci).comp_vals.get(off0 + j)); }
                    }
                    loop {
                        let mctx = cnt.min(2) * 3 + prev_cnt.min(2);
                        if !self.c.bit(&mut more_ch, mctx, I::ENC && cnt + 1 < day_r.n, 0)? { break; }
                        let cur_off = if I::ENC { day_r.get(cnt + 1).vals_off as usize } else { 0 };
                        let mut nv = [QNONE; MAX_COMP];
                        let mut any = false;
                        for j in 0..nc {
                            let pv = at(&prev_vals, j);
                            let must = j == nc - 1 && !any;
                            let pres = if must { true } else {
                                let want = I::ENC && self.m.cust(ci).comp_vals.get(cur_off + j) != QNONE;
                                self.c.bit(&mut cpres_ch, j * 2 + (pv != QNONE) as usize, want, 0)?
                            };
                            if !pres { continue; }
                            any = true;
                            let comp = at(&self.m.cust(ci).comps, j);
                            let cv = if I::ENC { self.m.cust(ci).comp_vals.get(cur_off + j) } else { 0 };
                            let v = if comp.shape == 0 {
                                let pctx = if pv == QNONE { 0 } else if pv != 0 { 2 } else { 1 };
                                self.c.bit(&mut cbool_ch, pctx, cv != 0, 0)? as i64
                            } else if comp.shape == 1 {
                                self.concept(11, &[], cv as u32)? as i64
                            } else {
                                let meta = at(&self.comp_meta[ci], j);
                                let base = if pv == QNONE { meta.v0 } else { pv };
                                let g = meta.g.max(1);
                                let on_g = if g == 1 { true } else { self.c.bit(&mut on_g_ch, 0, (cv.wrapping_sub(base)).checked_rem(g).unwrap_or(1) == 0, 0)? };
                                let val = if on_g {
                                    let dq = self.c.sint(&mut num_ex_im, 2, 52, if I::ENC { (cv.wrapping_sub(base)).checked_div(g).unwrap_or(0) } else { 0 })?;
                                    base.checked_add(dq.checked_mul(g).ok_or(malformed("comp further overflow"))?).ok_or(malformed("comp further overflow"))?
                                } else {
                                    let dv = self.c.sint(&mut num_ex_im, 3, 52, if I::ENC { cv - base } else { 0 })?;
                                    base.checked_add(dv).ok_or(malformed("comp further overflow"))?
                                };
                                let lim = qty_max_for_scale(comp.scale);
                                if val.unsigned_abs() > lim as u64 { return Err(malformed("comp further out of bounds")); }
                                val
                            };
                            put(&mut nv, j, v);
                        }
                        if !I::ENC {
                            let off = self.m.cust(ci).comp_vals.n as u32;
                            for j in 0..nc { self.m.cust_mut(ci).comp_vals.push(self.mem, at(&nv, j))?; }
                            self.m.cust_mut(ci).readings.push(self.mem, CompReading { day: d as u16, tm: TNONE, vals_off: off })?;
                        }
                        prev_vals = nv;
                        cnt += 1;
                        if cnt > MAX_FACTS { return Err(malformed("too many further readings")); }
                    }
                }
                prev_cnt = cnt;
                if cnt > 0 {
                    tot_extra += cnt;
                    extra_days += 1;
                }
            }
            if self.c.tracer.is_some() {
                let mut tb = Buf::new(self.mem, 64)?;
                tb.s(self.mem, cat_name(st.cat as usize).as_bytes())?;
                tb.s(self.mem, b": ")?;
                tb.u(self.mem, tot_extra as u64)?;
                tb.s(self.mem, b" further entries on ")?;
                tb.u(self.mem, extra_days as u64)?;
                tb.s(self.mem, b" days")?;
                self.c.tr_end(self.mem, tb.as_slice(), false)?;
            }
        }
        Ok(())
    }

    fn series_has_day(&self, sid: u8, d: usize) -> bool {
        if sid == 3 { return (0..self.m.symptoms.n).any(|i| self.m.symptoms.get(i).day as usize == d); }
        if sid == 4 { return (0..self.m.bbt.n).any(|i| self.m.bbt.get(i).day as usize == d); }
        if sid == 5 { return (0..self.m.skin.n).any(|i| self.m.skin.get(i).day as usize == d); }
        if sid == 15 { return (0..self.m.meds.n).any(|i| self.m.meds.get(i).day as usize == d); }
        if sid >= 16 {
            let c = self.m.cust(sid.saturating_sub(16) as usize);
            return match c.shape {
                1 => (0..c.set.n).any(|i| c.set.get(i).day as usize == d),
                3 => (0..c.readings.n).any(|i| c.readings.get(i).day as usize == d),
                _ => (0..c.scalar.n).any(|i| c.scalar.get(i).day as usize == d),
            };
        }
        let av = self.scalar_av(sid);
        (0..av.n).any(|i| av.get(i).day as usize == d)
    }

    fn series_has_further(&self, sid: u8) -> bool {
        if sid == 3 {
            for i in 0..self.m.symptoms.n {
                let x = self.m.symptoms.get(i);
                for j in 0..i { let y = self.m.symptoms.get(j); if y.day == x.day && y.concept == x.concept { return true; } }
            }
            return false;
        }
        if sid == 15 {
            for i in 0..self.m.meds.n {
                let x = self.m.meds.get(i);
                for j in 0..i { let y = self.m.meds.get(j); if y.day == x.day && y.concept == x.concept { return true; } }
            }
            return false;
        }
        if sid == 4 || sid == 5 {
            let av = if sid == 4 { &self.m.bbt } else { &self.m.skin };
            for i in 1..av.n { if av.get(i).day == av.get(i - 1).day { return true; } }
            return false;
        }
        if sid >= 16 {
            let c = self.m.cust(sid.saturating_sub(16) as usize);
            return match c.shape {
                1 => {
                    for i in 0..c.set.n {
                        let x = c.set.get(i);
                        for j in 0..i { let y = c.set.get(j); if y.day == x.day && y.concept == x.concept { return true; } }
                    }
                    false
                }
                3 => (1..c.readings.n).any(|i| c.readings.get(i).day == c.readings.get(i - 1).day),
                _ => (1..c.scalar.n).any(|i| c.scalar.get(i).day == c.scalar.get(i - 1).day),
            };
        }
        let av = self.scalar_av(sid);
        (1..av.n).any(|i| av.get(i).day == av.get(i - 1).day)
    }

    fn walk_times(&mut self, days: usize, timed_proc_idx: &Av<usize>) -> R<()> {
        self.c.cat = 24;
        let day_refs = if days > 0 { alloc::<M, u16>(self.mem, days * 4)? } else { &mut [] };
        let day_nref = if days > 0 { alloc::<M, u8>(self.mem, days)? } else { &mut [] };
        let day_off = if days > 0 { alloc::<M, i32>(self.mem, days)? } else { &mut [] };
        for x in day_off.iter_mut() { *x = -1; }
        let mut last_off: i32 = -1;

        let mut has_blk_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut shared_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut any_sec_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut all_sec_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut fact_sec_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut fact_has_ch = Chain::new(self.mem, self.c.plain, 3, 1)?;
        let mut kind_ch = Chain::new(self.mem, self.c.plain, 10, tree_nodes(4))?;
        let mut on_g_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut near_sign_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;
        let mut near_im = IntModel::new(self.mem, self.c.plain, 2, 10)?;
        let mut off_same_ch = Chain::new(self.mem, self.c.plain, 0, 1)?;

        // Build list of blocks: each active series, then answers (sid=254), then full-date procedures (sid=255)
        let n_blocks = self.nactive + 2;
        for bi in 0..n_blocks {
            let mut f_rel = Av::<i32>::empty();
            let mut f_key = Av::<i64>::empty();
            let mut f_idx = Av::<u32>::empty();
            let mut f_tm = Av::<u32>::empty();
            let bkind: u8 = if bi < self.nactive { at(&self.active, bi).id } else if bi == self.nactive { 254 } else { 255 };
            self.collect_time_refs(bkind, days, timed_proc_idx, &mut f_rel, &mut f_key, &mut f_idx, &mut f_tm)?;
            let nf = f_rel.n;
            if nf == 0 { continue; }

            let any_timed_enc = I::ENC && (0..nf).any(|i| f_tm.get(i) != TNONE);
            if !self.c.bit(&mut has_blk_ch, 0, any_timed_enc, 0)? { continue; }
            let first_t = if I::ENC { f_tm.get(0) } else { TNONE };
            let shared_enc = I::ENC && first_t != TNONE && (0..nf).all(|i| f_tm.get(i) == first_t);
            let shared = self.c.bit(&mut shared_ch, 0, shared_enc, 0)?;
            let any_sec_enc = I::ENC && (0..nf).any(|i| { let t = f_tm.get(i); t != TNONE && tsecs(t) % 60 != 0 });
            let any_sec = self.c.bit(&mut any_sec_ch, 0, any_sec_enc, 0)?;

            macro_rules! code_one_time {
                ($rd:expr, $rc:expr, $prev_min:expr, $habit:expr, $g:expr, $all_g:expr, $all_sec:expr, $pk:expr, $val_t:expr) => {{
                    let rd: i32 = $rd;
                    let rc: usize = $rc;
                    let g: u32 = $g;
                    let pt_min = if I::ENC { (tsecs($val_t) / 60) as i32 } else { 0 };
                    let pt_sec = if I::ENC { tsecs($val_t) % 60 } else { 0 };
                    let pt_off = if I::ENC { toff($val_t) } else { 0 };
                    let nr = if rd >= 0 && (rd as usize) < days { at(day_nref, rd as usize) as usize } else { 0 };
                    let mut ref_pos = None;
                    if I::ENC && nr > 0 {
                        let dd = rd as usize;
                        for r in 0..nr { if at(day_refs, dd * 4 + r) as i32 == pt_min { ref_pos = Some(r); break; } }
                    }
                    let h_eff: Option<i32> = $habit.map(|h| {
                        if $all_g && g > 1 {
                            let gi = (g as i32).max(1);
                            ((h + (gi >> 1)).checked_div(gi).unwrap_or(0) * gi) % 1440
                        } else {
                            h
                        }
                    });
                    let dh = match h_eff { Some(h) => wrap_delta_1440(pt_min, h), None => 9999 };
                    let mut kind = 3usize;
                    if I::ENC {
                        if ref_pos.is_some() { kind = 0; }
                        else if $prev_min == Some(pt_min) { kind = 1; }
                        else if h_eff.is_some() && dh.abs() <= 60 { kind = 2; }
                        else { kind = 3; }
                    }
                    kind = self.c.sym(&mut kind_ch, $pk * 2 + rc, 4, kind)?;
                    let min: i32 = if kind == 0 {
                        if nr == 0 { return Err(malformed("time ref with no day refs")); }
                        let dd = rd as usize;
                        let p = if nr > 1 { self.c.uni(nr as u64, ref_pos.unwrap_or(0) as u64)? as usize } else { 0 };
                        at(day_refs, dd * 4 + p) as i32
                    } else if kind == 1 {
                        $prev_min.ok_or(malformed("time prev without prev"))?
                    } else if kind == 2 {
                        let h = h_eff.ok_or(malformed("time near without habit"))?;
                        let on_g = if $all_g || g <= 1 { true } else { self.c.bit(&mut on_g_ch, 0, dh.checked_rem(g as i32).unwrap_or(1) == 0, 0)? };
                        let step = if on_g { (g as i32).max(1) } else { 1 };
                        let ds = if I::ENC { dh.checked_div(step).unwrap_or(0) } else { 0 };
                        let neg = self.c.bit(&mut near_sign_ch, 0, ds < 0, 0)?;
                        let mag = self.c.uint(&mut near_im, if on_g { 0 } else { 1 }, 7, ds.unsigned_abs() as u64)? as i32;
                        let sd = (if neg { -mag } else { mag }) * step;
                        if sd.abs() > 60 { return Err(malformed("near delta > 60")); }
                        (h + sd + 1440) % 1440
                    } else {
                        let g1 = g.max(1);
                        let on_g = if $all_g || g1 == 1 { true } else { self.c.bit(&mut on_g_ch, 0, pt_min.checked_rem(g1 as i32).unwrap_or(1) == 0, 0)? };
                        if on_g {
                            (self.c.uni((1440 / g1) as u64, ((pt_min as u32) / g1) as u64)? as u32 * g1) as i32
                        } else {
                            self.c.uni(1440, pt_min as u64)? as i32
                        }
                    };
                    let sec = if any_sec {
                        let hs = if $all_sec { true } else { self.c.bit(&mut fact_sec_ch, 0, pt_sec != 0, 0)? };
                        if hs { self.c.uni(59, pt_sec.saturating_sub(1) as u64)? as u32 + 1 } else { 0 }
                    } else { 0 };
                    let mut p_off = last_off;
                    if rd >= 0 && (rd as usize) < days {
                        let dd = rd as usize;
                        for k in (0..=dd).rev() { if at(day_off, k) >= 0 { p_off = at(day_off, k) as i32; break; } }
                    }
                    let off_idx = if p_off >= 0 {
                        let same = self.c.bit(&mut off_same_ch, 0, pt_off as i32 == p_off, 0)?;
                        if same { p_off as u32 } else { unpack_off(self.c.uni(119, pack_off(pt_off))?) }
                    } else {
                        unpack_off(self.c.uni(119, pack_off(pt_off))?)
                    };
                    if rd >= 0 && (rd as usize) < days {
                        put(day_off, rd as usize, off_idx as i32);
                    }
                    last_off = off_idx as i32;
                    (tpack((min as u32) * 60 + sec, off_idx), min, kind)
                }};
            }

            if shared {
                self.c.tr_begin(24, -1);
                let (t, min, _) = code_one_time!(f_rel.get(0), 0, None::<i32>, None::<i32>, 1, true, any_sec, 4, first_t);
                let oi = toff(t) as i32;
                for i in 0..nf {
                    if !I::ENC { self.set_time_ref(bkind, f_idx.get(i) as usize, t); }
                    let rd = f_rel.get(i);
                    if rd >= 0 && (rd as usize) < days {
                        let d = rd as usize;
                        put(day_off, d, oi);
                        add_day_ref(day_refs, day_nref, d, min as u16);
                    }
                }
                if self.c.tracer.is_some() {
                    let mut tb = Buf::new(self.mem, 96)?;
                    let sname = if bkind == 254 { "answers" } else if bkind == 255 { "procedures" } else { cat_name(at(&self.active, bi.min(self.nactive.saturating_sub(1))).cat as usize) };
                    tb.s(self.mem, sname.as_bytes())?;
                    tb.s(self.mem, b" times of day: ")?;
                    tb.u(self.mem, nf as u64)?;
                    tb.s(self.mem, b" of ")?;
                    tb.u(self.mem, nf as u64)?;
                    tb.s(self.mem, b" facts, all at ")?;
                    let mut ft = [0u8; 14];
                    fmt_tod_fhir(t, &mut ft);
                    if tsecs(t) % 60 == 0 {
                        tb.s(self.mem, ft.get(0..5).unwrap_or(&[]))?;
                        tb.s(self.mem, ft.get(8..14).unwrap_or(&[]))?;
                    } else {
                        tb.s(self.mem, &ft)?;
                    }
                    self.c.tr_end(self.mem, tb.as_slice(), false)?;
                }
                continue;
            }

            let all_sec = if any_sec {
                let ase = I::ENC && (0..nf).all(|i| { let t = f_tm.get(i); t == TNONE || tsecs(t) % 60 != 0 });
                self.c.bit(&mut all_sec_ch, 0, ase, 0)?
            } else { false };

            let mut enc_mins = Av::<u16>::empty();
            if I::ENC {
                for i in 0..nf { let t = f_tm.get(i); if t != TNONE { enc_mins.push(self.mem, (tsecs(t) / 60) as u16)?; } }
            }
            let (gi_enc, _, ag_enc) = choose_dom_time_grid(enc_mins.as_slice());
            let gi = self.c.uni(TIME_GRIDS.len() as u64, gi_enc as u64)? as usize;
            let g = at(&TIME_GRIDS, gi).max(1);
            let all_g = if g == 1 { true } else { self.c.flag(ag_enc)? };

            let mut prev_min: [Option<i32>; 2] = [None, None];
            let mut habit: [Option<i32>; 2] = [None, None];
            let (mut pk, mut ph) = (4usize, 2usize);
            let mut pend_day: i32 = -1;
            let mut pend = Av::<u16>::empty();

            for i in 0..nf {
                let rd = f_rel.get(i);
                let key = f_key.get(i);
                let rc = if i > 0 && f_key.get(i - 1) == key { 1 } else { 0 };
                if rc == 0 {
                    if pend_day >= 0 && (pend_day as usize) < days {
                        let pd = pend_day as usize;
                        for k in 0..pend.n { add_day_ref(day_refs, day_nref, pd, pend.get(k)); }
                    }
                    pend_day = rd;
                    pend.n = 0;
                }
                self.c.tr_begin(24, if rd >= 0 { rd as i16 } else { -1 });
                let et = if I::ENC { f_tm.get(i) } else { TNONE };
                let h = self.c.bit(&mut fact_has_ch, ph, et != TNONE, 0)?;
                ph = h as usize;
                if !h {
                    self.c.tr_end(self.mem, b"", true)?;
                    continue;
                }
                let (t, min, nk) = code_one_time!(rd, rc, prev_min[rc], habit[rc], g, all_g, all_sec, pk, et);
                if !I::ENC { self.set_time_ref(bkind, f_idx.get(i) as usize, t); }
                prev_min[rc] = Some(min);
                habit[rc] = Some(match habit[rc] {
                    None => min,
                    Some(hb) => (hb + ((wrap_delta_1440(min, hb) + 2) >> 2) + 1440) % 1440,
                });
                pk = nk;
                if rd >= 0 && (rd as usize) < days {
                    pend.push(self.mem, min as u16)?;
                }
                if self.c.tracer.is_some() {
                    let mut tb = Buf::new(self.mem, 64)?;
                    let sname = if bkind == 254 { "answers" } else if bkind == 255 { "procedures" } else { cat_name(at(&self.active, bi.min(self.nactive.saturating_sub(1))).cat as usize) };
                    tb.s(self.mem, sname.as_bytes())?;
                    tb.s(self.mem, b" times of day")?;
                    if rd >= 0 {
                        tb.s(self.mem, b": day ")?;
                        tb.u(self.mem, rd as u64)?;
                    }
                    self.c.tr_end(self.mem, tb.as_slice(), false)?;
                }
            }
            if pend_day >= 0 && (pend_day as usize) < days {
                let pd = pend_day as usize;
                for k in 0..pend.n { add_day_ref(day_refs, day_nref, pd, pend.get(k)); }
            }
        }
        Ok(())
    }

    fn collect_time_refs(
        &mut self,
        bkind: u8,
        days: usize,
        timed_proc_idx: &Av<usize>,
        f_rel: &mut Av<i32>,
        f_key: &mut Av<i64>,
        f_idx: &mut Av<u32>,
        f_tm: &mut Av<u32>,
    ) -> R<()> {
        if bkind == 254 {
            for i in 0..self.m.ans.n {
                let a = self.m.ans.get(i);
                f_rel.push(self.mem, a.day as i32)?;
                f_key.push(self.mem, a.day as i64)?;
                f_idx.push(self.mem, i as u32)?;
                f_tm.push(self.mem, a.tm)?;
            }
            return Ok(());
        }
        if bkind == 255 {
            for i in 0..timed_proc_idx.n {
                let mi = timed_proc_idx.get(i);
                let pr = self.m.procs.get(mi);
                let abs_d = days_from_civil(pdate_year(pr.date) as i32, pdate_month(pr.date), pdate_day(pr.date)) - EPOCH2000;
                let rel_d = if self.m.has_dated && abs_d >= self.m.start as i64 && abs_d < self.m.start as i64 + days as i64 {
                    (abs_d - self.m.start as i64) as i32
                } else {
                    -1
                };
                f_rel.push(self.mem, rel_d)?;
                f_key.push(self.mem, abs_d)?;
                f_idx.push(self.mem, mi as u32)?;
                f_tm.push(self.mem, pr.tm)?;
            }
            return Ok(());
        }
        // Per-day series: base entries (for set/med: canonical concept order), then further entries, day by day!
        let is_set = bkind == 3 || (bkind >= 16 && self.m.cust(bkind.saturating_sub(16) as usize).shape == 1);
        let is_med = bkind == 15;
        let is_temp = bkind == 4 || bkind == 5;
        let is_comp = bkind >= 16 && self.m.cust(bkind.saturating_sub(16) as usize).shape == 3;
        for d in 0..days {
            if is_set {
                let av = if bkind == 3 { &self.m.symptoms } else { &self.m.cust(bkind.saturating_sub(16) as usize).set };
                let mut base = Av::<ConceptIdx>::empty(); // (concept, model_idx)
                let mut fur = Av::<u32>::empty();
                for i in 0..av.n {
                    let it = av.get(i);
                    if it.day as usize == d {
                        if !base.as_slice().iter().any(|x| x.0 == it.concept) { base.push(self.mem, ConceptIdx(it.concept, i as u32))?; }
                        else { fur.push(self.mem, i as u32)?; }
                    }
                }
                let cs = &*self.cs;
                if bkind == 3 { sort_by(self.mem, base.as_mut_slice(), |a, b| cs.cmp_with_table(a.0, b.0, &cs.sym_tab))?; }
                else { sort_by(self.mem, base.as_mut_slice(), |a, b| cs.cmp_any(a.0, b.0))?; }
                for k in 0..base.n { let mi = base.get(k).1; f_rel.push(self.mem, d as i32)?; f_key.push(self.mem, d as i64)?; f_idx.push(self.mem, mi)?; f_tm.push(self.mem, av.get(mi as usize).tm)?; }
                for k in 0..fur.n { let mi = fur.get(k); f_rel.push(self.mem, d as i32)?; f_key.push(self.mem, d as i64)?; f_idx.push(self.mem, mi)?; f_tm.push(self.mem, av.get(mi as usize).tm)?; }
            } else if is_med {
                let mut base = Av::<ConceptIdx>::empty();
                let mut fur = Av::<u32>::empty();
                for i in 0..self.m.meds.n {
                    let it = self.m.meds.get(i);
                    if it.day as usize == d {
                        if !base.as_slice().iter().any(|x| x.0 == it.concept) { base.push(self.mem, ConceptIdx(it.concept, i as u32))?; }
                        else { fur.push(self.mem, i as u32)?; }
                    }
                }
                let cs = &*self.cs;
                sort_by(self.mem, base.as_mut_slice(), |a, b| cs.cmp_with_table(a.0, b.0, &cs.med_tab))?;
                for k in 0..base.n { let mi = base.get(k).1; f_rel.push(self.mem, d as i32)?; f_key.push(self.mem, d as i64)?; f_idx.push(self.mem, mi)?; f_tm.push(self.mem, self.m.meds.get(mi as usize).tm)?; }
                for k in 0..fur.n { let mi = fur.get(k); f_rel.push(self.mem, d as i32)?; f_key.push(self.mem, d as i64)?; f_idx.push(self.mem, mi)?; f_tm.push(self.mem, self.m.meds.get(mi as usize).tm)?; }
            } else if is_temp {
                let av = if bkind == 4 { &self.m.bbt } else { &self.m.skin };
                for i in 0..av.n {
                    let it = av.get(i);
                    if it.day as usize == d { f_rel.push(self.mem, d as i32)?; f_key.push(self.mem, d as i64)?; f_idx.push(self.mem, i as u32)?; f_tm.push(self.mem, it.tm)?; }
                }
            } else if is_comp {
                let av = &self.m.cust(bkind.saturating_sub(16) as usize).readings;
                for i in 0..av.n {
                    let it = av.get(i);
                    if it.day as usize == d { f_rel.push(self.mem, d as i32)?; f_key.push(self.mem, d as i64)?; f_idx.push(self.mem, i as u32)?; f_tm.push(self.mem, it.tm)?; }
                }
            } else {
                let av = model_scalar_av(self.m, bkind);
                for i in 0..av.n {
                    let it = av.get(i);
                    if it.day as usize == d { f_rel.push(self.mem, d as i32)?; f_key.push(self.mem, d as i64)?; f_idx.push(self.mem, i as u32)?; f_tm.push(self.mem, it.tm)?; }
                }
            }
        }
        Ok(())
    }

    fn set_time_ref(&mut self, bkind: u8, idx: usize, tm: u32) {
        if bkind == 254 { let mut a = self.m.ans.get(idx); a.tm = tm; self.m.ans.set(idx, a); return; }
        if bkind == 255 { let mut p = self.m.procs.get(idx); p.tm = tm; self.m.procs.set(idx, p); return; }
        if bkind == 3 { let mut x = self.m.symptoms.get(idx); x.tm = tm; self.m.symptoms.set(idx, x); return; }
        if bkind == 4 { let mut x = self.m.bbt.get(idx); x.tm = tm; self.m.bbt.set(idx, x); return; }
        if bkind == 5 { let mut x = self.m.skin.get(idx); x.tm = tm; self.m.skin.set(idx, x); return; }
        if bkind == 15 { let mut x = self.m.meds.get(idx); x.tm = tm; self.m.meds.set(idx, x); return; }
        if bkind >= 16 {
            let c = &mut self.m.custom[((bkind - 16) as usize).min(MAX_CUSTOM - 1)];
            match c.shape {
                1 => { let mut x = c.set.get(idx); x.tm = tm; c.set.set(idx, x); }
                3 => { let mut x = c.readings.get(idx); x.tm = tm; c.readings.set(idx, x); }
                _ => { let mut x = c.scalar.get(idx); x.tm = tm; c.scalar.set(idx, x); }
            }
            return;
        }
        let av = self.scalar_av_mut(bkind);
        let mut x = av.get(idx);
        x.tm = tm;
        av.set(idx, x);
    }
}

fn model_scalar_av(m: &Model, sid: u8) -> &Av<ScalarItem> {
    match sid {
        0 => &m.bleeding,
        1 => &m.volume,
        2 => &m.pain,
        6..=12 => &m.coded[((sid - 6) as usize).min(6)],
        13 => &m.sleep,
        14 => &m.pill,
        _ => &m.custom[((sid.saturating_sub(16)) as usize).min(MAX_CUSTOM - 1)].scalar,
    }
}

fn model_scalar_av_mut(m: &mut Model, sid: u8) -> &mut Av<ScalarItem> {
    match sid {
        0 => &mut m.bleeding,
        1 => &mut m.volume,
        2 => &mut m.pain,
        6..=12 => &mut m.coded[((sid - 6) as usize).min(6)],
        13 => &mut m.sleep,
        14 => &mut m.pill,
        _ => &mut m.custom[((sid.saturating_sub(16)) as usize).min(MAX_CUSTOM - 1)].scalar,
    }
}

fn add_day_ref(day_refs: &mut [u16], day_nref: &mut [u8], d: usize, min: u16) {
    let base = d * 4;
    let n = (at(day_nref, d) as usize).min(4);
    for i in 0..n {
        if at(day_refs, base + i) == min {
            for j in i + 1..n { let v = at(day_refs, base + j); put(day_refs, base + j - 1, v); }
            put(day_refs, base + n.saturating_sub(1), min);
            return;
        }
    }
    if n < 4 {
        put(day_refs, base + n, min);
        put(day_nref, d, (n + 1) as u8);
    } else {
        let v1 = at(day_refs, base + 1);
        let v2 = at(day_refs, base + 2);
        let v3 = at(day_refs, base + 3);
        put(day_refs, base, v1);
        put(day_refs, base + 1, v2);
        put(day_refs, base + 2, v3);
        put(day_refs, base + 3, min);
    }
}

fn is_plain_num_code(s: &[u8]) -> bool {
    if s.is_empty() || s.len() > 15 { return false; }
    if s.len() > 1 && at(s, 0) == b'0' { return false; }
    s.iter().all(|b| b.is_ascii_digit())
}

fn dash_code_split(s: &[u8]) -> Option<(u64, u8)> {
    if s.len() < 3 || s.len() > 16 || at(s, s.len() - 2) != b'-' { return None; }
    if at(s, 0) == b'0' { return None; }
    let chk = at(s, s.len() - 1);
    if !chk.is_ascii_digit() { return None; }
    let num = parse_u64_ascii(s.get(..s.len() - 2)?)?;
    Some((num, chk - b'0'))
}

#[derive(Clone, Copy, Default)]
struct ConceptIdx(u32, u32);
impl Pod for ConceptIdx {}
