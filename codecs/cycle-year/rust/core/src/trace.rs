//! "Where do the bits go": per-symbol costs of a decoded card, as JSON.

use crate::cm::Tr;
use crate::util::*;
use crate::walk::{Trace, CAT_NAMES, NCAT};

pub struct Tracer {
    pub out: Buf,
    grow: fn(usize) -> Option<&'static mut [u8]>,
    stack: [(u8, i32, u64); 6],
    depth: usize,
    pub cat: [u64; NCAT],
    loose: u64,
    // a pending run of mergeable "not recorded" entries
    pend: Option<(u8, i32, i32, u64)>,
    first: bool,
    pub total: u64,
}

impl Tracer {
    pub fn new<M: Mem>(m: &mut M) -> R<Tracer> {
        let mut out = Buf::new(m, 64 * 1024)?;
        out.s(b"\"symbols\":[");
        Ok(Tracer { out, grow: M::take_static::<u8>, stack: [(0, 0, 0); 6], depth: 0, cat: [0; NCAT], loose: 0, pend: None, first: true, total: 0 })
    }
    /// Makes room for at least `n` more bytes (doubling the buffer).
    fn room(&mut self, n: usize) {
        if self.out.n + n <= self.out.b.len() {
            return;
        }
        let size = (self.out.b.len() * 2).max(self.out.n + n);
        if let Some(nb) = (self.grow)(size) {
            copy_bytes(nb.get_mut(..self.out.n).unwrap_or(&mut []), self.out.as_slice());
            self.out.b = nb;
        }
    }
    fn flush(&mut self) {
        if let Some((cat, a, b, cost)) = self.pend.take() {
            self.entry(cat, a, b - a + 1, b"", cost, true);
        }
    }
    fn entry(&mut self, cat: u8, day: i32, days: i32, desc: &[u8], cost: u64, merged: bool) {
        self.room(2 * desc.len() + 256);
        if !self.first {
            self.out.byte(b',');
        }
        self.first = false;
        self.out.s(b"{\"cat\":\"");
        self.out.s(at(&CAT_NAMES, cat as usize));
        self.out.s(b"\",\"day\":");
        self.out.i(day as i64);
        if days != 1 || merged {
            self.out.s(b",\"days\":");
            self.out.i(days as i64);
        }
        self.out.s(b",\"what\":\"");
        if merged {
            if days > 1 {
                self.out.s(b"days ");
                self.out.i(day as i64);
                self.out.s(b"\xE2\x80\x93");
                self.out.i((day + days - 1) as i64);
            } else {
                self.out.s(b"day ");
                self.out.i(day as i64);
            }
            self.out.byte(b' ');
            self.out.s(at(&CAT_NAMES, cat as usize));
            self.out.s(b": not recorded");
        } else {
            self.out.esc(desc);
        }
        self.out.s(b"\",\"cost\":");
        self.out.u(cost);
        self.out.byte(b'}');
    }
    /// Closes the JSON document. `card_bits256`: 256 * 8 * card length.
    pub fn finish(&mut self, card_bits256: u64, plain: bool) -> &[u8] {
        self.room(4096);
        self.flush();
        self.out.s(b"],\"categories\":{");
        let mut sum = self.loose;
        self.cat[0] += self.loose;
        for i in 0..NCAT {
            if i > 0 {
                self.out.byte(b',');
            }
            self.out.byte(b'"');
            self.out.s(at(&CAT_NAMES, i));
            self.out.s(b"\":");
            let v = at(&self.cat, i);
            if i != 0 {
                sum += v;
            } else {
                sum += v - self.loose;
            }
            self.out.u(v);
        }
        self.out.s(b"},\"modelledBits256\":");
        self.out.u(sum);
        self.out.s(b",\"cardBits256\":");
        self.out.u(card_bits256);
        self.out.s(b",\"terminationBits256\":");
        self.out.i(card_bits256 as i64 - sum as i64);
        self.out.s(b",\"mode\":\"");
        self.out.s(if plain { b"plain" as &[u8] } else { b"modelled" });
        self.out.s(b"\"}");
        if self.out.over {
            return &[];
        }
        self.out.as_slice()
    }
}

impl Tr for Tracer {
    const ON: bool = true;
    fn cost(&mut self, c: u32) {
        self.total += c as u64;
        if self.depth == 0 {
            self.loose += c as u64;
        } else if let Some(top) = self.stack.get_mut(self.depth - 1) {
            top.2 += c as u64;
        }
    }
}
impl Trace for Tracer {
    fn begin(&mut self, cat: u8, day: i32) {
        if self.depth < 6 {
            put(&mut self.stack, self.depth, (cat, day, 0));
            self.depth += 1;
        }
    }
    fn end(&mut self, desc: &[u8], merge: bool) {
        if self.depth == 0 {
            return;
        }
        self.depth -= 1;
        let (cat, day, cost) = at(&self.stack, self.depth);
        if let Some(t) = self.cat.get_mut(cat as usize) {
            *t += cost;
        }
        if merge && day >= 0 {
            if let Some((pc, a, b, pcost)) = self.pend {
                if pc == cat && b + 1 == day {
                    self.pend = Some((pc, a, day, pcost + cost));
                    return;
                }
            }
            self.flush();
            self.pend = Some((cat, day, day, cost));
            return;
        }
        self.flush();
        self.entry(cat, day, 1, desc, cost, false);
    }
}
