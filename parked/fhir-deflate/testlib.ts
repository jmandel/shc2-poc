// Shared test helpers for fhir-deflate and fhir-deflate-dict.

import { decodeBytes, type DecodeResult } from "./wasm.ts";

export const MEM_LIMIT = 16 * 1024 * 1024;
export const MAX_OUT = 4 * 1024 * 1024;

export async function pipe(data: Uint8Array, s: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([data as BlobPart]).stream().pipeThrough(s)).arrayBuffer());
}
export const platformDeflate = (d: Uint8Array) => pipe(d, new CompressionStream("deflate-raw"));
/** The platform inflater (zlib in Bun); rejects truncated streams and trailing bytes. */
export async function platformInflate(d: Uint8Array): Promise<Uint8Array | Error> {
  try { return await pipe(d, new DecompressionStream("deflate-raw")); } catch (e) { return e as Error; }
}

export const withFormat = (deflated: Uint8Array) => { const o = new Uint8Array(deflated.length + 1); o[0] = 1; o.set(deflated, 1); return o; };
export const utf8 = (s: string) => new TextEncoder().encode(s);
export const text = (b: Uint8Array) => new TextDecoder().decode(b);

/** LSB-first bit writer for hand-built DEFLATE streams. Huffman codes go through `code` (MSB first). */
export class Bits {
  out: number[] = [];
  acc = 0;
  n = 0;
  put(v: number, bits: number) {
    for (let i = 0; i < bits; i++) {
      this.acc |= ((v >>> i) & 1) << this.n;
      if (++this.n === 8) { this.out.push(this.acc); this.acc = 0; this.n = 0; }
    }
    return this;
  }
  code(c: number, len: number) { for (let i = len - 1; i >= 0; i--) this.put((c >>> i) & 1, 1); return this; }
  bytes() { const o = [...this.out]; if (this.n) o.push(this.acc); return new Uint8Array(o); }
}

/** Canonical codes from lengths (MSB-first values), as RFC 1951 3.2.2. */
export function canonicalCodes(lengths: number[]): number[] {
  const count = new Array(16).fill(0);
  for (const l of lengths) if (l) count[l]++;
  const next = new Array(16).fill(0);
  let c = 0;
  for (let b = 1; b < 16; b++) { c = (c + count[b - 1]) << 1; next[b] = c; }
  return lengths.map((l) => (l ? next[l]++ : 0));
}

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/**
 * Write a dynamic block header. Code lengths for lit/len and dist are sent
 * literally (no run-length codes) with the given code-length code lengths
 * `cl` (must give every length value used a code, unless testing errors).
 * Returns the lit/len and dist codes for writing symbols.
 */
export function dynamicHeader(w: Bits, last: boolean, lit: number[], dist: number[], cl?: number[]) {
  const all = [...lit, ...dist];
  if (!cl) {
    // all 16 plain length symbols 0..15 present at length 4: a complete code
    cl = new Array(19).fill(0);
    for (let i = 0; i < 16; i++) cl[i] = 4;
  }
  w.put(last ? 1 : 0, 1).put(2, 2).put(lit.length - 257, 5).put(dist.length - 1, 5).put(19 - 4, 4);
  for (let i = 0; i < 19; i++) w.put(cl[CL_ORDER[i]!]!, 3);
  const clc = canonicalCodes(cl);
  for (const l of all) w.code(clc[l]!, cl[l]!);
  return { lc: canonicalCodes(lit), dc: canonicalCodes(dist), lit, dist };
}

