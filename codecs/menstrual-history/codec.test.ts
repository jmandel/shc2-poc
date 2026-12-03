import { describe, expect, test } from "bun:test";
import { buildBundle, encode, fromBundle, normalize, SYMPTOMS, dateOf, dayIndex, type MenstrualHistory, type Severity } from "./encoder.ts";
import { EXAMPLE, SAMPLES, generate, rng } from "./sample.ts";
import { decodeWith, loadModule } from "./wasm.ts";
import { auditWasm } from "./wasm-audit.ts";

const wasmBytes = new Uint8Array(await Bun.file(new URL("./menstrual-history.wasm", import.meta.url)).arrayBuffer());
const mod = loadModule(wasmBytes);
const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const MEM_LIMIT = 16 * 1024 * 1024;
const CALL_BUDGET_MS = 50;

function checkAccepted(input: Uint8Array, text: string) {
  const bundle = JSON.parse(text);
  expect(bundle.resourceType).toBe("Bundle");
  expect(bundle.type).toBe("collection");
  expect(Array.isArray(bundle.entry)).toBe(true);
  bundle.entry.forEach((e: any, i: number) => {
    expect(e.fullUrl).toBe(`resource:${i}`);
    expect(e.resource.resourceType).toBe(i === 0 ? "Patient" : "Observation");
    if (i > 0) expect(e.resource.subject.reference).toBe("resource:0");
  });
  // canonical: bytes -> Bundle -> model -> bytes is the identity
  const model = fromBundle(bundle);
  expect(Buffer.from(encode(model)).toString("hex")).toBe(Buffer.from(input).toString("hex"));
  // and the decoder agrees byte-for-byte with the independent TS Bundle builder
  expect(text).toBe(JSON.stringify(buildBundle(model)));
}

describe("samples", () => {
  for (const [name, h] of Object.entries(SAMPLES)) {
    test(name, () => {
      const bytes = encode(h);
      const r = decodeWith(mod, bytes);
      if (r.status !== 0) throw new Error(r.text);
      expect(r.text).toBe(JSON.stringify(buildBundle(h)));
      checkAccepted(bytes, r.text);
      expect(fromBundle(JSON.parse(r.text))).toEqual(normalize(h));
    });
  }
});

describe("static audit of the .wasm (ABI v0.1)", () => {
  test("no imports, no start, memory max <= 256 pages, no float/SIMD/threads/ref-types opcodes", () => {
    const a = auditWasm(wasmBytes);
    expect(a.violations).toEqual([]);
    expect(a.sections).not.toContain(8);
    expect(a.memoryMaxPages).toBeLessThanOrEqual(256);
    expect(a.functionCount).toBeGreaterThan(0);
    expect(a.instructionCount).toBeGreaterThan(1000);
    expect(wasmBytes.length).toBeLessThanOrEqual(256 * 1024);
  });

  test("the auditor catches violations (hand-built modules)", () => {
    // (module (memory 1) (func (drop (f64.const 0))))  -- no max, float const
    const floaty = Uint8Array.of(
      0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
      1, 4, 1, 0x60, 0, 0, // type: () -> ()
      3, 2, 1, 0, // func 0 : type 0
      5, 3, 1, 0, 1, // memory min 1, no max
      10, 14, 1, 12, 0, 0x44, 0, 0, 0, 0, 0, 0, 0, 0, 0x1a, 0x0b, // body
    );
    const v = auditWasm(floaty).violations.join("\n");
    expect(v).toContain("f64.const");
    expect(v).toContain("no declared maximum");
    // import + start + SIMD prefix + memory max 300
    const other = Uint8Array.of(
      0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
      1, 4, 1, 0x60, 0, 0,
      2, 7, 1, 1, 0x61, 1, 0x62, 0, 0, // import "a" "b" func type 0
      3, 2, 1, 0,
      5, 5, 1, 1, 1, 0xac, 0x02, // memory min 1 max 300
      8, 1, 0, // start func 0
      10, 7, 1, 5, 0, 0xfd, 0x0c, 0x00, 0x0b, // body with SIMD prefix
    );
    const w = auditWasm(other).violations.join("\n");
    for (const s of ["import section has 1", "start section", "300 pages", "SIMD"]) expect(w).toContain(s);
  });
});

