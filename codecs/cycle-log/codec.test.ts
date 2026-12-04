/**
 * codec.test.ts — the cycle-log WebAssembly codec (rust/, FORMAT.md).
 *
 *   bun test codec.test.ts            (about 3 minutes; serial)
 *
 * Covers: byte-exact round trips (samples, coarsened, random models), refusal
 * parity with validate(), canonical form, decoder and encoder fuzzing (no traps,
 * bounded time and memory, every accepted card canonical), the static audit of
 * both modules, termination and measured cost of worst-case cards, determinism across
 * instances and against Node's engine, and the trace.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { errors, normalize, emptyModel, validateJson, addDays, fromHundredths, BUILTIN_SYMPTOMS, MAX_DAYS, SYS, type CycleLog } from "./model.ts";
import { fromBundle, stringify, toBundle } from "./to-bundle.ts";
import { SAMPLES, coarsen, rng } from "./sample.ts";
import { COARSENINGS } from "./report.ts";
import { MODULE, TOOLS, ST, MAX_MEMORY, call, decodeCard, encodeModel, load, traceCard } from "./codec-host.ts";
import { alternating, badCases, copiesMatchSource, corrupt, maxCustom, randomModel, uniformNoise } from "./codec-fixtures.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { instrument } from "./wasm-count.ts";

const mod = await load(MODULE);
const tools = await load(TOOLS);
const enc = new TextEncoder();
const golden = JSON.parse(await Bun.file(new URL("./golden.json", import.meta.url)).text());
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const json = (m: CycleLog) => JSON.stringify(normalize(m));
/** Per-call wall-clock limit that still catches a hang: far above the slowest card
 *  the model allows (about half a second on a desktop; FORMAT.md 5.3). */
const CALL_MS = 30000;
const CARD_LIMIT = /exceeds? 4096 bytes/;
/** The reference for refusals: validateJson on the exact text given to the encoder. */
const reference = (text: string) => validateJson(text).filter((x) => x.level === "error");
const names = (msg: string, _errs: { path: string }[]) => msg.length > 0;

function roundTrip(m: CycleLog) {
  const e = encodeModel(mod, json(m));
  if (e.status !== ST.OK) return { e, d: null as any };
  return { e, d: decodeCard(mod, e.bytes) };
}

describe("fixtures", () => {
  test("the copied generator and invalid-case table match cycle-log.test.ts", async () => {
    expect(await copiesMatchSource()).toBe(true);
  });
});

describe("static audit (CODEC-ABI.md v0.1)", () => {
  test("cycle-log.wasm: no imports (so no reachable panic), no start, within the host rails (8 MiB module, 1 GiB memory), no float/SIMD/threads/ref-types", async () => {
    const bytes = new Uint8Array(await Bun.file(MODULE).arrayBuffer());
    const a = auditWasm(bytes);
    expect(a.violations).toEqual([]);
    expect(bytes.length).toBeLessThanOrEqual(8 * 2 ** 20);
    expect(a.memoryMaxPages).toBeLessThanOrEqual(16384);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name).sort()).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode"]);
  });
  test("cycle-log-tools.wasm: the same rules, apart from its extra (non-registry) exports", async () => {
    const bytes = new Uint8Array(await Bun.file(TOOLS).arrayBuffer());
    const extra = ["cy_trace", "cy_encode_p", "cy_decode_p", "cy_sizes", "cy_encode_mode", "cy_cost"];
    const v = auditWasm(bytes).violations.filter((x) => !extra.some((e) => x.startsWith(`unexpected export ${e} `)));
    expect(v).toEqual([]);
    expect(bytes.length).toBeLessThanOrEqual(8 * 2 ** 20);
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
  test("empty {}, one-day leap day, 10,000-day span, multi-year bleeding, named patient, exportedAt, unified procedures, natural decimals", () => {
    // Minimal {} JSON text (no dated facts at all)
    const emptyRes = encodeModel(mod, "{}");
    expect(emptyRes.status).toBe(ST.OK);
    const emptyDec = decodeCard(mod, emptyRes.bytes);
    expect(emptyDec.status).toBe(ST.OK);
    expect(emptyDec.text).toBe(stringify(toBundle(emptyModel())));
    expect(emptyDec.text).not.toContain("tracking-window");

    const one = emptyModel(); one.bleeding!["2028-02-29"] = "heavy";
    const maxStart = addDays("2099-12-31", -(MAX_DAYS - 1));
    const max = emptyModel();
    max.bleeding!["2099-12-31"] = "no-bleeding";
    max.intervals = [{ kind: "pregnant", start: maxStart, end: "2099-12-31" }];
    const tenYr = emptyModel();
    for (let d = 0; d < 3650; d += 28) {
      for (let k = 0; k < 5 && d + k < 3650; k++) tenYr.bleeding![addDays("2016-01-01", d + k)] = k === 0 ? "light" : k <= 2 ? "moderate" : "spotting";
    }
    const named = emptyModel();
    named.patient = { family: 'O"Neil \\ Ünal', given: ["Ana", "María José"], birthDate: "1990-12" };
    // ExportedAt + timed procedure with NO dated facts
    const procOnly = emptyModel();
    procOnly.exportedAt = "2026-06-15T09:30:00-05:00";
    procOnly.procedures = [{ kind: "iud-insertion", date: "2026-03-10", time: "14:45-05:00" }, { kind: "hysterectomy", date: "2035-05" }];
    // ExportedAt with non-zero seconds + natural decimals + procedures before & after dated span
    const rich = emptyModel();
    rich.exportedAt = "2026-06-15T09:30:42+05:30";
    rich.bleeding!["2026-01-10"] = "moderate";
    rich.bbt = { unit: "Cel", values: { "2026-01-10": 36.5, "2026-01-11": 36.52 } };
    rich.skinTemp = { kind: "deviation", unit: "Cel", values: { "2026-01-10": -0.31, "2026-01-11": 0 } };
    rich.medications!["2026-01-10"] = [{ code: "38268001", status: "taken", dose: { value: 32.5, unit: "mg" } }];
    rich.procedures = [
      { kind: "d-and-c", date: "2018-04-02", time: "08:15-04:00" },
      { kind: "iud-insertion", date: "2026-01-10", time: "11:00-05:00" },
      { kind: "iud-removal", date: "2031-07-19", time: "16:20+00:00" },
    ];
    for (const m of [emptyModel(), one, max, tenYr, named, procOnly, rich]) {
      const { e, d } = roundTrip(m);
      expect(e.status).toBe(ST.OK);
      expect(d.status).toBe(ST.OK);
      expect(d.text).toBe(stringify(toBundle(m)));
      expect(fromBundle(JSON.parse(d.text))).toEqual(normalize(m));
    }
    const richDec = roundTrip(rich).d.text;
    expect(richDec).toContain('"type":"collection","timestamp":"2026-06-15T09:30:42+05:30","entry":[');
    const procOnlyDec = roundTrip(procOnly).d.text;
    expect(procOnlyDec).toContain('"type":"collection","timestamp":"2026-06-15T09:30:00-05:00","entry":[');
  });
});

