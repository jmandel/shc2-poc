// A small raw-DEFLATE (RFC 1951) encoder that can start from a preset dictionary.
//
// The platform's CompressionStream cannot take a dictionary, so the
// dictionary codec needs its own encoder. This one follows zlib's level-9
// strategy closely enough to be comparable: hash chains over 3-byte prefixes
// (chain limit 4096), lazy matching, zlib's "drop length-3 matches farther
// than 4096" rule, and per block the cheapest of stored / fixed / dynamic
// Huffman, with length-limited (15-bit, 7-bit) Huffman codes. Unlike zlib it
// builds Huffman codes by repeated frequency flattening rather than zlib's
// overflow fix-up, and splits blocks at a fixed token count; neither matters
// for inputs of a few KB. Output is deterministic for given (data, dict,
// options), and padding bits are zero.

export interface DeflateOptions {
  dict?: Uint8Array; // preset dictionary (<= 32768 bytes), as zlib's zdict
  maxChain?: number; // default 4096 (zlib level 9)
  lazy?: boolean; // default true
  blockTokens?: number; // default 16383
}

const WSIZE = 32768;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const TOO_FAR = 4096;

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

const LCODE = new Uint16Array(259); // length -> length symbol index (0..28)
for (let i = 0; i < 29; i++) for (let l = LBASE[i]!; l < (i === 28 ? 259 : LBASE[i + 1]!); l++) LCODE[l] = i;
LCODE[258] = 28;
function dcode(d: number) {
  let i = 29;
  while (DBASE[i]! > d) i--;
  return i;
}

class BitWriter {
  out: number[] = [];
  acc = 0;
  n = 0;
  put(v: number, bits: number) {
    for (let i = 0; i < bits; i++) {
      this.acc |= ((v >>> i) & 1) << this.n;
      if (++this.n === 8) { this.out.push(this.acc); this.acc = 0; this.n = 0; }
    }
  }
  align() { if (this.n) { this.out.push(this.acc); this.acc = 0; this.n = 0; } }
  bytes() { this.align(); return new Uint8Array(this.out); }
}

/** Huffman code lengths with a maximum length, by flattening frequencies until it fits. */
export function huffLengths(freq: number[], limit: number): number[] {
  const f = freq.slice();
  for (;;) {
    const syms = f.map((x, i) => [x, i] as const).filter(([x]) => x > 0);
    const len = new Array(f.length).fill(0);
    if (syms.length === 0) return len;
    if (syms.length === 1) { len[syms[0]![1]] = 1; return len; }
    // simple O(n^2) Huffman: fine for <= 288 symbols
    type Node = { w: number; syms: number[]; order: number };
    let nodes: Node[] = syms.map(([w, i]) => ({ w, syms: [i], order: i }));
    while (nodes.length > 1) {
      nodes.sort((a, b) => a.w - b.w || a.order - b.order);
      const [a, b] = nodes;
      for (const s of a!.syms) len[s]++;
      for (const s of b!.syms) len[s]++;
      nodes = [{ w: a!.w + b!.w, syms: [...a!.syms, ...b!.syms], order: Math.min(a!.order, b!.order) }, ...nodes.slice(2)];
    }
    if (Math.max(...len) <= limit) return len;
    for (let i = 0; i < f.length; i++) if (f[i]! > 0) f[i] = Math.max(1, f[i]! >> 1);
  }
}

function canonical(len: number[]): number[] {
  const count = new Array(16).fill(0);
  for (const l of len) if (l) count[l]++;
  const next = new Array(16).fill(0);
  let code = 0;
  count[0] = 0;
  for (let b = 1; b < 16; b++) { code = (code + count[b - 1]) << 1; next[b] = code; }
  return len.map((l) => {
    if (!l) return 0;
    let c = next[l]++, r = 0;
    for (let i = 0; i < l; i++) { r = (r << 1) | (c & 1); c >>= 1; }
    return r; // bit-reversed, ready for LSB-first output
  });
}

type Token = number; // literal: 0..255; match: (len << 16) | dist   (len >= 3 so never < 256)