describe("FORMAT.md worked example", () => {
  test("encodes to the documented bytes and decodes", () => {
    const bytes = encode(EXAMPLE);
    expect(Buffer.from(bytes).toString("hex")).toBe("0123ac1d206625b2b705d9c8236d2b7f");
    const r = decodeWith(mod, bytes);
    expect(r.status).toBe(0);
    checkAccepted(bytes, r.text);
    expect(JSON.parse(r.text).entry.length).toBe(18);
  });
});

describe("edge cases", () => {
  const cases: Record<string, MenstrualHistory> = {
    "one day": { startDate: "2000-01-01", endDate: "2000-01-01", untracked: [], days: [{ date: "2000-01-01", flow: "heavy" }] },
    "all untracked": { startDate: "2025-01-01", endDate: "2025-12-31", untracked: [{ start: "2025-01-01", end: "2025-12-31" }], days: [] },
    "max range, last start day": {
      startDate: dateOf(0xffff),
      endDate: dateOf(0xffff + 511),
      untracked: [],
      days: [{ date: dateOf(0xffff + 511), flow: "light", symptoms: { acne: 3 } }],
    },
    "leap day": { startDate: "2024-02-28", endDate: "2024-03-01", untracked: [], days: [{ date: "2024-02-29", flow: "spotting" }] },
    "period touching both ends": {
      startDate: "2025-01-01",
      endDate: "2025-01-05",
      untracked: [],
      days: ["01", "02", "03", "04", "05"].map((d) => ({ date: `2025-01-${d}`, flow: "medium" as const })),
    },
  };
  test("worst case output: 512 days, every day heavy with all 8 symptoms severe", () => {
    const start = dayIndex("2025-01-01");
    const h: MenstrualHistory = {
      startDate: "2025-01-01",
      endDate: dateOf(start + 511),
      untracked: [],
      days: Array.from({ length: 512 }, (_, d) => ({
        date: dateOf(start + d),
        flow: "heavy" as const,
        symptoms: Object.fromEntries(SYMPTOMS.map((s) => [s, 3 as Severity])),
      })),
    };
    const bytes = encode(h);
    const t0 = performance.now();
    const r = decodeWith(mod, bytes);
    const ms = performance.now() - t0;
    if (r.status !== 0) throw new Error(r.text);
    checkAccepted(bytes, r.text);
    console.log(`worst case: ${bytes.length} B in, ${r.text.length} B out, ${(r.memoryBytes / 1024) | 0} KiB memory, ${ms.toFixed(1)} ms`);
    expect(r.memoryBytes).toBeLessThanOrEqual(MEM_LIMIT);
  });

  for (const [name, h] of Object.entries(cases))
    test(name, () => {
      const bytes = encode(h);
      const r = decodeWith(mod, bytes);
      if (r.status !== 0) throw new Error(r.text);
      checkAccepted(bytes, r.text);
    });

  test("encoder rejects invalid models", () => {
    expect(() => encode({ startDate: "2025-01-01", endDate: "2026-06-01", untracked: [], days: [] })).toThrow();
    expect(() => encode({ startDate: "1999-12-31", endDate: "2000-01-01", untracked: [], days: [] })).toThrow();
    expect(() =>
      encode({ startDate: "2025-01-01", endDate: "2025-01-10", untracked: [{ start: "2025-01-02", end: "2025-01-03" }], days: [{ date: "2025-01-02", flow: "light" }] }),
    ).toThrow();
  });

  test("status codes: UNSUPPORTED for other versions, MALFORMED for bad encodings", () => {
    const good = encode(SAMPLES.regular);
    for (const v of [0, 2, 0xff]) expect(decodeWith(mod, Uint8Array.of(v, ...good.subarray(1))).status).toBe(ST.UNSUPPORTED);
    expect(decodeWith(mod, Uint8Array.of(2)).status).toBe(ST.UNSUPPORTED);
    expect(decodeWith(mod, new Uint8Array(0)).status).toBe(ST.MALFORMED);
    expect(decodeWith(mod, Uint8Array.of(1)).status).toBe(ST.MALFORMED); // truncated
    expect(decodeWith(mod, Uint8Array.of(...good, 0)).status).toBe(ST.MALFORMED); // trailing byte
    const p = Uint8Array.from(encode(SAMPLES.empty)); // 1 + 35 bits -> 5 padding bits
    p[p.length - 1] |= 1;
    expect(decodeWith(mod, p).status).toBe(ST.MALFORMED);
  });

  test("ABI input limit: shc_alloc(4096) ok, shc_alloc(4097) = 0, decode of > 4096 bytes = LIMIT", () => {
    const inst = new WebAssembly.Instance(mod, {});
    const { memory, shc_alloc, shc_decode } = inst.exports as any;
    expect(shc_alloc(4097)).toBe(0);
    expect(shc_alloc(-1)).toBe(0);
    const ptr = shc_alloc(4096);
    expect(ptr).not.toBe(0);
    const rec = shc_decode(ptr, 4097) >>> 0;
    expect(new DataView(memory.buffer).getInt32(rec, true)).toBe(ST.LIMIT);
  });

  test("adversarial dense input (largest encoding found, ~3.7 KB) decodes within limits", () => {
    // Two periods at days 0 and 511 make every anchored prediction ~500 days off,
    // and every other day carries spotting plus all 8 symptoms with shifting severities.
    const s0 = dayIndex("2025-01-01");
    const days = Array.from({ length: 512 }, (_, d) => {
      const log: any = { date: dateOf(s0 + d) };
      if (d === 0 || d === 511) log.flow = "heavy";
      else if (d % 2 === 1 && d < 511) {
        log.symptoms = Object.fromEntries(SYMPTOMS.map((s, i) => [s, ((d + i) % 3) + 1]));
        if (d !== 510) log.flow = "spotting";
      }
      return log;
    });
    const bytes = encode({ startDate: "2025-01-01", endDate: dateOf(s0 + 511), untracked: [], days });
    expect(bytes.length).toBeGreaterThan(3500);
    expect(bytes.length).toBeLessThanOrEqual(4096);
    const r = decodeWith(mod, bytes);
    expect(r.status).toBe(ST.OK);
    checkAccepted(bytes, r.text);
    expect(r.memoryBytes).toBeLessThanOrEqual(MEM_LIMIT);
  });
});