export function checkBundleText(t: string) {
  const v = JSON.parse(t);
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("not an object");
  if (v.resourceType !== "Bundle") throw new Error("not a Bundle");
  if (!Array.isArray(v.entry)) throw new Error("no entry array");
}

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One random or mutated input, at most 4096 bytes. */
export function fuzzInput(r: () => number, seeds: Uint8Array[]): Uint8Array {
  const int = (n: number) => Math.floor(r() * n);
  const kind = int(10);
  if (kind === 0) { // fully random, random length
    const b = new Uint8Array(int(r() < 0.5 ? 64 : 4097));
    for (let i = 0; i < b.length; i++) b[i] = int(256);
    return b;
  }
  if (kind === 1) { // format byte + random bytes
    const b = new Uint8Array(1 + int(600));
    for (let i = 1; i < b.length; i++) b[i] = int(256);
    b[0] = 1;
    return b;
  }
  let b = Uint8Array.from(seeds[int(seeds.length)]!);
  const rounds = 1 + int(4);
  for (let k = 0; k < rounds; k++) {
    const m = int(8);
    const at = b.length ? int(b.length) : 0;
    if (m <= 2 && b.length) b[at] ^= 1 << int(8); // bit flip (most common)
    else if (m === 3 && b.length) b[at] = int(256);
    else if (m === 4) b = b.slice(0, at); // truncate
    else if (m === 5) { const n = 1 + int(8); const ins = Array.from({ length: n }, () => int(256)); b = Uint8Array.from([...b.slice(0, at), ...ins, ...b.slice(at)]); }
    else if (m === 6 && b.length) b = Uint8Array.from([...b.slice(0, at), ...b.slice(at + 1 + int(8))]);
    else { const o = seeds[int(seeds.length)]!; const from = int(o.length); b = Uint8Array.from([...b.slice(0, at), ...o.slice(from, from + int(200))]); }
  }
  return b.slice(0, 4096);
}

export interface FuzzStats { calls: number; ok: number; byStatus: Record<number, number>; maxMs: number; maxMem: number; }

/** Run one input through a fresh instance and check every ABI rule. Throws on violation. */
export function checkedDecode(mod: WebAssembly.Module, input: Uint8Array, budgetMs: number, stats: FuzzStats): DecodeResult {
  const t0 = performance.now();
  const r = decodeBytes(mod, input); // a trap would throw here
  const ms = performance.now() - t0;
  stats.calls++;
  stats.maxMs = Math.max(stats.maxMs, ms);
  stats.maxMem = Math.max(stats.maxMem, r.memoryBytes);
  stats.byStatus[r.status] = (stats.byStatus[r.status] ?? 0) + 1;
  const hex = () => Buffer.from(input).toString("hex");
  if (ms > budgetMs) throw new Error(`call took ${ms.toFixed(1)} ms > ${budgetMs} ms for ${hex()}`);
  if (r.memoryBytes > MEM_LIMIT) throw new Error(`memory ${r.memoryBytes} > 16 MiB for ${hex()}`);
  if (![0, 1, 2, 3].includes(r.status)) throw new Error(`bad status ${r.status}`);
  if (r.status === 0) {
    if (r.bytes.length > MAX_OUT) throw new Error("output over 4 MiB");
    const t = new TextDecoder("utf-8", { fatal: true }).decode(r.bytes);
    try { checkBundleText(t); } catch (e) { throw new Error(`status 0 but ${e} for ${hex()}`); }
    stats.ok++;
  } else {
    const m = new TextDecoder("utf-8", { fatal: true }).decode(r.bytes);
    if (m.length === 0 || m.length > 200) throw new Error(`bad message ${JSON.stringify(m)}`);
  }
  return r;
}

/**
 * A 4,094-byte DEFLATE stream (one dynamic block) that would inflate to about
 * 4.2 MB (> 4 MiB) of "a": after one literal, every 2 bits is a 258-byte match
 * at distance 1. The header uses run-length codes so it is only a few bytes.
 */
export function bombStream(): Uint8Array {
  const w = new Bits();
  w.put(1, 1).put(2, 2).put(286 - 257, 5).put(2 - 1, 5).put(18 - 4, 4);
  // code-length code: symbol 18 -> length 1, symbols 1 and 2 -> length 2 (complete)
  const cl = new Array(19).fill(0);
  cl[18] = 1; cl[1] = 2; cl[2] = 2;
  for (let i = 0; i < 18; i++) w.put(cl[CL_ORDER[i]!]!, 3);
  const clc = canonicalCodes(cl);
  const zeros = (n: number) => w.code(clc[18]!, 1).put(n - 11, 7); // 11..138 zeros
  zeros(97); w.code(clc[2]!, 2); // 0..96 unused, 97 ('a') length 2
  zeros(138); zeros(20); w.code(clc[2]!, 2); // 98..255 unused, 256 (end) length 2
  zeros(28); w.code(clc[1]!, 2); // 257..284 unused, 285 (length 258) length 1
  w.code(clc[1]!, 2).code(clc[1]!, 2); // distance codes 0 and 1: length 1 each
  const lit = new Array(286).fill(0);
  lit[97] = 2; lit[256] = 2; lit[285] = 1;
  const lc = canonicalCodes(lit), dc = canonicalCodes([1, 1]);
  w.code(lc[97]!, 2);
  while (w.out.length < 4093) w.code(lc[285]!, 1).code(dc[0]!, 1);
  w.code(lc[256]!, 2);
  return w.bytes();
}