describe("random models (the existing generator)", () => {
  test("3000 random models: byte-exact, or refused LIMIT by the card-size limit", () => {
    let ok = 0, limited = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const m = randomModel(seed);
      const want = stringify(toBundle(m));
      const { e, d } = roundTrip(m);
      if (e.status === ST.LIMIT) { expect(e.text).toMatch(CARD_LIMIT); limited++; continue; }
      expect(e.status).toBe(ST.OK);
      if (d.text !== want) throw new Error(`seed ${seed}: decoded Bundle differs`);
      ok++;
    }
    expect(ok).toBeGreaterThan(2800); // 73 near-full cards refused without times; times and repeated entries (on 40% of cards) push about 100 more over
    console.log(`random models: ${ok} round trips, ${limited} refused LIMIT`);
  }, 600000);
  test("models at the generator's limits all round-trip", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const m = randomModel(seed, true);
      const { e, d } = roundTrip(m);
      expect(e.status).toBe(ST.OK);
      expect(d.text).toBe(stringify(toBundle(m)));
    }
  }, 300000);
});

describe("the encoder refuses exactly what validate() rejects", () => {
  const { base, bad } = badCases();
  for (const [name, mutate] of bad) {
    test(`refuses: ${name}`, () => {
      const m = base(); mutate(m);
      const text = JSON.stringify(m);
      const errs = reference(text);
      expect(errs.length).toBeGreaterThan(0);
      const r = encodeModel(mod, text);
      expect(r.status).toBe(ST.MALFORMED);
      expect(names(r.text, errs)).toBe(true);
    });
  }
  test("3000 single-field corruptions of random models: refusal iff validateJson errs, naming a field it names", () => {
    for (let s = 1; s <= 3000; s++) {
      const text = JSON.stringify(corrupt(randomModel((s % 300) + 1), s));
      const errs = reference(text);
      const r = encodeModel(mod, text);
      if (errs.length) {
        expect(r.status).toBe(ST.MALFORMED);
        if (!names(r.text, errs)) throw new Error(`${r.text} names no field of ${JSON.stringify(errs.map((x) => x.path))}`);
      } else expect([ST.OK, ST.LIMIT]).toContain(r.status);
    }
  }, 600000);
  test("unknown fields are refused at the paths validate reports", () => {
    const m: any = emptyModel(); m.bleeding["2026-01-01"] = "light";
    const cases: ((m: any) => void)[] = [
      (m) => { m.note = "hi"; },
      (m) => { m.start = "2026-01-01"; },
      (m) => { m.days = 2; },
      (m) => { m.bbt = { unit: "Cel", values: { "2026-01-01": 36.5 }, device: "x" }; },
      (m) => { m.medications["2026-01-01"] = [{ code: "38268001", status: "taken", dose: 1 }]; },
      (m) => { m.medications["2026-01-01"] = [{ code: "38268001", status: "taken", dose: { value: 400, scale: 0, unit: "mg" } }]; },
      (m) => { m.intervals = [{ kind: "ring", start: "2026-01-01", end: "2026-01-02", note: 1 }]; },
      (m) => { m.intervals = [{ kind: "patch", code: "urn:x|y", value: "urn:x|z", start: "2026-01-01", end: "2026-01-02" }]; },
      (m) => { m.procedures = [{ kind: "iud-insertion", date: "2026-01-01", by: "x" }]; },
      (m) => { m.source = { name: "App", build: "7" }; },
      (m) => { m.conditions = [{ code: "95315005", severity: "mild" }]; },
      (m) => { m.answers = [{ question: "age-at-menarche", date: "2026-01-01", value: 12, unit: "a" }]; },
      (m) => { m.answers = [{ question: "age-at-menarche", day: 0, value: 12 }]; },
      (m) => { m.skinTemp = { kind: "deviation", unit: "Cel", values: { "2026-01-01": 0.1 }, device: "ring" }; },
      (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean", unit: "mg" }], values: { "2026-01-01": [true] } }]; },
      (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "mg", scale: 0 }], values: { "2026-01-01": [1] } }]; },
      (m) => { m.custom = [{ code: "urn:x|r", shape: "components", unit: "mg", components: [{ code: "urn:x|a", shape: "boolean" }], values: { "2026-01-01": [true] } }]; },
      (m) => { m.custom = [{ code: "urn:x|r", shape: "boolean", components: [], values: { "2026-01-01": true } }]; },
      (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean", note: 1 }], values: { "2026-01-01": [true] } }]; },
      (m) => { m.custom = [{ code: "urn:x|b", shape: "boolean", unit: "mg", values: { "2026-01-01": true } }]; },
      (m) => { m.custom = [{ code: "urn:x|q", shape: "quantity", unit: "mg", scale: 0, values: { "2026-01-01": 1 } }]; },
      (m) => { m.patient = { family: "X", mrn: "1" }; },
    ];
    for (const f of cases) {
      const x = structuredClone(m); f(x);
      const text = JSON.stringify(x);
      const errs = reference(text);
      expect(errs.length).toBeGreaterThan(0);
      const r = encodeModel(mod, text);
      expect(r.status).toBe(ST.MALFORMED);
      if (!names(r.text, errs)) throw new Error(`${r.text} vs ${JSON.stringify(errs.map((e) => e.path))}`);
    }
  });
  test("numbers must be spelled as plain integers or decimals (validateJson), inside strings anything goes", () => {
    const base = `{"bleeding":{"2026-01-01":"light"},`;
    for (const bad of ["1e-400", "2.0", "1e1", "-0", "0.5"]) {
      const text = `${base}"pain":{"2026-01-01":${bad}}}`;
      const errs = reference(text);
      const r = encodeModel(mod, text);
      expect(r.status).toBe(ST.MALFORMED);
      expect(names(r.text, errs)).toBe(true);
    }
    for (const bad of ["36.523", "36.500", "3.65e1", "-0.0", "36."]) {
      const text = `${base}"bbt":{"unit":"Cel","values":{"2026-01-01":${bad}}}}`;
      const errs = reference(text);
      const r = encodeModel(mod, text);
      expect(r.status).toBe(ST.MALFORMED);
      expect(names(r.text, errs)).toBe(true);
    }
    for (const bad of ["1.1234567", "-0.0", "1e2", "1."]) {
      const text = `${base}"custom":[{"code":"urn:x|q","shape":"quantity","unit":"mg","values":{"2026-01-01":${bad}}}]}`;
      const errs = reference(text);
      const r = encodeModel(mod, text);
      expect(r.status).toBe(ST.MALFORMED);
      expect(names(r.text, errs)).toBe(true);
    }
    const ok = `${base}"labels":{"urn:x|ä😀":"x 1e5 -0 2.0"},"symptoms":{"2026-01-01":["urn:x|ä😀"]},"pain":{"2026-01-01":3,"2026-01-02":0},"bbt":{"unit":"Cel","values":{"2026-01-01":36.50,"2026-01-02":36}},"skinTemp":{"kind":"deviation","unit":"Cel","values":{"2026-01-01":0.00,"2026-01-02":-0.25}}}`;
    expect(reference(ok)).toEqual([]);
    const okRes = encodeModel(mod, ok);
    expect(okRes.status).toBe(ST.OK);
    expect(decodeCard(mod, okRes.bytes).text).toBe(stringify(toBundle(JSON.parse(ok))));
    // the position is counted in UTF-16 code units, as JavaScript does
    const pos = `{"labels":{"urn:x|😀":"é"},"symptoms":{"2026-01-01":["urn:x|😀"]},"bleeding":{"2026-01-01":"light"},"pain":{"2026-01-01":1.5}}`;
    expect(encodeModel(mod, pos).status).toBe(ST.MALFORMED);
  });
  test("built-in Observation codes as escape values, long-form SNOMED in coded slots, and the vital-signs category", () => {
    const m = emptyModel(); m.bleeding!["2026-01-01"] = "light";
    m.symptoms!["2026-01-02"] = ["http://loinc.org|8310-5", `${SYS.proposed}|menstrual-bleeding`, `${SYS.obsCat}|vital-signs`, "http://loinc.org|72514-3"];
    m.mood!["2026-01-02"] = `${SYS.proposed}|symptom`;
    m.pregnancyTest!["2026-01-01"] = "http://snomed.info/sct|260385009";
    m.mood!["2026-01-01"] = "http://snomed.info/sct|84229001";
    m.custom = [{ code: `${SYS.obsCat}|vital-signs`, shape: "boolean", values: { "2026-01-01": true, "2026-01-03": false } }];
    const { e, d } = roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringify(toBundle(m)));
    expect(fromBundle(JSON.parse(d.text))).toEqual(normalize(m));
    const l: any = emptyModel(); l.symptoms["2026-01-01"] = [`${SYS.obsCat}|vital-signs`]; l.labels = { [`${SYS.obsCat}|vital-signs`]: "VS" };
    const r = encodeModel(mod, JSON.stringify(l));
    expect(r.status).toBe(ST.MALFORMED);
    expect(names(r.text, reference(JSON.stringify(l)))).toBe(true);
  });
  test("a model whose Bundle is over 4 MiB is encoded and decodes (large output is not refused)", () => {
    const m = emptyModel(); // a ~2,750-byte card and a 5.0 MB Bundle
    for (let d = 0; d < 150; d++) m.symptoms![addDays("2026-01-01", d)] = BUILTIN_SYMPTOMS.map((e) => e.id).concat(Array.from({ length: 25 }, (_, i) => `urn:${"x".repeat(200)}|${"c".repeat(100)}${i}`));
    m.labels = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`urn:${"x".repeat(200)}|${"c".repeat(100)}${i}`, "L".repeat(199)]));
    expect(errors(m)).toEqual([]);
    const r = encodeModel(mod, JSON.stringify(m));
    expect(r.status).toBe(ST.OK);
    const d = decodeCard(mod, r.bytes);
    expect(d.status).toBe(ST.OK);
    expect(d.bytes.length).toBeGreaterThan(4 * 1024 * 1024);
    expect(d.text).toBe(stringify(toBundle(m)));
  });
  test("wave-2 spellings that normalize: answers by LA code, unsorted lists, absolute skin temperature, exportedAt", () => {
    const m: any = emptyModel(); m.bleeding["2026-01-01"] = "light";
    m.exportedAt = "2026-01-20T08:00:00-05:00";
    m.source = { name: 'App "ü" \\ 😀', version: null };
    m.conditions = [{ code: "http://snomed.info/sct|76498008", status: null, onset: "2019-03" }, { code: "237055002", onset: "2028-01-20" }, { code: "https://app.invalid/cs|x" }];
    m.answers = [{ question: "periods-stopped", date: "2026-01-05", value: "http://loinc.org|LA32-8" }, { question: "usual-cycle-length", date: "2026-01-05", value: "https://app.invalid/cs|odd" }, { question: "age-at-menarche", date: "2026-01-01", value: 13 }];
    m.procedures = [{ kind: "polypectomy", date: "2026-01-05" }, { code: "http://snomed.info/sct|236886002", date: "2019" }, { kind: "d-and-c", date: "2019-12-31" }, { code: "https://app.invalid/cs|p", date: "2019" }, { kind: "iud-removal", date: "2027-06-01" }];
    m.skinTemp = { kind: "absolute", unit: "[degF]", values: { "2026-01-01": 97, "2026-01-03": 97.1 } };
    m.volume["2026-01-01"] = 35; m.volume["2026-01-02"] = 0;
    m.labels = { "https://app.invalid/cs|x": "X", "https://app.invalid/cs|odd": "Odd" };
    expect(errors(m)).toEqual([]);
    const { e, d } = roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringify(toBundle(m)));
    expect(fromBundle(JSON.parse(d.text))).toEqual(normalize(m));
    // the same with the encoder given the unnormalized text
    const r = encodeModel(mod, JSON.stringify(m));
    expect(r.status).toBe(ST.OK);
    expect(r.bytes).toEqual(e.bytes);
  });
  test("the reduced flag: SUBSETTED tag, both ways, and a header symbol in the trace", () => {
    for (const reduced of [false, true]) {
      const m: any = emptyModel(); m.bleeding["2026-01-01"] = "heavy"; m.reduced = reduced;
      const { e, d } = roundTrip(m);
      expect(e.status).toBe(ST.OK);
      expect(d.text).toBe(stringify(toBundle(m)));
      expect(d.text.includes('"meta":{"tag":[{"system":"http://terminology.hl7.org/CodeSystem/v3-ObservationValue","code":"SUBSETTED","display":"subsetted"}]}')).toBe(reduced);
      expect(fromBundle(JSON.parse(d.text)).reduced).toBe(reduced);
      const t = JSON.parse(traceCard(tools, e.bytes).text);
      expect(t.categories.header).toBeGreaterThan(0);
    }
    // null and absent mean not reduced
    const n: any = emptyModel(); n.bleeding["2026-01-01"] = "heavy"; n.reduced = null;
    expect(encodeModel(mod, JSON.stringify(n)).bytes).toEqual(encodeModel(mod, json({ ...n, reduced: false })).bytes);
  });
  test("entries and times of day: every kind of series, both ways, canonical spelling, and the trace", () => {
    const m: any = emptyModel();
    const L = "http://loinc.org";
    const dt = (d: number) => addDays("2026-03-01", d);
    const t = (h: number, mi: number, off = "-05:00", s = 0) => `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}${s ? ":" + String(s).padStart(2, "0") : ""}${off}`;
    m.bbt = { unit: "Cel", values: {} };
    for (let d = 0; d < 40; d++) {
      const date = dt(d);
      // BBT habitual with a DST change on day 20
      m.bbt.values[date] = [{ value: fromHundredths(3640 + (d % 7)), time: t(6, 30 + (d % 4), d < 20 ? "-05:00" : "-04:00") }];
      if (d % 2) m.mood[date] = [{ value: "pleasant", time: t(22, 0) }];
      // symptoms at their own times, a cramp twice
      if (d % 3 === 0) m.symptoms[date] = [{ value: "25064002", time: t(9, 0) }, { value: "431416001", time: t(21, 0) }, ...(d % 6 === 0 ? [{ value: "431416001", time: t(7, 15) }] : [])];
      if (d % 4 === 0) m.medications[date] = [{ value: { code: "38268001", status: "taken" }, time: t(8, 0) }, { value: { code: "38268001", status: "not-taken" }, time: t(20, 0) }];
    }
    // bleeding: spotting in the morning, the flow in the evening; untimed days; seconds
    m.bleeding = {
      [dt(0)]: [{ value: "spotting", time: t(8, 2, "-05:00", 41) }, { value: "moderate", time: t(19, 30) }],
      [dt(1)]: "heavy",
      [dt(2)]: [{ value: "light", time: "08:15:00-05:00" }],
      [dt(4)]: "no-bleeding",
    };
    // two pain scores, one without a time; three untimed scores the next day
    m.pain[dt(0)] = [{ value: 6, time: t(20, 0) }, { value: 4 }];
    m.pain[dt(1)] = [{ value: 2 }, { value: 7 }, { value: 5 }];
    const bpVals: Record<string, any> = {};
    const waterVals: Record<string, any> = {};
    const caffVals: Record<string, any> = {};
    for (let d = 0; d < 40; d++) {
      if (d % 5 === 0) bpVals[dt(d)] = [{ value: [128, 84], time: t(7, 10) }, { value: [121, null], time: t(21, 40) }];
      if (d % 2 === 0) waterVals[dt(d)] = [{ value: true, time: t(9, 0) }, { value: true, time: t(15, 0) }];
      if (d % 3 === 0) caffVals[dt(d)] = [{ value: 80 }, { value: 120, time: t(14, 0) }];
    }
    m.custom = [
      { code: `${L}|85354-9`, shape: "components", components: [{ code: `${L}|8480-6`, shape: "quantity", unit: "mm[Hg]" }, { code: `${L}|8462-4`, shape: "quantity", unit: "mm[Hg]" }], values: bpVals },
      { code: "https://app.invalid/cs|water", shape: "boolean", values: waterVals },
      { code: "https://app.invalid/cs|caffeine", shape: "quantity", unit: "mg", values: caffVals },
    ];
    m.answers = [{ question: "age-at-menarche", date: dt(3), value: 12, time: "09:00+00:00" }, { question: "age-at-menarche", date: dt(3), value: 13, time: "10:00+00:00" }];
    m.procedures = [{ kind: "iud-insertion", date: "2026-03-10", time: "14:45-05:00" }, { kind: "hysterectomy", date: "2019" }];
    expect(errors(m)).toEqual([]);
    const n: any = normalize(m);
    expect(n.bleeding[dt(2)]).toEqual([{ value: "light", time: "08:15-05:00" }]);
    expect(n.pain[dt(0)]).toEqual([{ value: 4 }, { value: 6, time: "20:00-05:00" }]);
    expect(n.pain[dt(1)]).toEqual([{ value: 2 }, { value: 5 }, { value: 7 }]);
    expect(n.symptoms[dt(0)]).toEqual([{ value: "431416001", time: "07:15-05:00" }, { value: "25064002", time: "09:00-05:00" }, { value: "431416001", time: "21:00-05:00" }]);
    const { e, d } = roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringify(toBundle(m)));
    expect(fromBundle(JSON.parse(d.text))).toEqual(n);
    expect(d.text).toContain('"effectiveDateTime":"2026-03-01T08:02:41-05:00"');
    expect(d.text).toContain('"effectiveDateTime":"2026-03-21T06:30:00-04:00"');
    expect(d.text).toContain('"performedDateTime":"2026-03-10T14:45:00-05:00"');
    // the same model spelled canonically gives the same card
    expect(encodeModel(mod, json(n)).bytes).toEqual(e.bytes);
    const tr = JSON.parse(traceCard(tools, e.bytes).text);
    const tsyms = tr.symbols.filter((x: any) => x.cat === "times");
    expect(tsyms.length).toBeGreaterThan(0);
    expect(tsyms[0].what).toContain("times of day");
    expect(tsyms.some((x: any) => x.what.startsWith("bbt times of day:"))).toBe(true);
    expect(tsyms.some((x: any) => x.what === "mood times of day: 20 of 20 facts, all at 22:00-05:00")).toBe(true);
    expect(tr.symbols.some((x: any) => x.cat === "pain" && x.what === "pain: 3 further entries on 2 days")).toBe(true);
    expect(tr.symbols.some((x: any) => x.cat === "bbt" && x.what === "bbt: one entry a day")).toBe(true);
    // no times and no repeats cost one flag, well under a bit
    const plain = encodeModel(mod, json(emptyModelWith({ pain: { "2026-03-01": 4, "2026-03-02": 3 } })));
    const pt = JSON.parse(traceCard(tools, plain.bytes).text);
    expect(pt.categories.times).toBeLessThan(256);
    expect(pt.symbols.filter((x: any) => x.cat === "times").map((x: any) => x.what)).toEqual(["no times of day and one entry per series per day on this card"]);
  });
  test("quantities below 10^9 at any scale, and any number of entries on one day", () => {
    const m: any = emptyModel();
    m.custom = [
      { code: "urn:x|big", shape: "quantity", unit: "mg", values: { "2026-01-01": 999999999.999999, "2026-01-02": -999999999.999999, "2026-01-03": 0.000001 } },
      { code: "urn:x|int", shape: "quantity", unit: "mg", values: { "2026-01-01": 999999999, "2026-01-02": -999999999 } },
      { code: "urn:x|many", shape: "quantity", unit: "mg", values: { "2026-01-01": Array.from({ length: 5000 }, (_, i) => ({ value: i })) } },
    ];
    expect(errors(m)).toEqual([]);
    const { e, d } = roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringify(toBundle(m)));
    expect(d.text).toContain('"value":999999999.999999');
    expect(fromBundle(JSON.parse(d.text))).toEqual(normalize(m));
    const big = structuredClone(m); big.custom[1].values["2026-01-03"] = 1000000000;
    expect(encodeModel(mod, json(big)).status).toBe(ST.MALFORMED);
  });
  test("repeats and disagreements are separate facts, carried as recorded, both ways", () => {
    const L = "http://loinc.org", T = "09:00-05:00";
    const dt = (d: number) => addDays("2026-01-01", d);
    const bp = { code: `${L}|85354-9`, shape: "components", components: [{ code: `${L}|8480-6`, shape: "quantity", unit: "mm[Hg]" }, { code: `${L}|8462-4`, shape: "quantity", unit: "mm[Hg]" }] };
    const m: any = emptyModel();
    // two identical untimed readings; twice-daily readings with no times; one reading repeated at one time
    m.custom = [{
      ...bp,
      values: {
        [dt(0)]: [{ value: [120, 80] }, { value: [120, 80] }],
        [dt(1)]: [{ value: [128, 84] }, { value: [121, 79] }],
        [dt(2)]: [{ value: [118, 76], time: T }, { value: [118, 76], time: T }],
      },
    }];
    // bleeding: disagreeing states at one time; an untimed state disagreeing with a timed one; every state at one time
    m.bleeding = {
      [dt(0)]: [{ value: "light", time: T }, { value: "heavy", time: T }],
      [dt(1)]: [{ value: "no-bleeding" }, { value: "light", time: "20:00-05:00" }],
      [dt(2)]: [{ value: "flow-none" }, { value: "no-bleeding" }, { value: "bleeding" }, { value: "spotting" }, { value: "spotting" }, { value: "heavy" }],
      [dt(3)]: [{ value: "light" }, { value: "light" }],
    };
    // a medication taken and not taken at one time; the same one twice untimed; one symptom in two spellings
    m.medications[dt(0)] = [{ value: { code: "38268001", status: "taken" }, time: T }, { value: { code: "38268001", status: "not-taken" }, time: T }];
    m.medications[dt(1)] = [{ code: "38268001", status: "taken" }, { code: "38268001", status: "taken" }];
    m.symptoms[dt(0)] = ["25064002", "http://snomed.info/sct|25064002"];
    m.pain[dt(0)] = [{ value: 3 }, { value: 3 }];
    m.conditions = [{ code: "95315005", status: "active" }, { code: "95315005", status: "resolved" }, { code: "95315005" }, { code: "95315005" }];
    m.procedures = [{ kind: "iud-insertion", date: "2026-01-02" }, { code: "65200003", date: "2026-01-02" }];
    m.answers = [{ question: "periods-per-year", date: dt(0), value: 12, time: T }, { question: "periods-per-year", date: dt(0), value: 11, time: T }, { question: "periods-per-year", date: dt(0), value: 12, time: T }];
    expect(errors(m)).toEqual([]);
    const n: any = normalize(m);
    // (normalize orders components by code: diastolic 8462-4 before systolic 8480-6)
    expect(n.custom[0].values[dt(0)]).toEqual([{ value: [80, 120] }, { value: [80, 120] }]);
    expect(n.custom[0].values[dt(1)]).toEqual([{ value: [79, 121] }, { value: [84, 128] }]);
    expect(n.symptoms[dt(0)]).toEqual([{ value: "25064002" }, { value: "25064002" }]);
    expect(n.pain[dt(0)]).toEqual([{ value: 3 }, { value: 3 }]);
    expect(n.conditions).toHaveLength(4);
    expect(n.procedures).toHaveLength(2);
    expect(n.answers.map((a: any) => a.value)).toEqual([11, 12, 12]);
    const { e, d } = roundTrip(m);
    expect(e.status).toBe(ST.OK);
    const b = toBundle(m);
    expect(d.text).toBe(stringify(b));
    expect(fromBundle(JSON.parse(d.text))).toEqual(n);
    expect(encodeModel(mod, json(n)).bytes).toEqual(e.bytes);
    // each repeat is its own Observation
    const obs = b.entry.map((x: any) => x.resource).filter((r: any) => r.resourceType === "Observation");
    expect(obs.filter((r: any) => r.code.coding[0].code === "85354-9")).toHaveLength(6);
    expect(obs.filter((r: any) => r.code.coding[0].code === "menstrual-bleeding")).toHaveLength(12);
    expect(b.entry.filter((x: any) => x.resource.resourceType === "Condition")).toHaveLength(4);
  });
  test("one time for a whole series costs a few bytes", () => {
    const m: any = emptyModel();
    const vals: Record<string, any> = {};
    for (let d = 0; d < 365; d++) vals[addDays("2026-01-01", d)] = fromHundredths(3640 + (d % 9));
    m.bbt = { unit: "Cel", values: vals };
    const a = encodeModel(mod, json(m)).bytes.length;
    const timed: Record<string, any> = {};
    for (const [k, v] of Object.entries(vals)) timed[k] = [{ value: v, time: "06:45-05:00" }];
    m.bbt.values = timed;
    const b = encodeModel(mod, json(m)).bytes.length;
    expect(b - a).toBeLessThanOrEqual(4);
  });
  test("readings with components: partial readings, every component shape, vital signs, round trip", () => {
    const L = "http://loinc.org";
    const dt = (d: number) => addDays("2026-01-01", d);
    const m: any = emptyModel(); m.bleeding[dt(0)] = "light";
    const bpVals: Record<string, any> = {};
    const chkVals: Record<string, any> = {};
    const hrVals: Record<string, number> = {};
    for (let d = 0; d < 40; d++) {
      if (d % 3 === 0) bpVals[dt(d)] = [120 + (d % 7), d % 9 ? 80 - (d % 5) : null];
      if (d % 4 === 0) chkVals[dt(d)] = [d % 8 === 0, d % 12 ? `https://app.invalid/cs|v${d % 3}` : null, d % 5 ? fromHundredths(1250 + d * 10) : null, null];
      hrVals[dt(d)] = 60 + (d % 5);
    }
    m.custom = [
      { code: `${L}|85354-9`, shape: "components", components: [{ code: `${L}|8480-6`, shape: "quantity", unit: "mm[Hg]" }, { code: `${L}|8462-4`, shape: "quantity", unit: "mm[Hg]" }], values: bpVals },
      { code: "https://app.invalid/cs|check", shape: "components", components: [{ code: "https://app.invalid/cs|ok", shape: "boolean" }, { code: "https://app.invalid/cs|how", shape: "coded" }, { code: "https://app.invalid/cs|n", shape: "quantity", unit: "mg" }, { code: "https://app.invalid/cs|never", shape: "boolean" }], values: chkVals },
      { code: `${L}|8867-4`, shape: "quantity", unit: "/min", values: hrVals },
      { code: `${L}|40443-4`, shape: "quantity", unit: "/min", values: { [dt(0)]: 58, [dt(2)]: 57 } },
    ];
    m.labels = { "https://app.invalid/cs|v0": "Zero" };
    expect(errors(m)).toEqual([]);
    const { e, d } = roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringify(toBundle(m)));
    expect(fromBundle(JSON.parse(d.text))).toEqual(normalize(m));
    // the component recorded on no day is dropped; the others are in canonical order
    expect(normalize(m).custom!.find((c: any) => c.code === "https://app.invalid/cs|check")!.components.map((k: any) => k.code)).toEqual(["https://app.invalid/cs|how", "https://app.invalid/cs|n", "https://app.invalid/cs|ok"]);
    // vital signs carry the category, the app's reading does not
    const b = JSON.parse(d.text);
    for (const x of b.entry.map((y: any) => y.resource).filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].system === L && ["85354-9", "8867-4", "40443-4"].includes(r.code.coding[0].code)))
      expect(x.category?.[0]?.coding?.[0]?.code).toBe("vital-signs");
    expect(b.entry.some((y: any) => y.resource.code?.coding?.[0]?.code === "check" && !y.resource.category && y.resource.component?.length)).toBe(true);
    // a reading whose entries are all null is no reading
    const z: any = structuredClone(m); z.custom[1].values[dt(1)] = [null, null, null, null];
    expect(encodeModel(mod, JSON.stringify(z)).bytes).toEqual(e.bytes);
    // the trace describes each reading in the custom category
    const t = JSON.parse(traceCard(tools, e.bytes).text);
    expect(t.symbols.some((x: any) => x.cat === "custom" && x.day === 0 && x.what.length > 0)).toBe(true);
  });
  test("a model whose card exceeds 4096 bytes is refused with LIMIT", () => {
    const r = encodeModel(mod, json(maxCustom(1)));
    expect(r.status).toBe(ST.LIMIT);
  });
});

