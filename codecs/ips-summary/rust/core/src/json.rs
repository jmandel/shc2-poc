//! Strict, zero-panic, zero-float JSON parser for IpsSummaryModel.
//! Rejects unknown fields, duplicate fields, invalid enums, out-of-range numbers, and non-UTF8.

use crate::model::*;
use crate::util::*;

struct Parser<'a> {
    src: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(src: &'a [u8]) -> Self {
        Self { src, pos: 0 }
    }

    fn ws(&mut self) {
        while let Some(&b) = self.src.get(self.pos) {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.ws();
        self.src.get(self.pos).copied()
    }

    fn expect(&mut self, ch: u8) -> R<()> {
        self.ws();
        if self.src.get(self.pos).copied() == Some(ch) {
            self.pos += 1;
            Ok(())
        } else {
            Err(malformed("unexpected JSON token"))
        }
    }

    fn parse_hex4(&mut self) -> R<u32> {
        let mut v = 0u32;
        for _ in 0..4 {
            let b = self.src.get(self.pos).copied().ok_or(malformed("truncated \\u escape"))?;
            self.pos += 1;
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u32,
                b'a'..=b'f' => (b - b'a' + 10) as u32,
                b'A'..=b'F' => (b - b'A' + 10) as u32,
                _ => return Err(malformed("invalid hex in \\u escape")),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    #[inline(never)]
    fn parse_str_into<M: Mem>(&mut self, m: &mut M, out: &mut Buf, max_len: usize) -> R<StrRef> {
        self.expect(b'"')?;
        let start = out.n;
        loop {
            let b = self.src.get(self.pos).copied().ok_or(malformed("unterminated JSON string"))?;
            self.pos += 1;
            if b == b'"' {
                break;
            }
            if b < 0x20 {
                return Err(malformed("unescaped control char in JSON string"));
            }
            if b == b'\\' {
                let esc = self.src.get(self.pos).copied().ok_or(malformed("truncated JSON escape"))?;
                self.pos += 1;
                match esc {
                    b'"' => out.byte(m, b'"')?,
                    b'\\' => out.byte(m, b'\\')?,
                    b'/' => out.byte(m, b'/')?,
                    b'b' => out.byte(m, 0x08)?,
                    b'f' => out.byte(m, 0x0c)?,
                    b'n' => out.byte(m, b'\n')?,
                    b'r' => out.byte(m, b'\r')?,
                    b't' => out.byte(m, b'\t')?,
                    b'u' => {
                        let cp = self.parse_hex4()?;
                        let codepoint = if (0xd800..=0xdbff).contains(&cp) {
                            if self.src.get(self.pos) != Some(&b'\\') || self.src.get(self.pos + 1) != Some(&b'u') {
                                return Err(malformed("unpaired high surrogate"));
                            }
                            self.pos += 2;
                            let lo = self.parse_hex4()?;
                            if !(0xdc00..=0xdfff).contains(&lo) {
                                return Err(malformed("invalid low surrogate"));
                            }
                            0x10000 + (((cp - 0xd800) << 10) | (lo - 0xdc00))
                        } else if (0xdc00..=0xdfff).contains(&cp) {
                            return Err(malformed("unpaired low surrogate"));
                        } else {
                            cp
                        };
                        let mut enc_buf = [0u8; 4];
                        if let Some(ch) = char::from_u32(codepoint) {
                            let s = ch.encode_utf8(&mut enc_buf);
                            out.s(m, s.as_bytes())?;
                        } else {
                            return Err(malformed("invalid unicode scalar"));
                        }
                    }
                    _ => return Err(malformed("invalid JSON escape")),
                }
            } else {
                out.byte(m, b)?;
            }
            if out.n.saturating_sub(start) > max_len {
                return Err(limit("JSON string exceeds limit"));
            }
        }
        let len = out.n - start;
        let slice = out.b.get(start..out.n).unwrap_or(&[]);
        if !is_valid_utf8(slice) {
            return Err(malformed("invalid UTF-8 in JSON string"));
        }
        Ok(StrRef { off: start as u32, len: len as u32 })
    }

    #[inline(never)]
    fn parse_key<'b>(&mut self, buf: &'b mut [u8; 64]) -> R<&'b [u8]> {
        self.expect(b'"')?;
        let mut n = 0usize;
        loop {
            let b = self.src.get(self.pos).copied().ok_or(malformed("unterminated key"))?;
            self.pos += 1;
            if b == b'"' {
                break;
            }
            if b == b'\\' || b < 0x20 {
                return Err(malformed("escaped key not allowed"));
            }
            if n >= buf.len() {
                return Err(malformed("unknown long key"));
            }
            put(buf, n, b);
            n += 1;
        }
        self.expect(b':')?;
        Ok(buf.get(..n).unwrap_or(&[]))
    }

    fn parse_decimal(&mut self) -> R<Decimal> {
        self.ws();
        let neg = if self.src.get(self.pos) == Some(&b'-') {
            self.pos += 1;
            true
        } else {
            false
        };
        let mut mantissa = 0u64;
        let mut digits = 0usize;
        let mut scale = 0u8;

        let first = self.src.get(self.pos).copied().ok_or(malformed("expected number"))?;
        if first == b'0' {
            self.pos += 1;
            digits = 1;
            if matches!(self.src.get(self.pos), Some(b'0'..=b'9')) {
                return Err(malformed("leading zero in JSON number"));
            }
        } else if (b'1'..=b'9').contains(&first) {
            while let Some(&b) = self.src.get(self.pos) {
                if (b'0'..=b'9').contains(&b) {
                    mantissa = mantissa
                        .checked_mul(10)
                        .and_then(|x| x.checked_add((b - b'0') as u64))
                        .ok_or(malformed("number overflow"))?;
                    self.pos += 1;
                    digits += 1;
                } else {
                    break;
                }
            }
        } else {
            return Err(malformed("invalid JSON number"));
        }

        if self.src.get(self.pos) == Some(&b'.') {
            self.pos += 1;
            let mut frac_digits = 0usize;
            while let Some(&b) = self.src.get(self.pos) {
                if (b'0'..=b'9').contains(&b) {
                    if scale >= 10 {
                        return Err(malformed("too many fractional digits (max 10)"));
                    }
                    mantissa = mantissa
                        .checked_mul(10)
                        .and_then(|x| x.checked_add((b - b'0') as u64))
                        .ok_or(malformed("number overflow"))?;
                    scale += 1;
                    frac_digits += 1;
                    digits += 1;
                    self.pos += 1;
                } else {
                    break;
                }
            }
            if frac_digits == 0 {
                return Err(malformed("trailing dot in number"));
            }
        }

        if matches!(self.src.get(self.pos), Some(b'e' | b'E')) {
            return Err(malformed("scientific notation not supported"));
        }
        if digits == 0 {
            return Err(malformed("empty number"));
        }
        Ok(Decimal { neg, scale, mantissa }.normalize())
    }

    fn parse_coding<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Coding> {
        self.expect(b'{')?;
        let mut c = Coding::default();
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"system" => {
                    if c.has_system {
                        return Err(malformed("duplicate coding.system"));
                    }
                    c.system = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    c.has_system = true;
                }
                b"code" => {
                    if c.has_code {
                        return Err(malformed("duplicate coding.code"));
                    }
                    c.code = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    c.has_code = true;
                }
                b"display" => {
                    if c.has_display {
                        return Err(malformed("duplicate coding.display"));
                    }
                    c.display = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    c.has_display = true;
                }
                _ => return Err(malformed("unknown field in Coding")),
            }
        }
        if !c.has_system && !c.has_code && !c.has_display {
            return Err(malformed("empty Coding"));
        }
        Ok(c)
    }

    #[inline(never)]
    fn parse_cc<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<CodeableConcept> {
        self.expect(b'{')?;
        let mut cc = CodeableConcept::default();
        let mut has_coding = false;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"coding" => {
                    if has_coding {
                        return Err(malformed("duplicate coding"));
                    }
                    has_coding = true;
                    self.expect(b'[')?;
                    cc.coding_start = model.codings.n as u32;
                    let mut cnt = 0usize;
                    let mut cfirst = true;
                    loop {
                        if self.peek() == Some(b']') {
                            self.pos += 1;
                            break;
                        }
                        if !cfirst {
                            self.expect(b',')?;
                        }
                        cfirst = false;
                        if cnt >= MAX_CODINGS {
                            return Err(limit("too many codings in CodeableConcept"));
                        }
                        let c = self.parse_coding(m, model)?;
                        model.codings.push(m, c)?;
                        cnt += 1;
                    }
                    cc.coding_len = cnt as u16;
                }
                b"text" => {
                    if cc.has_text {
                        return Err(malformed("duplicate text"));
                    }
                    cc.text = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    cc.has_text = true;
                }
                _ => return Err(malformed("unknown field in CodeableConcept")),
            }
        }
        if cc.coding_len == 0 && !cc.has_text {
            return Err(malformed("CodeableConcept must have coding or text"));
        }
        Ok(cc)
    }

    fn parse_quantity<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Quantity> {
        self.expect(b'{')?;
        let mut q = Quantity::default();
        let mut has_val = false;
        let mut has_unit = false;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"value" => {
                    if has_val {
                        return Err(malformed("duplicate quantity.value"));
                    }
                    q.value = self.parse_decimal()?;
                    has_val = true;
                }
                b"unit" => {
                    if has_unit {
                        return Err(malformed("duplicate quantity.unit"));
                    }
                    q.unit = self.parse_str_into(m, &mut model.pool, 64)?;
                    has_unit = true;
                }
                _ => return Err(malformed("unknown field in Quantity")),
            }
        }
        if !has_val || !has_unit {
            return Err(malformed("Quantity requires value and unit"));
        }
        q.present = true;
        Ok(q)
    }

    fn parse_date<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<CompactDate> {
        let mut tmp = Buf::new(m, 32)?;
        let r = self.parse_str_into(m, &mut tmp, 64)?;
        parse_compact_date(m, &mut model.pool, tmp.slice_ref(r))
    }

    fn parse_org<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Organization> {
        self.expect(b'{')?;
        let mut o = Organization::default();
        let mut has_name = false;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"name" => {
                    if has_name {
                        return Err(malformed("duplicate org.name"));
                    }
                    o.name = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    has_name = true;
                }
                b"country" => {
                    if o.has_country {
                        return Err(malformed("duplicate org.country"));
                    }
                    o.country = self.parse_str_into(m, &mut model.pool, 64)?;
                    o.has_country = true;
                }
                _ => return Err(malformed("unknown field in Organization")),
            }
        }
        if !has_name || o.name.is_empty() {
            return Err(malformed("Organization requires non-empty name"));
        }
        o.present = true;
        Ok(o)
    }

    fn parse_enum_str<M: Mem>(&mut self, m: &mut M, tmp: &mut Buf) -> R<StrRef> {
        tmp.n = 0;
        self.parse_str_into(m, tmp, 64)
    }

    fn parse_patient<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Patient> {
        self.expect(b'{')?;
        let mut p = Patient::default();
        let mut has_family = false;
        let mut has_given = false;
        let mut has_bd = false;
        let mut has_gender = false;
        let mut tmp = Buf::new(m, 32)?;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"family" => {
                    if has_family {
                        return Err(malformed("duplicate patient.family"));
                    }
                    p.family = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    has_family = true;
                }
                b"given" => {
                    if has_given {
                        return Err(malformed("duplicate patient.given"));
                    }
                    has_given = true;
                    self.expect(b'[')?;
                    p.given_start = model.givens.n as u32;
                    let mut cnt = 0usize;
                    let mut gfirst = true;
                    loop {
                        if self.peek() == Some(b']') {
                            self.pos += 1;
                            break;
                        }
                        if !gfirst {
                            self.expect(b',')?;
                        }
                        gfirst = false;
                        if cnt >= MAX_GIVEN {
                            return Err(limit("too many given names"));
                        }
                        let g = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                        model.givens.push(m, g)?;
                        cnt += 1;
                    }
                    p.given_len = cnt as u16;
                }
                b"birthDate" => {
                    if has_bd {
                        return Err(malformed("duplicate patient.birthDate"));
                    }
                    p.birth_date = self.parse_date(m, model)?;
                    has_bd = true;
                }
                b"gender" => {
                    if has_gender {
                        return Err(malformed("duplicate patient.gender"));
                    }
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    p.gender = match tmp.slice_ref(r) {
                        b"male" => 0,
                        b"female" => 1,
                        b"other" => 2,
                        b"unknown" => 3,
                        _ => return Err(malformed("invalid patient.gender")),
                    };
                    has_gender = true;
                }
                b"identifier" => {
                    if p.has_identifier {
                        return Err(malformed("duplicate patient.identifier"));
                    }
                    p.identifier = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    p.has_identifier = true;
                }
                _ => return Err(malformed("unknown field in patient")),
            }
        }
        if !has_family || !has_given || !has_bd || !has_gender {
            return Err(malformed("patient requires family, given, birthDate, gender"));
        }
        Ok(p)
    }

    fn parse_problem<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Problem> {
        self.expect(b'{')?;
        let mut x = Problem::default();
        let mut has_code = false;
        let mut tmp = Buf::new(m, 32)?;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"code" => {
                    if has_code {
                        return Err(malformed("duplicate problem.code"));
                    }
                    x.code = self.parse_cc(m, model)?;
                    has_code = true;
                }
                b"clinicalStatus" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.clinical_status = match tmp.slice_ref(r) {
                        b"active" => 1,
                        b"resolved" => 2,
                        b"inactive" => 3,
                        b"remission" => 4,
                        _ => return Err(malformed("invalid problem.clinicalStatus")),
                    };
                }
                b"verificationStatus" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.verification_status = match tmp.slice_ref(r) {
                        b"confirmed" => 1,
                        b"provisional" => 2,
                        b"refuted" => 3,
                        _ => return Err(malformed("invalid problem.verificationStatus")),
                    };
                }
                b"severity" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.severity = match tmp.slice_ref(r) {
                        b"mild" => 1,
                        b"moderate" => 2,
                        b"severe" => 3,
                        _ => return Err(malformed("invalid problem.severity")),
                    };
                }
                b"onset" => {
                    x.onset = self.parse_date(m, model)?;
                }
                _ => return Err(malformed("unknown field in problem")),
            }
        }
        if !has_code {
            return Err(malformed("problem requires code"));
        }
        Ok(x)
    }

    fn parse_allergy<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Allergy> {
        self.expect(b'{')?;
        let mut x = Allergy::default();
        let mut has_code = false;
        let mut tmp = Buf::new(m, 32)?;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"code" => {
                    if has_code {
                        return Err(malformed("duplicate allergy.code"));
                    }
                    x.code = self.parse_cc(m, model)?;
                    has_code = true;
                }
                b"clinicalStatus" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.clinical_status = match tmp.slice_ref(r) {
                        b"active" => 1,
                        b"resolved" => 2,
                        b"inactive" => 3,
                        _ => return Err(malformed("invalid allergy.clinicalStatus")),
                    };
                }
                b"category" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.category = match tmp.slice_ref(r) {
                        b"food" => 1,
                        b"medication" => 2,
                        b"environment" => 3,
                        b"biologic" => 4,
                        _ => return Err(malformed("invalid allergy.category")),
                    };
                }
                b"criticality" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.criticality = match tmp.slice_ref(r) {
                        b"low" => 1,
                        b"high" => 2,
                        b"unable-to-assess" => 3,
                        _ => return Err(malformed("invalid allergy.criticality")),
                    };
                }
                b"reaction" => {
                    x.reaction = self.parse_cc(m, model)?;
                    x.has_reaction = true;
                }
                b"severity" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.severity = match tmp.slice_ref(r) {
                        b"mild" => 1,
                        b"moderate" => 2,
                        b"severe" => 3,
                        _ => return Err(malformed("invalid allergy.severity")),
                    };
                }
                b"onset" => {
                    x.onset = self.parse_date(m, model)?;
                }
                _ => return Err(malformed("unknown field in allergy")),
            }
        }
        if !has_code {
            return Err(malformed("allergy requires code"));
        }
        Ok(x)
    }

    fn parse_medication<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Medication> {
        self.expect(b'{')?;
        let mut x = Medication::default();
        let mut has_code = false;
        let mut tmp = Buf::new(m, 32)?;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"code" => {
                    if has_code {
                        return Err(malformed("duplicate medication.code"));
                    }
                    x.code = self.parse_cc(m, model)?;
                    has_code = true;
                }
                b"status" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.status = match tmp.slice_ref(r) {
                        b"active" => 1,
                        b"completed" => 2,
                        b"stopped" => 3,
                        b"intended" => 4,
                        _ => return Err(malformed("invalid medication.status")),
                    };
                }
                b"dose" => {
                    x.dose = self.parse_quantity(m, model)?;
                }
                b"route" => {
                    x.route = self.parse_cc(m, model)?;
                    x.has_route = true;
                }
                b"doseForm" => {
                    x.dose_form = self.parse_cc(m, model)?;
                    x.has_dose_form = true;
                }
                b"frequency" => {
                    x.frequency = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    x.has_frequency = true;
                }
                b"start" => {
                    x.start = self.parse_date(m, model)?;
                }
                b"note" => {
                    x.note = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    x.has_note = true;
                }
                _ => return Err(malformed("unknown field in medication")),
            }
        }
        if !has_code {
            return Err(malformed("medication requires code"));
        }
        Ok(x)
    }

    fn parse_immunization<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Immunization> {
        self.expect(b'{')?;
        let mut x = Immunization::default();
        let mut has_vac = false;
        let mut has_date = false;
        let mut tmp = Buf::new(m, 32)?;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"vaccine" => {
                    x.vaccine = self.parse_cc(m, model)?;
                    has_vac = true;
                }
                b"date" => {
                    x.date = self.parse_date(m, model)?;
                    has_date = true;
                }
                b"status" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.status = match tmp.slice_ref(r) {
                        b"completed" => 1,
                        b"not-done" => 2,
                        _ => return Err(malformed("invalid immunization.status")),
                    };
                }
                b"lotNumber" => {
                    x.lot_number = self.parse_str_into(m, &mut model.pool, 128)?;
                    x.has_lot = true;
                }
                _ => return Err(malformed("unknown field in immunization")),
            }
        }
        if !has_vac || !has_date {
            return Err(malformed("immunization requires vaccine and date"));
        }
        Ok(x)
    }

    fn parse_procedure<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<Procedure> {
        self.expect(b'{')?;
        let mut x = Procedure::default();
        let mut has_code = false;
        let mut has_date = false;
        let mut tmp = Buf::new(m, 32)?;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"code" => {
                    x.code = self.parse_cc(m, model)?;
                    has_code = true;
                }
                b"date" => {
                    x.date = self.parse_date(m, model)?;
                    has_date = true;
                }
                b"status" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.status = match tmp.slice_ref(r) {
                        b"completed" => 1,
                        b"in-progress" => 2,
                        _ => return Err(malformed("invalid procedure.status")),
                    };
                }
                _ => return Err(malformed("unknown field in procedure")),
            }
        }
        if !has_code || !has_date {
            return Err(malformed("procedure requires code and date"));
        }
        Ok(x)
    }

    fn parse_result<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<LabResult> {
        self.expect(b'{')?;
        let mut x = LabResult::default();
        let mut has_code = false;
        let mut has_date = false;
        let mut tmp = Buf::new(m, 32)?;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"code" => {
                    x.code = self.parse_cc(m, model)?;
                    has_code = true;
                }
                b"date" => {
                    x.date = self.parse_date(m, model)?;
                    has_date = true;
                }
                b"valueQuantity" => {
                    if x.val_kind != 0 {
                        return Err(malformed("result may only have one value[x]"));
                    }
                    x.val_qty = self.parse_quantity(m, model)?;
                    x.val_kind = 1;
                }
                b"valueCodeableConcept" => {
                    if x.val_kind != 0 {
                        return Err(malformed("result may only have one value[x]"));
                    }
                    x.val_cc = self.parse_cc(m, model)?;
                    x.val_kind = 2;
                }
                b"valueString" => {
                    if x.val_kind != 0 {
                        return Err(malformed("result may only have one value[x]"));
                    }
                    x.val_str = self.parse_str_into(m, &mut model.pool, MAX_STR_LEN)?;
                    x.val_kind = 3;
                }
                b"interpretation" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.interpretation = match tmp.slice_ref(r) {
                        b"N" => 1,
                        b"H" => 2,
                        b"L" => 3,
                        b"HH" => 4,
                        b"LL" => 5,
                        b"A" => 6,
                        _ => return Err(malformed("invalid result.interpretation")),
                    };
                }
                _ => return Err(malformed("unknown field in result")),
            }
        }
        if !has_code || !has_date {
            return Err(malformed("result requires code and date"));
        }
        Ok(x)
    }

    fn parse_device<M: Mem>(&mut self, m: &mut M, model: &mut Model) -> R<MedicalDevice> {
        self.expect(b'{')?;
        let mut x = MedicalDevice::default();
        let mut has_code = false;
        let mut tmp = Buf::new(m, 32)?;
        let mut key_buf = [0u8; 64];
        let mut first = true;
        loop {
            if self.peek() == Some(b'}') {
                self.pos += 1;
                break;
            }
            if !first {
                self.expect(b',')?;
            }
            first = false;
            let k = self.parse_key(&mut key_buf)?;
            match k {
                b"code" => {
                    x.code = self.parse_cc(m, model)?;
                    has_code = true;
                }
                b"status" => {
                    let r = self.parse_enum_str(m, &mut tmp)?;
                    x.status = match tmp.slice_ref(r) {
                        b"active" => 1,
                        b"completed" => 2,
                        _ => return Err(malformed("invalid device.status")),
                    };
                }
                b"start" => {
                    x.start = self.parse_date(m, model)?;
                }
                _ => return Err(malformed("unknown field in device")),
            }
        }
        if !has_code {
            return Err(malformed("device requires code"));
        }
        Ok(x)
    }
}

