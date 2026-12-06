//! Strict zero-panic, zero-float JSON parser for CgmRecord.
//! Handles arbitrary object key ordering, validates all schema rules and UTF-8.

use crate::model::*;
use crate::util::*;

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn new(s: &'a [u8]) -> Self {
        Self { s, i: 0 }
    }

    fn ws(&mut self) {
        while let Some(&b) = self.s.get(self.i) {
            if b == b' ' || b == b'\t' || b == b'\n' || b == b'\r' {
                self.i += 1;
            } else {
                break;
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }

    fn bump(&mut self) -> Option<u8> {
        let b = self.s.get(self.i).copied()?;
        self.i += 1;
        Some(b)
    }

    fn expect(&mut self, ch: u8) -> R<()> {
        self.ws();
        if self.bump() == Some(ch) {
            Ok(())
        } else {
            Err(malformed("unexpected JSON token"))
        }
    }

    fn hex4(&mut self) -> R<u32> {
        let mut v = 0u32;
        for _ in 0..4 {
            let b = self.bump().ok_or(malformed("truncated \\u escape"))?;
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u32,
                b'a'..=b'f' => (b - b'a' + 10) as u32,
                b'A'..=b'F' => (b - b'A' + 10) as u32,
                _ => return Err(malformed("invalid hex digit in \\u escape")),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    fn push_utf8<M: Mem>(mem: &mut M, out: &mut Buf, cp: u32) -> R<()> {
        if cp < 0x80 {
            out.byte(mem, cp as u8)
        } else if cp < 0x800 {
            out.byte(mem, 0xC0 | ((cp >> 6) as u8))?;
            out.byte(mem, 0x80 | ((cp & 0x3F) as u8))
        } else if cp < 0x10000 {
            out.byte(mem, 0xE0 | ((cp >> 12) as u8))?;
            out.byte(mem, 0x80 | (((cp >> 6) & 0x3F) as u8))?;
            out.byte(mem, 0x80 | ((cp & 0x3F) as u8))
        } else {
            out.byte(mem, 0xF0 | ((cp >> 18) as u8))?;
            out.byte(mem, 0x80 | (((cp >> 12) & 0x3F) as u8))?;
            out.byte(mem, 0x80 | (((cp >> 6) & 0x3F) as u8))?;
            out.byte(mem, 0x80 | ((cp & 0x3F) as u8))
        }
    }

    /// Parses a JSON string into the arena, validating UTF-8 and bounded byte length.
    fn parse_str<M: Mem>(&mut self, mem: &mut M, max_bytes: usize) -> R<&'static [u8]> {
        self.ws();
        if self.bump() != Some(b'"') {
            return Err(malformed("expected JSON string"));
        }
        let mut out = Buf::new(mem, 32)?;
        loop {
            let b = self.bump().ok_or(malformed("unterminated JSON string"))?;
            if b == b'"' {
                break;
            }
            if b < 0x20 {
                return Err(malformed("unescaped control character in JSON string"));
            }
            if b == b'\\' {
                let e = self.bump().ok_or(malformed("truncated escape"))?;
                match e {
                    b'"' => out.byte(mem, b'"')?,
                    b'\\' => out.byte(mem, b'\\')?,
                    b'/' => out.byte(mem, b'/')?,
                    b'b' => out.byte(mem, 0x08)?,
                    b'f' => out.byte(mem, 0x0C)?,
                    b'n' => out.byte(mem, b'\n')?,
                    b'r' => out.byte(mem, b'\r')?,
                    b't' => out.byte(mem, b'\t')?,
                    b'u' => {
                        let u1 = self.hex4()?;
                        let cp = if (0xD800..=0xDBFF).contains(&u1) {
                            if self.bump() != Some(b'\\') || self.bump() != Some(b'u') {
                                return Err(malformed("unpaired high surrogate"));
                            }
                            let u2 = self.hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&u2) {
                                return Err(malformed("invalid low surrogate"));
                            }
                            0x10000 + (((u1 - 0xD800) << 10) | (u2 - 0xDC00))
                        } else if (0xDC00..=0xDFFF).contains(&u1) {
                            return Err(malformed("unpaired low surrogate"));
                        } else {
                            u1
                        };
                        Self::push_utf8(mem, &mut out, cp)?;
                    }
                    _ => return Err(malformed("invalid JSON escape")),
                }
            } else {
                out.byte(mem, b)?;
            }
            if out.n > max_bytes {
                return Err(malformed("JSON string exceeds maximum length"));
            }
        }
        let slice = out.into_slice();
        if core::str::from_utf8(slice).is_err() {
            return Err(malformed("invalid UTF-8 in JSON string"));
        }
        Ok(slice)
    }

    /// Parses a short ASCII key or string directly into a fixed stack buffer.
    fn parse_ascii_str(&mut self, buf: &mut [u8]) -> R<usize> {
        self.ws();
        if self.bump() != Some(b'"') {
            return Err(malformed("expected JSON string"));
        }
        let mut n = 0usize;
        loop {
            let b = self.bump().ok_or(malformed("unterminated JSON string"))?;
            if b == b'"' {
                return Ok(n);
            }
            if b == b'\\' || b < 0x20 || b >= 0x7F {
                return Err(malformed("unexpected character in ASCII JSON field"));
            }
            if n >= buf.len() {
                return Err(malformed("JSON field exceeds maximum length"));
            }
            put(buf, n, b);
            n += 1;
        }
    }

    /// Parses a non-negative integer (no floats, no leading zeros, no sign).
    fn parse_u32(&mut self) -> R<u32> {
        self.ws();
        let first = self.bump().ok_or(malformed("expected integer"))?;
        if !first.is_ascii_digit() {
            return Err(malformed("expected non-negative integer"));
        }
        let mut v = (first - b'0') as u64;
        if first == b'0' {
            if let Some(next) = self.peek() {
                if next.is_ascii_digit() || next == b'.' || next == b'e' || next == b'E' {
                    return Err(malformed("integer must not have leading zeros or fraction"));
                }
            }
            return Ok(0);
        }
        while let Some(b) = self.peek() {
            if b.is_ascii_digit() {
                self.i += 1;
                v = v.saturating_mul(10).saturating_add((b - b'0') as u64);
                if v > u32::MAX as u64 {
                    return Err(malformed("integer out of range"));
                }
            } else if b == b'.' || b == b'e' || b == b'E' {
                return Err(malformed("integer value cannot be fractional or exponential"));
            } else {
                break;
            }
        }
        Ok(v as u32)
    }

    /// Parses a non-negative JS safe integer (0..=2^53-1; no floats, no leading zeros, no sign).
    fn parse_u64(&mut self) -> R<u64> {
        self.ws();
        let first = self.bump().ok_or(malformed("expected integer"))?;
        if !first.is_ascii_digit() {
            return Err(malformed("expected non-negative integer"));
        }
        let mut v = (first - b'0') as u64;
        if first == b'0' {
            if let Some(next) = self.peek() {
                if next.is_ascii_digit() || next == b'.' || next == b'e' || next == b'E' {
                    return Err(malformed("integer must not have leading zeros or fraction"));
                }
            }
            return Ok(0);
        }
        while let Some(b) = self.peek() {
            if b.is_ascii_digit() {
                self.i += 1;
                v = v
                    .checked_mul(10)
                    .and_then(|x| x.checked_add((b - b'0') as u64))
                    .ok_or(malformed("integer out of range"))?;
                if v > MAX_SAFE_INT {
                    return Err(malformed("integer exceeds JS safe integer"));
                }
            } else if b == b'.' || b == b'e' || b == b'E' {
                return Err(malformed("integer value cannot be fractional or exponential"));
            } else {
                break;
            }
        }
        Ok(v)
    }
}

pub fn parse_record<M: Mem>(mem: &mut M, inp: &[u8]) -> R<Record> {
    if core::str::from_utf8(inp).is_err() {
        return Err(malformed("input is not valid UTF-8"));
    }
    let mut p = Parser::new(inp);
    let mut rec = Record::empty();

    let mut seen_id = false;
    let mut seen_ts = false;
    let mut seen_pat = false;
    let mut seen_dev = false;
    let mut seen_shl = false;
    let mut seen_off = false;
    let mut seen_prec = false;
    let mut seen_int = false;
    let mut seen_read = false;

    // Buffer raw reading timestamps so JSON keys can appear in any order.
    let mut time_pool = Buf::new(mem, 1024)?;
    let mut time_starts: Av<u32> = Av::empty();
    let mut time_lens: Av<u8> = Av::empty();

    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return Err(malformed("empty CgmRecord object"));
    }

    loop {
        let mut kbuf = [0u8; 32];
        let klen = p.parse_ascii_str(&mut kbuf)?;
        let key = kbuf.get(..klen).unwrap_or(&[]);
        p.expect(b':')?;

        match key {
            b"identifier" => {
                if seen_id {
                    return Err(malformed("duplicate identifier field"));
                }
                seen_id = true;
                let (sys, val) = parse_identifier(mem, &mut p)?;
                rec.bundle_id_sys = sys;
                rec.bundle_id_val = val;
            }
            b"timestamp" => {
                if seen_ts {
                    return Err(malformed("duplicate timestamp field"));
                }
                seen_ts = true;
                let mut tbuf = [0u8; MAX_TIMESTAMP_LEN];
                let tlen = p.parse_ascii_str(&mut tbuf)?;
                rec.bundle_timestamp =
                    normalize_fhir_timestamp(mem, tbuf.get(..tlen).unwrap_or(&[]))?;
            }
            b"patient" => {
                if seen_pat {
                    return Err(malformed("duplicate patient field"));
                }
                seen_pat = true;
                parse_patient(mem, &mut p, &mut rec)?;
            }
            b"device" => {
                if seen_dev {
                    return Err(malformed("duplicate device field"));
                }
                seen_dev = true;
                parse_device(mem, &mut p, &mut rec)?;
            }
            b"shlink" => {
                if seen_shl {
                    return Err(malformed("duplicate shlink field"));
                }
                seen_shl = true;
                rec.shlink = Some(parse_shlink(mem, &mut p)?);
            }
            b"utcOffset" => {
                if seen_off {
                    return Err(malformed("duplicate utcOffset field"));
                }
                seen_off = true;
                let mut obuf = [0u8; 16];
                let olen = p.parse_ascii_str(&mut obuf)?;
                let off = parse_utc_offset(obuf.get(..olen).unwrap_or(&[]))
                    .ok_or(malformed("invalid utcOffset"))?;
                rec.utc_offset_min = off;
            }
            b"timePrecision" => {
                if seen_prec {
                    return Err(malformed("duplicate timePrecision field"));
                }
                seen_prec = true;
                let mut pbuf = [0u8; 16];
                let plen = p.parse_ascii_str(&mut pbuf)?;
                match pbuf.get(..plen).unwrap_or(&[]) {
                    b"minute" => rec.second_prec = false,
                    b"second" => rec.second_prec = true,
                    _ => return Err(malformed("timePrecision must be \"minute\" or \"second\"")),
                }
            }
            b"nominalIntervalMin" => {
                if seen_int {
                    return Err(malformed("duplicate nominalIntervalMin field"));
                }
                seen_int = true;
                let v = p.parse_u32()?;
                if v < MIN_INTERVAL_MIN as u32 || v > MAX_INTERVAL_MIN as u32 {
                    return Err(malformed("nominalIntervalMin out of range 1..60"));
                }
                rec.nominal_interval_min = v as u8;
            }
            b"readings" => {
                if seen_read {
                    return Err(malformed("duplicate readings field"));
                }
                seen_read = true;
                parse_readings(
                    mem,
                    &mut p,
                    &mut time_pool,
                    &mut time_starts,
                    &mut time_lens,
                    &mut rec.values,
                )?;
            }
            _ => return Err(malformed("unknown field in CgmRecord")),
        }

        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(malformed("expected ',' or '}' in CgmRecord")),
        }
    }

    p.ws();
    if p.i != p.s.len() {
        return Err(malformed("trailing bytes after JSON object"));
    }

    if !seen_off || !seen_prec || !seen_int || !seen_read {
        return Err(malformed("missing required CgmRecord field"));
    }
    let n = rec.values.n;
    if n == 0 || n > MAX_READINGS {
        return Err(malformed("readings must contain 1..16384 items"));
    }

    // Second pass: parse and validate every reading's timestamp against timePrecision & utcOffset.
    rec.times = Av::with_cap(mem, n)?;
    let pool = time_pool.as_slice();
    let mut prev_t = 0u32;
    for idx in 0..n {
        let st = time_starts.get(idx) as usize;
        let ln = time_lens.get(idx) as usize;
        let ts_bytes = pool
            .get(st..st + ln)
            .ok_or(malformed("internal timestamp range error"))?;
        let tick = parse_local_ts(ts_bytes, rec.second_prec, rec.utc_offset_min)
            .ok_or(malformed("invalid reading timestamp or offset/precision mismatch"))?;
        if idx > 0 && tick <= prev_t {
            return Err(malformed("readings timestamps must be strictly increasing"));
        }
        prev_t = tick;
        rec.times.push(mem, tick)?;
    }

    Ok(rec)
}

