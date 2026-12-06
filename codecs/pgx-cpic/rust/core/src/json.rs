//! Strict, non-recursive JSON parser for PgxPanel input models (for `shc_encode`).
//! Zero unsafe, zero floats, zero panics.

use crate::cpic::{find_diplotype, find_gene, GENES};
use crate::util::*;
use crate::wire::{
    is_canonical_builtin_gene_cc, CodeableConcept, Coding, CustomGeneCall, GeneCall, Panel, ShLink,
    MAX_CC_CODE, MAX_CC_CODINGS, MAX_CC_DISPLAY, MAX_CC_SYSTEM, MAX_CC_TEXT, MAX_CUSTOM_GENES,
    MAX_SHL_FLAG, MAX_SHL_KEY, MAX_SHL_LABEL, MAX_SHL_URL,
};

struct J<'a> {
    s: &'a [u8],
    p: usize,
}

impl<'a> J<'a> {
    fn new(s: &'a [u8]) -> Self {
        Self { s, p: 0 }
    }

    fn ws(&mut self) {
        while self.p < self.s.len() {
            match at(self.s, self.p) {
                b' ' | b'\t' | b'\n' | b'\r' => self.p += 1,
                _ => break,
            }
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.ws();
        self.s.get(self.p).copied()
    }

    #[inline(never)]
    fn eat(&mut self, b: u8) -> bool {
        if self.peek() == Some(b) {
            self.p += 1;
            true
        } else {
            false
        }
    }

    #[inline(never)]
    fn expect(&mut self, b: u8) -> R<()> {
        if self.eat(b) {
            Ok(())
        } else {
            Err(malformed("unexpected JSON token"))
        }
    }

    fn finish(&mut self) -> R<()> {
        self.ws();
        if self.p == self.s.len() {
            Ok(())
        } else {
            Err(malformed("trailing JSON token"))
        }
    }

    fn parse_hex4(&mut self) -> R<u16> {
        let mut v: u16 = 0;
        let mut i = 0;
        while i < 4 {
            let b = self.s.get(self.p).copied().ok_or(malformed("truncated \\u escape"))?;
            self.p += 1;
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return Err(malformed("invalid hex digit in \\u escape")),
            };
            v = (v << 4) | d;
            i += 1;
        }
        Ok(v)
    }

    #[inline(never)]
    fn string<M: Mem>(&mut self, m: &mut M, max_len: usize) -> R<&'static [u8]> {
        self.expect(b'"')?;
        let mut buf = Buf::new(m, 32)?;
        while self.p < self.s.len() {
            let b = at(self.s, self.p);
            self.p += 1;
            if b == b'"' {
                let slice = buf.into_slice();
                if slice.len() > max_len {
                    return Err(malformed("JSON string exceeds max length"));
                }
                return Ok(slice);
            }
            if b < 0x20 {
                return Err(malformed("unescaped control character in JSON string"));
            }
            if b == b'\\' {
                let esc = self.s.get(self.p).copied().ok_or(malformed("truncated JSON escape"))?;
                self.p += 1;
                match esc {
                    b'"' => buf.byte(m, b'"')?,
                    b'\\' => buf.byte(m, b'\\')?,
                    b'/' => buf.byte(m, b'/')?,
                    b'b' => buf.byte(m, 0x08)?,
                    b'f' => buf.byte(m, 0x0c)?,
                    b'n' => buf.byte(m, b'\n')?,
                    b'r' => buf.byte(m, b'\r')?,
                    b't' => buf.byte(m, b'\t')?,
                    b'u' => {
                        let u1 = self.parse_hex4()?;
                        let cp: u32 = if (0xD800..=0xDBFF).contains(&u1) {
                            if self.s.get(self.p..self.p + 2) != Some(b"\\u") {
                                return Err(malformed("unpaired high surrogate"));
                            }
                            self.p += 2;
                            let u2 = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&u2) {
                                return Err(malformed("invalid low surrogate"));
                            }
                            0x10000 + (((u1 as u32 - 0xD800) << 10) | (u2 as u32 - 0xDC00))
                        } else if (0xDC00..=0xDFFF).contains(&u1) {
                            return Err(malformed("unpaired low surrogate"));
                        } else {
                            u1 as u32
                        };
                        push_utf8(m, &mut buf, cp)?;
                    }
                    _ => return Err(malformed("invalid JSON escape sequence")),
                }
            } else {
                buf.byte(m, b)?;
            }
            if buf.n > max_len {
                return Err(malformed("JSON string exceeds max length"));
            }
        }
        Err(malformed("unterminated JSON string"))
    }

    #[inline(never)]
    fn parse_u64(&mut self) -> R<u64> {
        self.ws();
        let first = self.s.get(self.p).copied().ok_or(malformed("expected integer"))?;
        if !first.is_ascii_digit() {
            return Err(malformed("expected non-negative integer"));
        }
        self.p += 1;
        if first == b'0' {
            if let Some(&next) = self.s.get(self.p) {
                if next.is_ascii_digit() || next == b'.' || next == b'e' || next == b'E' {
                    return Err(malformed("invalid integer literal"));
                }
            }
            return Ok(0);
        }
        let mut v = (first - b'0') as u64;
        while let Some(&b) = self.s.get(self.p) {
            if b.is_ascii_digit() {
                self.p += 1;
                v = v
                    .checked_mul(10)
                    .and_then(|x| x.checked_add((b - b'0') as u64))
                    .ok_or(malformed("integer overflow"))?;
                if v > MAX_SAFE_INT {
                    return Err(malformed("integer exceeds JS safe integer range"));
                }
            } else if b == b'.' || b == b'e' || b == b'E' {
                return Err(malformed("integer cannot have fraction or exponent"));
            } else {
                break;
            }
        }
        Ok(v)
    }
}