// ------------------------------------------------------------------ fuzz

function randomModel(seed: number): MenstrualHistory {
  const r = rng(seed);
  const days = r.chance(0.1) ? r.int(1, 512) : r.int(300, 400);
  const startDate = dateOf(r.int(0, 0xffff));
  const kind = r.int(0, 2);
  if (kind < 2) {
    const untracked: [number, number][] = [];
    if (r.chance(0.5)) {
      const a = r.int(0, days - 1);
      untracked.push([a, Math.min(days - 1, a + r.int(0, 80))]);
    }
    return generate({
      seed,
      startDate,
      days,
      cycle: (q) => q.int(20, 50),
      periodLen: (q) => q.int(1, 9),
      heavy: r.chance(0.3),
      spottingPerCycle: r.next(),
      preSpotting: r.next(),
      symptoms: (["none", "some", "heavy"] as const)[r.int(0, 2)],
      untracked,
      firstPeriodOffset: r.int(0, 40),
    });
  }
  // unstructured noise model
  const start = dayIndex(startDate);
  const tracked = Array.from({ length: days }, () => !r.chance(0.1));
  const untracked = [];
  for (let d = 0; d < days; d++) if (!tracked[d]) untracked.push({ start: dateOf(start + d), end: dateOf(start + d) });
  const logs = [];
  for (let d = 0; d < days; d++) {
    if (!tracked[d] || !r.chance(0.3)) continue;
    const log: any = { date: dateOf(start + d) };
    if (r.chance(0.6)) log.flow = (["spotting", "light", "medium", "heavy"] as const)[r.int(0, 3)];
    for (const s of SYMPTOMS) if (r.chance(0.1)) (log.symptoms ??= {})[s] = r.int(1, 3) as Severity;
    logs.push(log);
  }
  return { startDate, endDate: dateOf(start + days - 1), untracked, days: logs };
}

