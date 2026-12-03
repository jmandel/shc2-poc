import { describe, expect, test } from "bun:test";
import { loadCorpus } from "../fhir-deflate/corpus.ts";
import { deflateRaw } from "../fhir-deflate/deflate.ts";
import { scanModule } from "../fhir-deflate/wasm-scan.ts";
import { decodeBytes, decodeWith, loadModule } from "../fhir-deflate/wasm.ts";
import {
  Bits, STRICTER_THAN_ZLIB, bombStream, checkedDecode, fixedLit, fixedMatch, fuzzInput, platformDeflate,
  pythonDeflate, pythonInflate, rng, sha256hex, text, utf8, withFormat, type FuzzStats,
} from "../fhir-deflate/testlib.ts";
import { buildDictionary } from "./build-dict.ts";

const wasmBytes = new Uint8Array(await Bun.file(new URL("./fhir-deflate-dict.wasm", import.meta.url)).arrayBuffer());
const mod = loadModule(wasmBytes);
const raw = loadModule(await Bun.file(new URL("./inflate-raw-dict.wasm", import.meta.url)).arrayBuffer());
const plain = loadModule(await Bun.file(new URL("../fhir-deflate/fhir-deflate.wasm", import.meta.url)).arrayBuffer());
const dict = new Uint8Array(await Bun.file(new URL("./dict.bin", import.meta.url)).arrayBuffer());
const corpus = await loadCorpus();
const FUZZ_N = 20_000;
const CALL_BUDGET_MS = 250;

function ours(stream: Uint8Array): Uint8Array | Error {
  const r = decodeBytes(raw, stream);
  return r.status === 0 ? r.bytes : new Error(`${r.status}: ${text(r.bytes)}`);
}

describe("module and dictionary", () => {
  test("static scan: no imports, no start, memory max <= 256 pages, no float/SIMD/threads opcodes", () => {
    const s = scanModule(wasmBytes);
    expect(s.memory.max).toBeLessThanOrEqual(256);
    expect(Object.keys(s.exports).sort()).toEqual(["memory", "shc_alloc", "shc_decode"]);
    expect(wasmBytes.length).toBeLessThanOrEqual(256 * 1024);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
  });

  test("dict.bin is reproducible from the training files alone", () => {
    const train = corpus.filter((f) => f.role === "train").map((f) => f.json);
    expect(Buffer.from(buildDictionary(train, 4096).dict).equals(Buffer.from(dict))).toBe(true);
    expect(dict.length).toBeLessThanOrEqual(4096);
  });

  test("the module's window holds exactly dict.bin (copied out by matches at distance = dict length)", () => {
    const w = new Bits().put(1, 1).put(1, 2);
    for (let left = dict.length; left > 0;) {
      const n = left >= 261 ? 258 : left >= 3 && left <= 258 ? left : left - 3; // keep the tail >= 3
      fixedMatch(w, n, dict.length);
      left -= n;
    }
    fixedLit(w, 256);
    const out = ours(w.bytes());
    expect(out instanceof Error ? out.message : Buffer.from(out).equals(Buffer.from(dict))).toBe(true);
  });

  test("distance reaching exactly the first dictionary byte is valid; one further is not", () => {
    const at = (dist: number) => fixedLit(fixedMatch(new Bits().put(1, 1).put(1, 2), 3, dist), 256).bytes();
    expect(text(ours(at(dict.length)) as Uint8Array)).toBe(text(dict.subarray(0, 3)));
    expect(String(ours(at(dict.length + 1)))).toMatch(/too far back/);
    const py = pythonInflate([at(dict.length), at(dict.length + 1)], dict);
    if (py) expect(py.map((r) => r.ok)).toEqual([true, false]);
  });
});