fn push_utf8<M: Mem>(m: &mut M, buf: &mut Buf, cp: u32) -> R<()> {
    if cp < 0x80 {
        buf.byte(m, cp as u8)
    } else if cp < 0x800 {
        buf.byte(m, (0xC0 | (cp >> 6)) as u8)?;
        buf.byte(m, (0x80 | (cp & 0x3F)) as u8)
    } else if cp < 0x10000 {
        buf.byte(m, (0xE0 | (cp >> 12)) as u8)?;
        buf.byte(m, (0x80 | ((cp >> 6) & 0x3F)) as u8)?;
        buf.byte(m, (0x80 | (cp & 0x3F)) as u8)
    } else if cp <= 0x10FFFF {
        buf.byte(m, (0xF0 | (cp >> 18)) as u8)?;
        buf.byte(m, (0x80 | ((cp >> 12) & 0x3F)) as u8)?;
        buf.byte(m, (0x80 | ((cp >> 6) & 0x3F)) as u8)?;
        buf.byte(m, (0x80 | (cp & 0x3F)) as u8)
    } else {
        Err(malformed("invalid Unicode code point"))
    }
}

pub fn parse_panel<M: Mem>(m: &mut M, input: &[u8]) -> R<Panel> {
    let mut j = J::new(input);
    j.expect(b'{')?;

    let mut panel = Panel::empty(0);
    let mut seen_pat = false;
    let mut seen_lab = false;
    let mut seen_date = false;
    let mut seen_res = false;
    let mut seen_shl = false;

    if !j.eat(b'}') {
        loop {
            let key = j.string(m, 32)?;
            j.expect(b':')?;
            match key {
                b"patient" => {
                    if seen_pat {
                        return Err(malformed("duplicate key: patient"));
                    }
                    seen_pat = true;
                    parse_patient(m, &mut j, &mut panel)?;
                }
                b"lab" => {
                    if seen_lab {
                        return Err(malformed("duplicate key: lab"));
                    }
                    seen_lab = true;
                    parse_lab(m, &mut j, &mut panel)?;
                }
                b"testDate" => {
                    if seen_date {
                        return Err(malformed("duplicate key: testDate"));
                    }
                    seen_date = true;
                    let ds = j.string(m, 16)?;
                    panel.test_days = parse_ymd_days(ds)?;
                }
                b"results" => {
                    if seen_res {
                        return Err(malformed("duplicate key: results"));
                    }
                    seen_res = true;
                    parse_results(m, &mut j, &mut panel)?;
                }
                b"shlink" => {
                    if seen_shl {
                        return Err(malformed("duplicate key: shlink"));
                    }
                    seen_shl = true;
                    panel.shlink = Some(parse_shlink(m, &mut j)?);
                }
                _ => return Err(malformed("unknown top-level field in PgxPanel")),
            }
            if j.eat(b',') {
                continue;
            }
            j.expect(b'}')?;
            break;
        }
    }

    j.finish()?;
    if !seen_pat {
        return Err(malformed("missing required field: patient"));
    }
    if !seen_date {
        return Err(malformed("missing required field: testDate"));
    }
    if !seen_res || ((panel.gene_mask & 0x3fff) == 0 && panel.custom_len == 0) {
        return Err(malformed("results must contain at least one gene"));
    }
    Ok(panel)
}

