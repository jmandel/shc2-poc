//! Zero-panic strict JSON parser for the `EcgStrip` input model.

use crate::model::*;
use crate::util::*;
use shc2_codec_kit::mem::{E as KitE, St as KitSt};

fn kit_err(e: KitE) -> E {
    let st = match e.st {
        KitSt::Ok | KitSt::Malformed => St::Malformed,
        KitSt::Unsupported => St::Unsupported,
        KitSt::Limit => St::Limit,
    };
    E { st, msg: e.msg }
}

struct Parser<'a> {
    s: &'a [u8],
    p: usize,
}

impl<'a> Parser<'a> {
    fn new(s: &'a [u8]) -> Self {
        Self { s, p: 0 }
    }

    fn ws(&mut self) {
        while let Some(&b) = self.s.get(self.p) {
            if matches!(b, b' ' | b'\t' | b'\n' | b'\r') {
                self.p += 1;
            } else {
                break;
            }
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.ws();
        self.s.get(self.p).copied()
    }

    fn expect(&mut self, ch: u8) -> R<()> {
        self.ws();
        if self.s.get(self.p) == Some(&ch) {
            self.p += 1;
            Ok(())
        } else {
            Err(malformed("unexpected JSON token"))
        }
    }

    fn parse_hex4(&mut self) -> R<u16> {
        let mut v = 0u16;
        for _ in 0..4 {
            let Some(&c) = self.s.get(self.p) else {
                return Err(malformed("truncated unicode escape"));
            };
            self.p += 1;
            let d = match c {
                b'0'..=b'9' => (c - b'0') as u16,
                b'a'..=b'f' => (c - b'a' + 10) as u16,
                b'A'..=b'F' => (c - b'A' + 10) as u16,
                _ => return Err(malformed("invalid unicode escape")),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    fn parse_str<M: Mem>(&mut self, mem: &mut M, max_len: usize) -> R<&'static [u8]> {
        self.expect(b'"')?;
        let mut buf = Buf::new(mem, 32)?;
        loop {
            let Some(&b) = self.s.get(self.p) else {
                return Err(malformed("unterminated JSON string"));
            };
            self.p += 1;
            if b == b'"' {
                break;
            }
            if b < 0x20 {
                return Err(malformed("unescaped control character in JSON string"));
            }
            if b == b'\\' {
                let Some(&esc) = self.s.get(self.p) else {
                    return Err(malformed("truncated JSON escape"));
                };
                self.p += 1;
                match esc {
                    b'"' => buf.byte(mem, b'"')?,
                    b'\\' => buf.byte(mem, b'\\')?,
                    b'/' => buf.byte(mem, b'/')?,
                    b'b' => buf.byte(mem, 0x08)?,
                    b'f' => buf.byte(mem, 0x0c)?,
                    b'n' => buf.byte(mem, b'\n')?,
                    b'r' => buf.byte(mem, b'\r')?,
                    b't' => buf.byte(mem, b'\t')?,
                    b'u' => {
                        let u1 = self.parse_hex4()?;
                        let cp: u32 = if (0xD800..=0xDBFF).contains(&u1) {
                            if self.s.get(self.p) != Some(&b'\\') || self.s.get(self.p + 1) != Some(&b'u') {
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
                        let mut tmp = [0u8; 4];
                        if let Some(ch) = char::from_u32(cp) {
                            let enc = ch.encode_utf8(&mut tmp);
                            buf.s(mem, enc.as_bytes())?;
                        } else {
                            return Err(malformed("invalid unicode codepoint"));
                        }
                    }
                    _ => return Err(malformed("invalid JSON escape")),
                }
            } else {
                buf.byte(mem, b)?;
            }
            if buf.n > max_len {
                return Err(malformed("JSON string exceeds maximum length"));
            }
        }
        let slice = buf.into_slice();
        if !is_valid_utf8(slice) {
            return Err(malformed("invalid UTF-8 in JSON string"));
        }
        Ok(slice)
    }

    fn parse_bool(&mut self) -> R<bool> {
        self.ws();
        if self.s.get(self.p..self.p + 4) == Some(b"true") {
            self.p += 4;
            Ok(true)
        } else if self.s.get(self.p..self.p + 5) == Some(b"false") {
            self.p += 5;
            Ok(false)
        } else {
            Err(malformed("expected JSON boolean"))
        }
    }

    fn parse_i32(&mut self) -> R<i32> {
        self.ws();
        let start = self.p;
        let neg = if self.s.get(self.p) == Some(&b'-') {
            self.p += 1;
            true
        } else {
            false
        };
        let dstart = self.p;
        let mut val: i64 = 0;
        while let Some(&b) = self.s.get(self.p) {
            if !b.is_ascii_digit() {
                break;
            }
            if self.p == dstart + 1 && at(self.s, dstart) == b'0' {
                return Err(malformed("leading zero in JSON integer"));
            }
            val = val.saturating_mul(10).saturating_add((b - b'0') as i64);
            if val > 2_147_483_648 {
                return Err(malformed("JSON integer overflow"));
            }
            self.p += 1;
        }
        if self.p == dstart {
            return Err(malformed("expected JSON integer"));
        }
        if matches!(self.s.get(self.p), Some(b'.' | b'e' | b'E')) {
            return Err(malformed("floating-point numbers are not allowed; expected exact integer"));
        }
        let _ = start;
        let signed = if neg { -val } else { val };
        if signed < i32::MIN as i64 || signed > i32::MAX as i64 {
            return Err(malformed("JSON integer out of i32 range"));
        }
        Ok(signed as i32)
    }

    fn parse_patient<M: Mem>(&mut self, mem: &mut M) -> R<Patient> {
        self.expect(b'{')?;
        let mut pat = Patient::empty();
        let mut seen = 0u8;
        if self.peek() != Some(b'}') {
            loop {
                let k = self.parse_str(mem, 32)?;
                self.expect(b':')?;
                if k == b"family" {
                    if (seen & 1) != 0 {
                        return Err(malformed("duplicate patient.family"));
                    }
                    seen |= 1;
                    pat.family = Some(self.parse_str(mem, MAX_STR_SHORT)?);
                } else if k == b"given" {
                    if (seen & 2) != 0 {
                        return Err(malformed("duplicate patient.given"));
                    }
                    seen |= 2;
                    self.expect(b'[')?;
                    if self.peek() == Some(b']') {
                        return Err(malformed("patient.given must not be empty"));
                    }
                    loop {
                        if pat.given_len >= MAX_GIVEN {
                            return Err(malformed("too many patient.given entries"));
                        }
                        let g = self.parse_str(mem, MAX_STR_SHORT)?;
                        if let Some(slot) = pat.given.get_mut(pat.given_len) {
                            *slot = g;
                        }
                        pat.given_len += 1;
                        if self.peek() == Some(b',') {
                            self.p += 1;
                        } else {
                            break;
                        }
                    }
                    self.expect(b']')?;
                } else if k == b"birthDate" {
                    if (seen & 4) != 0 {
                        return Err(malformed("duplicate patient.birthDate"));
                    }
                    seen |= 4;
                    pat.birth_date = Some(self.parse_str(mem, 16)?);
                } else {
                    return Err(malformed("unknown field in patient"));
                }
                if self.peek() == Some(b',') {
                    self.p += 1;
                } else {
                    break;
                }
            }
        }
        self.expect(b'}')?;
        Ok(pat)
    }

    fn parse_source<M: Mem>(&mut self, mem: &mut M) -> R<Source> {
        self.expect(b'{')?;
        let mut name: Option<&'static [u8]> = None;
        let mut version: Option<&'static [u8]> = None;
        let mut seen = 0u8;
        if self.peek() != Some(b'}') {
            loop {
                let k = self.parse_str(mem, 32)?;
                self.expect(b':')?;
                if k == b"name" {
                    if (seen & 1) != 0 {
                        return Err(malformed("duplicate source.name"));
                    }
                    seen |= 1;
                    name = Some(self.parse_str(mem, MAX_STR_MED)?);
                } else if k == b"version" {
                    if (seen & 2) != 0 {
                        return Err(malformed("duplicate source.version"));
                    }
                    seen |= 2;
                    version = Some(self.parse_str(mem, MAX_STR_SHORT)?);
                } else {
                    return Err(malformed("unknown field in source"));
                }
                if self.peek() == Some(b',') {
                    self.p += 1;
                } else {
                    break;
                }
            }
        }
        self.expect(b'}')?;
        let Some(n) = name else {
            return Err(malformed("source.name is required"));
        };
        Ok(Source { name: n, version })
    }

    fn parse_interpretation<M: Mem>(&mut self, mem: &mut M) -> R<Interpretation> {
        self.expect(b'{')?;
        let mut it = Interpretation::empty();
        let mut seen = 0u8;
        if self.peek() != Some(b'}') {
            loop {
                let k = self.parse_str(mem, 32)?;
                self.expect(b':')?;
                if k == b"system" {
                    if (seen & 1) != 0 {
                        return Err(malformed("duplicate interpretation.system"));
                    }
                    seen |= 1;
                    it.system = Some(self.parse_str(mem, MAX_STR_MED)?);
                } else if k == b"code" {
                    if (seen & 2) != 0 {
                        return Err(malformed("duplicate interpretation.code"));
                    }
                    seen |= 2;
                    it.code = Some(self.parse_str(mem, MAX_STR_SHORT)?);
                } else if k == b"display" {
                    if (seen & 4) != 0 {
                        return Err(malformed("duplicate interpretation.display"));
                    }
                    seen |= 4;
                    it.display = Some(self.parse_str(mem, MAX_STR_MED)?);
                } else if k == b"text" {
                    if (seen & 8) != 0 {
                        return Err(malformed("duplicate interpretation.text"));
                    }
                    seen |= 8;
                    it.text = Some(self.parse_str(mem, MAX_STR_LONG)?);
                } else {
                    return Err(malformed("unknown field in interpretation"));
                }
                if self.peek() == Some(b',') {
                    self.p += 1;
                } else {
                    break;
                }
            }
        }
        self.expect(b'}')?;
        Ok(it)
    }

    fn parse_codeable_concept<M: Mem>(&mut self, mem: &mut M) -> R<CodeableConcept> {
        self.expect(b'{')?;
        let mut cc = CodeableConcept::empty();
        let mut seen = 0u8;
        if self.peek() != Some(b'}') {
            loop {
                let k = self.parse_str(mem, 32)?;
                self.expect(b':')?;
                if k == b"coding" {
                    if (seen & 1) != 0 {
                        return Err(malformed("duplicate CodeableConcept.coding"));
                    }
                    seen |= 1;
                    self.expect(b'[')?;
                    if self.peek() == Some(b']') {
                        return Err(malformed("CodeableConcept.coding must not be empty"));
                    }
                    loop {
                        if cc.ncodings >= MAX_CC_CODINGS {
                            return Err(malformed("CodeableConcept.coding exceeds 4 entries"));
                        }
                        self.expect(b'{')?;
                        let mut c = Coding::empty();
                        let mut cseen = 0u8;
                        if self.peek() != Some(b'}') {
                            loop {
                                let ck = self.parse_str(mem, 32)?;
                                self.expect(b':')?;
                                if ck == b"system" {
                                    if (cseen & 1) != 0 {
                                        return Err(malformed("duplicate Coding.system"));
                                    }
                                    cseen |= 1;
                                    c.system = Some(self.parse_str(mem, MAX_STR_MED)?);
                                } else if ck == b"code" {
                                    if (cseen & 2) != 0 {
                                        return Err(malformed("duplicate Coding.code"));
                                    }
                                    cseen |= 2;
                                    c.code = Some(self.parse_str(mem, MAX_STR_SHORT)?);
                                } else if ck == b"display" {
                                    if (cseen & 4) != 0 {
                                        return Err(malformed("duplicate Coding.display"));
                                    }
                                    cseen |= 4;
                                    c.display = Some(self.parse_str(mem, MAX_STR_MED)?);
                                } else {
                                    return Err(malformed("unknown field in Coding"));
                                }
                                if self.peek() == Some(b',') {
                                    self.p += 1;
                                } else {
                                    break;
                                }
                            }
                        }
                        self.expect(b'}')?;
                        if c.is_empty() {
                            return Err(malformed("Coding must not be empty"));
                        }
                        if let Some(slot) = cc.codings.get_mut(cc.ncodings) {
                            *slot = c;
                        }
                        cc.ncodings += 1;
                        if self.peek() == Some(b',') {
                            self.p += 1;
                        } else {
                            break;
                        }
                    }
                    self.expect(b']')?;
                } else if k == b"text" {
                    if (seen & 2) != 0 {
                        return Err(malformed("duplicate CodeableConcept.text"));
                    }
                    seen |= 2;
                    cc.text = Some(self.parse_str(mem, MAX_STR_LONG)?);
                } else {
                    return Err(malformed("unknown field in CodeableConcept"));
                }
                if self.peek() == Some(b',') {
                    self.p += 1;
                } else {
                    break;
                }
            }
        }
        self.expect(b'}')?;
        cc.validate()?;
        Ok(cc)
    }

    fn parse_lead<M: Mem>(&mut self, mem: &mut M) -> R<LeadSeries> {
        self.expect(b'{')?;
        let mut lead_id: Option<u8> = None;
        let mut custom_code: Option<CodeableConcept> = None;
        let mut samples: Option<&'static [i16]> = None;
        let mut seen = 0u8;
        if self.peek() != Some(b'}') {
            loop {
                let k = self.parse_str(mem, 32)?;
                self.expect(b':')?;
                if k == b"lead" {
                    if (seen & 1) != 0 {
                        return Err(malformed("duplicate lead.lead"));
                    }
                    seen |= 1;
                    match self.peek() {
                        Some(b'"') => {
                            let name = self.parse_str(mem, 16)?;
                            let Some(id) = lead_id_from_name(name) else {
                                return Err(malformed("unsupported ECG lead name"));
                            };
                            lead_id = Some(id);
                        }
                        Some(b'{') => {
                            let cc = self.parse_codeable_concept(mem)?;
                            lead_id = Some(LEAD_CUSTOM);
                            custom_code = Some(cc);
                        }
                        _ => return Err(malformed("invalid lead.lead value")),
                    }
                } else if k == b"samples" {
                    if (seen & 2) != 0 {
                        return Err(malformed("duplicate lead.samples"));
                    }
                    seen |= 2;
                    self.expect(b'[')?;
                    let mut cap = 256usize;
                    let mut buf = alloc::<M, i16>(mem, cap)?;
                    let mut len = 0usize;
                    if self.peek() != Some(b']') {
                        loop {
                            if len >= MAX_SAMPLES_PER_LEAD {
                                return Err(limit("lead exceeds 12000 samples"));
                            }
                            if len >= cap {
                                let nc = (cap * 2).min(MAX_SAMPLES_PER_LEAD);
                                let nb = alloc::<M, i16>(mem, nc)?;
                                if let Some(src) = buf.get(..len) {
                                    for (d, s) in nb.iter_mut().zip(src.iter()) {
                                        *d = *s;
                                    }
                                }
                                buf = nb;
                                cap = nc;
                            }
                            let v = self.parse_i32()?;
                            if v < i16::MIN as i32 || v > i16::MAX as i32 {
                                return Err(malformed("sample value out of i16 range -32768..32767"));
                            }
                            put(buf, len, v as i16);
                            len += 1;
                            if self.peek() == Some(b',') {
                                self.p += 1;
                            } else {
                                break;
                            }
                        }
                    }
                    self.expect(b']')?;
                    samples = Some(buf.get(..len).unwrap_or(&[]));
                } else {
                    return Err(malformed("unknown field in lead entry"));
                }
                if self.peek() == Some(b',') {
                    self.p += 1;
                } else {
                    break;
                }
            }
        }
        self.expect(b'}')?;
        let Some(lid) = lead_id else {
            return Err(malformed("lead.lead is required"));
        };
        let Some(smp) = samples else {
            return Err(malformed("lead.samples is required"));
        };
        Ok(LeadSeries { lead_id: lid, custom_code, samples: smp })
    }
}

pub fn parse_strip<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    input: &[u8],
    kit_text: &mut shc2_codec_kit::Buf,
) -> R<EcgStrip> {
    if !is_valid_utf8(input) {
        return Err(malformed("input is not valid UTF-8"));
    }
    let mut p = Parser::new(input);
    p.expect(b'{')?;

    let mut patient: Option<Patient> = None;
    let mut source: Option<Source> = None;
    let mut recorded_at: Option<&'static [u8]> = None;
    let mut sample_rate_hz: Option<u32> = None;
    let mut uv_per_unit: Option<u32> = None;
    let mut interpretation: Option<Interpretation> = None;
    let mut note: Option<&'static [u8]> = None;
    let mut leads = [LeadSeries::empty(); MAX_LEADS];
    let mut leads_len = 0usize;
    let mut derive_limb_leads = false;
    let mut shlink = shc2_codec_kit::ShlInput::default();
    let mut seen = 0u16;

    if p.peek() != Some(b'}') {
        loop {
            let k = p.parse_str(mem, 32)?;
            p.expect(b':')?;
            if k == b"patient" {
                if (seen & (1 << 0)) != 0 { return Err(malformed("duplicate patient")); }
                seen |= 1 << 0;
                patient = Some(p.parse_patient(mem)?);
            } else if k == b"source" {
                if (seen & (1 << 1)) != 0 { return Err(malformed("duplicate source")); }
                seen |= 1 << 1;
                source = Some(p.parse_source(mem)?);
            } else if k == b"recordedAt" {
                if (seen & (1 << 2)) != 0 { return Err(malformed("duplicate recordedAt")); }
                seen |= 1 << 2;
                recorded_at = Some(p.parse_str(mem, 40)?);
            } else if k == b"sampleRateHz" {
                if (seen & (1 << 3)) != 0 { return Err(malformed("duplicate sampleRateHz")); }
                seen |= 1 << 3;
                let v = p.parse_i32()?;
                if v < 0 { return Err(malformed("sampleRateHz must be positive")); }
                sample_rate_hz = Some(v as u32);
            } else if k == b"microvoltsPerUnit" {
                if (seen & (1 << 4)) != 0 { return Err(malformed("duplicate microvoltsPerUnit")); }
                seen |= 1 << 4;
                let v = p.parse_i32()?;
                if v < 0 { return Err(malformed("microvoltsPerUnit must be positive")); }
                uv_per_unit = Some(v as u32);
            } else if k == b"interpretation" {
                if (seen & (1 << 5)) != 0 { return Err(malformed("duplicate interpretation")); }
                seen |= 1 << 5;
                interpretation = Some(p.parse_interpretation(mem)?);
            } else if k == b"note" {
                if (seen & (1 << 6)) != 0 { return Err(malformed("duplicate note")); }
                seen |= 1 << 6;
                note = Some(p.parse_str(mem, MAX_STR_LONG)?);
            } else if k == b"leads" {
                if (seen & (1 << 7)) != 0 { return Err(malformed("duplicate leads")); }
                seen |= 1 << 7;
                p.expect(b'[')?;
                if p.peek() == Some(b']') {
                    return Err(malformed("leads must not be empty"));
                }
                loop {
                    if leads_len >= MAX_LEADS {
                        return Err(malformed("too many leads (max 12)"));
                    }
                    let ls = p.parse_lead(mem)?;
                    if let Some(slot) = leads.get_mut(leads_len) {
                        *slot = ls;
                    }
                    leads_len += 1;
                    if p.peek() == Some(b',') {
                        p.p += 1;
                    } else {
                        break;
                    }
                }
                p.expect(b']')?;
            } else if k == b"deriveLimbLeads" {
                if (seen & (1 << 9)) != 0 { return Err(malformed("duplicate deriveLimbLeads")); }
                seen |= 1 << 9;
                derive_limb_leads = p.parse_bool()?;
            } else if k == b"shlink" {
                if (seen & (1 << 8)) != 0 { return Err(malformed("duplicate shlink")); }
                seen |= 1 << 8;
                p.ws();
                let mut jr = shc2_codec_kit::JsonReader::new(p.s.get(p.p..).unwrap_or(&[]));
                shlink = shc2_codec_kit::parse_shlink_json(&mut jr, mem, kit_text).map_err(kit_err)?;
                p.p += jr.p;
            } else {
                return Err(malformed("unknown top-level field in EcgStrip"));
            }

            if p.peek() == Some(b',') {
                p.p += 1;
            } else {
                break;
            }
        }
    }
    p.expect(b'}')?;
    p.ws();
    if p.p != p.s.len() {
        return Err(malformed("trailing characters after JSON object"));
    }

    let any_clinical = (seen & !(1 << 8)) != 0;
    if !any_clinical && shlink.present {
        let strip = EcgStrip::shlink_only(shlink);
        strip.validate(kit_text)?;
        return Ok(strip);
    }

    let Some(rec_at) = recorded_at else {
        return Err(malformed("recordedAt is required"));
    };
    let Some(fs) = sample_rate_hz else {
        return Err(malformed("sampleRateHz is required"));
    };
    let Some(uv) = uv_per_unit else {
        return Err(malformed("microvoltsPerUnit is required"));
    };
    if leads_len == 0 {
        return Err(malformed("leads is required"));
    }
    let num_samples = leads.first().map(|l| l.samples.len()).unwrap_or(0);

    let strip = EcgStrip {
        has_clinical: true,
        derive_limb_leads,
        patient,
        source,
        recorded_at: rec_at,
        sample_rate_hz: fs,
        uv_per_unit: uv,
        interpretation,
        note,
        leads,
        leads_len,
        num_samples,
        shlink,
    };
    strip.validate(kit_text)?;
    Ok(strip)
}
