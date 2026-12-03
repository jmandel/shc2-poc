import { describe, expect, test } from "bun:test";
import { loadCorpus } from "./corpus.ts";
import { deflateRaw } from "./deflate.ts";
import { scanModule } from "./wasm-scan.ts";
import { decodeBytes, decodeWith, loadModule } from "./wasm.ts";
import {
  Bits, MAX_OUT, STRICTER_THAN_ZLIB, bombStream, canonicalCodes, checkedDecode, dynamicHeader, fuzzInput,
  platformDeflate, platformInflate, pythonDeflate, pythonInflate, rng, sha256hex, text, utf8, withFormat, type FuzzStats,
} from "./testlib.ts";

const wasmBytes = new Uint8Array(await Bun.file(new URL("./fhir-deflate.wasm", import.meta.url)).arrayBuffer());
const mod = loadModule(wasmBytes);
const raw = loadModule(await Bun.file(new URL("./inflate-raw.wasm", import.meta.url)).arrayBuffer());
const corpus = await loadCorpus();
const FUZZ_N = 20_000;
const CALL_BUDGET_MS = 250;

/** Our raw inflater (test build: no format byte, no JSON check, 256 KiB input). */
function ours(stream: Uint8Array): Uint8Array | Error {
  const r = decodeBytes(raw, stream);
  return r.status === 0 ? r.bytes : new Error(`${r.status}: ${text(r.bytes)}`);
}

/** Our inflater and zlib (DecompressionStream) must agree; ours may additionally reject non-zero padding. */
async function agree(stream: Uint8Array, label: string) {
  const a = ours(stream), b = await platformInflate(stream);
  if (a instanceof Error && !(b instanceof Error) && STRICTER_THAN_ZLIB.some((m) => a.message.includes(m))) return a;
  expect(`${label}: ${a instanceof Error ? "error" : "ok"}`).toBe(`${label}: ${b instanceof Error ? "error" : "ok"}`);
  if (!(a instanceof Error) && !(b instanceof Error)) expect(sha256hex(a)).toBe(sha256hex(b));
  return a;
}

describe("module", () => {
  test("static scan: no imports, no start, memory max <= 256 pages, no float/SIMD/threads opcodes", () => {
    const s = scanModule(wasmBytes);
    expect(s.memory.max).toBeLessThanOrEqual(256);
    expect(s.sections).not.toContain(2);
    expect(s.sections).not.toContain(8);
    expect(Object.keys(s.exports).sort()).toEqual(["memory", "shc_alloc", "shc_decode"]);
    expect(wasmBytes.length).toBeLessThanOrEqual(256 * 1024);
    expect(s.instructions).toBeGreaterThan(500);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
  });

  test("the scanner rejects what it should", () => {
    const hdr = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    const type = [0x01, 0x04, 0x01, 0x60, 0x00, 0x00]; // () -> ()
    const func = [0x03, 0x02, 0x01, 0x00];
    const mem = (flags: number, ...lim: number[]) => [0x05, 2 + lim.length, 0x01, flags, ...lim];
    const code = (...body: number[]) => [0x0a, body.length + 3, 0x01, body.length + 1, 0x00, ...body];
    const mk = (...parts: number[][]) => new Uint8Array([...hdr, ...parts.flat()]);
    expect(() => scanModule(mk(type, func, mem(1, 1, 2), code(0x0b)))).not.toThrow();
    expect(() => scanModule(mk(type, func, mem(1, 1, 2), code(0x43, 0, 0, 0, 0, 0x1a, 0x0b)))).toThrow(/floating-point/); // f32.const; drop
    expect(() => scanModule(mk(type, func, mem(1, 1, 2), code(0x42, 0, 0xb9, 0x1a, 0x0b)))).toThrow(/floating-point/); // f64.convert_i64_s
    expect(() => scanModule(mk(type, func, mem(1, 1, 2), code(0xfc, 0x00, 0x0b)))).toThrow(/0xFC/); // i32.trunc_sat_f32_s
    expect(() => scanModule(mk(type, func, mem(1, 1, 2), code(0xfd, 0x0c, 0x0b)))).toThrow(/SIMD/);
    expect(() => scanModule(mk(type, func, mem(1, 1, 2), code(0xfe, 0x03, 0x00, 0x0b)))).toThrow(/threads/);
    expect(() => scanModule(mk(type, func, mem(0, 1), code(0x0b)))).toThrow(/maximum/);
    expect(() => scanModule(mk(type, func, mem(3, 1, 2), code(0x0b)))).toThrow(/maximum/); // shared
    expect(() => scanModule(mk(type, func, mem(1, 1, 0x81, 0x02), code(0x0b)))).toThrow(/> 256/); // max 257
    expect(() => scanModule(mk(type, [0x02, 0x07, 0x01, 0x01, 0x61, 0x01, 0x62, 0x00, 0x00], func, mem(1, 1, 2), code(0x0b)))).toThrow(/imports/);
    expect(() => scanModule(mk(type, func, mem(1, 1, 2), [0x08, 0x01, 0x00], code(0x0b)))).toThrow(/start/);
    expect(() => scanModule(mk([0x01, 0x05, 0x01, 0x60, 0x01, 0x7d, 0x00], func, mem(1, 1, 2), code(0x0b)))).toThrow(/value type/); // (f32) -> ()
  });
});

