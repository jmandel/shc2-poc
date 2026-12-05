//! Strict zero-float, zero-panic JSON parser for the `VisionRx` input model.

use crate::model::*;
use crate::util::*;

struct Parser<'a> {
    s: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(s: &'a [u8]) -> Self {
        Self { s, pos: 0 }
    }

    fn ws(&mut self) {
        while let Some(&c) = self.s.get(self.pos) {
            if c == b' ' || c == b'\t' || c == b'\r' || c == b'\n' {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.ws();
        self.s.get(self.pos).copied()
    }

    fn expect(&mut self, ch: u8) -> R<()> {
        self.ws();
        if self.s.get(self.pos).copied() == Some(ch) {
            self.pos += 1;
            Ok(())
        } else {
            Err(E::BadJsonSyntax)
        }
    }

    fn parse_hex4(&mut self) -> R<u16> {
        let mut v = 0u16;
        for _ in 0..4 {
            let Some(&c) = self.s.get(self.pos) else {
                return Err(E::BadJsonSyntax);
            };
            self.pos += 1;
            let d = match c {
                b'0'..=b'9' => (c - b'0') as u16,
                b'a'..=b'f' => (c - b'a' + 10) as u16,
                b'A'..=b'F' => (c - b'A' + 10) as u16,
                _ => return Err(E::BadJsonSyntax),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    #[inline(never)]
    fn parse_str_into(&mut self, dst: &mut [u8], overflow_err: E) -> R<usize> {
        self.expect(b'"')?;
        let mut out = 0usize;
        let push_byte = |dst: &mut [u8], out: &mut usize, b: u8| -> R<()> {
            if *out >= dst.len() {
                return Err(overflow_err);
            }
            put(dst, *out, b);
            *out += 1;
            Ok(())
        };
        let push_char = |dst: &mut [u8], out: &mut usize, cp: u32| -> R<()> {
            if cp > 0x10FFFF || (0xD800..=0xDFFF).contains(&cp) {
                return Err(E::BadUtf8);
            }
            if cp < 0x80 {
                push_byte(dst, out, cp as u8)?;
            } else if cp < 0x800 {
                push_byte(dst, out, (0xC0 | (cp >> 6)) as u8)?;
                push_byte(dst, out, (0x80 | (cp & 0x3F)) as u8)?;
            } else if cp < 0x10000 {
                push_byte(dst, out, (0xE0 | (cp >> 12)) as u8)?;
                push_byte(dst, out, (0x80 | ((cp >> 6) & 0x3F)) as u8)?;
                push_byte(dst, out, (0x80 | (cp & 0x3F)) as u8)?;
            } else {
                push_byte(dst, out, (0xF0 | (cp >> 18)) as u8)?;
                push_byte(dst, out, (0x80 | ((cp >> 12) & 0x3F)) as u8)?;
                push_byte(dst, out, (0x80 | ((cp >> 6) & 0x3F)) as u8)?;
                push_byte(dst, out, (0x80 | (cp & 0x3F)) as u8)?;
            }
            Ok(())
        };

        loop {
            let Some(&c) = self.s.get(self.pos) else {
                return Err(E::BadJsonSyntax);
            };
            self.pos += 1;
            if c == b'"' {
                let slice = dst.get(..out).unwrap_or(&[]);
                if !is_valid_utf8(slice) {
                    return Err(E::BadUtf8);
                }
                return Ok(out);
            }
            if c < 0x20 {
                return Err(E::BadJsonSyntax);
            }
            if c == b'\\' {
                let Some(&esc) = self.s.get(self.pos) else {
                    return Err(E::BadJsonSyntax);
                };
                self.pos += 1;
                match esc {
                    b'"' => push_byte(dst, &mut out, b'"')?,
                    b'\\' => push_byte(dst, &mut out, b'\\')?,
                    b'/' => push_byte(dst, &mut out, b'/')?,
                    b'b' => push_byte(dst, &mut out, 0x08)?,
                    b'f' => push_byte(dst, &mut out, 0x0c)?,
                    b'n' => push_byte(dst, &mut out, b'\n')?,
                    b'r' => push_byte(dst, &mut out, b'\r')?,
                    b't' => push_byte(dst, &mut out, b'\t')?,
                    b'u' => {
                        let u1 = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&u1) {
                            if self.s.get(self.pos) != Some(&b'\\')
                                || self.s.get(self.pos + 1) != Some(&b'u')
                            {
                                return Err(E::BadUtf8);
                            }
                            self.pos += 2;
                            let u2 = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&u2) {
                                return Err(E::BadUtf8);
                            }
                            let cp = 0x10000 + (((u1 as u32 - 0xD800) << 10) | (u2 as u32 - 0xDC00));
                            push_char(dst, &mut out, cp)?;
                        } else if (0xDC00..=0xDFFF).contains(&u1) {
                            return Err(E::BadUtf8);
                        } else {
                            push_char(dst, &mut out, u1 as u32)?;
                        }
                    }
                    _ => return Err(E::BadJsonSyntax),
                }
            } else {
                push_byte(dst, &mut out, c)?;
            }
        }
    }

    #[inline(never)]
    fn parse_text_into(&mut self, dst: &mut [u8], len_out: &mut u8) -> R<()> {
        let len = self.parse_str_into(dst, E::BadText)?;
        validate_text(dst.get(..len).unwrap_or(&[]), dst.len())?;
        *len_out = len as u8;
        Ok(())
    }

    #[inline(never)]
    fn parse_key(&mut self, buf: &mut [u8; 32]) -> R<usize> {
        let len = self.parse_str_into(buf, E::UnknownKey)?;
        self.expect(b':')?;
        Ok(len)
    }

    #[inline(never)]
    fn parse_hundredths(&mut self) -> R<i32> {
        self.ws();
        let mut neg = false;
        if self.s.get(self.pos) == Some(&b'-') {
            neg = true;
            self.pos += 1;
        }
        let Some(&first) = self.s.get(self.pos) else {
            return Err(E::BadNumber);
        };
        let mut int_part: i32 = 0;
        if first == b'0' {
            self.pos += 1;
            if let Some(&nxt) = self.s.get(self.pos) {
                if nxt >= b'0' && nxt <= b'9' {
                    return Err(E::BadJsonSyntax);
                }
            }
        } else if first >= b'1' && first <= b'9' {
            while let Some(&c) = self.s.get(self.pos) {
                if c >= b'0' && c <= b'9' {
                    int_part = int_part
                        .checked_mul(10)
                        .and_then(|v| v.checked_add((c - b'0') as i32))
                        .ok_or(E::BadNumber)?;
                    if int_part > 100_000 {
                        return Err(E::BadNumber);
                    }
                    self.pos += 1;
                } else {
                    break;
                }
            }
        } else {
            return Err(E::BadNumber);
        }

        let mut frac_hundredths: i32 = 0;
        if self.s.get(self.pos) == Some(&b'.') {
            self.pos += 1;
            let mut fdigits = 0usize;
            while let Some(&c) = self.s.get(self.pos) {
                if c >= b'0' && c <= b'9' {
                    let d = (c - b'0') as i32;
                    if fdigits == 0 {
                        frac_hundredths += d * 10;
                    } else if fdigits == 1 {
                        frac_hundredths += d;
                    } else if d != 0 {
                        return Err(E::BadNumber);
                    }
                    fdigits += 1;
                    self.pos += 1;
                } else {
                    break;
                }
            }
            if fdigits == 0 {
                return Err(E::BadJsonSyntax);
            }
        }

        if let Some(&c) = self.s.get(self.pos) {
            if c == b'e' || c == b'E' {
                return Err(E::BadNumber);
            }
        }

        let mag = int_part
            .checked_mul(100)
            .and_then(|v| v.checked_add(frac_hundredths))
            .ok_or(E::BadNumber)?;
        Ok(if neg { -mag } else { mag })
    }

    #[inline(never)]
    fn parse_stepped(&mut self, divisor: i32, min_v: i32, max_v: i32, err: E) -> R<i32> {
        let c = self.parse_hundredths()?;
        if divisor == 0 || c % divisor != 0 {
            return Err(err);
        }
        let v = c / divisor;
        if v < min_v || v > max_v {
            return Err(err);
        }
        Ok(v)
    }

    #[inline(never)]
    fn parse_date(&mut self) -> R<u32> {
        let mut buf = [0u8; 16];
        let len = self.parse_str_into(&mut buf, E::BadDate)?;
        parse_date_days(buf.get(..len).unwrap_or(&[]))
    }

    #[inline(never)]
    fn parse_given_array(&mut self, dst: &mut [StrBuf<64>; 4]) -> R<u8> {
        self.expect(b'[')?;
        let mut count = 0usize;
        if self.peek() == Some(b']') {
            return Err(E::BadText);
        }
        loop {
            if count >= 4 {
                return Err(E::BadText);
            }
            if let Some(slot) = dst.get_mut(count) {
                self.parse_text_into(&mut slot.bytes, &mut slot.len)?;
            }
            count += 1;
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(count as u8);
                }
                _ => return Err(E::BadJsonSyntax),
            }
        }
    }

    #[inline(never)]
    fn parse_patient(&mut self, p: &mut VisionPatient) -> R<()> {
        self.expect(b'{')?;
        let mut seen: u8 = 0;
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(());
        }
        loop {
            let mut kbuf = [0u8; 32];
            let klen = self.parse_key(&mut kbuf)?;
            match kbuf.get(..klen).unwrap_or(&[]) {
                b"family" => {
                    if (seen & 1) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1;
                    self.parse_text_into(&mut p.family.bytes, &mut p.family.len)?;
                }
                b"given" => {
                    if (seen & 2) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 2;
                    p.ngiven = self.parse_given_array(&mut p.given)?;
                }
                b"birthDate" => {
                    if (seen & 4) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 4;
                    p.birth_days = self.parse_date()?;
                    p.has_birth_date = true;
                }
                _ => return Err(E::UnknownKey),
            }
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(());
                }
                _ => return Err(E::BadJsonSyntax),
            }
        }
    }

    #[inline(never)]
    fn parse_prescriber(&mut self, p: &mut VisionPrescriber) -> R<()> {
        self.expect(b'{')?;
        let mut seen: u8 = 0;
        if self.peek() == Some(b'}') {
            return Err(E::NonCanonical);
        }
        loop {
            let mut kbuf = [0u8; 32];
            let klen = self.parse_key(&mut kbuf)?;
            match kbuf.get(..klen).unwrap_or(&[]) {
                b"family" => {
                    if (seen & 1) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1;
                    self.parse_text_into(&mut p.family.bytes, &mut p.family.len)?;
                }
                b"given" => {
                    if (seen & 2) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 2;
                    p.ngiven = self.parse_given_array(&mut p.given)?;
                }
                b"qualification" => {
                    if (seen & 4) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 4;
                    self.parse_text_into(&mut p.qualification.bytes, &mut p.qualification.len)?;
                }
                b"npi" => {
                    if (seen & 8) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 8;
                    let mut nbuf = [0u8; 16];
                    let nlen = self.parse_str_into(&mut nbuf, E::BadNpi)?;
                    if nlen != 10 {
                        return Err(E::BadNpi);
                    }
                    let mut npi = 0u64;
                    for i in 0..10 {
                        let c = at(&nbuf, i);
                        if c < b'0' || c > b'9' {
                            return Err(E::BadNpi);
                        }
                        npi = npi * 10 + (c - b'0') as u64;
                    }
                    p.has_npi = true;
                    p.npi = npi;
                }
                _ => return Err(E::UnknownKey),
            }
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(());
                }
                _ => return Err(E::BadJsonSyntax),
            }
        }
    }

    #[inline(never)]
    fn parse_prism(&mut self, pr: &mut Prism) -> R<()> {
        self.expect(b'{')?;
        let mut seen: u8 = 0;
        loop {
            let mut kbuf = [0u8; 32];
            let klen = self.parse_key(&mut kbuf)?;
            match kbuf.get(..klen).unwrap_or(&[]) {
                b"amount" => {
                    if (seen & 1) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1;
                    pr.amount_q = self.parse_stepped(25, 1, 80, E::BadNumber)? as u8;
                }
                b"base" => {
                    if (seen & 2) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 2;
                    let mut bbuf = [0u8; 8];
                    let blen = self.parse_str_into(&mut bbuf, E::BadFieldRange)?;
                    pr.base = match bbuf.get(..blen).unwrap_or(&[]) {
                        b"up" => 0,
                        b"down" => 1,
                        b"in" => 2,
                        b"out" => 3,
                        _ => return Err(E::BadFieldRange),
                    };
                }
                _ => return Err(E::UnknownKey),
            }
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    if seen != 3 {
                        return Err(E::MissingField);
                    }
                    return Ok(());
                }
                _ => return Err(E::BadJsonSyntax),
            }
        }
    }

    #[inline(never)]
    fn parse_duration(&mut self, dur: &mut LensDuration) -> R<()> {
        self.expect(b'{')?;
        let mut seen: u8 = 0;
        loop {
            let mut kbuf = [0u8; 32];
            let klen = self.parse_key(&mut kbuf)?;
            match kbuf.get(..klen).unwrap_or(&[]) {
                b"value" => {
                    if (seen & 1) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1;
                    dur.value = self.parse_stepped(100, 1, 365, E::BadNumber)? as u16;
                }
                b"unit" => {
                    if (seen & 2) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 2;
                    let mut ubuf = [0u8; 8];
                    let ulen = self.parse_str_into(&mut ubuf, E::BadFieldRange)?;
                    dur.unit = match ubuf.get(..ulen).unwrap_or(&[]) {
                        b"d" => 0,
                        b"wk" => 1,
                        b"mo" => 2,
                        _ => return Err(E::BadFieldRange),
                    };
                }
                _ => return Err(E::UnknownKey),
            }
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    if seen != 3 {
                        return Err(E::MissingField);
                    }
                    return Ok(());
                }
                _ => return Err(E::BadJsonSyntax),
            }
        }
    }

    #[inline(never)]
    fn parse_lens_spec(&mut self, s: &mut LensSpec) -> R<()> {
        self.expect(b'{')?;
        let mut seen: u32 = 0;
        loop {
            let mut kbuf = [0u8; 32];
            let klen = self.parse_key(&mut kbuf)?;
            match kbuf.get(..klen).unwrap_or(&[]) {
                b"product" => {
                    if (seen & (1 << 0)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 0;
                    let mut pbuf = [0u8; 16];
                    let plen = self.parse_str_into(&mut pbuf, E::BadFieldRange)?;
                    s.product = match pbuf.get(..plen).unwrap_or(&[]) {
                        b"lens" => 0,
                        b"contact" => 1,
                        _ => return Err(E::BadFieldRange),
                    };
                }
                b"eye" => {
                    if (seen & (1 << 1)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 1;
                    let mut ebuf = [0u8; 16];
                    let elen = self.parse_str_into(&mut ebuf, E::BadFieldRange)?;
                    s.eye = match ebuf.get(..elen).unwrap_or(&[]) {
                        b"right" => 0,
                        b"left" => 1,
                        _ => return Err(E::BadFieldRange),
                    };
                }
                b"sphere" => {
                    if (seen & (1 << 2)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 2;
                    s.sphere_q = self.parse_stepped(25, -100, 100, E::BadNumber)? as i16;
                    s.has_sphere = true;
                }
                b"cylinder" => {
                    if (seen & (1 << 3)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 3;
                    s.cylinder_q = self.parse_stepped(25, -48, 48, E::BadNumber)? as i16;
                    s.has_cylinder = true;
                }
                b"axis" => {
                    if (seen & (1 << 4)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 4;
                    s.axis = self.parse_stepped(100, 1, 180, E::BadNumber)? as u8;
                    s.has_axis = true;
                }
                b"add" => {
                    if (seen & (1 << 5)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 5;
                    s.add_q = self.parse_stepped(25, 1, 20, E::BadNumber)? as u8;
                    s.has_add = true;
                }
                b"prism" => {
                    if (seen & (1 << 6)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 6;
                    self.expect(b'[')?;
                    if self.peek() == Some(b']') {
                        return Err(E::BadPrismCount);
                    }
                    let mut n = 0usize;
                    loop {
                        if n >= 2 {
                            return Err(E::BadPrismCount);
                        }
                        if let Some(slot) = s.prism.get_mut(n) {
                            self.parse_prism(slot)?;
                        }
                        n += 1;
                        match self.peek() {
                            Some(b',') => self.pos += 1,
                            Some(b']') => {
                                self.pos += 1;
                                break;
                            }
                            _ => return Err(E::BadJsonSyntax),
                        }
                    }
                    s.nprism = n as u8;
                }
                b"power" => {
                    if (seen & (1 << 7)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 7;
                    s.power_q = self.parse_stepped(25, -100, 100, E::BadNumber)? as i16;
                    s.has_power = true;
                }
                b"backCurve" => {
                    if (seen & (1 << 8)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 8;
                    s.back_curve_c = self.parse_stepped(1, 600, 1100, E::BadNumber)? as u16;
                    s.has_back_curve = true;
                }
                b"diameter" => {
                    if (seen & (1 << 9)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 9;
                    s.diameter_t = self.parse_stepped(10, 80, 180, E::BadNumber)? as u8;
                    s.has_diameter = true;
                }
                b"duration" => {
                    if (seen & (1 << 10)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 10;
                    self.parse_duration(&mut s.duration)?;
                    s.has_duration = true;
                }
                b"color" => {
                    if (seen & (1 << 11)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 11;
                    self.parse_text_into(&mut s.color.bytes, &mut s.color.len)?;
                }
                b"brand" => {
                    if (seen & (1 << 12)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 12;
                    self.parse_text_into(&mut s.brand.bytes, &mut s.brand.len)?;
                }
                b"note" => {
                    if (seen & (1 << 13)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 13;
                    self.parse_text_into(&mut s.note.bytes, &mut s.note.len)?;
                }
                _ => return Err(E::UnknownKey),
            }
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    if (seen & 3) != 3 {
                        return Err(E::MissingField);
                    }
                    return Ok(());
                }
                _ => return Err(E::BadJsonSyntax),
            }
        }
    }

    #[inline(never)]
    fn parse_root(&mut self, rx: &mut VisionRx) -> R<()> {
        self.expect(b'{')?;
        let mut seen: u16 = 0;
        let mut expires_days: u32 = 0;
        let mut has_expires = false;

        if self.peek() == Some(b'}') {
            return Err(E::MissingField);
        }

        loop {
            let mut kbuf = [0u8; 32];
            let klen = self.parse_key(&mut kbuf)?;
            match kbuf.get(..klen).unwrap_or(&[]) {
                b"patient" => {
                    if (seen & (1 << 0)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 0;
                    self.parse_patient(&mut rx.patient)?;
                }
                b"prescriber" => {
                    if (seen & (1 << 1)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 1;
                    self.parse_prescriber(&mut rx.prescriber)?;
                    rx.has_prescriber = true;
                }
                b"dateWritten" => {
                    if (seen & (1 << 2)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 2;
                    rx.date_written_days = self.parse_date()?;
                }
                b"expires" => {
                    if (seen & (1 << 3)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 3;
                    expires_days = self.parse_date()?;
                    has_expires = true;
                }
                b"pdMm" => {
                    if (seen & (1 << 4)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 4;
                    rx.pd_h = self.parse_stepped(50, 90, 160, E::BadPd)? as u8;
                    rx.has_pd = true;
                }
                b"pdRightMm" => {
                    if (seen & (1 << 5)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 5;
                    rx.pd_right_h = self.parse_stepped(50, 40, 90, E::BadPd)? as u8;
                    rx.has_pd_right = true;
                }
                b"pdLeftMm" => {
                    if (seen & (1 << 6)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 6;
                    rx.pd_left_h = self.parse_stepped(50, 40, 90, E::BadPd)? as u8;
                    rx.has_pd_left = true;
                }
                b"lensSpecifications" => {
                    if (seen & (1 << 7)) != 0 {
                        return Err(E::DuplicateKey);
                    }
                    seen |= 1 << 7;
                    self.expect(b'[')?;
                    if self.peek() == Some(b']') {
                        return Err(E::BadSpecCount);
                    }
                    let mut n = 0usize;
                    loop {
                        if n >= 4 {
                            return Err(E::BadSpecCount);
                        }
                        if let Some(slot) = rx.specs.get_mut(n) {
                            self.parse_lens_spec(slot)?;
                        }
                        n += 1;
                        match self.peek() {
                            Some(b',') => self.pos += 1,
                            Some(b']') => {
                                self.pos += 1;
                                break;
                            }
                            _ => return Err(E::BadJsonSyntax),
                        }
                    }
                    rx.nspecs = n as u8;
                }
                _ => return Err(E::UnknownKey),
            }

            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    break;
                }
                _ => return Err(E::BadJsonSyntax),
            }
        }

        self.ws();
        if self.pos != self.s.len() {
            return Err(E::BadJsonSyntax);
        }

        if (seen & (1 << 0)) == 0 || (seen & (1 << 2)) == 0 || (seen & (1 << 7)) == 0 || rx.nspecs == 0 {
            return Err(E::MissingField);
        }

        if has_expires {
            if expires_days <= rx.date_written_days {
                return Err(E::BadExpires);
            }
            let diff = expires_days - rx.date_written_days;
            if diff > 4095 {
                return Err(E::BadExpires);
            }
            rx.has_expires = true;
            rx.expires_offset = diff as u16;
        }

        Ok(())
    }
}

#[inline(never)]
pub fn parse_model_json(input: &[u8], rx: &mut VisionRx) -> R<()> {
    *rx = VisionRx::empty();
    if !is_valid_utf8(input) {
        return Err(E::BadUtf8);
    }
    let mut p = Parser::new(input);
    p.parse_root(rx)
}