fn parse_identifier<M: Mem>(
    mem: &mut M,
    p: &mut Parser,
) -> R<(&'static [u8], &'static [u8])> {
    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return Err(malformed("Identifier requires value"));
    }
    let mut sys: &'static [u8] = &[];
    let mut val: &'static [u8] = &[];
    let mut seen_sys = false;
    let mut seen_val = false;
    loop {
        let mut kbuf = [0u8; 16];
        let klen = p.parse_ascii_str(&mut kbuf)?;
        let key = kbuf.get(..klen).unwrap_or(&[]);
        p.expect(b':')?;
        match key {
            b"system" => {
                if seen_sys {
                    return Err(malformed("duplicate Identifier.system"));
                }
                seen_sys = true;
                let s = p.parse_str(mem, MAX_ID_LEN)?;
                if !valid_text(s, MAX_ID_LEN) {
                    return Err(malformed("invalid Identifier.system"));
                }
                sys = s;
            }
            b"value" => {
                if seen_val {
                    return Err(malformed("duplicate Identifier.value"));
                }
                seen_val = true;
                let s = p.parse_str(mem, MAX_ID_LEN)?;
                if !valid_text(s, MAX_ID_LEN) {
                    return Err(malformed("invalid Identifier.value"));
                }
                val = s;
            }
            _ => return Err(malformed("unknown field in Identifier")),
        }
        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(malformed("expected ',' or '}' in Identifier")),
        }
    }
    if !seen_val {
        return Err(malformed("Identifier.value is required"));
    }
    Ok((sys, val))
}