function tokenize(buf: Uint8Array, start: number, opt: Required<Omit<DeflateOptions, "dict">>): Token[] {
  const HBITS = 15, HSIZE = 1 << HBITS, HMASK = HSIZE - 1;
  const head = new Int32Array(HSIZE).fill(-1);
  const prev = new Int32Array(buf.length).fill(-1);
  const hash = (p: number) => (((buf[p]! << 10) ^ (buf[p + 1]! << 5) ^ buf[p + 2]!) & HMASK);
  const insert = (p: number) => {
    if (p + MIN_MATCH > buf.length) return;
    const h = hash(p);
    prev[p] = head[h]!;
    head[h] = p;
  };
  for (let p = 0; p < start; p++) insert(p);

  const longest = (p: number, prevLen: number): [number, number] => {
    let best = prevLen, bestDist = 0;
    if (p + MIN_MATCH > buf.length) return [0, 0];
    const maxLen = Math.min(MAX_MATCH, buf.length - p);
    let chain = opt.maxChain;
    if (prevLen >= 32) chain >>= 2; // zlib good_length
    let c = head[hash(p)]!;
    while (c >= 0 && p - c <= WSIZE && chain-- > 0) {
      if (buf[c + best] === buf[p + best]) {
        let l = 0;
        while (l < maxLen && buf[c + l] === buf[p + l]) l++;
        if (l > best) { best = l; bestDist = p - c; if (l >= maxLen) break; }
      }
      c = prev[c]!;
    }
    if (bestDist === 0) return [0, 0];
    if (best === MIN_MATCH && bestDist > TOO_FAR) return [0, 0];
    return [best, bestDist];
  };

  const tokens: Token[] = [];
  let p = start;
  let prevLen = 0, prevDist = 0, havePrev = false;
  while (p < buf.length) {
    const [len, dist] = opt.lazy ? longest(p, havePrev ? Math.max(prevLen, MIN_MATCH - 1) : MIN_MATCH - 1) : longest(p, MIN_MATCH - 1);
    if (!opt.lazy) {
      if (len >= MIN_MATCH) {
        tokens.push((len << 16) | dist);
        for (let k = 0; k < len; k++) insert(p + k);
        p += len;
      } else { tokens.push(buf[p]!); insert(p); p++; }
      continue;
    }
    if (havePrev && prevLen >= MIN_MATCH && len <= prevLen) {
      // emit the previous match (starting at p-1)
      tokens.push((prevLen << 16) | prevDist);
      insert(p);
      for (let k = 1; k < prevLen - 1; k++) insert(p + k);
      p += prevLen - 1;
      havePrev = false; prevLen = 0;
      continue;
    }
    if (havePrev) tokens.push(buf[p - 1]!);
    insert(p);
    havePrev = true; prevLen = len; prevDist = dist;
    p++;
  }
  if (havePrev) tokens.push(buf[p - 1]!);
  return tokens;
}

