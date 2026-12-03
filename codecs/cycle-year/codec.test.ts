/**
 * codec.test.ts — the cycle-year WebAssembly codec (rust/, FORMAT.md).
 *
 *   bun test codec.test.ts            (about 3 minutes; serial)
 *
 * Covers: byte-exact round trips (samples, coarsened, random models), refusal
 * parity with validate(), canonical form, decoder and encoder fuzzing (no traps,
 * bounded time and memory, every accepted card canonical), the static audit of
 * both modules, the instruction budget on worst-case cards, determinism across
 * instances and against Node's engine, and the trace.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { errors, normalize, emptyModel, BUILTIN_SYMPTOMS, type CycleYear } from "./model.ts";
import { fromBundle, stringify, toBundle } from "./to-bundle.ts";
import { SAMPLES, coarsen, rng } from "./sample.ts";
import { COARSENINGS } from "./report.ts";
import { MODULE, TOOLS, ST, MAX_MEMORY, call, decodeCard, encodeModel, load, traceCard } from "./codec-host.ts";
// the mapping issue noted in the decoder fuzz test, pinned so a fix is noticed
test("mapping: a guide-display code used as an escape value is not invertible by fromBundle (known issue)", () => {
  const m = emptyModel("2026-01-01", 2); m.bleeding[0] = "light"; m.symptoms[1] = ["http://loinc.org|8310-5"];
  expect(errors(m)).toEqual([]);
  expect(() => fromBundle(JSON.parse(stringify(toBundle(m))))).toThrow(/must carry display/);
  const e = encodeModel(mod, JSON.stringify(normalize(m)));
  expect(decodeCard(mod, e.bytes).text).toBe(stringify(toBundle(m)));
});
import { alternating, badCases, copiesMatchSource, corrupt, maxCustom, randomModel, uniformNoise } from "./codec-fixtures.ts";
import { auditWasm } from "../menstrual-history/wasm-audit.ts";
import { instrument } from "./wasm-count.ts";

const mod = await load(MODULE);
const tools = await load(TOOLS);
const enc = new TextEncoder();
const golden = JSON.parse(await Bun.file(new URL("./golden.json", import.meta.url)).text());
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const json = (m: CycleYear) => JSON.stringify(normalize(m));
/** Per-call wall-clock budget for "no hangs" (the ABI suggests hosts allow 2 s). */
const CALL_MS = 2000;
const WORK_LIMIT = /units of decoding work|exceed 4096 bytes/;

function roundTrip(m: CycleYear) {
  const e = encodeModel(mod, json(m));
  if (e.status !== ST.OK) return { e, d: null as any };
  return { e, d: decodeCard(mod, e.bytes) };
}

describe("fixtures", () => {
  test("the copied generator and invalid-case table match cycle-year.test.ts", async () => {
    expect(await copiesMatchSource()).toBe(true);
  });
});

describe("static audit (CODEC-ABI.md v0.1)", () => {
  // The scanner predates the optional shc_encode export of ABI v0.1; that one
  // export is allowed explicitly here. The tools module is not a registry module.
  const allowed = (name: string) => (v: string) => !v.startsWith(`unexpected export ${name} `);
  test("cycle-year.wasm: no imports (so no reachable panic), no start, memory max <= 256 pages, no float/SIMD/threads/ref-types", async () => {
    const bytes = new Uint8Array(await Bun.file(MODULE).arrayBuffer());
    const a = auditWasm(bytes);
    expect(a.violations.filter(allowed("shc_encode"))).toEqual([]);
    expect(bytes.length).toBeLessThanOrEqual(256 * 1024);
    expect(a.memoryMaxPages).toBeLessThanOrEqual(256);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name).sort()).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode"]);
  });
  test("cycle-year-tools.wasm: same rules apart from its extra exports", async () => {
    const bytes = new Uint8Array(await Bun.file(TOOLS).arrayBuffer());
    const a = auditWasm(bytes);
    const extra = ["shc_encode", "cy_trace", "cy_encode_p", "cy_decode_p", "cy_sizes", "cy_encode_mode"];
    expect(a.violations.filter((v) => extra.every((x) => allowed(x)(v)))).toEqual([]);
    expect(bytes.length).toBeLessThanOrEqual(256 * 1024);
    expect(WebAssembly.Module.imports(tools)).toEqual([]);
  });
});