fn parse_single_identifier_array<M: Mem>(
    mem: &mut M,
    p: &mut Parser,
) -> R<(&'static [u8], &'static [u8])> {
    p.expect(b'[')?;
    p.ws();
    if p.peek() == Some(b']') {
        return Err(malformed("identifier array must contain exactly 1 item"));
    }
    let pair = parse_identifier(mem, p)?;
    p.ws();
    if p.bump() != Some(b']') {
        return Err(malformed("identifier array supports at most 1 item"));
    }
    Ok(pair)
}

fn parse_human_name<M: Mem>(mem: &mut M, p: &mut Parser, rec: &mut Record) -> R<()> {
    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return Err(malformed("HumanName must not be empty"));
    }
    let mut seen_fam = false;
    let mut seen_giv = false;
    loop {
        let mut kbuf = [0u8; 16];
        let klen = p.parse_ascii_str(&mut kbuf)?;
        let key = kbuf.get(..klen).unwrap_or(&[]);
        p.expect(b':')?;
        match key {
            b"family" => {
                if seen_fam {
                    return Err(malformed("duplicate HumanName.family"));
                }
                seen_fam = true;
                let s = p.parse_str(mem, MAX_NAME_LEN)?;
                if !valid_text(s, MAX_NAME_LEN) {
                    return Err(malformed("invalid HumanName.family"));
                }
                rec.pat_family = s;
            }
            b"given" => {
                if seen_giv {
                    return Err(malformed("duplicate HumanName.given"));
                }
                seen_giv = true;
                p.expect(b'[')?;
                p.ws();
                if p.peek() == Some(b']') {
                    return Err(malformed("HumanName.given must not be empty"));
                }
                let mut cnt = 0usize;
                loop {
                    if cnt >= MAX_GIVEN {
                        return Err(malformed("HumanName.given exceeds 4 entries"));
                    }
                    let s = p.parse_str(mem, MAX_NAME_LEN)?;
                    if !valid_text(s, MAX_NAME_LEN) {
                        return Err(malformed("invalid HumanName.given entry"));
                    }
                    put(&mut rec.pat_given, cnt, s);
                    cnt += 1;
                    p.ws();
                    match p.bump() {
                        Some(b',') => continue,
                        Some(b']') => break,
                        _ => return Err(malformed("expected ',' or ']' in HumanName.given")),
                    }
                }
                rec.pat_ngiven = cnt;
            }
            _ => return Err(malformed("unknown field in HumanName")),
        }
        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(malformed("expected ',' or '}' in HumanName")),
        }
    }
    Ok(())
}

