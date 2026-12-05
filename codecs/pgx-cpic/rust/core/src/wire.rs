//! Canonical bit-packed binary wire format for pgx-cpic.
//! Zero floats, zero panics, strictly canonical (1-to-1 bijection with canonical Panel).

use crate::cpic::{find_diplotype, GENES, NUM_GENES};
use crate::util::*;

#[derive(Clone, Copy)]
pub struct GeneCall {
    pub code: u8,
    pub escape: &'static [u8],
}

pub struct Panel {
    pub test_days: u16,
    pub gene_mask: u16,
    pub calls: [Option<GeneCall>; NUM_GENES],
    pub family: Option<&'static [u8]>,
    pub given: [&'static [u8]; 8],
    pub given_len: usize,
    pub birth_days: Option<u16>,
    pub lab_name: Option<&'static [u8]>,
}

impl Panel {
    pub fn empty(test_days: u16) -> Self {
        Self {
            test_days,
            gene_mask: 0,
            calls: [None; NUM_GENES],
            family: None,
            given: [b""; 8],
            given_len: 0,
            birth_days: None,
            lab_name: None,
        }
    }
}

pub fn encode_wire<M: Mem>(m: &mut M, p: &Panel) -> R<&'static [u8]> {
    if p.gene_mask == 0 || (p.gene_mask & 0xc000) != 0 {
        return Err(malformed("invalid gene mask"));
    }

    let mut flags: u8 = 0;
    if p.family.is_some() {
        flags |= 1 << 0;
    }
    if p.given_len > 0 {
        flags |= 1 << 1;
    }
    if p.birth_days.is_some() {
        flags |= 1 << 2;
    }
    if p.lab_name.is_some() {
        flags |= 1 << 3;
    }

    let mut out = Buf::new(m, 128)?;
    out.byte(m, flags)?;
    out.byte(m, (p.test_days & 0xff) as u8)?;
    out.byte(m, ((p.test_days >> 8) & 0xff) as u8)?;
    out.byte(m, (p.gene_mask & 0xff) as u8)?;
    out.byte(m, ((p.gene_mask >> 8) & 0xff) as u8)?;

