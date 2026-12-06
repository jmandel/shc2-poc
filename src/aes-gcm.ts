/**
 * aes-gcm.ts — minimal pure-TypeScript AES-256-GCM decryptor (FIPS 197 + NIST SP 800-38D).
 * Used strictly as a fallback in `src/shl.ts` when `crypto.subtle` is unavailable (e.g., plain
 * non-localhost HTTP demo over a Tailscale tailnet where browsers disable WebCrypto).
 */

const SBOX = new Uint8Array([
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
]);

const RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80]);

function xtime(x: number): number {
  return ((x << 1) ^ ((x & 0x80) ? 0x1b : 0)) & 0xff;
}

function expandKey256(key: Uint8Array): Uint8Array {
  const rk = new Uint8Array(240);
  rk.set(key, 0);
  let rconIdx = 0;
  for (let i = 32; i < 240; i += 4) {
    let t0 = rk[i - 4]!, t1 = rk[i - 3]!, t2 = rk[i - 2]!, t3 = rk[i - 1]!;
    if (i % 32 === 0) {
      const tmp = t0;
      t0 = SBOX[t1]! ^ RCON[rconIdx++]!;
      t1 = SBOX[t2]!;
      t2 = SBOX[t3]!;
      t3 = SBOX[tmp]!;
    } else if (i % 32 === 16) {
      t0 = SBOX[t0]!;
      t1 = SBOX[t1]!;
      t2 = SBOX[t2]!;
      t3 = SBOX[t3]!;
    }
    rk[i] = rk[i - 32]! ^ t0;
    rk[i + 1] = rk[i - 31]! ^ t1;
    rk[i + 2] = rk[i - 30]! ^ t2;
    rk[i + 3] = rk[i - 29]! ^ t3;
  }
  return rk;
}

function aes256EncryptBlock(rk: Uint8Array, input: Uint8Array, out: Uint8Array): void {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = input[i]! ^ rk[i]!;
  for (let round = 1; round <= 14; round++) {
    // SubBytes + ShiftRows
    const t0 = SBOX[s[0]!]!, t1 = SBOX[s[5]!]!, t2 = SBOX[s[10]!]!, t3 = SBOX[s[15]!]!;
    const t4 = SBOX[s[4]!]!, t5 = SBOX[s[9]!]!, t6 = SBOX[s[14]!]!, t7 = SBOX[s[3]!]!;
    const t8 = SBOX[s[8]!]!, t9 = SBOX[s[13]!]!, t10 = SBOX[s[2]!]!, t11 = SBOX[s[7]!]!;
    const t12 = SBOX[s[12]!]!, t13 = SBOX[s[1]!]!, t14 = SBOX[s[6]!]!, t15 = SBOX[s[11]!]!;
    const ro = round * 16;
    if (round < 14) {
      const cols = [
        [t0, t1, t2, t3],
        [t4, t5, t6, t7],
        [t8, t9, t10, t11],
        [t12, t13, t14, t15],
      ];
      for (let c = 0; c < 4; c++) {
        const [a0, a1, a2, a3] = cols[c]!;
        const u = a0! ^ a1! ^ a2! ^ a3!;
        const b = c * 4;
        s[b] = a0! ^ u ^ xtime(a0! ^ a1!) ^ rk[ro + b]!;
        s[b + 1] = a1! ^ u ^ xtime(a1! ^ a2!) ^ rk[ro + b + 1]!;
        s[b + 2] = a2! ^ u ^ xtime(a2! ^ a3!) ^ rk[ro + b + 2]!;
        s[b + 3] = a3! ^ u ^ xtime(a3! ^ a0!) ^ rk[ro + b + 3]!;
      }
    } else {
      const fin = [t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, t13, t14, t15];
      for (let i = 0; i < 16; i++) out[i] = fin[i]! ^ rk[ro + i]!;
    }
  }
}