describe("corpus round trips", () => {
  const py = pythonDeflate(corpus.map((f) => f.bytes));
  for (const [i, f] of corpus.entries()) {
    test(`${f.name} (${f.role})`, async () => {
      const streams: [string, Uint8Array][] = [["CompressionStream", await platformDeflate(f.bytes)], ["deflate.ts", deflateRaw(f.bytes)]];
      if (py) streams.push(["python zlib -9", py[i]!]);
      for (const [who, s] of streams) {
        const input = withFormat(s);
        if (input.length > 4096) {
          // too big for the ABI's 4,096-byte input; check the inflater via the test build instead
          expect(text(ours(s) as Uint8Array)).toBe(f.json);
          continue;
        }
        const r = decodeWith(mod, input);
        expect(`${who}: ${r.status}`).toBe(`${who}: 0`);
        expect(r.text).toBe(f.json);
      }
    });
  }
  test("a non-minified (pretty-printed) Bundle also decodes", async () => {
    const pretty = JSON.stringify(JSON.parse(corpus[2]!.json), null, 2);
    const r = decodeWith(mod, withFormat(await platformDeflate(utf8(pretty))));
    expect(r.status).toBe(0);
    expect(r.text).toBe(pretty);
  });
});

describe("inflater agrees with zlib (DecompressionStream)", () => {
  const big = (() => {
    const r = rng(7);
    const words = ["Observation", "\"code\":", "http://loinc.org", "resource:", "{", "}", ",", "status", "final"];
    let s = "";
    while (s.length < 300_000) s += r() < 0.1 ? String.fromCharCode(32 + Math.floor(r() * 90)) : words[Math.floor(r() * words.length)];
    return utf8(s);
  })();
  const random = (n: number, seed: number) => { const r = rng(seed); return Uint8Array.from({ length: n }, () => Math.floor(r() * 256)); };

  test("empty input (03 00), and a stream with only an empty stored block", async () => {
    expect([...(await platformDeflate(new Uint8Array(0)))]).toEqual([0x03, 0x00]);
    expect((ours(new Uint8Array([0x03, 0x00])) as Uint8Array).length).toBe(0);
    await agree(new Uint8Array([0x01, 0x00, 0x00, 0xff, 0xff]), "empty stored");
  });

  test("multi-block dynamic streams (CompressionStream and deflate.ts, 4 KB blocks)", async () => {
    const z = await platformDeflate(big);
    expect(z.length).toBeLessThan(256 * 1024);
    expect(text(ours(z) as Uint8Array)).toBe(text(big));
    const t = deflateRaw(big, { blockTokens: 4000 });
    expect(text(ours(t) as Uint8Array)).toBe(text(big));
    await agree(t, "deflate.ts multi-block");
  });

  test("stored blocks: incompressible data spanning several 64 KiB stored blocks", async () => {
    const d = random(150_000, 1);
    const z = await platformDeflate(d);
    expect(z.length).toBeGreaterThan(d.length); // stored
    expect(sha256hex(ours(z) as Uint8Array)).toBe(sha256hex(d));
  });

  test("stored block length complement and truncation", async () => {
    const good = new Uint8Array([0x01, 0x03, 0x00, 0xfc, 0xff, 0x61, 0x62, 0x63]);
    expect(text(await agree(good, "stored ok") as Uint8Array)).toBe("abc");
    expect(String(await agree(new Uint8Array([0x01, 0x03, 0x00, 0xfd, 0xff, 0x61, 0x62, 0x63]), "bad nlen"))).toMatch(/stored block lengths/);
    expect(String(await agree(new Uint8Array([0x01, 0x04, 0x00, 0xfb, 0xff, 0x61, 0x62, 0x63]), "short stored"))).toMatch(/truncated/);
  });

  test("maximum-distance matches (32768) and the window boundary", async () => {
    const block = random(32768, 2);
    const d = new Uint8Array(32768 * 2 + 100);
    d.set(block); d.set(block, 32768); d.set(block.subarray(0, 100), 65536);
    const t = deflateRaw(d); // deflate.ts uses the full 32 KiB window (zlib stops at 32506)
    expect(t.length).toBeLessThan(34_000);
    expect(sha256hex(await agree(t, "dist 32768") as Uint8Array)).toBe(sha256hex(d));
    // hand-built: 'a', then fixed-code match length 3, distance 32768 into a too-short history
    const w = new Bits().put(1, 1).put(1, 2);
    w.code(0x30 + 0x61, 8); // literal 'a' (fixed code 00110000 + value)
    w.code(1, 7); // length symbol 257 (3)
    w.code(29, 5).put(8191, 13); // distance code 29: 24577 + 8191 = 32768
    w.code(0, 7); // end of block
    expect(String(await agree(w.bytes(), "too far"))).toMatch(/too far back/);
  });

  test("invalid distance codes 30 and 31 (fixed block)", async () => {
    for (const dc of [30, 31]) {
      const w = new Bits().put(1, 1).put(1, 2).code(0x30 + 0x61, 8).code(1, 7).code(dc, 5).code(0, 7);
      expect(String(await agree(w.bytes(), `dist ${dc}`))).toMatch(/invalid distance code/);
    }
  });

  test("invalid literal/length codes 286 and 287 (fixed block)", async () => {
    for (const sym of [286, 287]) {
      const w = new Bits().put(1, 1).put(1, 2).code(0xc0 + (sym - 280), 8).code(0, 7);
      expect(String(await agree(w.bytes(), `lit ${sym}`))).toMatch(/literal\/length/);
    }
  });

  test("invalid block type 3", async () => {
    expect(String(await agree(new Bits().put(1, 1).put(3, 2).bytes(), "type 3"))).toMatch(/block type/);
  });

  // Dynamic-block Huffman sets. lit has 286 entries, dist 30 (or fewer).
  const litWith = (lens: Record<number, number>) => { const l = new Array(257).fill(0); for (const [s, n] of Object.entries(lens)) l[+s] = n; return l; };
  const body = (w: Bits, h: { lc: number[]; dc: number[]; lit: number[]; dist: number[] }, syms: number[]) => {
    for (const s of syms) w.code(h.lc[s]!, h.lit[s]!);
    return w.bytes();
  };

  test("complete dynamic code decodes", async () => {
    const w = new Bits();
    const h = dynamicHeader(w, true, litWith({ 97: 1, 256: 1 }), [0]);
    expect(text(await agree(body(w, h, [97, 97, 256]), "complete") as Uint8Array)).toBe("aa");
  });

  test("over-subscribed literal/length set is rejected", async () => {
    const w = new Bits();
    const h = dynamicHeader(w, true, litWith({ 97: 1, 98: 1, 256: 1 }), [1, 1]);
    expect(String(await agree(body(w, h, [256]), "over-subscribed lit"))).toMatch(/literal\/lengths set/);
  });

  test("incomplete literal/length set (more than one code) is rejected", async () => {
    const w = new Bits();
    const h = dynamicHeader(w, true, litWith({ 97: 2, 256: 2 }), [1, 1]);
    expect(String(await agree(body(w, h, [256]), "incomplete lit"))).toMatch(/literal\/lengths set/);
  });

  test("a single length-1 literal/length code (end-of-block only) is accepted, as zlib does", async () => {
    const w = new Bits();
    const h = dynamicHeader(w, true, litWith({ 256: 1 }), [1, 1]);
    expect((await agree(body(w, h, [256]), "single code") as Uint8Array).length).toBe(0);
  });

  test("missing end-of-block code is rejected", async () => {
    const w = new Bits();
    dynamicHeader(w, true, litWith({ 97: 1, 98: 1 }), [1, 1]);
    expect(String(await agree(w.bytes(), "no EOB"))).toMatch(/end-of-block/);
  });

  test("over-subscribed and incomplete distance sets", async () => {
    let w = new Bits();
    let h = dynamicHeader(w, true, litWith({ 97: 1, 256: 1 }), [1, 1, 1]);
    expect(String(await agree(body(w, h, [256]), "over dist"))).toMatch(/distances set/);
    w = new Bits();
    h = dynamicHeader(w, true, litWith({ 97: 1, 256: 1 }), [2, 2, 0]);
    expect(String(await agree(body(w, h, [256]), "incomplete dist"))).toMatch(/distances set/);
    // single length-1 distance code and all-zero distance code: both accepted while unused
    w = new Bits();
    h = dynamicHeader(w, true, litWith({ 97: 1, 256: 1 }), [0, 1]);
    expect(text(await agree(body(w, h, [97, 256]), "single dist") as Uint8Array)).toBe("a");
    w = new Bits();
    h = dynamicHeader(w, true, litWith({ 97: 1, 256: 1 }), [0]);
    expect(text(await agree(body(w, h, [97, 256]), "zero dist") as Uint8Array)).toBe("a");
  });

  test("using an all-zero distance code is rejected", async () => {
    const lit = new Array(258).fill(0);
    lit[97] = 1; lit[256] = 2; lit[257] = 2;
    const w = new Bits();
    const h = dynamicHeader(w, true, lit, [0]);
    w.code(h.lc[97]!, 1).code(h.lc[257]!, 2).put(0, 16);
    expect(String(await agree(w.bytes(), "use empty dist"))).toMatch(/invalid/);
  });

  test("over-subscribed and incomplete code-length codes are rejected", async () => {
    let cl = new Array(19).fill(1); // 19 codes of length 1
    let w = new Bits();
    dynamicHeader(w, true, litWith({ 97: 1, 256: 1 }), [1, 1], cl);
    expect(String(await agree(w.bytes(), "over cl"))).toMatch(/code lengths set/);
    cl = new Array(19).fill(0); cl[1] = 2; cl[0] = 2; // incomplete
    w = new Bits();
    dynamicHeader(w, true, litWith({ 97: 1, 256: 1 }), [1, 1], cl);
    expect(String(await agree(w.bytes(), "incomplete cl"))).toMatch(/code lengths set/);
  });

  test("too many length or distance symbols (HLIT 287, HDIST 31)", async () => {
    expect(String(await agree(new Bits().put(1, 1).put(2, 2).put(30, 5).put(0, 5).put(15, 4).bytes(), "hlit"))).toMatch(/too many/);
    expect(String(await agree(new Bits().put(1, 1).put(2, 2).put(0, 5).put(30, 5).put(15, 4).bytes(), "hdist"))).toMatch(/too many/);
  });

  test("repeat code 16 with no previous length, and repeats past the end", async () => {
    const cl = new Array(19).fill(0); cl[16] = 1; cl[0] = 1;
    const clc = canonicalCodes(cl);
    let w = new Bits().put(1, 1).put(2, 2).put(0, 5).put(0, 5).put(15, 4);
    const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    for (const i of ORDER) w.put(cl[i]!, 3);
    w.code(clc[16]!, 1).put(0, 2);
    expect(String(await agree(w.bytes(), "rep16 first"))).toMatch(/repeat/);
    const cl2 = new Array(19).fill(0); cl2[18] = 1; cl2[1] = 1;
    const c2 = canonicalCodes(cl2);
    w = new Bits().put(1, 1).put(2, 2).put(0, 5).put(0, 5).put(15, 4);
    for (const i of ORDER) w.put(cl2[i]!, 3);
    w.code(c2[18]!, 1).put(127, 7).code(c2[18]!, 1).put(127, 7).code(c2[18]!, 1).put(127, 7); // 3 x 138 > 258
    expect(String(await agree(w.bytes(), "rep overflow"))).toMatch(/repeat/);
  });

  test("every proper prefix of a compressed Bundle is rejected (truncation)", async () => {
    const z = await platformDeflate(corpus[2]!.bytes);
    for (let n = 0; n < z.length; n++) {
      const a = ours(z.subarray(0, n));
      expect(a instanceof Error).toBe(true);
    }
    for (const n of [0, 1, 5, 50, z.length - 1]) await agree(z.subarray(0, n), `prefix ${n}`);
  });

  test("a non-final last block is truncation", async () => {
    // stored, BFINAL=0, then nothing
    expect(String(await agree(new Uint8Array([0x00, 0x00, 0x00, 0xff, 0xff]), "nonfinal"))).toMatch(/truncated/);
  });

  test("mutated streams: same accept/reject and output as zlib (3,000 cases)", async () => {
    const r = rng(99);
    const seeds = await Promise.all(corpus.slice(0, 5).map((f) => platformDeflate(f.bytes)));
    let stricter = 0, accepted = 0;
    for (let i = 0; i < 3000; i++) {
      const m = fuzzInput(r, seeds);
      const a = await agree(m, `mutant ${i} ${Buffer.from(m).toString("hex").slice(0, 80)}`);
      if (a instanceof Error && STRICTER_THAN_ZLIB.some((s) => a.message.includes(s))) stricter++;
      if (!(a instanceof Error)) accepted++;
    }
    console.log(`mutants vs DecompressionStream: ${accepted} accepted by both, ${stricter} rejected only by us (padding)`);
  }, 120_000);
});