    // Bit-pack diplotype indices LSB-first in canonical gene index order 0..14
    let mut bit_buf: u32 = 0;
    let mut bit_cnt: u32 = 0;
    let mut escapes: [&'static [u8]; NUM_GENES] = [b""; NUM_GENES];
    let mut esc_len: usize = 0;

    let mut i = 0;
    while i < NUM_GENES {
        if ((p.gene_mask >> i) & 1) != 0 {
            let g = GENES.get(i).ok_or(malformed("gene index"))?;
            let call = p.calls.get(i).and_then(|c| *c).ok_or(malformed("missing gene call"))?;
            bit_buf |= (call.code as u32) << bit_cnt;
            bit_cnt += g.bits as u32;
            while bit_cnt >= 8 {
                out.byte(m, (bit_buf & 0xff) as u8)?;
                bit_buf >>= 8;
                bit_cnt -= 8;
            }
            if call.code == g.escape_code {
                if let Some(slot) = escapes.get_mut(esc_len) {
                    *slot = call.escape;
                    esc_len += 1;
                }
            }
        }
        i += 1;
    }
    if bit_cnt > 0 {
        out.byte(m, (bit_buf & 0xff) as u8)?;
    }

    // Escape diplotype strings
    let mut ei = 0;
    while ei < esc_len {
        let es = escapes.get(ei).copied().unwrap_or(b"");
        validate_text(es, 64)?;
        out.byte(m, es.len() as u8)?;
        out.s(m, es)?;
        ei += 1;
    }

    // Optional patient & lab fields
    if let Some(fam) = p.family {
        validate_text(fam, 128)?;
        out.byte(m, fam.len() as u8)?;
        out.s(m, fam)?;
    }
    if p.given_len > 0 {
        if p.given_len > 8 {
            return Err(malformed("too many given names"));
        }
        out.byte(m, p.given_len as u8)?;
        let mut gi = 0;
        while gi < p.given_len {
            let gn = p.given.get(gi).copied().unwrap_or(b"");
            validate_text(gn, 64)?;
            out.byte(m, gn.len() as u8)?;
            out.s(m, gn)?;
            gi += 1;
        }
    }
    if let Some(bd) = p.birth_days {
        out.byte(m, (bd & 0xff) as u8)?;
        out.byte(m, ((bd >> 8) & 0xff) as u8)?;
    }
    if let Some(lab) = p.lab_name {
        validate_text(lab, 128)?;
        out.byte(m, lab.len() as u8)?;
        out.s(m, lab)?;
    }

    Ok(out.into_slice())
}

pub fn decode_wire<M: Mem>(m: &mut M, inp: &[u8]) -> R<Panel> {
    if inp.len() < 5 {
        return Err(malformed("input too short"));
    }
    let header = at(inp, 0);
    if (header >> 5) != 0 {
        return Err(unsupported("unsupported pgx-cpic format version"));
    }
    if (header & 0x10) != 0 {
        return Err(malformed("reserved header bit is set"));
    }
    let test_days = (at(inp, 1) as u16) | ((at(inp, 2) as u16) << 8);
    let gene_mask = (at(inp, 3) as u16) | ((at(inp, 4) as u16) << 8);
    if (gene_mask & 0xc000) != 0 {
        return Err(malformed("reserved gene mask bits are set"));
    }
    if gene_mask == 0 {
        return Err(malformed("gene mask cannot be empty"));
    }

    let mut pos: usize = 5;
    let mut bit_buf: u32 = 0;
    let mut bit_cnt: u32 = 0;

    let mut panel = Panel::empty(test_days);
    panel.gene_mask = gene_mask;

    let mut esc_genes = [0usize; NUM_GENES];
    let mut esc_cnt = 0usize;

    let mut i = 0;
    while i < NUM_GENES {
        if ((gene_mask >> i) & 1) != 0 {
            let g = GENES.get(i).ok_or(malformed("gene index"))?;
            let need = g.bits as u32;
            while bit_cnt < need {
                if pos >= inp.len() {
                    return Err(malformed("truncated diplotype bit stream"));
                }
                bit_buf |= (at(inp, pos) as u32) << bit_cnt;
                pos += 1;
                bit_cnt += 8;
            }
            let mask = (1u32 << need) - 1;
            let code = (bit_buf & mask) as u8;
            bit_buf >>= need;
            bit_cnt -= need;

            if (code as usize) < g.diplotypes.len() {
                if let Some(slot) = panel.calls.get_mut(i) {
                    *slot = Some(GeneCall { code, escape: b"" });
                }
            } else if code == g.escape_code {
                if let Some(slot) = panel.calls.get_mut(i) {
                    *slot = Some(GeneCall { code, escape: b"" });
                }
                if let Some(es) = esc_genes.get_mut(esc_cnt) {
                    *es = i;
                    esc_cnt += 1;
                }
            } else {
                return Err(malformed("invalid diplotype code"));
            }
        }
        i += 1;
    }

    if bit_buf != 0 {
        return Err(malformed("non-zero padding bits in diplotype stream"));
    }

    let mut ei = 0;
    while ei < esc_cnt {
        let gi = at(&esc_genes, ei);
        let s = read_str(m, inp, &mut pos, 64)?;
        // Canonicality: escape must NOT duplicate a built-in diplotype string for this gene
        if find_diplotype(gi, s).is_some() {
            return Err(malformed("non-canonical escape for built-in diplotype"));
        }
        if let Some(Some(call)) = panel.calls.get_mut(gi) {
            call.escape = s;
        }
        ei += 1;
    }

    if (header & 1) != 0 {
        panel.family = Some(read_str(m, inp, &mut pos, 128)?);
    }
    if (header & 2) != 0 {
        if pos >= inp.len() {
            return Err(malformed("truncated given name count"));
        }
        let n = at(inp, pos) as usize;
        pos += 1;
        if n == 0 || n > 8 {
            return Err(malformed("invalid given name count"));
        }
        panel.given_len = n;
        let mut gi = 0;
        while gi < n {
            let gn = read_str(m, inp, &mut pos, 64)?;
            if let Some(slot) = panel.given.get_mut(gi) {
                *slot = gn;
            }
            gi += 1;
        }
    }
    if (header & 4) != 0 {
        if pos + 2 > inp.len() {
            return Err(malformed("truncated birthDate"));
        }
        let bd = (at(inp, pos) as u16) | ((at(inp, pos + 1) as u16) << 8);
        pos += 2;
        panel.birth_days = Some(bd);
    }
    if (header & 8) != 0 {
        panel.lab_name = Some(read_str(m, inp, &mut pos, 128)?);
    }

    if pos != inp.len() {
        return Err(malformed("trailing bytes in wire input"));
    }

    Ok(panel)
}

fn read_str<M: Mem>(m: &mut M, inp: &[u8], pos: &mut usize, max_len: usize) -> R<&'static [u8]> {
    if *pos >= inp.len() {
        return Err(malformed("truncated string length"));
    }
    let len = at(inp, *pos) as usize;
    *pos += 1;
    if len == 0 || len > max_len {
        return Err(malformed("string length out of bounds"));
    }
    let end = pos.checked_add(len).ok_or(malformed("string bounds overflow"))?;
    let slice = inp.get(*pos..end).ok_or(malformed("truncated string bytes"))?;
    validate_text(slice, max_len)?;
    *pos = end;
    intern_bytes(m, slice)
}