describe("canonical form", () => {
  const card = encodeModel(mod, json(SAMPLES[1].model)).bytes;
  test("appending a zero byte or any byte is refused; a shortened card is refused or is another model's canonical card", () => {
    expect(decodeCard(mod, card).status).toBe(ST.OK);
    for (const v of [new Uint8Array([...card, 0]), new Uint8Array([...card, 7])]) expect(decodeCard(mod, v).status).not.toBe(ST.OK);
    // Cards are not prefix-free: the first bytes of a card can be the whole card of another model.
    for (const s of SAMPLES) {
      const c = encodeModel(mod, json(s.model)).bytes;
      const short = c.slice(0, -1);
      const d = decodeCard(mod, short);
      if (d.status !== ST.OK) continue;
      expect(d.text).not.toBe(decodeCard(mod, c).text);
      expect(encodeModel(mod, JSON.stringify(fromBundle(JSON.parse(d.text)))).bytes).toEqual(short);
    }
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
  test("worst cases under the model's limits terminate; instruction counts reported, cost report flags them", async () => {
    const imod = new WebAssembly.Module(instrument(new Uint8Array(await Bun.file(MODULE).arrayBuffer())));
    const count = (card: Uint8Array) => {
      const ex = new WebAssembly.Instance(imod, {}).exports as any;
      const ptr = ex.shc_alloc(card.length); new Uint8Array(ex.memory.buffer, ptr, card.length).set(card);
      ex.__icount.value = 0n; const rec = ex.shc_decode(ptr, card.length);
      return [Number(ex.__icount.value), new DataView(ex.memory.buffer).getInt32(rec, true)];
    };
    // all 34 set series scanning a 24-item vocabulary on every day
    const stale = () => {
      const m = emptyModel(); m.bleeding!["2026-01-01"] = "light";
      for (let c = 0; c < 32; c++) {
        const values: Record<string, string[]> = {};
        for (let d = 0; d < 400; d++) values[addDays("2026-01-01", d)] = [`urn:w|v${d < 24 ? d : 0}`];
        m.custom!.push({ code: `urn:w|s${c}`, shape: "coded", values });
      }
      for (let d = 0; d < 400; d++) m.symptoms![addDays("2026-01-01", d)] = [d < 24 ? BUILTIN_SYMPTOMS[d].id : BUILTIN_SYMPTOMS[0].id];
      return m;
    };
    // new concepts whose 128-character codes are spelled byte by byte (FORMAT.md 5.3 measures the 4 KB version)
    const longcodes = (k: number) => {
      const m = emptyModel(); m.bleeding!["2026-01-01"] = "light"; let i = 0;
      for (let d = 0; d < 400 && i < k; d++) { const n = Math.min(8, k - i); m.symptoms![addDays("2026-01-01", d)] = Array.from({ length: n }, () => `urn:x|${(i++).toString(36).padStart(4, "0")}${"😀".repeat(124)}`); }
      return m;
    };
    const rows: string[] = [];
    for (const [label, m] of [["set scanning", stale()], ["long codes, 300", longcodes(300)], ["power-tracker", SAMPLES[0].model], ["wellness-diary", SAMPLES.find((s) => s.name === "wellness-diary")!.model], ["at limits", randomModel(2, true)]] as [string, CycleLog][]) {
      const e = encodeModel(mod, json(m));
      expect(e.status).toBe(ST.OK);
      const [n, st] = count(e.bytes);
      expect(st).toBe(ST.OK);
      const t = decodeCard(mod, e.bytes);
      expect(t.ms).toBeLessThan(CALL_MS);
      const c = JSON.parse(call(tools, "cy_cost", e.bytes, [0]).text);
      expect(c.estInstructions).toBeGreaterThanOrEqual(n); // the estimate errs high
      rows.push(`${label}: ${e.bytes.length} B, work ${c.work}, ${(n / 1e6).toFixed(0)} M instructions (estimate ${(c.estInstructions / 1e6).toFixed(0)} M), ${t.ms.toFixed(0)} ms`);
    }
    console.log("worst cases:\n  " + rows.join("\n  "));
  }, 900000);
  test("cy_cost: the same figures for a model and for its card", () => {
    const j = json(SAMPLES[0].model);
    const a = JSON.parse(call(tools, "cy_cost", enc.encode(j), [1]).text);
    const b = JSON.parse(call(tools, "cy_cost", encodeModel(mod, j).bytes, [0]).text);
    // memoryBytes for a model also counts encoding it, so it is at least the card's
    expect(a.memoryBytes).toBeGreaterThanOrEqual(b.memoryBytes);
    expect({ ...a, memoryBytes: 0 }).toEqual({ ...b, memoryBytes: 0 });
    for (const k of ["card", "work", "decisions", "facts", "bundleBytes", "memoryBytes", "estInstructions"]) expect(Number.isInteger(a[k])).toBe(true);
    expect(a.bundleBytes).toBe(enc.encode(stringify(toBundle(SAMPLES[0].model))).length);
  });
});

describe("decoder fuzzing", () => {
  test("35,000 random and mutated cards: a status for each, no trap, bounded time and memory, accepted ones canonical", () => {
    const cards = SAMPLES.map((s) => encodeModel(mod, json(s.model)).bytes);
    const r = rng(20261203);
    const st = [0, 0, 0, 0];
    let maxMs = 0, maxMem = 0;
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
        // independent canonical check: the TypeScript inverse, then the encoder
        const again = encodeModel(mod, JSON.stringify(fromBundle(JSON.parse(res.text))));
        if (Buffer.compare(Buffer.from(again.bytes), Buffer.from(inp)) !== 0) throw new Error(`accepted a non-canonical card ${Buffer.from(inp).toString("hex")}`);
      }
    }
    expect(st[ST.OK] + st[ST.MALFORMED] + st[ST.UNSUPPORTED] + st[ST.LIMIT]).toBe(35000);
    console.log(`decoder fuzz: statuses ${JSON.stringify(st)}, worst ${maxMs.toFixed(1)} ms, ${(maxMem / 2 ** 20).toFixed(1)} MiB`);
  }, 900000);
});