fn parse_patient<M: Mem>(mem: &mut M, p: &mut Parser, rec: &mut Record) -> R<()> {
    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return Err(malformed("patient object must not be empty"));
    }
    let mut seen_id = false;
    let mut seen_name = false;
    let mut seen_gender = false;
    let mut seen_bd = false;
    loop {
        let mut kbuf = [0u8; 24];
        let klen = p.parse_ascii_str(&mut kbuf)?;
        let key = kbuf.get(..klen).unwrap_or(&[]);
        p.expect(b':')?;
        match key {
            b"identifier" => {
                if seen_id {
                    return Err(malformed("duplicate patient.identifier"));
                }
                seen_id = true;
                let (sys, val) = parse_single_identifier_array(mem, p)?;
                rec.pat_id_sys = sys;
                rec.pat_id_val = val;
            }
            b"name" => {
                if seen_name {
                    return Err(malformed("duplicate patient.name"));
                }
                seen_name = true;
                p.expect(b'[')?;
                p.ws();
                if p.peek() == Some(b']') {
                    return Err(malformed("patient.name must contain exactly 1 item"));
                }
                parse_human_name(mem, p, rec)?;
                p.ws();
                if p.bump() != Some(b']') {
                    return Err(malformed("patient.name supports at most 1 item"));
                }
            }
            b"gender" => {
                if seen_gender {
                    return Err(malformed("duplicate patient.gender"));
                }
                seen_gender = true;
                let mut gbuf = [0u8; 16];
                let glen = p.parse_ascii_str(&mut gbuf)?;
                rec.pat_gender = match gbuf.get(..glen).unwrap_or(&[]) {
                    b"male" => GENDER_MALE,
                    b"female" => GENDER_FEMALE,
                    b"other" => GENDER_OTHER,
                    b"unknown" => GENDER_UNKNOWN,
                    _ => return Err(malformed("invalid patient.gender")),
                };
            }
            b"birthDate" => {
                if seen_bd {
                    return Err(malformed("duplicate patient.birthDate"));
                }
                seen_bd = true;
                let mut dbuf = [0u8; 16];
                let dlen = p.parse_ascii_str(&mut dbuf)?;
                let bd = parse_birth_date(dbuf.get(..dlen).unwrap_or(&[]))
                    .ok_or(malformed("invalid patient.birthDate"))?;
                rec.pat_birth_day = bd;
            }
            _ => return Err(malformed("unknown field in patient")),
        }
        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(malformed("expected ',' or '}' in patient")),
        }
    }
    rec.has_patient = true;
    Ok(())
}