describe("format rules", () => {
  test("format byte, empty input, trailing bytes, padding bits", async () => {
    const z = await platformDeflate(corpus[2]!.bytes);
    expect(decodeWith(mod, new Uint8Array(0)).status).toBe(1);
    expect(decodeWith(mod, new Uint8Array([0x02, ...z])).status).toBe(2);
    expect(decodeWith(mod, new Uint8Array([0x00, ...z])).status).toBe(2);
    expect(decodeWith(mod, withFormat(z)).status).toBe(0);
    const trailing = decodeWith(mod, withFormat(new Uint8Array([...z, 0x00])));
    expect([trailing.status, trailing.text]).toEqual([1, "bytes after the final block"]);
    // set a padding bit after the final block (the last byte has unused high bits here)
    const fixedEnd = new Bits().put(1, 1).put(1, 2).code(0, 7).bytes(); // empty fixed block: 10 bits
    expect(fixedEnd.length).toBe(2);
    const padded = Uint8Array.from(fixedEnd); padded[1]! |= 0x80;
    expect(ours(fixedEnd)).toBeInstanceOf(Uint8Array);
    expect(String(ours(padded))).toMatch(/padding/);
    expect(await platformInflate(padded)).toBeInstanceOf(Uint8Array); // zlib accepts it
  });

  test("a stored block whose pre-LEN padding bits are not zero is rejected", () => {
    // BFINAL=1, BTYPE=00 occupy 3 bits; set bit 4 of the first byte
    expect(String(ours(new Uint8Array([0x01 | 0x10, 0x00, 0x00, 0xff, 0xff])))).toMatch(/padding/);
  });

  test("output must be a JSON Bundle", async () => {
    const dec = async (s: string) => { const r = decodeWith(mod, withFormat(await platformDeflate(utf8(s)))); return [r.status, r.text]; };
    expect(await dec(`{"resourceType":"Bundle","entry":[]}`)).toEqual([0, `{"resourceType":"Bundle","entry":[]}`]);
    expect((await dec(`{"resource\\u0054ype":"Bun\\u0064le","entry":[]}`))[0]).toBe(0);
    expect((await dec(`{"resourceType":"Patient","entry":[]}`))[0]).toBe(1);
    expect((await dec(`{"resourceType":"Bundle"}`))[0]).toBe(1);
    expect((await dec(`{"resourceType":"Bundle","entry":{}}`))[0]).toBe(1);
    expect((await dec(`{"resourceType":"Bundle","entry":[],"resourceType":"Patient"}`))[0]).toBe(1); // last duplicate wins, as in JSON.parse
    expect((await dec(`{"resourceType":"Bundle","entry":[],"entry":null}`))[0]).toBe(1);
    expect((await dec(`{"x":{"resourceType":"Bundle","entry":[]}}`))[0]).toBe(1);
    expect((await dec(`[{"resourceType":"Bundle","entry":[]}]`))[0]).toBe(1);
    expect((await dec(`{"resourceType":"Bundle","entry":[]} x`))[0]).toBe(1);
    expect((await dec(`{"resourceType":"Bundle","entry":[` + "[".repeat(600) + "]".repeat(600) + "]}"))[0]).toBe(3);
    expect((await dec(`{"resourceType":"Bundle","entry":[` + "[".repeat(500) + "]".repeat(500) + "]}"))[0]).toBe(0);
    const bad = withFormat(await platformDeflate(new Uint8Array([...utf8(`{"resourceType":"Bundle","entry":["`), 0xc0, 0x80, ...utf8(`"]}`)])));
    expect(decodeBytes(mod, bad).status).toBe(1); // overlong UTF-8
  });

  test("JSON validator agrees with JSON.parse on tricky documents", async () => {
    const pre = `{"resourceType":"Bundle","entry":[`, post = `]}`;
    const cases = [
      `0`, `-0`, `01`, `1.`, `.5`, `1e5`, `1E+5`, `1e`, `-`, `--1`, `1.5e-3`, `true`, `tru`, `null`, `nul`, `[]`, `[,]`, `[1,]`, `{}`, `{"a":1,}`,
      `{"a" 1}`, `{a:1}`, `"\\u00e9"`, `"\\ud800"`, `"\\x"`, `"\\u12"`, `"a\\/b"`, `"tab\there"`, `"é"`, `"😀"`, `{"a":[{"b":{}}]}`, ` 1 `, `"\\"`,
    ];
    for (const c of cases) {
      const doc = pre + c + post;
      let parses = true;
      try { JSON.parse(doc); } catch { parses = false; }
      const r = decodeBytes(mod, withFormat(await platformDeflate(utf8(doc))));
      expect(`${c} -> ${r.status === 0}`).toBe(`${c} -> ${parses}`);
    }
  });
});