function mutate(r: ReturnType<typeof rng>, src: Uint8Array): Uint8Array {
  const b = Array.from(src);
  const ops = r.int(1, 4);
  for (let i = 0; i < ops; i++) {
    const op = r.int(0, 5);
    const at = r.int(0, Math.max(0, b.length - 1));
    if (op === 0 && b.length) b[at] ^= 1 << r.int(0, 7);
    else if (op === 1 && b.length) b[at] = r.int(0, 255);
    else if (op === 2) b.splice(r.int(0, b.length), 1);
    else if (op === 3) b.splice(r.int(0, b.length), 0, r.int(0, 255));
    else if (op === 4) b.length = r.int(0, b.length);
    else b.push(...Array.from({ length: r.int(1, 8) }, () => r.int(0, 255)));
  }
  if (r.chance(0.7) && b.length) b[0] = 1; // keep the version byte most of the time
  return Uint8Array.from(b);
}

describe("fuzz", () => {
  const stats = { total: 0, accepted: 0, rejected: 0, maxMs: 0, maxMem: 0 };
  const run = (input: Uint8Array) => {
    const t0 = performance.now();
    const r = decodeWith(mod, input);
    const ms = performance.now() - t0;
    stats.total++;
    stats.maxMs = Math.max(stats.maxMs, ms);
    stats.maxMem = Math.max(stats.maxMem, r.memoryBytes);
    if (ms > CALL_BUDGET_MS) throw new Error(`decode took ${ms} ms on ${Buffer.from(input).toString("hex")}`);
    if (r.memoryBytes > MEM_LIMIT) throw new Error("memory > 16 MiB");
    if (r.status === 0) {
      stats.accepted++;
      checkAccepted(input, r.text);
    } else {
      stats.rejected++;
      expect([ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(r.status);
      // version byte decides UNSUPPORTED; nothing else may produce it
      expect(r.status === ST.UNSUPPORTED).toBe(input.length > 0 && input[0] !== 1);
      (stats as any)["status" + r.status] = ((stats as any)["status" + r.status] ?? 0) + 1;
      expect(r.text.length).toBeGreaterThan(0);
      expect(r.text.length).toBeLessThan(100);
    }
    return r.status;
  };

  test("random valid models round-trip (2,000)", () => {
    for (let i = 0; i < 2000; i++) {
      const h = randomModel(1000 + i);
      const bytes = encode(h);
      expect(run(bytes)).toBe(0);
      expect(fromBundle(JSON.parse(decodeWith(mod, bytes).text))).toEqual(normalize(h));
    }
  }, 120_000);

  test("random bytes (10,000)", () => {
    const r = rng(77);
    for (let i = 0; i < 10_000; i++) {
      const len = r.chance(0.5) ? r.int(0, 16) : r.int(0, 300);
      const b = Uint8Array.from({ length: len }, () => r.int(0, 255));
      if (len && r.chance(0.8)) b[0] = 1;
      run(b);
    }
  }, 120_000);

  test("mutated valid encodings (20,000)", () => {
    const r = rng(99);
    const seeds = [...Object.values(SAMPLES), ...Array.from({ length: 50 }, (_, i) => randomModel(5000 + i))].map((h) => encode(h));
    for (let i = 0; i < 20_000; i++) run(mutate(r, seeds[i % seeds.length]));
  }, 120_000);

  test("summary", () => {
    console.log("fuzz stats", stats);
    expect(stats.total).toBeGreaterThanOrEqual(32_000);
  });
});