describe("corpus round trips", () => {
  const py = pythonDeflate(corpus.map((f) => f.bytes), dict);
  for (const [i, f] of corpus.entries()) {
    test(`${f.name} (${f.role})`, async () => {
      const streams: [string, Uint8Array][] = [
        ["deflate.ts + dict", deflateRaw(f.bytes, { dict })],
        ["CompressionStream (no dict)", await platformDeflate(f.bytes)],
      ];
      if (py) streams.push(["python zlib -9 zdict", py[i]!]);
      for (const [who, s] of streams) {
        const input = withFormat(s);
        if (input.length > 4096) {
          expect(text(ours(s) as Uint8Array)).toBe(f.json);
          continue;
        }
        const r = decodeWith(mod, input);
        expect(`${who}: ${r.status}`).toBe(`${who}: 0`);
        expect(r.text).toBe(f.json);
      }
      // a dictionary stream is not a valid plain-codec payload (it refers back into the window)
      const d = withFormat(deflateRaw(f.bytes, { dict }));
      if (d.length <= 4096) expect(decodeBytes(plain, d).status).not.toBe(0);
    });
  }
});

describe("python zlib with zdict as oracle (if available)", () => {
  test("mutated dictionary streams: same accept/reject and output (3,000 cases)", () => {
    const r = rng(777);
    const seeds = corpus.filter((f) => f.bytes.length < 12_000).map((f) => deflateRaw(f.bytes, { dict }));
    const inputs = Array.from({ length: 3000 }, () => fuzzInput(r, seeds));
    const py = pythonInflate(inputs, dict);
    if (!py) { console.log("python3 zlib unavailable: skipped"); return; }
    let both = 0, stricter = 0;
    inputs.forEach((m, i) => {
      const a = ours(m), b = py[i]!;
      if (a instanceof Error && b.ok && STRICTER_THAN_ZLIB.some((s) => a.message.includes(s))) { stricter++; return; }
      expect(`${i}: ${a instanceof Error ? "error" : "ok"}`).toBe(`${i}: ${b.ok ? "ok" : "error"}`);
      if (!(a instanceof Error) && b.ok) { expect(sha256hex(a)).toBe(b.sha); both++; }
    });
    console.log(`mutants vs python zlib+zdict: ${both} accepted by both, ${stricter} rejected only by us (padding)`);
  });
});

describe("limits and fuzz", () => {
  test("decompression bomb returns LIMIT quickly", () => {
    const t0 = performance.now();
    const r = decodeWith(mod, withFormat(bombStream()));
    const ms = performance.now() - t0;
    expect([r.status, r.text]).toEqual([3, "output would exceed 4 MiB"]);
    expect(ms).toBeLessThan(500);
    console.log(`bomb (dict codec): LIMIT in ${ms.toFixed(1)} ms`);
  });

  test("format byte and trailing bytes", () => {
    const s = deflateRaw(corpus[2]!.bytes, { dict });
    expect(decodeWith(mod, new Uint8Array([0x02, ...s])).status).toBe(2);
    expect(decodeWith(mod, withFormat(new Uint8Array([...s, 0]))).status).toBe(1);
    expect(decodeWith(mod, new Uint8Array(0)).status).toBe(1);
    expect(decodeWith(mod, withFormat(deflateRaw(utf8(`{"resourceType":"Patient"}`), { dict }))).status).toBe(1);
  });

  test(`${FUZZ_N.toLocaleString()} random and mutated inputs: no trap, no success without a JSON Bundle, memory <= 16 MiB, <= ${CALL_BUDGET_MS} ms per call`, () => {
    const seeds = [
      ...corpus.map((f) => withFormat(deflateRaw(f.bytes, { dict }))),
      withFormat(bombStream()),
    ].filter((s) => s.length <= 4096);
    const stats: FuzzStats = { calls: 0, ok: 0, byStatus: {}, maxMs: 0, maxMem: 0 };
    const r = rng(54321);
    for (let i = 0; i < FUZZ_N; i++) checkedDecode(mod, fuzzInput(r, seeds), CALL_BUDGET_MS, stats);
    console.log(`fuzz fhir-deflate-dict: ${JSON.stringify(stats)}`);
    expect(stats.calls).toBe(FUZZ_N);
  }, 300_000);
});