describe("samples decode to the golden Bundle bytes", () => {
  for (const s of SAMPLES) {
    test(s.name, () => {
      const { e, d } = roundTrip(s.model);
      expect(e.status).toBe(ST.OK);
      expect(d.status).toBe(ST.OK);
      expect(d.text).toBe(stringify(toBundle(s.model)));
      expect(sha(d.text)).toBe(golden[s.name].bundleSha256);
      expect(e.bytes.length).toBeLessThanOrEqual(4096);
    });
  }
  for (const c of COARSENINGS) {
    test(`power-tracker coarsened: ${c.label}`, () => {
      const m = coarsen(SAMPLES[0].model, c.opt);
      const { d } = roundTrip(m);
      expect(d.text).toBe(stringify(toBundle(m)));
    });
  }
  test("an empty year, a one-day window, a 400-day window, a leap day, a named patient", () => {
    const one = emptyModel("2028-02-29", 1); one.bleeding[0] = "heavy";
    const max = emptyModel("2099-12-31", 400); max.bleeding[399] = "no-bleeding"; max.intervals = [{ kind: "pregnant", start: 0, end: 399 }];
    const named = emptyModel("2026-01-01", 30); named.patient = { family: 'O"Neil \\ Ünal', given: ["Ana", "María José"], birthDate: "1990-12" };
    for (const m of [one, max, emptyModel("2026-01-01", 365), named]) {
      const { e, d } = roundTrip(m);
      expect(e.status).toBe(ST.OK);
      expect(d.text).toBe(stringify(toBundle(m)));
    }
  });
});

describe("random models (the existing generator)", () => {
  test("3000 random models: byte-exact, or refused LIMIT by the work or card-size limit", () => {
    let ok = 0, limited = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const m = randomModel(seed);
      const want = stringify(toBundle(m));
      const { e, d } = roundTrip(m);
      if (e.status === ST.LIMIT) { expect(e.text).toMatch(WORK_LIMIT); limited++; continue; }
      expect(e.status).toBe(ST.OK);
      if (d.text !== want) throw new Error(`seed ${seed}: decoded Bundle differs`);
      ok++;
    }
    expect(ok).toBeGreaterThan(2850);
    console.log(`random models: ${ok} round trips, ${limited} refused LIMIT`);
  }, 600000);
  test("models at the generator's limits: round trip or LIMIT (work), never anything else", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const m = randomModel(seed, true);
      const { e, d } = roundTrip(m);
      if (e.status === ST.LIMIT) { expect(e.text).toMatch(WORK_LIMIT); continue; }
      expect(d.text).toBe(stringify(toBundle(m)));
    }
  }, 120000);
});

describe("the encoder refuses exactly what validate() rejects", () => {
  const { base, bad } = badCases();
  for (const [name, mutate] of bad) {
    test(`refuses: ${name}`, () => {
      const m = base(); mutate(m);
      const errs = errors(m);
      const r = encodeModel(mod, JSON.stringify(m));
      expect(r.status).toBe(ST.MALFORMED);
      expect(errs.some((x) => r.text.startsWith(`${x.path}:`) || (x.path === "" && r.text.includes("facts")))).toBe(true);
    });
  }
  test("3000 single-field corruptions of random models: refusal iff validate errs, naming a field it names", () => {
    let n = 0;
    for (let s = 1; s <= 3000; s++) {
      const m = corrupt(randomModel((s % 300) + 1), s);
      let errs: any[];
      try { errs = errors(m); } catch { continue; } // validate itself throws on a few shapes
      const r = encodeModel(mod, JSON.stringify(m));
      if (errs.length) {
        expect(r.status).toBe(ST.MALFORMED);
        if (!errs.some((x) => r.text.startsWith(`${x.path}:`) || (x.path === "" && r.text.includes("facts")))) throw new Error(`${r.text} names no field of ${JSON.stringify(errs.map((x) => x.path))}`);
      } else expect([ST.OK, ST.LIMIT]).toContain(r.status);
      n++;
    }
    expect(n).toBeGreaterThan(2900);
  }, 600000);
  test("a field the model does not define is refused (the deliberate difference from validate)", () => {
    const m: any = emptyModel("2026-01-01", 3); m.bleeding[0] = "light"; m.note = "hi";
    expect(errors(m)).toEqual([]);
    const r = encodeModel(mod, JSON.stringify(m));
    expect(r.status).toBe(ST.MALFORMED);
    expect(r.text).toMatch(/^note:/);
  });
  test("a model whose Bundle exceeds 4 MiB is refused with LIMIT", () => {
    const m = emptyModel("2026-01-01", 300);
    for (let d = 0; d < 300; d++) m.symptoms[d] = BUILTIN_SYMPTOMS.map((e) => e.id).concat(Array.from({ length: 25 }, (_, i) => `urn:${"x".repeat(200)}|${"c".repeat(100)}${i}`));
    m.labels = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`urn:${"x".repeat(200)}|${"c".repeat(100)}${i}`, "L".repeat(199)]));
    expect(errors(m)).toEqual([]);
    const r = encodeModel(mod, JSON.stringify(m));
    expect(r.status).toBe(ST.LIMIT);
    expect(r.text).toMatch(/4 MiB/);
  });
  test("a model whose card exceeds 4096 bytes is refused with LIMIT", () => {
    const r = encodeModel(mod, json(maxCustom(1)));
    expect(r.status).toBe(ST.LIMIT);
  });
});

