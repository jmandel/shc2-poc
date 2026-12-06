//! Pure `no_std`, zero-panic, `#![forbid(unsafe_code)]` SHA-256 for deterministic
//! RFC 4122 UUID v5 `Bundle.identifier` derivation from raw canonical wire bytes.

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    let mut i = 0usize;
    while i < 16 {
        let base = i * 4;
        let b0 = block.get(base).copied().unwrap_or(0) as u32;
        let b1 = block.get(base + 1).copied().unwrap_or(0) as u32;
        let b2 = block.get(base + 2).copied().unwrap_or(0) as u32;
        let b3 = block.get(base + 3).copied().unwrap_or(0) as u32;
        if let Some(slot) = w.get_mut(i) {
            *slot = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
        }
        i += 1;
    }
    while i < 64 {
        let w15 = w.get(i - 15).copied().unwrap_or(0);
        let w2 = w.get(i - 2).copied().unwrap_or(0);
        let w16 = w.get(i - 16).copied().unwrap_or(0);
        let w7 = w.get(i - 7).copied().unwrap_or(0);
        let s0 = w15.rotate_right(7) ^ w15.rotate_right(18) ^ (w15 >> 3);
        let s1 = w2.rotate_right(17) ^ w2.rotate_right(19) ^ (w2 >> 10);
        if let Some(slot) = w.get_mut(i) {
            *slot = w16.wrapping_add(s0).wrapping_add(w7).wrapping_add(s1);
        }
        i += 1;
    }

    let mut a = state[0];
    let mut b = state[1];
    let mut c = state[2];
    let mut d = state[3];
    let mut e = state[4];
    let mut f = state[5];
    let mut g = state[6];
    let mut h = state[7];

    let mut r = 0usize;
    while r < 64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let kr = K.get(r).copied().unwrap_or(0);
        let wr = w.get(r).copied().unwrap_or(0);
        let temp1 = h.wrapping_add(s1).wrapping_add(ch).wrapping_add(kr).wrapping_add(wr);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
        r += 1;
    }

    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let mut block = [0u8; 64];
    let mut pos = 0usize;
    for &byte in data {
        if let Some(slot) = block.get_mut(pos) {
            *slot = byte;
        }
        pos += 1;
        if pos == 64 {
            compress(&mut state, &block);
            pos = 0;
        }
    }

    if let Some(slot) = block.get_mut(pos) {
        *slot = 0x80;
    }
    pos += 1;

    if pos > 56 {
        while pos < 64 {
            if let Some(slot) = block.get_mut(pos) {
                *slot = 0;
            }
            pos += 1;
        }
        compress(&mut state, &block);
        pos = 0;
    }
    while pos < 56 {
        if let Some(slot) = block.get_mut(pos) {
            *slot = 0;
        }
        pos += 1;
    }

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let len_be = bit_len.to_be_bytes();
    for (idx, &lb) in len_be.iter().enumerate() {
        if let Some(slot) = block.get_mut(56 + idx) {
            *slot = lb;
        }
    }
    compress(&mut state, &block);

    let mut out = [0u8; 32];
    for (i, &word) in state.iter().enumerate() {
        let wb = word.to_be_bytes();
        let base = i * 4;
        for (j, &b) in wb.iter().enumerate() {
            if let Some(slot) = out.get_mut(base + j) {
                *slot = b;
            }
        }
    }
    out
}

/// Format the first 16 bytes of a SHA-256 digest as an RFC 4122 v5 UUID (`xxxxxxxx-xxxx-5xxx-[89ab]xxx-xxxxxxxxxxxx`).
pub fn format_uuid_v5(digest: &[u8; 32]) -> [u8; 36] {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut b = [0u8; 16];
    for (dst, &src) in b.iter_mut().zip(digest.iter()) {
        *dst = src;
    }
    b[6] = (b[6] & 0x0f) | 0x50;
    b[8] = (b[8] & 0x3f) | 0x80;

    let mut out = [b'-'; 36];
    let mut oi = 0usize;
    for (i, &byte) in b.iter().enumerate() {
        if i == 4 || i == 6 || i == 8 || i == 10 {
            oi += 1;
        }
        let hi = HEX.get((byte >> 4) as usize).copied().unwrap_or(b'0');
        let lo = HEX.get((byte & 0x0f) as usize).copied().unwrap_or(b'0');
        if let Some(slot) = out.get_mut(oi) {
            *slot = hi;
        }
        if let Some(slot) = out.get_mut(oi + 1) {
            *slot = lo;
        }
        oi += 2;
    }
    out
}