fn parse_device_name<M: Mem>(mem: &mut M, p: &mut Parser) -> R<&'static [u8]> {
    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return Err(malformed("DeviceName requires name"));
    }
    let mut name: Option<&'static [u8]> = None;
    loop {
        let mut kbuf = [0u8; 16];
        let klen = p.parse_ascii_str(&mut kbuf)?;
        let key = kbuf.get(..klen).unwrap_or(&[]);
        p.expect(b':')?;
        match key {
            b"name" => {
                if name.is_some() {
                    return Err(malformed("duplicate DeviceName.name"));
                }
                let s = p.parse_str(mem, MAX_DEVICE_NAME_LEN)?;
                if !valid_text(s, MAX_DEVICE_NAME_LEN) {
                    return Err(malformed("invalid DeviceName.name"));
                }
                name = Some(s);
            }
            _ => return Err(malformed("unknown field in DeviceName")),
        }
        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(malformed("expected ',' or '}' in DeviceName")),
        }
    }
    name.ok_or(malformed("DeviceName.name is required"))
}

fn parse_udi_carrier<M: Mem>(
    mem: &mut M,
    p: &mut Parser,
) -> R<(&'static [u8], &'static [u8])> {
    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return Err(malformed("UdiCarrier must not be empty"));
    }
    let mut di: &'static [u8] = &[];
    let mut hrf: &'static [u8] = &[];
    let mut seen_di = false;
    let mut seen_hrf = false;
    loop {
        let mut kbuf = [0u8; 24];
        let klen = p.parse_ascii_str(&mut kbuf)?;
        let key = kbuf.get(..klen).unwrap_or(&[]);
        p.expect(b':')?;
        match key {
            b"deviceIdentifier" => {
                if seen_di {
                    return Err(malformed("duplicate UdiCarrier.deviceIdentifier"));
                }
                seen_di = true;
                let s = p.parse_str(mem, MAX_UDI_LEN)?;
                if !valid_text(s, MAX_UDI_LEN) {
                    return Err(malformed("invalid UdiCarrier.deviceIdentifier"));
                }
                di = s;
            }
            b"carrierHRF" => {
                if seen_hrf {
                    return Err(malformed("duplicate UdiCarrier.carrierHRF"));
                }
                seen_hrf = true;
                let s = p.parse_str(mem, MAX_UDI_LEN)?;
                if !valid_text(s, MAX_UDI_LEN) {
                    return Err(malformed("invalid UdiCarrier.carrierHRF"));
                }
                hrf = s;
            }
            _ => return Err(malformed("unknown field in UdiCarrier")),
        }
        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(malformed("expected ',' or '}' in UdiCarrier")),
        }
    }
    Ok((di, hrf))
}