describe("canonical form", () => {
  const card = encodeModel(mod, json(SAMPLES[1].model)).bytes;
  test("appending a zero byte, appending any byte, or dropping the last byte is refused", () => {
    expect(decodeCard(mod, card).status).toBe(ST.OK);
    for (const v of [new Uint8Array([...card, 0]), new Uint8Array([...card, 7]), card.slice(0, -1)]) expect(decodeCard(mod, v).status).not.toBe(ST.OK);
  });
  test("the other coding mode encodes the same content but is refused", () => {
    for (const s of SAMPLES.slice(0, 4)) {
      const plain = call(tools, "cy_encode_mode", enc.encode(json(s.model)), [1]);
      expect(plain.status).toBe(ST.OK);
      const d = decodeCard(mod, plain.bytes);
      expect(d.status).toBe(ST.MALFORMED);
      expect(d.text).toMatch(/canonical/);
    }
  });
  test("a plain-mode card is accepted when it is the shorter one", () => {
    const m = uniformNoise(3, 120);
    const sizes = JSON.parse(call(tools, "cy_sizes", enc.encode(json(m))).text);
    const e = encodeModel(mod, json(m));
    expect(e.bytes.length).toBe(Math.min(sizes.modelled, sizes.plain));
    expect(decodeCard(mod, e.bytes).text).toBe(stringify(toBundle(m)));
  });
});

describe("worst-case bounds", () => {
  test("card size is never above the plain coding (by construction); adversarial and random models", () => {
    for (const m of [alternating(), uniformNoise(1), uniformNoise(2), ...[1, 2, 3, 4, 5].map((s) => randomModel(s))]) {
      const s = JSON.parse(call(tools, "cy_sizes", enc.encode(json(m))).text);
      const e = encodeModel(mod, json(m));
      if (e.status === ST.LIMIT) continue;
      expect(e.bytes.length).toBeLessThanOrEqual(s.plain);
      expect(e.bytes.length).toBeLessThanOrEqual(s.modelled);
    }
  });
  test("decoding worst-case cards stays under 100 million WebAssembly instructions", async () => {
    const imod = new WebAssembly.Module(instrument(new Uint8Array(await Bun.file(MODULE).arrayBuffer())));
    const count = (card: Uint8Array) => {
      const ex = new WebAssembly.Instance(imod, {}).exports as any;
      const ptr = ex.shc_alloc(card.length); new Uint8Array(ex.memory.buffer, ptr, card.length).set(card);
      ex.__icount.value = 0n; ex.shc_decode(ptr, card.length);
      return Number(ex.__icount.value);
    };
    const sets = (days: number) => { const m = emptyModel("2026-01-01", days); m.bleeding[0] = "light"; for (let c = 0; c < 8; c++) m.custom.push({ code: `urn:w|s${c}`, shape: "coded", values: Array.from({ length: days }, (_, d) => [`urn:w|v${(d * 7 + c) % 24}`]) }); return m; };
    const concepts = (days: number) => { const m = emptyModel("2026-01-01", days); m.bleeding[0] = "light"; const sys = "urn:" + "y".repeat(250); for (let d = 0; d < days; d++) m.symptoms[d] = Array.from({ length: 8 }, (_, i) => `${sys}|${(d * 8 + i).toString(36)}`); return m; };
    let worst = 0;
    for (const m of [sets(260), concepts(250), SAMPLES[0].model, SAMPLES[7].model, SAMPLES[8].model, alternating(400)]) {
      const e = encodeModel(mod, json(m));
      expect(e.status).toBe(ST.OK);
      worst = Math.max(worst, count(e.bytes));
    }
    expect(sets(290) && encodeModel(mod, json(sets(290))).status).toBe(ST.LIMIT);
    expect(worst).toBeLessThan(100_000_000);
    console.log(`worst decode: ${(worst / 1e6).toFixed(1)} M instructions`);
  }, 300000);
});