/** GF(2^128) multiplication X * Y (SP 800-38D §6.3, MSB-first bit ordering). */
function gfMul(x: Uint8Array, y: Uint8Array): Uint8Array {
  const z = new Uint8Array(16);
  const v = y.slice();
  for (let i = 0; i < 128; i++) {
    const bit = (x[i >> 3]! >>> (7 - (i & 7))) & 1;
    if (bit) {
      for (let j = 0; j < 16; j++) z[j] ^= v[j]!;
    }
    const lsb = v[15]! & 1;
    for (let j = 15; j > 0; j--) v[j] = (v[j]! >>> 1) | ((v[j - 1]! & 1) << 7);
    v[0] = v[0]! >>> 1;
    if (lsb) v[0] ^= 0xe1;
  }
  return z;
}

function ghashUpdate(h: Uint8Array, acc: Uint8Array, data: Uint8Array): Uint8Array {
  let y = acc;
  const blk = new Uint8Array(16);
  for (let off = 0; off < data.length; off += 16) {
    blk.fill(0);
    const n = Math.min(16, data.length - off);
    blk.set(data.subarray(off, off + n), 0);
    for (let i = 0; i < 16; i++) y[i] ^= blk[i]!;
    y = gfMul(y, h);
  }
  return y;
}

/** Pure-TS AES-256-GCM decryption (12-byte IV, 16-byte tag). Throws on authentication failure. */
export function aes256GcmDecryptFallback(
  key: Uint8Array,
  iv: Uint8Array,
  aad: Uint8Array,
  ciphertext: Uint8Array,
  tag: Uint8Array,
): Uint8Array {
  if (key.length !== 32 || iv.length !== 12 || tag.length !== 16) {
    throw new Error("AES-256-GCM requires 32-byte key, 12-byte IV, and 16-byte tag");
  }
  const rk = expandKey256(key);
  const h = new Uint8Array(16);
  aes256EncryptBlock(rk, new Uint8Array(16), h);

  // J0 = IV || 0x00000001
  const j0 = new Uint8Array(16);
  j0.set(iv, 0);
  j0[15] = 1;

  // Verify GHASH authentication tag before returning plaintext
  let s: Uint8Array = new Uint8Array(16);
  if (aad.length > 0) s = ghashUpdate(h, s, aad);
  if (ciphertext.length > 0) s = ghashUpdate(h, s, ciphertext);
  const lenBlk = new Uint8Array(16);
  const dv = new DataView(lenBlk.buffer);
  const aadBits = BigInt(aad.length) * 8n;
  const ctBits = BigInt(ciphertext.length) * 8n;
  dv.setBigUint64(0, aadBits, false);
  dv.setBigUint64(8, ctBits, false);
  s = ghashUpdate(h, s, lenBlk);

  const mask = new Uint8Array(16);
  aes256EncryptBlock(rk, j0, mask);
  let diff = 0;
  for (let i = 0; i < 16; i++) diff |= (s[i]! ^ mask[i]!) ^ tag[i]!;
  if (diff !== 0) {
    throw new Error("AES-256-GCM authentication tag mismatch");
  }

  // GCTR decryption starting at inc32(J0)
  const out = new Uint8Array(ciphertext.length);
  const ctr = j0.slice();
  const ks = new Uint8Array(16);
  let counter = 1;
  for (let off = 0; off < ciphertext.length; off += 16) {
    counter = (counter + 1) >>> 0;
    ctr[12] = (counter >>> 24) & 0xff;
    ctr[13] = (counter >>> 16) & 0xff;
    ctr[14] = (counter >>> 8) & 0xff;
    ctr[15] = counter & 0xff;
    aes256EncryptBlock(rk, ctr, ks);
    const n = Math.min(16, ciphertext.length - off);
    for (let i = 0; i < n; i++) out[off + i] = ciphertext[off + i]! ^ ks[i]!;
  }
  return out;
}