fn parse_device<M: Mem>(mem: &mut M, p: &mut Parser, rec: &mut Record) -> R<()> {
    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return Err(malformed("device requires identifier and deviceName"));
    }
    let mut seen_id = false;
    let mut seen_udi = false;
    let mut seen_mfr = false;
    let mut seen_serial = false;
    let mut seen_model = false;
    let mut seen_name = false;
    loop {
        let mut kbuf = [0u8; 24];
        let klen = p.parse_ascii_str(&mut kbuf)?;
        let key = kbuf.get(..klen).unwrap_or(&[]);
        p.expect(b':')?;
        match key {
            b"identifier" => {
                if seen_id {
                    return Err(malformed("duplicate device.identifier"));
                }
                seen_id = true;
                let (sys, val) = parse_single_identifier_array(mem, p)?;
                rec.dev_id_sys = sys;
                rec.dev_id_val = val;
            }
            b"udiCarrier" => {
                if seen_udi {
                    return Err(malformed("duplicate device.udiCarrier"));
                }
                seen_udi = true;
                p.expect(b'[')?;
                p.ws();
                if p.peek() == Some(b']') {
                    return Err(malformed("device.udiCarrier must contain exactly 1 item"));
                }
                let (di, hrf) = parse_udi_carrier(mem, p)?;
                p.ws();
                if p.bump() != Some(b']') {
                    return Err(malformed("device.udiCarrier supports at most 1 item"));
                }
                rec.dev_udi_di = di;
                rec.dev_udi_hrf = hrf;
            }
            b"manufacturer" => {
                if seen_mfr {
                    return Err(malformed("duplicate device.manufacturer"));
                }
                seen_mfr = true;
                let s = p.parse_str(mem, MAX_DEVICE_META_LEN)?;
                if !valid_text(s, MAX_DEVICE_META_LEN) {
                    return Err(malformed("invalid device.manufacturer"));
                }
                rec.dev_manufacturer = s;
            }
            b"serialNumber" => {
                if seen_serial {
                    return Err(malformed("duplicate device.serialNumber"));
                }
                seen_serial = true;
                let s = p.parse_str(mem, MAX_DEVICE_META_LEN)?;
                if !valid_text(s, MAX_DEVICE_META_LEN) {
                    return Err(malformed("invalid device.serialNumber"));
                }
                rec.dev_serial = s;
            }
            b"modelNumber" => {
                if seen_model {
                    return Err(malformed("duplicate device.modelNumber"));
                }
                seen_model = true;
                let s = p.parse_str(mem, MAX_DEVICE_META_LEN)?;
                if !valid_text(s, MAX_DEVICE_META_LEN) {
                    return Err(malformed("invalid device.modelNumber"));
                }
                rec.dev_model = s;
            }
            b"deviceName" => {
                if seen_name {
                    return Err(malformed("duplicate device.deviceName"));
                }
                seen_name = true;
                p.expect(b'[')?;
                p.ws();
                if p.peek() == Some(b']') {
                    return Err(malformed("device.deviceName must contain exactly 1 item"));
                }
                rec.dev_name = parse_device_name(mem, p)?;
                p.ws();
                if p.bump() != Some(b']') {
                    return Err(malformed("device.deviceName supports at most 1 item"));
                }
            }
            _ => return Err(malformed("unknown field in device")),
        }
        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(malformed("expected ',' or '}' in device")),
        }
    }
    if !seen_id || !seen_name {
        return Err(malformed("device requires both identifier and deviceName"));
    }
    rec.has_device = true;
    Ok(())
}