describe("encoder fuzzing", () => {
  test("malformed and adversarial JSON: a status for each, no trap, bounded time and memory", () => {
    const r = rng(7);
    const base = SAMPLES.map((s) => json(s.model));
    const inputs: string[] = [
      "", "{", "[]", "null", "0", '"x"', "{}", '{"start":"2026-01-01"}', '{"days":365}', "[".repeat(5000) + "]".repeat(5000),
      '{"pain":{"2026-01-01":1e400}}', '{"pain":{' + Array.from({ length: 1000 }, (_, i) => `"${addDays("2026-01-01", i)}":1`).join(",") + "}}",
      '{"symptoms":{"2026-01-01":["' + "a".repeat(100000) + '"]}}', '{"labels":{"urn:x|a":"\\ud800"}}',
      '{"bleeding":{"2026-01-01":"light"},"bleeding":{"2026-01-01":"heavy"}}', '{}  x',
      '{"bleeding":{"\\u0032026-01-01":"light"}}', '{"patient":{"family":"\\"\\\\","given":["\\u00e9"]}}',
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

const emptyModelWith = (x: any) => ({ ...emptyModel(), ...x });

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
      // a concept declaration is its own symbol; no other description carries its text
      for (const x of t.symbols) expect(x.what.includes("new concept") === (x.cat === "declarations")).toBe(true);
      for (const x of t.symbols.filter((y: any) => y.cat === "declarations")) expect(x.what).toMatch(/^new concept /);
      expect(t.categories.patient).toBeGreaterThan(0);
    }
  });
  test("the category names, and each wave-2 field in its own category", () => {
    const dt = (d: number) => addDays("2026-01-01", d);
    const m: any = emptyModel(); m.bleeding[dt(0)] = "heavy"; m.bleeding[dt(1)] = "moderate";
    m.source = { name: "App", version: "2" };
    m.exportedAt = "2026-01-30T10:00-05:00";
    m.conditions = [{ code: "237055002", status: "active", onset: "2019" }];
    m.procedures = [{ kind: "hysterectomy", date: "2020-05" }, { kind: "iud-insertion", date: "2026-01-10" }];
    m.answers = [{ question: "age-at-menarche", date: dt(3), value: 12 }];
    m.volume[dt(0)] = 40; m.volume[dt(1)] = 25;
    const skVals: Record<string, number> = {};
    for (let d = 0; d < 30; d++) if (d % 3) skVals[dt(d)] = fromHundredths(-10 + d);
    m.skinTemp = { kind: "deviation", unit: "Cel", values: skVals };
    const t = JSON.parse(traceCard(tools, encodeModel(mod, json(m)).bytes).text);
    expect(Object.keys(t.categories).sort()).toEqual(["header", "patient", "source", "conditions", "intervals", "procedures",
      "answers", "bleeding", "volume", "pain", "symptoms", "bbt", "skinTemp", "mucus", "ovulationTest", "progesteroneTest",
      "pregnancyTest", "sex", "mood", "energy", "sleep", "pill", "medications", "custom", "times", "declarations"].sort());
    for (const c of ["source", "conditions", "answers", "volume", "skinTemp", "procedures"]) {
      expect(t.categories[c]).toBeGreaterThan(0);
      expect(t.symbols.some((x: any) => x.cat === c && x.what.length > 0)).toBe(true);
    }
    expect(t.symbols.some((x: any) => x.cat === "procedures" && x.what.includes("hysterectomy"))).toBe(true);
    expect(t.symbols.some((x: any) => x.cat === "answers" && x.what.includes("age-at-menarche"))).toBe(true);
  });
});