function writeBlock(w: BitWriter, tokens: Token[], raw: Uint8Array, last: boolean) {
  const lf = new Array(286).fill(0), df = new Array(30).fill(0);
  for (const t of tokens) {
    if (t < 256) lf[t]++;
    else { lf[257 + LCODE[t >>> 16]!]++; df[dcode(t & 0xffff)]++; }
  }
  lf[256] = 1;
  // as zlib: at least two codes in each tree, so every code is complete
  for (const f of [lf, df]) {
    let nz = f.filter((x) => x > 0).length;
    for (let i = 0; nz < 2; i++) if (!f[i]) { f[i] = 1; nz++; }
  }
  const ll = huffLengths(lf, 15), dl = huffLengths(df, 15);
  let hlit = 286; while (hlit > 257 && !ll[hlit - 1]) hlit--;
  let hdist = 30; while (hdist > 1 && !dl[hdist - 1]) hdist--;
  const all = [...ll.slice(0, hlit), ...dl.slice(0, hdist)];
  // run-length encode the code lengths
  const rle: [number, number][] = []; // [symbol, extra]
  for (let i = 0; i < all.length;) {
    const v = all[i]!;
    let run = 1;
    while (i + run < all.length && all[i + run] === v) run++;
    let r = run;
    if (v === 0) {
      while (r >= 11) { const n = Math.min(r, 138); rle.push([18, n - 11]); r -= n; }
      if (r >= 3) { rle.push([17, r - 3]); r = 0; }
      while (r-- > 0) rle.push([0, 0]);
    } else {
      rle.push([v, 0]); r--;
      while (r >= 3) { const n = Math.min(r, 6); rle.push([16, n - 3]); r -= n; }
      while (r-- > 0) rle.push([v, 0]);
    }
    i += run;
  }
  const cf = new Array(19).fill(0);
  for (const [s] of rle) cf[s]++;
  const cl = huffLengths(cf, 7);
  let hclen = 19; while (hclen > 4 && !cl[CL_ORDER[hclen - 1]!]) hclen--;

  const EXTRA_CL: Record<number, number> = { 16: 2, 17: 3, 18: 7 };
  let dynBits = 3 + 5 + 5 + 4 + 3 * hclen;
  for (const [s] of rle) dynBits += cl[s]! + (EXTRA_CL[s] ?? 0);
  let fixBits = 3;
  for (const t of tokens) {
    if (t < 256) { dynBits += ll[t]!; fixBits += t < 144 ? 8 : 9; continue; }
    const lc = LCODE[t >>> 16]!, dc = dcode(t & 0xffff);
    dynBits += ll[257 + lc]! + LEXT[lc]! + dl[dc]! + DEXT[dc]!;
    fixBits += (257 + lc < 280 ? 7 : 8) + LEXT[lc]! + 5 + DEXT[dc]!;
  }
  dynBits += ll[256]!; fixBits += 7;
  const storedBits = raw.length <= 0xffff ? 3 + ((8 - ((w.n + 3) & 7)) & 7) + 32 + 8 * raw.length : Infinity;

  if (storedBits <= Math.min(dynBits, fixBits)) {
    w.put(last ? 1 : 0, 1); w.put(0, 2); w.align();
    w.put(raw.length, 16); w.put(~raw.length & 0xffff, 16);
    for (const b of raw) w.put(b, 8);
    return;
  }
  let lcodes: number[], dcodes: number[], llen: number[], dlen: number[];
  if (fixBits <= dynBits) {
    llen = Array.from({ length: 288 }, (_, s) => (s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8));
    dlen = new Array(30).fill(5);
    w.put(last ? 1 : 0, 1); w.put(1, 2);
  } else {
    llen = ll; dlen = dl;
    w.put(last ? 1 : 0, 1); w.put(2, 2);
    w.put(hlit - 257, 5); w.put(hdist - 1, 5); w.put(hclen - 4, 4);
    for (let i = 0; i < hclen; i++) w.put(cl[CL_ORDER[i]!]!, 3);
    const cc = canonical(cl);
    for (const [s, e] of rle) { w.put(cc[s]!, cl[s]!); if (s >= 16) w.put(e, EXTRA_CL[s]!); }
  }
  lcodes = canonical(llen); dcodes = canonical(dlen);
  for (const t of tokens) {
    if (t < 256) { w.put(lcodes[t]!, llen[t]!); continue; }
    const len = t >>> 16, dist = t & 0xffff;
    const lc = LCODE[len]!, dc = dcode(dist);
    w.put(lcodes[257 + lc]!, llen[257 + lc]!); w.put(len - LBASE[lc]!, LEXT[lc]!);
    w.put(dcodes[dc]!, dlen[dc]!); w.put(dist - DBASE[dc]!, DEXT[dc]!);
  }
  w.put(lcodes[256]!, llen[256]!);
}

export function deflateRaw(data: Uint8Array, options: DeflateOptions = {}): Uint8Array {
  const dict = options.dict ?? new Uint8Array(0);
  if (dict.length > WSIZE) throw new Error("dictionary longer than the 32 KiB window");
  const opt = { maxChain: options.maxChain ?? 4096, lazy: options.lazy ?? true, blockTokens: options.blockTokens ?? 16383 };
  const buf = new Uint8Array(dict.length + data.length);
  buf.set(dict); buf.set(data, dict.length);
  const tokens = tokenize(buf, dict.length, opt);
  const w = new BitWriter();
  if (tokens.length === 0) { writeBlock(w, [], new Uint8Array(0), true); return w.bytes(); }
  let pos = 0;
  for (let i = 0; i < tokens.length; i += opt.blockTokens) {
    const block = tokens.slice(i, i + opt.blockTokens);
    let n = 0;
    for (const t of block) n += t < 256 ? 1 : t >>> 16;
    writeBlock(w, block, data.subarray(pos, pos + n), i + opt.blockTokens >= tokens.length);
    pos += n;
  }
  return w.bytes();
}
