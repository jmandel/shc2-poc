//! Canonical bit-packed binary wire format for pgx-cpic with shared `shc2-codec-kit::strpool`.
//! Wire layout: `[header byte (ver:3 | flags:5)][strpool section (Deflate8k)][structured bytes]`.
//! Zero floats, zero panics, strictly canonical (1-to-1 bijection with canonical Panel).

use crate::cpic::{find_diplotype, find_gene, GENES, NUM_GENES};
use crate::util::*;
use shc2_codec_kit::{
    read_pool_section, write_versioned_pooled_into, PoolProfile, StrPoolReader, StrPoolWriter,
};

pub const MAX_CARD_BYTES: usize = 4096;
pub const MAX_STR_POOL_BYTES: usize = 4096;
pub const MAX_SHL_URL: usize = 512;
pub const MAX_SHL_KEY: usize = 64;
pub const MAX_SHL_FLAG: usize = 16;
pub const MAX_SHL_LABEL: usize = 80;

pub const GENE_MASK_CUSTOM_BIT: u16 = 0x8000;
pub const GENE_MASK_RESERVED_BIT: u16 = 0x4000;
pub const MAX_CUSTOM_GENES: usize = 16;
pub const MAX_CC_CODINGS: usize = 4;
pub const MAX_CC_SYSTEM: usize = 128;
pub const MAX_CC_CODE: usize = 64;
pub const MAX_CC_DISPLAY: usize = 128;
pub const MAX_CC_TEXT: usize = 128;
pub const SYS_HGNC: &[u8] = b"http://www.genenames.org/geneId";

const SHL_FLAG_EXP: u8 = 0x01;
const SHL_FLAG_FLAG: u8 = 0x02;
const SHL_FLAG_LABEL: u8 = 0x04;
const SHL_FLAG_RAW_KEY32: u8 = 0x08;
const SHL_FLAG_HTTPS: u8 = 0x10;
const SHL_FLAG_KIND_SHIFT: u8 = 5;
const SHL_FLAG_KIND_MASK: u8 = 0x60;
const SHL_FLAG_RESERVED: u8 = 0x80;

fn map_kit_err(e: shc2_codec_kit::E) -> E {
    match e.st {
        shc2_codec_kit::St::Unsupported => unsupported(e.msg),
        shc2_codec_kit::St::Limit => limit(e.msg),
        _ => malformed(e.msg),
    }
}

#[derive(Clone, Copy)]
pub struct ShLink {
    pub url: &'static [u8],
    pub key: &'static [u8],
    pub exp: Option<u64>,
    pub flag: Option<&'static [u8]>,
    pub label: Option<&'static [u8]>,
}

#[derive(Clone, Copy)]
pub struct Coding {
    pub system: Option<&'static [u8]>,
    pub code: Option<&'static [u8]>,
    pub display: Option<&'static [u8]>,
}

impl Coding {
    pub const fn empty() -> Self {
        Self { system: None, code: None, display: None }
    }
    pub fn is_empty(&self) -> bool {
        self.system.is_none() && self.code.is_none() && self.display.is_none()
    }
    pub fn eq_coding(&self, other: &Self) -> bool {
        self.system == other.system && self.code == other.code && self.display == other.display
    }
}

#[derive(Clone, Copy)]
pub struct CodeableConcept {
    pub codings: [Coding; MAX_CC_CODINGS],
    pub ncodings: usize,
    pub text: Option<&'static [u8]>,
}

impl CodeableConcept {
    pub const fn empty() -> Self {
        Self { codings: [Coding::empty(); MAX_CC_CODINGS], ncodings: 0, text: None }
    }
    pub fn eq_cc(&self, other: &Self) -> bool {
        if self.ncodings != other.ncodings || self.text != other.text {
            return false;
        }
        let mut i = 0;
        while i < self.ncodings {
            let a = self.codings.get(i).copied().unwrap_or(Coding::empty());
            let b = other.codings.get(i).copied().unwrap_or(Coding::empty());
            if !a.eq_coding(&b) {
                return false;
            }
            i += 1;
        }
        true
    }
    pub fn validate(&self) -> R<()> {
        if self.ncodings > MAX_CC_CODINGS || (self.ncodings == 0 && self.text.is_none()) {
            return Err(malformed("CodeableConcept requires coding or text"));
        }
        let mut i = 0;
        while i < self.ncodings {
            let c = self.codings.get(i).copied().unwrap_or(Coding::empty());
            if c.is_empty() {
                return Err(malformed("Coding must not be empty"));
            }
            if let Some(sys) = c.system {
                validate_text(sys, MAX_CC_SYSTEM)?;
            }
            if let Some(code) = c.code {
                validate_text(code, MAX_CC_CODE)?;
            }
            if let Some(disp) = c.display {
                validate_text(disp, MAX_CC_DISPLAY)?;
            }
            i += 1;
        }
        if let Some(txt) = self.text {
            validate_text(txt, MAX_CC_TEXT)?;
        }
        Ok(())
    }
}

