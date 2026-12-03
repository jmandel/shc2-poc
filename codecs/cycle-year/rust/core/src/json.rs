//! A small pull parser for JSON (RFC 8259), iterative, with bounded work.
//! Strings are unescaped into a caller buffer; a lone surrogate escape becomes
//! the 3-byte WTF-8 form so that the model checks can report it.

use crate::util::*;

pub struct J<'a> {
    pub s: &'a [u8],
    pub i: usize,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Obj,
    Arr,
    Str,
    Num,
    True,
    False,
    Null,
}

/// A JSON number as the model sees it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Num {
    Int(i64),
    /// a fraction or exponent, or an integer too large for i64
    Other,
}

const SYNTAX: E = malformed("the model is not valid JSON");

impl<'a> J<'a> {
    pub fn new(s: &'a [u8]) -> J<'a> {
        J { s, i: 0 }
    }
    fn c(&self) -> u8 {
        at(self.s, self.i)
    }
    pub fn ws(&mut self) {
        while matches!(self.c(), b' ' | b'\t' | b'\n' | b'\r') && self.i < self.s.len() {
            self.i += 1;
        }
    }
    pub fn at_end(&mut self) -> bool {
        self.ws();
        self.i >= self.s.len()
    }
    pub fn kind(&mut self) -> R<Kind> {
        self.ws();
        if self.i >= self.s.len() {
            return Err(SYNTAX);
        }
        Ok(match self.c() {
            b'{' => Kind::Obj,
            b'[' => Kind::Arr,
            b'"' => Kind::Str,
            b't' => Kind::True,
            b'f' => Kind::False,
            b'n' => Kind::Null,
            b'-' | b'0'..=b'9' => Kind::Num,
            _ => return Err(SYNTAX),
        })
    }
    fn lit(&mut self, w: &[u8]) -> R<()> {
        if self.s.get(self.i..self.i + w.len()) == Some(w) {
            self.i += w.len();
            Ok(())
        } else {
            Err(SYNTAX)
        }
    }
    pub fn null(&mut self) -> R<()> {
        self.ws();
        self.lit(b"null")
    }
    pub fn boolean(&mut self) -> R<bool> {
        self.ws();
        if self.c() == b't' {
            self.lit(b"true")?;
            Ok(true)
        } else {
            self.lit(b"false")?;
            Ok(false)
        }
    }
    pub fn num(&mut self) -> R<Num> {
        self.ws();
        let mut neg = false;
        if self.c() == b'-' {
            neg = true;
            self.i += 1;
        }
        let d0 = self.i;
        if self.c() == b'0' {
            self.i += 1;
        } else if (b'1'..=b'9').contains(&self.c()) {
            while self.c().is_ascii_digit() && self.i < self.s.len() {
                self.i += 1;
            }
        } else {
            return Err(SYNTAX);
        }
        let digits = self.s.get(d0..self.i).unwrap_or(&[]);
        let mut other = false;
        if self.c() == b'.' {
            self.i += 1;
            if !self.c().is_ascii_digit() {
                return Err(SYNTAX);
            }
            while self.c().is_ascii_digit() && self.i < self.s.len() {
                self.i += 1;
            }
            other = true;
        }
        if matches!(self.c(), b'e' | b'E') {
            self.i += 1;
            if matches!(self.c(), b'+' | b'-') {
                self.i += 1;
            }
            if !self.c().is_ascii_digit() {
                return Err(SYNTAX);
            }
            while self.c().is_ascii_digit() && self.i < self.s.len() {
                self.i += 1;
            }
            other = true;
        }
        if other || digits.len() > 18 {
            return Ok(Num::Other);
        }
        let mut v: i64 = 0;
        for &c in digits {
            v = v * 10 + (c - b'0') as i64;
        }
        Ok(Num::Int(if neg { -v } else { v }))
    }
    fn hex4(&mut self) -> R<u32> {
        let mut v = 0u32;
        for _ in 0..4 {
            let c = self.c();
            let d = match c {
                b'0'..=b'9' => c - b'0',
                b'a'..=b'f' => c - b'a' + 10,
                b'A'..=b'F' => c - b'A' + 10,
                _ => return Err(SYNTAX),
            };
            v = v * 16 + d as u32;
            self.i += 1;
        }
        Ok(v)
    }
    /// Parses a string into `out` (cleared first). Overlong strings set `out.over`.
    pub fn string(&mut self, out: &mut Buf) -> R<()> {
        out.clear();
        self.ws();
        if self.c() != b'"' {
            return Err(SYNTAX);
        }
        self.i += 1;
        loop {
            if self.i >= self.s.len() {
                return Err(SYNTAX);
            }
            let c = self.c();
            self.i += 1;
            match c {
                b'"' => return Ok(()),
                b'\\' => {
                    let e = self.c();
                    self.i += 1;
                    match e {
                        b'"' => out.byte(b'"'),
                        b'\\' => out.byte(b'\\'),
                        b'/' => out.byte(b'/'),
                        b'b' => out.byte(8),
                        b'f' => out.byte(12),
                        b'n' => out.byte(10),
                        b'r' => out.byte(13),
                        b't' => out.byte(9),
                        b'u' => {
                            let mut cp = self.hex4()?;
                            if (0xD800..0xDC00).contains(&cp) && at(self.s, self.i) == b'\\' && at(self.s, self.i + 1) == b'u' {
                                let save = self.i;
                                self.i += 2;
                                let lo = self.hex4()?;
                                if (0xDC00..0xE000).contains(&lo) {
                                    cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                                } else {
                                    self.i = save;
                                }
                            }
                            push_utf8(out, cp);
                        }
                        _ => return Err(SYNTAX),
                    }
                }
                0..=0x1f => return Err(SYNTAX),
                _ => out.byte(c),
            }
        }
    }
    /// Skips any value without recursion: an explicit stack of container kinds
    /// (bit set = object), at most 128 deep.
    pub fn skip(&mut self) -> R<()> {
        let mut stack: u128 = 0;
        let mut depth: u32 = 0;
        let mut scratch = Buf::empty();
        loop {
            // parse one value; containers push and continue with their first element
            match self.kind()? {
                k @ (Kind::Obj | Kind::Arr) => {
                    if depth >= 128 {
                        return Err(malformed("the model JSON is nested more than 128 levels deep"));
                    }
                    self.i += 1;
                    self.ws();
                    let closer = if k == Kind::Obj { b'}' } else { b']' };
                    if self.c() == closer {
                        self.i += 1;
                    } else {
                        stack = (stack << 1) | (k == Kind::Obj) as u128;
                        depth += 1;
                        if k == Kind::Obj {
                            self.key(&mut scratch)?;
                        }
                        continue;
                    }
                }
                Kind::Str => self.string(&mut scratch)?,
                Kind::Num => {
                    self.num()?;
                }
                Kind::True | Kind::False => {
                    self.boolean()?;
                }
                Kind::Null => self.null()?,
            }
            // after a value: ',' continues the innermost container, a closer pops it
            loop {
                if depth == 0 {
                    return Ok(());
                }
                let obj = stack & 1 == 1;
                self.ws();
                let c = self.c();
                if c == b',' {
                    self.i += 1;
                    if obj {
                        self.key(&mut scratch)?;
                    }
                    break;
                } else if (obj && c == b'}') || (!obj && c == b']') {
                    self.i += 1;
                    stack >>= 1;
                    depth -= 1;
                } else {
                    return Err(SYNTAX);
                }
            }
        }
    }
    /// '{' then either '}' (false) or the first key (true).
    pub fn obj_first(&mut self, key: &mut Buf) -> R<bool> {
        self.ws();
        if self.c() != b'{' {
            return Err(SYNTAX);
        }
        self.i += 1;
        self.ws();
        if self.c() == b'}' {
            self.i += 1;
            return Ok(false);
        }
        self.key(key)?;
        Ok(true)
    }
    fn key(&mut self, key: &mut Buf) -> R<()> {
        self.string(key)?;
        self.ws();
        if self.c() != b':' {
            return Err(SYNTAX);
        }
        self.i += 1;
        Ok(())
    }
    /// After a member value: ',' + next key (true) or '}' (false).
    pub fn obj_next(&mut self, key: &mut Buf) -> R<bool> {
        self.ws();
        match self.c() {
            b',' => {
                self.i += 1;
                self.key(key)?;
                Ok(true)
            }
            b'}' => {
                self.i += 1;
                Ok(false)
            }
            _ => Err(SYNTAX),
        }
    }
    /// '[' then either ']' (false) or positioned at the first element (true).
    pub fn arr_first(&mut self) -> R<bool> {
        self.ws();
        if self.c() != b'[' {
            return Err(SYNTAX);
        }
        self.i += 1;
        self.ws();
        if self.c() == b']' {
            self.i += 1;
            return Ok(false);
        }
        Ok(true)
    }
    pub fn arr_next(&mut self) -> R<bool> {
        self.ws();
        match self.c() {
            b',' => {
                self.i += 1;
                Ok(true)
            }
            b']' => {
                self.i += 1;
                Ok(false)
            }
            _ => Err(SYNTAX),
        }
    }
    /// The raw text of the value starting here (for messages), without consuming it.
    pub fn raw_value(&mut self) -> R<&'a [u8]> {
        self.ws();
        let a = self.i;
        self.skip()?;
        let b = self.i;
        self.i = a;
        Ok(self.s.get(a..b).unwrap_or(&[]))
    }
}

pub fn push_utf8(out: &mut Buf, cp: u32) {
    if cp < 0x80 {
        out.byte(cp as u8);
    } else if cp < 0x800 {
        out.byte(0xC0 | (cp >> 6) as u8);
        out.byte(0x80 | (cp & 0x3F) as u8);
    } else if cp < 0x10000 {
        out.byte(0xE0 | (cp >> 12) as u8);
        out.byte(0x80 | ((cp >> 6) & 0x3F) as u8);
        out.byte(0x80 | (cp & 0x3F) as u8);
    } else {
        out.byte(0xF0 | (cp >> 18) as u8);
        out.byte(0x80 | ((cp >> 12) & 0x3F) as u8);
        out.byte(0x80 | ((cp >> 6) & 0x3F) as u8);
        out.byte(0x80 | (cp & 0x3F) as u8);
    }
}