describe("decoder fuzzing", () => {
  test("35,000 random and mutated cards: a status for each, no trap, bounded time and memory, accepted ones canonical", () => {
    const cards = SAMPLES.map((s) => encodeModel(mod, json(s.model)).bytes);
    const r = rng(20261203);
    const st = [0, 0, 0, 0];
    let maxMs = 0, maxMem = 0, uninvertible = 0;
    for (let i = 0; i < 35000; i++) {
      let inp: Uint8Array;
      const k = r.int(0, 6);
      if (k === 0) { inp = new Uint8Array(r.int(0, r.chance(0.7) ? 48 : 4096)); for (let j = 0; j < inp.length; j++) inp[j] = r.int(0, 255); }
      else {
        const c = cards[r.int(0, cards.length - 1)];
        inp = c.slice();
        if (k === 1) { const n = r.int(1, 6); for (let j = 0; j < n; j++) inp[r.int(0, inp.length - 1)] ^= 1 << r.int(0, 7); }
        else if (k === 2) inp = inp.slice(0, r.int(0, inp.length));
        else if (k === 3) { const x = new Uint8Array(inp.length + r.int(1, 8)); x.set(inp); for (let j = inp.length; j < x.length; j++) x[j] = r.int(0, 255); inp = x; }
        else if (k === 4) inp[r.int(0, inp.length - 1)] = r.int(0, 255);
        else if (k === 5) { const c2 = cards[r.int(0, cards.length - 1)]; inp = new Uint8Array([...inp.slice(0, r.int(0, inp.length)), ...c2.slice(r.int(0, c2.length))]).slice(0, 4096); }
        else { const a = r.int(0, inp.length - 1), b = r.int(a, inp.length); inp = new Uint8Array([...inp.slice(0, a), ...inp.slice(b)]); }
      }
      const res = decodeCard(mod, inp); // throws (fails the test) on a trap
      st[res.status]++;
      maxMs = Math.max(maxMs, res.ms);
      maxMem = Math.max(maxMem, res.memoryBytes);
      if (res.ms > CALL_MS) throw new Error(`decode took ${res.ms} ms`);
      if (res.memoryBytes > MAX_MEMORY) throw new Error("memory over 16 MiB");
      if (res.status === ST.OK) {
        // independent canonical check: the TypeScript inverse, then the encoder.
        // fromBundle cannot invert a Bundle in which a concept that has a guide-fixed
        // display (e.g. LOINC 8310-5) appears as an escape value; toBundle emits it
        // without the display (a mapping issue, reported). Those are counted.
        let model: CycleYear;
        try { model = fromBundle(JSON.parse(res.text)); } catch (err) {
          if (/must carry display/.test(String(err))) { uninvertible++; continue; }
          throw err;
        }
        const again = encodeModel(mod, JSON.stringify(model));
        if (Buffer.compare(Buffer.from(again.bytes), Buffer.from(inp)) !== 0) throw new Error(`accepted a non-canonical card ${Buffer.from(inp).toString("hex")}`);
      }
    }
    expect(st[ST.OK] + st[ST.MALFORMED] + st[ST.UNSUPPORTED] + st[ST.LIMIT]).toBe(35000);
    console.log(`decoder fuzz: statuses ${JSON.stringify(st)}, worst ${maxMs.toFixed(1)} ms, ${(maxMem / 2 ** 20).toFixed(1)} MiB; ${uninvertible} accepted cards not invertible by fromBundle`);
  }, 900000);
});