/** Batch oracle: python zlib raw inflate (optionally with zdict). null if python3/zlib is unavailable. */
export function pythonInflate(inputs: Uint8Array[], dict?: Uint8Array): ({ ok: true; sha: string; len: number } | { ok: false; err: string })[] | null {
  const script = `
import sys, json, zlib, hashlib
req = json.load(sys.stdin)
d = bytes.fromhex(req["dict"])
res = []
for h in req["inputs"]:
    try:
        o = zlib.decompressobj(wbits=-15, zdict=d) if d else zlib.decompressobj(wbits=-15)
        out = o.decompress(bytes.fromhex(h)) + o.flush()
        if not o.eof: res.append({"ok": False, "err": "incomplete"})
        elif o.unused_data: res.append({"ok": False, "err": "trailing"})
        else: res.append({"ok": True, "sha": hashlib.sha256(out).hexdigest(), "len": len(out)})
    except zlib.error as e:
        res.append({"ok": False, "err": str(e)})
print(json.dumps(res))
`;
  try {
    const p = Bun.spawnSync(["python3", "-I", "-c", script], {
      stdin: Buffer.from(JSON.stringify({ dict: Buffer.from(dict ?? []).toString("hex"), inputs: inputs.map((b) => Buffer.from(b).toString("hex")) })),
    });
    if (p.exitCode !== 0) return null;
    return JSON.parse(p.stdout.toString());
  } catch {
    return null;
  }
}

export function pythonDeflate(inputs: Uint8Array[], dict?: Uint8Array): Uint8Array[] | null {
  const script = `
import sys, json, zlib
req = json.load(sys.stdin)
d = bytes.fromhex(req["dict"])
res = []
for h in req["inputs"]:
    c = zlib.compressobj(level=9, wbits=-15, memLevel=9, zdict=d) if d else zlib.compressobj(level=9, wbits=-15, memLevel=9)
    res.append((c.compress(bytes.fromhex(h)) + c.flush()).hex())
print(json.dumps(res))
`;
  try {
    const p = Bun.spawnSync(["python3", "-I", "-c", script], {
      stdin: Buffer.from(JSON.stringify({ dict: Buffer.from(dict ?? []).toString("hex"), inputs: inputs.map((b) => Buffer.from(b).toString("hex")) })),
    });
    if (p.exitCode !== 0) return null;
    return (JSON.parse(p.stdout.toString()) as string[]).map((h) => new Uint8Array(Buffer.from(h, "hex")));
  } catch {
    return null;
  }
}

export const sha256hex = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
/** Messages from our inflater that are deliberate strictness beyond zlib (see README). */
export const STRICTER_THAN_ZLIB = ["non-zero padding bits"];

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

/** Fixed-Huffman literal / end-of-block / match writers. */
export function fixedLit(w: Bits, sym: number) {
  if (sym < 144) w.code(0x30 + sym, 8);
  else if (sym < 256) w.code(0x190 + sym - 144, 9);
  else if (sym < 280) w.code(sym - 256, 7);
  else w.code(0xc0 + sym - 280, 8);
  return w;
}
export function fixedMatch(w: Bits, len: number, dist: number) {
  let l = 28;
  while (LBASE[l]! > len) l--;
  if (len === 258) l = 28; else if (l === 28) l = 27;
  fixedLit(w, 257 + l).put(len - LBASE[l]!, LEXT[l]!);
  let d = 29;
  while (DBASE[d]! > dist) d--;
  w.code(d, 5).put(dist - DBASE[d]!, DEXT[d]!);
  return w;
}