fn parse_readings<M: Mem>(
    mem: &mut M,
    p: &mut Parser,
    time_pool: &mut Buf,
    time_starts: &mut Av<u32>,
    time_lens: &mut Av<u8>,
    values: &mut Av<u16>,
) -> R<()> {
    p.expect(b'[')?;
    p.ws();
    if p.peek() == Some(b']') {
        return Err(malformed("readings must not be empty"));
    }
    loop {
        if values.n >= MAX_READINGS {
            return Err(limit("readings exceeds 16384 limit"));
        }
        p.expect(b'{')?;
        let mut seen_t = false;
        let mut seen_v = false;
        let mut tbuf = [0u8; 32];
        let mut tlen = 0usize;
        let mut mgdl = 0u16;
        loop {
            let mut kbuf = [0u8; 16];
            let klen = p.parse_ascii_str(&mut kbuf)?;
            let key = kbuf.get(..klen).unwrap_or(&[]);
            p.expect(b':')?;
            match key {
                b"time" => {
                    if seen_t {
                        return Err(malformed("duplicate reading.time"));
                    }
                    seen_t = true;
                    tlen = p.parse_ascii_str(&mut tbuf)?;
                }
                b"mgdl" => {
                    if seen_v {
                        return Err(malformed("duplicate reading.mgdl"));
                    }
                    seen_v = true;
                    let v = p.parse_u32()?;
                    if v < MIN_MGDL as u32 || v > MAX_MGDL as u32 {
                        return Err(malformed("reading.mgdl out of range 20..600"));
                    }
                    mgdl = v as u16;
                }
                _ => return Err(malformed("unknown field in reading")),
            }
            p.ws();
            match p.bump() {
                Some(b',') => continue,
                Some(b'}') => break,
                _ => return Err(malformed("expected ',' or '}' in reading")),
            }
        }
        if !seen_t || !seen_v {
            return Err(malformed("reading requires both time and mgdl"));
        }
        let start = time_pool.n as u32;
        time_pool.s(mem, tbuf.get(..tlen).unwrap_or(&[]))?;
        time_starts.push(mem, start)?;
        time_lens.push(mem, tlen as u8)?;
        values.push(mem, mgdl)?;

        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b']') => break,
            _ => return Err(malformed("expected ',' or ']' in readings")),
        }
    }
    Ok(())
}