/// Returns `true` if `cc` canonically duplicates one of the 14 built-in CPIC genes.
pub fn is_canonical_builtin_gene_cc(cc: &CodeableConcept) -> bool {
    if cc.ncodings == 0 {
        return cc.text.is_some_and(|t| find_gene(t).is_some());
    }
    if cc.ncodings == 1 {
        let c0 = cc.codings.first().copied().unwrap_or(Coding::empty());
        if c0.system == Some(SYS_HGNC) {
            let mut i = 0;
            while i < NUM_GENES {
                if let Some(g) = GENES.get(i) {
                    if c0.code == Some(g.hgnc_id.as_bytes())
                        && (c0.display.is_none() || c0.display == Some(g.hgnc_symbol.as_bytes()))
                        && (cc.text == Some(g.gene.as_bytes())
                            || (cc.text.is_none() && g.gene == g.hgnc_symbol))
                    {
                        return true;
                    }
                }
                i += 1;
            }
        }
    }
    false
}

#[derive(Clone, Copy)]
pub struct CustomGeneCall {
    pub gene: CodeableConcept,
    pub diplotype: &'static [u8],
}

impl CustomGeneCall {
    pub const fn empty() -> Self {
        Self { gene: CodeableConcept::empty(), diplotype: b"" }
    }
}

#[derive(Clone, Copy)]
pub struct GeneCall {
    pub code: u8,
    pub escape: &'static [u8],
}