describe("limits", () => {
  test("decompression bomb: 4,095 input bytes that would inflate past 4 MiB return LIMIT quickly", async () => {
    const s = bombStream();
    const zl = await platformInflate(s);
    expect(zl instanceof Error ? 0 : zl.length).toBeGreaterThan(MAX_OUT); // zlib confirms what it expands to
    const t0 = performance.now();
    const r = decodeWith(mod, withFormat(s));
    const ms = performance.now() - t0;
    expect(withFormat(s).length).toBeLessThanOrEqual(4096);
    expect([r.status, r.text]).toEqual([3, "output would exceed 4 MiB"]);
    expect(ms).toBeLessThan(500);
    expect(r.memoryBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
    console.log(`bomb: ${s.length + 1} bytes -> LIMIT in ${ms.toFixed(1)} ms, memory ${r.memoryBytes} bytes`);
  });

  test("output of exactly 4 MiB is accepted; one byte more is LIMIT", async () => {
    // DEFLATE's best ratio is 1032:1 (a 258-byte match per 2 bits), so no 4,096-byte input can carry a
    // 4 MiB Bundle; the boundary is checked on the raw test build (same cap, 256 KiB input allowed),
    // plus a full-ABI check that a ~4 MiB valid Bundle carried in more than 4,096 bytes would decode.
    const head = `{"resourceType":"Bundle","entry":[],"x":"`, tail = `"}`;
    const mk = (n: number) => utf8(head + "a".repeat(n - head.length - tail.length) + tail);
    const exact = await platformDeflate(mk(MAX_OUT)), over = await platformDeflate(mk(MAX_OUT + 1));
    const a = decodeBytes(raw, exact), b = decodeBytes(raw, over);
    expect([a.status, a.bytes.length]).toEqual([0, MAX_OUT]);
    expect([b.status, text(b.bytes)]).toEqual([3, "output would exceed 4 MiB"]);
    expect(exact.length + 1).toBeGreaterThan(4096);
  });

  test("shc_alloc refuses more than 4,096 bytes and out-of-range pointers are MALFORMED", () => {
    const inst = new WebAssembly.Instance(mod, {});
    const { shc_alloc, shc_decode, memory } = inst.exports as any;
    expect(shc_alloc(4097)).toBe(0);
    expect(shc_alloc(-1)).toBe(0);
    expect(shc_alloc(4096)).not.toBe(0);
    for (const [p, l] of [[memory.buffer.byteLength - 2, 10], [0x7fffffff, 1], [0, 5000], [16, -1]]) {
      const rec = shc_decode(p, l) >>> 0;
      expect(new DataView(memory.buffer).getInt32(rec, true)).toBe(1);
    }
  });
});

describe("fuzz", () => {
  test(`${FUZZ_N.toLocaleString()} random and mutated inputs: no trap, no success without a JSON Bundle, memory <= 16 MiB, <= ${CALL_BUDGET_MS} ms per call`, async () => {
    const seeds = [
      ...(await Promise.all(corpus.filter((f) => f.bytes.length < 12_000).map(async (f) => withFormat(await platformDeflate(f.bytes))))),
      withFormat(bombStream()),
      withFormat(new Uint8Array([0x01, 0x00, 0x00, 0xff, 0xff])),
    ].filter((s) => s.length <= 4096);
    const stats: FuzzStats = { calls: 0, ok: 0, byStatus: {}, maxMs: 0, maxMem: 0 };
    const r = rng(12345);
    for (let i = 0; i < FUZZ_N; i++) checkedDecode(mod, fuzzInput(r, seeds), CALL_BUDGET_MS, stats);
    console.log(`fuzz fhir-deflate: ${JSON.stringify(stats)}`);
    expect(stats.calls).toBe(FUZZ_N);
  }, 300_000);
});

describe("python zlib (if available) as a second oracle", () => {
  test("mutated streams: zlib.decompressobj(wbits=-15) agrees (2,000 cases)", async () => {
    const r = rng(4242);
    const seeds = await Promise.all(corpus.slice(0, 5).map((f) => platformDeflate(f.bytes)));
    const inputs = Array.from({ length: 2000 }, () => fuzzInput(r, seeds));
    const py = pythonInflate(inputs);
    if (!py) { console.log("python3 zlib unavailable: skipped"); return; }
    inputs.forEach((m, i) => {
      const a = ours(m), b = py[i]!;
      if (a instanceof Error && b.ok && STRICTER_THAN_ZLIB.some((s) => a.message.includes(s))) return;
      expect(`${i}: ${a instanceof Error ? "error" : "ok"}`).toBe(`${i}: ${b.ok ? "ok" : "error"}`);
      if (!(a instanceof Error) && b.ok) expect(sha256hex(a)).toBe(b.sha);
    });
  });
});