fn parse_shlink<M: Mem>(mem: &mut M, p: &mut Parser) -> R<ShLink> {
    p.expect(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        return Err(malformed("shlink requires url and key"));
    }
    let mut url_opt: Option<&'static [u8]> = None;
    let mut key_opt: Option<&'static [u8]> = None;
    let mut exp_opt: Option<u64> = None;
    let mut flag_opt: Option<&'static [u8]> = None;
    let mut label_opt: Option<&'static [u8]> = None;
    loop {
        let mut kbuf = [0u8; 24];
        let klen = p.parse_ascii_str(&mut kbuf)?;
        let key = kbuf.get(..klen).unwrap_or(&[]);
        p.expect(b':')?;
        match key {
            b"url" => {
                if url_opt.is_some() {
                    return Err(malformed("duplicate shlink.url"));
                }
                let s = p.parse_str(mem, MAX_SHL_URL)?;
                if !valid_text(s, MAX_SHL_URL) {
                    return Err(malformed("invalid shlink.url"));
                }
                url_opt = Some(s);
            }
            b"key" => {
                if key_opt.is_some() {
                    return Err(malformed("duplicate shlink.key"));
                }
                let s = p.parse_str(mem, MAX_SHL_KEY)?;
                if !valid_text(s, MAX_SHL_KEY) {
                    return Err(malformed("invalid shlink.key"));
                }
                key_opt = Some(s);
            }
            b"exp" => {
                if exp_opt.is_some() {
                    return Err(malformed("duplicate shlink.exp"));
                }
                exp_opt = Some(p.parse_u64()?);
            }
            b"flag" => {
                if flag_opt.is_some() {
                    return Err(malformed("duplicate shlink.flag"));
                }
                let s = p.parse_str(mem, MAX_SHL_FLAG)?;
                if !valid_text(s, MAX_SHL_FLAG) {
                    return Err(malformed("invalid shlink.flag"));
                }
                flag_opt = Some(s);
            }
            b"label" => {
                if label_opt.is_some() {
                    return Err(malformed("duplicate shlink.label"));
                }
                let s = p.parse_str(mem, MAX_SHL_LABEL)?;
                if !valid_text(s, MAX_SHL_LABEL) {
                    return Err(malformed("invalid shlink.label"));
                }
                label_opt = Some(s);
            }
            _ => return Err(malformed("unknown field in shlink")),
        }
        p.ws();
        match p.bump() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(malformed("expected ',' or '}' in shlink")),
        }
    }
    let url = url_opt.ok_or(malformed("shlink.url is required"))?;
    let key = key_opt.ok_or(malformed("shlink.key is required"))?;
    Ok(ShLink {
        url,
        key,
        exp: exp_opt,
        flag: flag_opt,
        label: label_opt,
    })
}