pub struct Panel {
    pub test_days: u16,
    pub gene_mask: u16,
    pub calls: [Option<GeneCall>; NUM_GENES],
    pub custom_calls: [CustomGeneCall; MAX_CUSTOM_GENES],
    pub custom_len: usize,
    pub family: Option<&'static [u8]>,
    pub given: [&'static [u8]; 8],
    pub given_len: usize,
    pub birth_days: Option<u16>,
    pub lab_name: Option<&'static [u8]>,
    pub shlink: Option<ShLink>,
}

impl Panel {
    pub fn empty(test_days: u16) -> Self {
        Self {
            test_days,
            gene_mask: 0,
            calls: [None; NUM_GENES],
            custom_calls: [CustomGeneCall::empty(); MAX_CUSTOM_GENES],
            custom_len: 0,
            family: None,
            given: [b""; 8],
            given_len: 0,
            birth_days: None,
            lab_name: None,
            shlink: None,
        }
    }
}

pub fn encode_wire<M: Mem>(m: &mut M, p: &Panel) -> R<&'static [u8]> {
    let builtin_mask = p.gene_mask & 0x3fff;
    if (p.gene_mask & GENE_MASK_RESERVED_BIT) != 0 {
        return Err(malformed("invalid gene mask"));
    }
    if p.custom_len > MAX_CUSTOM_GENES {
        return Err(malformed("too many custom genes"));
    }
    if builtin_mask == 0 && p.custom_len == 0 {
        return Err(malformed("invalid gene mask"));
    }
    let wire_mask = builtin_mask | if p.custom_len > 0 { GENE_MASK_CUSTOM_BIT } else { 0 };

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
    if p.shlink.is_some() {
        flags |= 1 << 4;
    }

    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);

    let mut body = Buf::new(m, 128)?;
    body.byte(m, (p.test_days & 0xff) as u8)?;
    body.byte(m, ((p.test_days >> 8) & 0xff) as u8)?;
    body.byte(m, (wire_mask & 0xff) as u8)?;
    body.byte(m, ((wire_mask >> 8) & 0xff) as u8)?;

    // Bit-pack diplotype indices LSB-first in canonical gene index order 0..14
    let mut bit_buf: u32 = 0;
    let mut bit_cnt: u32 = 0;
    let mut escapes: [&'static [u8]; NUM_GENES] = [b""; NUM_GENES];
    let mut esc_len: usize = 0;

    let mut i = 0;
    while i < NUM_GENES {
        if ((builtin_mask >> i) & 1) != 0 {
            let g = GENES.get(i).ok_or(malformed("gene index"))?;
            let call = p.calls.get(i).and_then(|c| *c).ok_or(malformed("missing gene call"))?;
            bit_buf |= (call.code as u32) << bit_cnt;
            bit_cnt += g.bits as u32;
            while bit_cnt >= 8 {
                body.byte(m, (bit_buf & 0xff) as u8)?;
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
        body.byte(m, (bit_buf & 0xff) as u8)?;
    }

    // Escape diplotype strings -> string pool
    let mut ei = 0;
    while ei < esc_len {
        let es = escapes.get(ei).copied().unwrap_or(b"");
        validate_text(es, 64)?;
        str_pool.push(es).map_err(map_kit_err)?;
        ei += 1;
    }

    // Custom escaped genes (when wire_mask bit 15 is set)
    if p.custom_len > 0 {
        body.byte(m, p.custom_len as u8)?;
        let mut ci = 0;
        while ci < p.custom_len {
            let cg = p.custom_calls.get(ci).copied().unwrap_or(CustomGeneCall::empty());
            cg.gene.validate()?;
            if is_canonical_builtin_gene_cc(&cg.gene) {
                return Err(malformed("use built-in pharmacogene name instead of escape"));
            }
            validate_text(cg.diplotype, 64)?;
            let cc_hdr = (cg.gene.ncodings as u8) | ((cg.gene.text.is_some() as u8) << 3);
            body.byte(m, cc_hdr)?;
            let mut k = 0;
            while k < cg.gene.ncodings {
                let c = cg.gene.codings.get(k).copied().unwrap_or(Coding::empty());
                let cf = (c.system.is_some() as u8)
                    | ((c.code.is_some() as u8) << 1)
                    | ((c.display.is_some() as u8) << 2);
                body.byte(m, cf)?;
                if let Some(sys) = c.system {
                    str_pool.push(sys).map_err(map_kit_err)?;
                }
                if let Some(code) = c.code {
                    str_pool.push(code).map_err(map_kit_err)?;
                }
                if let Some(disp) = c.display {
                    str_pool.push(disp).map_err(map_kit_err)?;
                }
                k += 1;
            }
            if let Some(txt) = cg.gene.text {
                str_pool.push(txt).map_err(map_kit_err)?;
            }
            str_pool.push(cg.diplotype).map_err(map_kit_err)?;
            ci += 1;
        }
    }

    // Optional patient & lab fields
    if let Some(fam) = p.family {
        validate_text(fam, 128)?;
        str_pool.push(fam).map_err(map_kit_err)?;
    }
    if p.given_len > 0 {
        if p.given_len > 8 {
            return Err(malformed("too many given names"));
        }
        body.byte(m, p.given_len as u8)?;
        let mut gi = 0;
        while gi < p.given_len {
            let gn = p.given.get(gi).copied().unwrap_or(b"");
            validate_text(gn, 64)?;
            str_pool.push(gn).map_err(map_kit_err)?;
            gi += 1;
        }
    }
    if let Some(bd) = p.birth_days {
        body.byte(m, (bd & 0xff) as u8)?;
        body.byte(m, ((bd >> 8) & 0xff) as u8)?;
    }
    if let Some(lab) = p.lab_name {
        validate_text(lab, 128)?;
        str_pool.push(lab).map_err(map_kit_err)?;
    }
    if let Some(shl) = p.shlink {
        encode_shlink(m, &mut body, &mut str_pool, &shl)?;
    }

    let structured = body.into_slice();
    let scratch_len = PoolProfile::Deflate8k.encode_scratch_bytes(MAX_STR_POOL_BYTES);
    let scratch = alloc::<M, u8>(m, scratch_len)?;
    let cap = 1usize
        .saturating_add(11)
        .saturating_add(str_pool.len())
        .saturating_add(structured.len());
    let dst = alloc::<M, u8>(m, cap)?;
    let total = write_versioned_pooled_into(
        dst,
        flags,
        &str_pool,
        structured,
        PoolProfile::Deflate8k,
        scratch,
    )
    .map_err(map_kit_err)?;

    if total > MAX_CARD_BYTES {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    Ok(dst.get(..total).unwrap_or(&[]))
}

fn encode_shlink<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    str_pool: &mut StrPoolWriter,
    shl: &ShLink,
) -> R<()> {
    validate_text(shl.url, MAX_SHL_URL)?;
    validate_text(shl.key, MAX_SHL_KEY)?;

    let is_https = shl.url.len() > 8 && shl.url.get(..8) == Some(b"https://");
    let url_rest = if is_https {
        shl.url.get(8..).unwrap_or(b"")
    } else {
        shl.url
    };
    let raw_key = try_decode_b64url_32(shl.key);

    let mut sflags: u8 = 0;
    if let Some(exp) = shl.exp {
        if exp > MAX_SAFE_INT {
            return Err(malformed("shlink.exp out of range"));
        }
        sflags |= SHL_FLAG_EXP;
    }
    let mut custom_flag: Option<&[u8]> = None;
    if let Some(fl) = shl.flag {
        validate_text(fl, MAX_SHL_FLAG)?;
        sflags |= SHL_FLAG_FLAG;
        let kind: u8 = match fl {
            b"L" => 0,
            b"P" => 1,
            b"LP" => 2,
            _ => {
                custom_flag = Some(fl);
                3
            }
        };
        sflags |= kind << SHL_FLAG_KIND_SHIFT;
    }
    if let Some(lbl) = shl.label {
        validate_text(lbl, MAX_SHL_LABEL)?;
        sflags |= SHL_FLAG_LABEL;
    }
    if raw_key.is_some() {
        sflags |= SHL_FLAG_RAW_KEY32;
    }
    if is_https {
        sflags |= SHL_FLAG_HTTPS;
    }

    out.byte(m, sflags)?;
    str_pool.push(url_rest).map_err(map_kit_err)?;

    // Cryptographic key ALWAYS stays outside the string pool in the structured stream.
    if let Some(rk) = raw_key {
        out.s(m, &rk)?;
    } else {
        out.byte(m, shl.key.len() as u8)?;
        out.s(m, shl.key)?;
    }
    if let Some(exp) = shl.exp {
        write_uleb64(m, out, exp)?;
    }
    if let Some(fl) = custom_flag {
        str_pool.push(fl).map_err(map_kit_err)?;
    }
    if let Some(lbl) = shl.label {
        str_pool.push(lbl).map_err(map_kit_err)?;
    }
    Ok(())
}

pub fn decode_wire<M: Mem>(m: &mut M, inp: &[u8]) -> R<Panel> {
    if inp.len() > MAX_CARD_BYTES {
        return Err(limit("input exceeds 4096 bytes"));
    }
    if inp.is_empty() {
        return Err(malformed("input too short"));
    }
    let header = at(inp, 0);
    if (header >> 5) != 0 {
        return Err(unsupported("unsupported pgx-cpic format version"));
    }

    let pool_out = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(m, PoolProfile::Deflate8k.decode_scratch_bytes())?;
    let (mut str_pool, rest) = read_pool_section(
        inp.get(1..).unwrap_or(&[]),
        PoolProfile::Deflate8k,
        pool_out,
        scratch,
    )
    .map_err(map_kit_err)?;

    if rest.len() < 4 {
        return Err(malformed("input too short"));
    }
    let test_days = (at(rest, 0) as u16) | ((at(rest, 1) as u16) << 8);
    let gene_mask = (at(rest, 2) as u16) | ((at(rest, 3) as u16) << 8);
    if (gene_mask & GENE_MASK_RESERVED_BIT) != 0 {
        return Err(malformed("reserved gene mask bits are set"));
    }
    if gene_mask == 0 {
        return Err(malformed("gene mask cannot be empty"));
    }
    let has_custom_genes = (gene_mask & GENE_MASK_CUSTOM_BIT) != 0;
    let builtin_mask = gene_mask & 0x3fff;

    let mut pos: usize = 4;
    let mut bit_buf: u32 = 0;
    let mut bit_cnt: u32 = 0;

    let mut panel = Panel::empty(test_days);
    panel.gene_mask = builtin_mask;

    let mut esc_genes = [0usize; NUM_GENES];
    let mut esc_cnt = 0usize;

    let mut i = 0;
    while i < NUM_GENES {
        if ((builtin_mask >> i) & 1) != 0 {
            let g = GENES.get(i).ok_or(malformed("gene index"))?;
            let need = g.bits as u32;
            while bit_cnt < need {
                if pos >= rest.len() {
                    return Err(malformed("truncated diplotype bit stream"));
                }
                bit_buf |= (at(rest, pos) as u32) << bit_cnt;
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
        let s = read_pool_str(m, &mut str_pool, 64)?;
        // Canonicality: escape must NOT duplicate a built-in diplotype string for this gene
        if find_diplotype(gi, s).is_some() {
            return Err(malformed("non-canonical escape for built-in diplotype"));
        }
        if let Some(Some(call)) = panel.calls.get_mut(gi) {
            call.escape = s;
        }
        ei += 1;
    }

    if has_custom_genes {
        if pos >= rest.len() {
            return Err(malformed("truncated custom gene count"));
        }
        let ccount = at(rest, pos) as usize;
        pos += 1;
        if ccount == 0 || ccount > MAX_CUSTOM_GENES {
            return Err(malformed("invalid custom gene count"));
        }
        panel.custom_len = ccount;
        let mut ci = 0;
        while ci < ccount {
            if pos >= rest.len() {
                return Err(malformed("truncated custom gene CodeableConcept"));
            }
            let cc_hdr = at(rest, pos);
            pos += 1;
            if (cc_hdr & 0xf0) != 0 {
                return Err(malformed("reserved custom gene CodeableConcept bits set"));
            }
            let ncodings = (cc_hdr & 0x07) as usize;
            let has_text = (cc_hdr & 0x08) != 0;
            if ncodings > MAX_CC_CODINGS || (ncodings == 0 && !has_text) {
                return Err(malformed("invalid custom gene CodeableConcept header"));
            }
            let mut cc = CodeableConcept::empty();
            cc.ncodings = ncodings;
            let mut k = 0;
            while k < ncodings {
                if pos >= rest.len() {
                    return Err(malformed("truncated custom gene Coding flags"));
                }
                let cf = at(rest, pos);
                pos += 1;
                if cf == 0 || (cf & 0xf8) != 0 {
                    return Err(malformed("invalid custom gene Coding flags"));
                }
                let mut c = Coding::empty();
                if (cf & 1) != 0 {
                    c.system = Some(read_pool_str(m, &mut str_pool, MAX_CC_SYSTEM)?);
                }
                if (cf & 2) != 0 {
                    c.code = Some(read_pool_str(m, &mut str_pool, MAX_CC_CODE)?);
                }
                if (cf & 4) != 0 {
                    c.display = Some(read_pool_str(m, &mut str_pool, MAX_CC_DISPLAY)?);
                }
                if let Some(slot) = cc.codings.get_mut(k) {
                    *slot = c;
                }
                k += 1;
            }
            if has_text {
                cc.text = Some(read_pool_str(m, &mut str_pool, MAX_CC_TEXT)?);
            }
            if is_canonical_builtin_gene_cc(&cc) {
                return Err(malformed("non-canonical custom gene matching built-in gene"));
            }
            let mut prev = 0;
            while prev < ci {
                if let Some(pcg) = panel.custom_calls.get(prev) {
                    if pcg.gene.eq_cc(&cc) {
                        return Err(malformed("duplicate custom gene"));
                    }
                }
                prev += 1;
            }
            let dip = read_pool_str(m, &mut str_pool, 64)?;
            if let Some(slot) = panel.custom_calls.get_mut(ci) {
                *slot = CustomGeneCall { gene: cc, diplotype: dip };
            }
            ci += 1;
        }
    }

    if (header & 1) != 0 {
        panel.family = Some(read_pool_str(m, &mut str_pool, 128)?);
    }
    if (header & 2) != 0 {
        if pos >= rest.len() {
            return Err(malformed("truncated given name count"));
        }
        let n = at(rest, pos) as usize;
        pos += 1;
        if n == 0 || n > 8 {
            return Err(malformed("invalid given name count"));
        }
        panel.given_len = n;
        let mut gi = 0;
        while gi < n {
            let gn = read_pool_str(m, &mut str_pool, 64)?;
            if let Some(slot) = panel.given.get_mut(gi) {
                *slot = gn;
            }
            gi += 1;
        }
    }
    if (header & 4) != 0 {
        if pos + 2 > rest.len() {
            return Err(malformed("truncated birthDate"));
        }
        let bd = (at(rest, pos) as u16) | ((at(rest, pos + 1) as u16) << 8);
        pos += 2;
        panel.birth_days = Some(bd);
    }
    if (header & 8) != 0 {
        panel.lab_name = Some(read_pool_str(m, &mut str_pool, 128)?);
    }
    if (header & 16) != 0 {
        panel.shlink = Some(decode_shlink(m, rest, &mut pos, &mut str_pool)?);
    }

    str_pool.finish().map_err(map_kit_err)?;
    if pos != rest.len() {
        return Err(malformed("trailing bytes in wire input"));
    }

    // Strict canonicality check: ensures optimal pool mode & exact deterministic encoding.
    let reenc = encode_wire(m, &panel)?;
    if reenc != inp {
        return Err(malformed("non-canonical encoding"));
    }

    Ok(panel)
}

fn decode_shlink<M: Mem>(
    m: &mut M,
    inp: &[u8],
    pos: &mut usize,
    str_pool: &mut StrPoolReader<'_>,
) -> R<ShLink> {
    if *pos >= inp.len() {
        return Err(malformed("truncated shlink flags"));
    }
    let sflags = at(inp, *pos);
    *pos += 1;
    if (sflags & SHL_FLAG_RESERVED) != 0 {
        return Err(malformed("reserved shlink flags set"));
    }
    if (sflags & SHL_FLAG_FLAG) == 0 && (sflags & SHL_FLAG_KIND_MASK) != 0 {
        return Err(malformed("non-canonical shlink flag kind bits set"));
    }

    let is_https = (sflags & SHL_FLAG_HTTPS) != 0;
    let max_rest = if is_https { MAX_SHL_URL - 8 } else { MAX_SHL_URL };
    let url_rest = str_pool.next().map_err(map_kit_err)?;
    validate_text(url_rest, max_rest)?;

    let url = if is_https {
        let mut ub = Buf::new(m, url_rest.len() + 8)?;
        ub.s(m, b"https://")?;
        ub.s(m, url_rest)?;
        ub.into_slice()
    } else {
        if url_rest.len() > 8 && url_rest.get(..8) == Some(b"https://") {
            return Err(malformed("non-canonical https shlink url"));
        }
        intern_bytes(m, url_rest)?
    };

    let key = if (sflags & SHL_FLAG_RAW_KEY32) != 0 {
        let kend = pos.checked_add(32).ok_or(malformed("shlink key overflow"))?;
        let kslice = inp.get(*pos..kend).ok_or(malformed("truncated shlink raw key"))?;
        *pos = kend;
        let mut raw = [0u8; 32];
        let mut k = 0;
        while k < 32 {
            put(&mut raw, k, at(kslice, k));
            k += 1;
        }
        let mut b64 = [0u8; 43];
        encode_b64url_32(&raw, &mut b64);
        intern_bytes(m, &b64)?
    } else {
        let ks = read_inline_str(m, inp, pos, MAX_SHL_KEY)?;
        if try_decode_b64url_32(ks).is_some() {
            return Err(malformed("non-canonical shlink key"));
        }
        ks
    };

    let exp = if (sflags & SHL_FLAG_EXP) != 0 {
        Some(read_uleb64(inp, pos)?)
    } else {
        None
    };
    let flag = if (sflags & SHL_FLAG_FLAG) != 0 {
        match (sflags & SHL_FLAG_KIND_MASK) >> SHL_FLAG_KIND_SHIFT {
            0 => Some(b"L" as &'static [u8]),
            1 => Some(b"P" as &'static [u8]),
            2 => Some(b"LP" as &'static [u8]),
            _ => {
                let fl = read_pool_str(m, str_pool, MAX_SHL_FLAG)?;
                if fl == b"L" || fl == b"P" || fl == b"LP" {
                    return Err(malformed("non-canonical custom shlink flag"));
                }
                Some(fl)
            }
        }
    } else {
        None
    };
    let label = if (sflags & SHL_FLAG_LABEL) != 0 {
        Some(read_pool_str(m, str_pool, MAX_SHL_LABEL)?)
    } else {
        None
    };

    Ok(ShLink { url, key, exp, flag, label })
}

fn read_pool_str<M: Mem>(
    m: &mut M,
    str_pool: &mut StrPoolReader<'_>,
    max_len: usize,
) -> R<&'static [u8]> {
    let slice = str_pool.next().map_err(map_kit_err)?;
    validate_text(slice, max_len)?;
    intern_bytes(m, slice)
}

fn read_inline_str<M: Mem>(
    m: &mut M,
    inp: &[u8],
    pos: &mut usize,
    max_len: usize,
) -> R<&'static [u8]> {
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