pub fn parse_model<M: Mem>(m: &mut M, input: &[u8]) -> R<Model> {
    let mut p = Parser::new(input);
    let mut model = Model::new(m)?;
    p.expect(b'{')?;

    let mut has_patient = false;
    let mut has_author = false;
    let mut has_date = false;
    let mut key_buf = [0u8; 64];
    let mut first = true;

    loop {
        if p.peek() == Some(b'}') {
            p.pos += 1;
            break;
        }
        if !first {
            p.expect(b',')?;
        }
        first = false;
        let k = p.parse_key(&mut key_buf)?;
        match k {
            b"patient" => {
                if has_patient {
                    return Err(malformed("duplicate patient"));
                }
                model.patient = p.parse_patient(m, &mut model)?;
                has_patient = true;
            }
            b"author" => {
                if has_author {
                    return Err(malformed("duplicate author"));
                }
                model.author = p.parse_org(m, &mut model)?;
                has_author = true;
            }
            b"custodian" => {
                if model.custodian.present {
                    return Err(malformed("duplicate custodian"));
                }
                model.custodian = p.parse_org(m, &mut model)?;
            }
            b"date" => {
                if has_date {
                    return Err(malformed("duplicate date"));
                }
                model.date = p.parse_date(m, &mut model)?;
                has_date = true;
            }
            b"problems" => {
                p.expect(b'[')?;
                let mut af = true;
                loop {
                    if p.peek() == Some(b']') {
                        p.pos += 1;
                        break;
                    }
                    if !af {
                        p.expect(b',')?;
                    }
                    af = false;
                    if model.problems.n >= MAX_PROBLEMS {
                        return Err(limit("too many problems"));
                    }
                    let item = p.parse_problem(m, &mut model)?;
                    model.problems.push(m, item)?;
                }
            }
            b"allergies" => {
                p.expect(b'[')?;
                let mut af = true;
                loop {
                    if p.peek() == Some(b']') {
                        p.pos += 1;
                        break;
                    }
                    if !af {
                        p.expect(b',')?;
                    }
                    af = false;
                    if model.allergies.n >= MAX_ALLERGIES {
                        return Err(limit("too many allergies"));
                    }
                    let item = p.parse_allergy(m, &mut model)?;
                    model.allergies.push(m, item)?;
                }
            }
            b"medications" => {
                p.expect(b'[')?;
                let mut af = true;
                loop {
                    if p.peek() == Some(b']') {
                        p.pos += 1;
                        break;
                    }
                    if !af {
                        p.expect(b',')?;
                    }
                    af = false;
                    if model.medications.n >= MAX_MEDICATIONS {
                        return Err(limit("too many medications"));
                    }
                    let item = p.parse_medication(m, &mut model)?;
                    model.medications.push(m, item)?;
                }
            }
            b"immunizations" => {
                p.expect(b'[')?;
                let mut af = true;
                loop {
                    if p.peek() == Some(b']') {
                        p.pos += 1;
                        break;
                    }
                    if !af {
                        p.expect(b',')?;
                    }
                    af = false;
                    if model.immunizations.n >= MAX_IMMUNIZATIONS {
                        return Err(limit("too many immunizations"));
                    }
                    let item = p.parse_immunization(m, &mut model)?;
                    model.immunizations.push(m, item)?;
                }
            }
            b"procedures" => {
                p.expect(b'[')?;
                let mut af = true;
                loop {
                    if p.peek() == Some(b']') {
                        p.pos += 1;
                        break;
                    }
                    if !af {
                        p.expect(b',')?;
                    }
                    af = false;
                    if model.procedures.n >= MAX_PROCEDURES {
                        return Err(limit("too many procedures"));
                    }
                    let item = p.parse_procedure(m, &mut model)?;
                    model.procedures.push(m, item)?;
                }
            }
            b"results" => {
                p.expect(b'[')?;
                let mut af = true;
                loop {
                    if p.peek() == Some(b']') {
                        p.pos += 1;
                        break;
                    }
                    if !af {
                        p.expect(b',')?;
                    }
                    af = false;
                    if model.results.n >= MAX_RESULTS {
                        return Err(limit("too many results"));
                    }
                    let item = p.parse_result(m, &mut model)?;
                    model.results.push(m, item)?;
                }
            }
            b"devices" => {
                p.expect(b'[')?;
                let mut af = true;
                loop {
                    if p.peek() == Some(b']') {
                        p.pos += 1;
                        break;
                    }
                    if !af {
                        p.expect(b',')?;
                    }
                    af = false;
                    if model.devices.n >= MAX_DEVICES {
                        return Err(limit("too many devices"));
                    }
                    let item = p.parse_device(m, &mut model)?;
                    model.devices.push(m, item)?;
                }
            }
            _ => return Err(malformed("unknown top-level field")),
        }
    }

    if p.peek().is_some() {
        return Err(malformed("trailing JSON data"));
    }
    if !has_patient || !has_author || !has_date {
        return Err(malformed("model requires patient, author, and date"));
    }
    Ok(model)
}