fn parse_patient<M: Mem>(m: &mut M, j: &mut J<'_>, panel: &mut Panel) -> R<()> {
    j.expect(b'{')?;
    let mut seen_fam = false;
    let mut seen_giv = false;
    let mut seen_bd = false;

    if !j.eat(b'}') {
        loop {
            let key = j.string(m, 32)?;
            j.expect(b':')?;
            match key {
                b"family" => {
                    if seen_fam {
                        return Err(malformed("duplicate key: patient.family"));
                    }
                    seen_fam = true;
                    let s = j.string(m, 128)?;
                    validate_text(s, 128)?;
                    panel.family = Some(s);
                }
                b"given" => {
                    if seen_giv {
                        return Err(malformed("duplicate key: patient.given"));
                    }
                    seen_giv = true;
                    j.expect(b'[')?;
                    if j.eat(b']') {
                        return Err(malformed("patient.given must be non-empty when present"));
                    }
                    loop {
                        if panel.given_len >= 8 {
                            return Err(malformed("patient.given exceeds max 8 entries"));
                        }
                        let s = j.string(m, 64)?;
                        validate_text(s, 64)?;
                        if let Some(slot) = panel.given.get_mut(panel.given_len) {
                            *slot = s;
                            panel.given_len += 1;
                        }
                        if j.eat(b',') {
                            continue;
                        }
                        j.expect(b']')?;
                        break;
                    }
                }
                b"birthDate" => {
                    if seen_bd {
                        return Err(malformed("duplicate key: patient.birthDate"));
                    }
                    seen_bd = true;
                    let ds = j.string(m, 16)?;
                    panel.birth_days = Some(parse_ymd_days(ds)?);
                }
                _ => return Err(malformed("unknown field in patient")),
            }
            if j.eat(b',') {
                continue;
            }
            j.expect(b'}')?;
            break;
        }
    }
    Ok(())
}

fn parse_lab<M: Mem>(m: &mut M, j: &mut J<'_>, panel: &mut Panel) -> R<()> {
    j.expect(b'{')?;
    let mut seen_name = false;
    if !j.eat(b'}') {
        loop {
            let key = j.string(m, 32)?;
            j.expect(b':')?;
            match key {
                b"name" => {
                    if seen_name {
                        return Err(malformed("duplicate key: lab.name"));
                    }
                    seen_name = true;
                    let s = j.string(m, 128)?;
                    validate_text(s, 128)?;
                    panel.lab_name = Some(s);
                }
                _ => return Err(malformed("unknown field in lab")),
            }
            if j.eat(b',') {
                continue;
            }
            j.expect(b'}')?;
            break;
        }
    }
    if !seen_name {
        return Err(malformed("lab.name is required when lab is present"));
    }
    Ok(())
}