describe("encoder fuzzing", () => {
  test("malformed and adversarial JSON: a status for each, no trap, bounded time and memory", () => {
    const r = rng(7);
    const base = SAMPLES.map((s) => json(s.model));
    const inputs: string[] = [
      "", "{", "[]", "null", "0", '"x"', "{}", '{"start":"2026-01-01"}', '{"days":365}', "[".repeat(5000) + "]".repeat(5000),
      '{"start":"2026-01-01","days":1e400}', '{"start":"2026-01-01","days":365,"pain":[' + "1,".repeat(100000) + "1]}",
      '{"start":"2026-01-01","days":3,"symptoms":[["' + "a".repeat(100000) + '"]]}', '{"start":"2026-01-01","days":3,"labels":{"urn:x|a":"\\ud800"}}',
      '{"start":"2026-01-01","days":3,"bleeding":["light"],"bleeding":["heavy"]}', '{"start":"2026-01-01","days":3}  x',
      '{"start":"\\u0032026-01-01","days":3}', '{"start":"2026-01-01","days":3,"patient":{"family":"\\"\\\\","given":["\\u00e9"]}}',
    ];
    for (let i = 0; i < 3000; i++) {
      const b = base[r.int(0, base.length - 1)];
      const k = r.int(0, 3);
      if (k === 0) inputs.push(b.slice(0, r.int(0, b.length)));
      else if (k === 1) { const p = r.int(0, b.length - 1); inputs.push(b.slice(0, p) + String.fromCharCode(r.int(0, 127)) + b.slice(p + 1)); }
      else if (k === 2) { const p = r.int(0, b.length - 1); inputs.push(b.slice(0, p) + b.slice(r.int(p, b.length))); }
      else inputs.push(JSON.stringify(corrupt(JSON.parse(b), i)));
    }
    let maxMs = 0, maxMem = 0;
    for (const s of inputs) {
      const res = encodeModel(mod, s);
      expect([ST.OK, ST.MALFORMED, ST.LIMIT]).toContain(res.status);
      maxMs = Math.max(maxMs, res.ms); maxMem = Math.max(maxMem, res.memoryBytes);
      if (res.ms > CALL_MS) throw new Error(`encode took ${res.ms} ms`);
      if (res.status === ST.OK) expect(decodeCard(mod, res.bytes).status).toBe(ST.OK);
    }
    expect(maxMem).toBeLessThanOrEqual(MAX_MEMORY);
    console.log(`encoder fuzz: ${inputs.length} inputs, worst ${maxMs.toFixed(1)} ms, ${(maxMem / 2 ** 20).toFixed(1)} MiB`);
  }, 600000);
});

describe("determinism", () => {
  const cards = SAMPLES.map((s) => encodeModel(mod, json(s.model)).bytes);
  test("same input, same bytes: repeated instances, and the tools module agrees", () => {
    for (const [i, s] of SAMPLES.entries()) {
      for (let k = 0; k < 3; k++) expect(Buffer.from(encodeModel(mod, json(s.model)).bytes).equals(Buffer.from(cards[i]))).toBe(true);
      expect(Buffer.from(call(tools, "shc_encode", enc.encode(json(s.model))).bytes).equals(Buffer.from(cards[i]))).toBe(true);
      const a = decodeCard(mod, cards[i]).text, b = decodeCard(mod, cards[i]).text, c = call(tools, "shc_decode", cards[i]).text;
      expect(a).toBe(b);
      expect(a).toBe(c);
    }
  });
  test("Node's V8 decodes every sample to the same bytes as Bun's engine", () => {
    const node = spawnSync("node", [new URL("./node-decode.mjs", import.meta.url).pathname], {
      input: JSON.stringify({ module: MODULE.pathname, cards: cards.map((c) => Buffer.from(c).toString("hex")) }),
      encoding: "utf8",
    });
    if (node.error || node.status !== 0) throw new Error(`node failed: ${node.stderr}`);
    const res = JSON.parse(node.stdout);
    for (const [i, s] of SAMPLES.entries()) {
      expect(res[i].status).toBe(0);
      expect(res[i].sha256).toBe(golden[s.name].bundleSha256);
    }
  });
});

describe("trace", () => {
  test("per-category totals add up to the card, and symbols are described", () => {
    for (const s of SAMPLES) {
      const card = encodeModel(mod, json(s.model)).bytes;
      const t = JSON.parse(traceCard(tools, card).text);
      expect(t.bytes).toBe(card.length);
      const sum = Object.values(t.categories as Record<string, number>).reduce((a, b) => a + b, 0);
      expect(sum).toBe(t.modelledBits256);
      expect(Math.abs(t.cardBits256 - t.modelledBits256)).toBeLessThan(64 * 256); // termination: under 8 bytes
      expect(t.symbols.length).toBeGreaterThan(5);
      for (const x of t.symbols) expect(typeof x.what === "string" && x.what.length > 0 && Number.isInteger(x.cost)).toBe(true);
      expect(t.categories.patient).toBeGreaterThan(0);
    }
  });
});