fn parse_codeable_concept<M: Mem>(m: &mut M, j: &mut J<'_>) -> R<CodeableConcept> {
    j.expect(b'{')?;
    let mut cc = CodeableConcept::empty();
    let mut seen_coding = false;
    let mut seen_text = false;
    if !j.eat(b'}') {
        loop {
            let key = j.string(m, 32)?;
            j.expect(b':')?;
            match key {
                b"coding" => {
                    if seen_coding {
                        return Err(malformed("duplicate key: CodeableConcept.coding"));
                    }
                    seen_coding = true;
                    j.expect(b'[')?;
                    if j.eat(b']') {
                        return Err(malformed("CodeableConcept.coding must not be empty"));
                    }
                    loop {
                        if cc.ncodings >= MAX_CC_CODINGS {
                            return Err(malformed("CodeableConcept.coding exceeds max 4 entries"));
                        }
                        j.expect(b'{')?;
                        let mut c = Coding::empty();
                        let mut seen_sys = false;
                        let mut seen_code = false;
                        let mut seen_disp = false;
                        if !j.eat(b'}') {
                            loop {
                                let ck = j.string(m, 32)?;
                                j.expect(b':')?;
                                match ck {
                                    b"system" => {
                                        if seen_sys {
                                            return Err(malformed("duplicate key: Coding.system"));
                                        }
                                        seen_sys = true;
                                        let s = j.string(m, MAX_CC_SYSTEM)?;
                                        validate_text(s, MAX_CC_SYSTEM)?;
                                        c.system = Some(s);
                                    }
                                    b"code" => {
                                        if seen_code {
                                            return Err(malformed("duplicate key: Coding.code"));
                                        }
                                        seen_code = true;
                                        let s = j.string(m, MAX_CC_CODE)?;
                                        validate_text(s, MAX_CC_CODE)?;
                                        c.code = Some(s);
                                    }
                                    b"display" => {
                                        if seen_disp {
                                            return Err(malformed("duplicate key: Coding.display"));
                                        }
                                        seen_disp = true;
                                        let s = j.string(m, MAX_CC_DISPLAY)?;
                                        validate_text(s, MAX_CC_DISPLAY)?;
                                        c.display = Some(s);
                                    }
                                    _ => return Err(malformed("unknown field in Coding")),
                                }
                                if j.eat(b',') {
                                    continue;
                                }
                                j.expect(b'}')?;
                                break;
                            }
                        }
                        if c.is_empty() {
                            return Err(malformed("Coding must not be empty"));
                        }
                        if let Some(slot) = cc.codings.get_mut(cc.ncodings) {
                            *slot = c;
                        }
                        cc.ncodings += 1;
                        if j.eat(b',') {
                            continue;
                        }
                        j.expect(b']')?;
                        break;
                    }
                }
                b"text" => {
                    if seen_text {
                        return Err(malformed("duplicate key: CodeableConcept.text"));
                    }
                    seen_text = true;
                    let s = j.string(m, MAX_CC_TEXT)?;
                    validate_text(s, MAX_CC_TEXT)?;
                    cc.text = Some(s);
                }
                _ => return Err(malformed("unknown field in CodeableConcept")),
            }
            if j.eat(b',') {
                continue;
            }
            j.expect(b'}')?;
            break;
        }
    }
    cc.validate()?;
    Ok(cc)
}

fn parse_results<M: Mem>(m: &mut M, j: &mut J<'_>, panel: &mut Panel) -> R<()> {
    j.expect(b'[')?;
    if j.eat(b']') {
        return Err(malformed("results array cannot be empty"));
    }
    loop {
        j.expect(b'{')?;
        let mut gene_opt: Option<&'static [u8]> = None;
        let mut gene_cc_opt: Option<CodeableConcept> = None;
        let mut dip_opt: Option<&'static [u8]> = None;
        if !j.eat(b'}') {
            loop {
                let key = j.string(m, 32)?;
                j.expect(b':')?;
                match key {
                    b"gene" => {
                        if gene_opt.is_some() || gene_cc_opt.is_some() {
                            return Err(malformed("duplicate key: results[].gene"));
                        }
                        match j.peek() {
                            Some(b'"') => {
                                gene_opt = Some(j.string(m, 32)?);
                            }
                            Some(b'{') => {
                                gene_cc_opt = Some(parse_codeable_concept(m, j)?);
                            }
                            _ => return Err(malformed("invalid results[].gene")),
                        }
                    }
                    b"diplotype" => {
                        if dip_opt.is_some() {
                            return Err(malformed("duplicate key: results[].diplotype"));
                        }
                        dip_opt = Some(j.string(m, 64)?);
                    }
                    _ => return Err(malformed("unknown field in results item")),
                }
                if j.eat(b',') {
                    continue;
                }
                j.expect(b'}')?;
                break;
            }
        }
        let dip_bytes = dip_opt.ok_or(malformed("results item missing diplotype"))?;
        validate_text(dip_bytes, 64)?;

        if let Some(gene_bytes) = gene_opt {
            let gi = find_gene(gene_bytes).ok_or(malformed("unknown pharmacogene"))?;
            if ((panel.gene_mask >> gi) & 1) != 0 {
                return Err(malformed("duplicate gene in results"));
            }
            let g = GENES.get(gi).ok_or(malformed("gene index"))?;
            let call = match find_diplotype(gi, dip_bytes) {
                Some(code) => GeneCall { code, escape: b"" },
                None => GeneCall { code: g.escape_code, escape: dip_bytes },
            };
            panel.gene_mask |= 1u16 << gi;
            if let Some(slot) = panel.calls.get_mut(gi) {
                *slot = Some(call);
            }
        } else if let Some(cc) = gene_cc_opt {
            if is_canonical_builtin_gene_cc(&cc) {
                return Err(malformed("use built-in pharmacogene name instead of escape"));
            }
            if panel.custom_len >= MAX_CUSTOM_GENES {
                return Err(malformed("too many custom genes in results"));
            }
            let mut prev = 0;
            while prev < panel.custom_len {
                if let Some(pcg) = panel.custom_calls.get(prev) {
                    if pcg.gene.eq_cc(&cc) {
                        return Err(malformed("duplicate custom gene in results"));
                    }
                }
                prev += 1;
            }
            if let Some(slot) = panel.custom_calls.get_mut(panel.custom_len) {
                *slot = CustomGeneCall { gene: cc, diplotype: dip_bytes };
            }
            panel.custom_len += 1;
        } else {
            return Err(malformed("results item missing gene"));
        }

        if j.eat(b',') {
            continue;
        }
        j.expect(b']')?;
        break;
    }
    Ok(())
}

fn parse_shlink<M: Mem>(m: &mut M, j: &mut J<'_>) -> R<ShLink> {
    j.expect(b'{')?;
    let mut url_opt: Option<&'static [u8]> = None;
    let mut key_opt: Option<&'static [u8]> = None;
    let mut exp_opt: Option<u64> = None;
    let mut flag_opt: Option<&'static [u8]> = None;
    let mut label_opt: Option<&'static [u8]> = None;

    if !j.eat(b'}') {
        loop {
            let key = j.string(m, 32)?;
            j.expect(b':')?;
            match key {
                b"url" => {
                    if url_opt.is_some() {
                        return Err(malformed("duplicate key: shlink.url"));
                    }
                    let s = j.string(m, MAX_SHL_URL)?;
                    validate_text(s, MAX_SHL_URL)?;
                    url_opt = Some(s);
                }
                b"key" => {
                    if key_opt.is_some() {
                        return Err(malformed("duplicate key: shlink.key"));
                    }
                    let s = j.string(m, MAX_SHL_KEY)?;
                    validate_text(s, MAX_SHL_KEY)?;
                    key_opt = Some(s);
                }
                b"exp" => {
                    if exp_opt.is_some() {
                        return Err(malformed("duplicate key: shlink.exp"));
                    }
                    exp_opt = Some(j.parse_u64()?);
                }
                b"flag" => {
                    if flag_opt.is_some() {
                        return Err(malformed("duplicate key: shlink.flag"));
                    }
                    let s = j.string(m, MAX_SHL_FLAG)?;
                    validate_text(s, MAX_SHL_FLAG)?;
                    flag_opt = Some(s);
                }
                b"label" => {
                    if label_opt.is_some() {
                        return Err(malformed("duplicate key: shlink.label"));
                    }
                    let s = j.string(m, MAX_SHL_LABEL)?;
                    validate_text(s, MAX_SHL_LABEL)?;
                    label_opt = Some(s);
                }
                _ => return Err(malformed("unknown field in shlink")),
            }
            if j.eat(b',') {
                continue;
            }
            j.expect(b'}')?;
            break;
        }
    }

    let url = url_opt.ok_or(malformed("shlink missing required field: url"))?;
    let key = key_opt.ok_or(malformed("shlink missing required field: key"))?;
    Ok(ShLink {
        url,
        key,
        exp: exp_opt,
        flag: flag_opt,
        label: label_opt,
    })
}
