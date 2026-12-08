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
import { errors, normalize, emptyModel, validateJson, addDays, fromHundredths, keyToCC, BUILTIN_SYMPTOMS, SYMPTOM_KIND, MAX_DAYS, SYS, type CodeableConcept, type CycleLog } from "./model-lib.ts";
import { fromBundle, stringify, stringifyCardContents, toBundle } from "./to-bundle.ts";
import { SAMPLES, coarsen, rng, type CoarsenOptions } from "./sample.ts";
import { alternating, badCases, copiesMatchSource, corrupt, maxCustom, randomModel, uniformNoise } from "./codec-fixtures.ts";
import { asBufferSource } from "../../src/encoding.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { callCodecExport, LIMITS, readCodecInfo } from "../../src/host.ts";
import { instrument } from "./wasm-count.ts";

const MODULE = new URL("./cycle-log.wasm", import.meta.url);
const TOOLS = new URL("./cycle-log-tools.wasm", import.meta.url);
const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const MAX_MEMORY = LIMITS.memoryBytes;
const COARSENINGS: { label: string; opt: CoarsenOptions }[] = [
  { label: "sleep 30 min, mood 5-pt, BBT 0.05", opt: { sleepStep: 30, moodPoints: 5, bbtStep: 5 } },
  { label: "sleep 60 min, mood 3-pt, BBT 0.1", opt: { sleepStep: 60, moodPoints: 3, bbtStep: 10 } },
  { label: "sleep 60 min, mood 3-pt, BBT unchanged", opt: { sleepStep: 60, moodPoints: 3 } },
];

const mod = await WebAssembly.compile(new Uint8Array(await Bun.file(MODULE).arrayBuffer()));
const tools = await WebAssembly.compile(new Uint8Array(await Bun.file(TOOLS).arrayBuffer()));
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
const golden = JSON.parse(await Bun.file(new URL("./golden.json", import.meta.url)).text());
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const json = (m: CycleLog) => stringifyCardContents(m);
const unwrap = (decodedText: string) => JSON.parse(decodedText).bundle;

const encodeModel = (m: WebAssembly.Module, modelJson: string) =>
  callCodecExport(m, "shc_encode", modelJson);
const decodeCard = (m: WebAssembly.Module, card: Uint8Array) =>
  callCodecExport(m, "shc_decode", card, { maxInputBytes: Infinity });

/** Diagnostic helper for cycle-log-tools.wasm non-ABI exports (cy_trace, cy_encode_mode, cy_sizes, cy_cost). */
function callTools(fn: string, input: Uint8Array, extra: number[] = []) {
  const inst = new WebAssembly.Instance(tools, {});
  const ex = inst.exports as Record<string, any>;
  const mem: WebAssembly.Memory = ex.memory;
  const ptr: number = ex.shc_alloc(input.length) >>> 0;
  if (ptr === 0 && input.length > 0) throw new Error("shc_alloc returned 0");
  new Uint8Array(mem.buffer, ptr, input.length).set(input);
  const rec: number = ex[fn](ptr, input.length, ...extra) >>> 0;
  const v = new DataView(mem.buffer);
  const status = v.getInt32(rec, true);
  const outPtr = v.getUint32(rec + 4, true);
  const outLen = v.getUint32(rec + 8, true);
  const bytes = new Uint8Array(mem.buffer, outPtr, outLen).slice();
  return { status, bytes, text: fn === "cy_encode_mode" && status === 0 ? "" : dec.decode(bytes) };
}
const traceCard = (card: Uint8Array) => callTools("cy_trace", card);

/** Per-call wall-clock limit that still catches a hang: far above the slowest card
 *  the model allows (about half a second on a desktop; FORMAT.md 5.3). */
const CALL_MS = 30000;
const CARD_LIMIT = /exceeds? 4096 bytes/;
/** The reference for refusals: validateJson on the exact text given to the encoder. */
const reference = (text: string) => validateJson(text).filter((x) => x.level === "error");
const names = (msg: string, _errs: { path: string }[]) => msg.length > 0;

async function roundTrip(m: CycleLog) {
  const e = await encodeModel(mod, json(m));
  if (e.status !== ST.OK) return { e, d: null as any };
  return { e, d: await decodeCard(mod, e.bytes) };
}

describe("fixtures", () => {
  test("the copied generator and invalid-case table match cycle-log.test.ts", async () => {
    expect(await copiesMatchSource()).toBe(true);
  });
});

describe("static audit (CODEC-ABI.md v0.2)", () => {
  test("cycle-log.wasm: no imports (so no reachable panic), no start, within host rails (8 MiB module, host-policy memory), no float/SIMD/threads/ref-types", async () => {
    const bytes = new Uint8Array(await Bun.file(MODULE).arrayBuffer());
    const a = auditWasm(bytes, { mode: "codec" });
    expect(a.violations).toEqual([]);
    expect(bytes.length).toBeLessThanOrEqual(8 * 2 ** 20);
    expect(a.memoryMaxPages).toBeUndefined();
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name).sort()).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });
  test("shc_info() returns valid static CODEC-ABI v0.2 metadata and matches readCodecInfo()", async () => {
    expect(await readCodecInfo(mod)).toEqual({
      abi: "0.2",
      name: "cycle-log",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle",
        "https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle",
      ],
      hasEncode: true,
    });
    expect(await readCodecInfo(tools)).toEqual({
      abi: "0.2",
      name: "cycle-log",
      version: "0.2.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle",
        "https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle",
      ],
      hasEncode: true,
      maxMemoryPages: 1024,
    });
  });
  test("cycle-log-tools.wasm: the same rules, apart from its extra (non-registry) exports", async () => {
    const bytes = new Uint8Array(await Bun.file(TOOLS).arrayBuffer());
    const extra = ["cy_trace", "cy_encode_p", "cy_decode_p", "cy_sizes", "cy_encode_mode", "cy_cost"];
    const a = auditWasm(bytes, { mode: "codec", maxMemoryPages: 1024 });
    const v = a.violations.filter((x) => !extra.some((e) => x.startsWith(`unexpected export ${e} `)));
    expect(v).toEqual([]);
    expect(a.memoryMaxPages).toBe(1024);
    expect(bytes.length).toBeLessThanOrEqual(8 * 2 ** 20);
    expect(WebAssembly.Module.imports(tools)).toEqual([]);
  });
});

describe("D5 (resource:N) compliance", () => {
  test("every decoded sample emits resource:N fullUrls and zero relative Type/id references", async () => {
    const collectRefs = (node: unknown, out: string[]) => {
      if (Array.isArray(node)) { for (const x of node) collectRefs(x, out); return; }
      if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (k === "reference" && typeof v === "string") out.push(v);
          else collectRefs(v, out);
        }
      }
    };
    for (const s of SAMPLES) {
      const { e, d } = await roundTrip(s.model);
      expect(e.status).toBe(ST.OK);
      expect(d.status).toBe(ST.OK);
      const b = unwrap(d.text);
      expect(b.type).toBe("collection");
      const fullUrls = new Set<string>();
      for (let i = 0; i < b.entry.length; i++) {
        expect(b.entry[i].fullUrl).toBe(`resource:${i}`);
        fullUrls.add(b.entry[i].fullUrl);
      }
      const refs: string[] = [];
      collectRefs(b, refs);
      for (const r of refs) {
        expect(r).toMatch(/^resource:\d+$/);
        expect(fullUrls.has(r)).toBe(true);
      }
    }
  });
});

describe("samples decode to the golden Bundle bytes", () => {
  for (const s of SAMPLES) {
    test(s.name, async () => {
      const { e, d } = await roundTrip(s.model);
      expect(e.status).toBe(ST.OK);
      expect(d.status).toBe(ST.OK);
      expect(d.text).toBe(stringifyCardContents(s.model));
      expect(sha(JSON.stringify(unwrap(d.text)))).toBe(golden[s.name].bundleSha256);
      expect(e.bytes.length).toBeLessThanOrEqual(4096);
    });
  }
  for (const c of COARSENINGS) {
    test(`power-tracker coarsened: ${c.label}`, async () => {
      const m = coarsen(SAMPLES[0].model, c.opt);
      const { d } = await roundTrip(m);
      expect(d.text).toBe(stringifyCardContents(m));
    });
  }
  test("minimal anonymous bundle, one-day leap day, 10,000-day span, multi-year bleeding, named patient, exportedAt, unified procedures, natural decimals", async () => {
    // Bare {} is rejected under Full FHIR Lockdown; minimal anonymous clinical bundle encodes cleanly
    expect((await encodeModel(mod, "{}")).status).toBe(ST.MALFORMED);
    const emptyRes = await encodeModel(mod, stringifyCardContents(emptyModel()));
    expect(emptyRes.status).toBe(ST.OK);
    const emptyDec = await decodeCard(mod, emptyRes.bytes);
    expect(emptyDec.status).toBe(ST.OK);
    expect(emptyDec.text).toBe(stringifyCardContents(emptyModel()));
    expect(emptyDec.text).not.toContain("tracking-window");

    const one = emptyModel(); one.bleeding = [{ date: "2028-02-29", value: "heavy" }];
    const maxStart = addDays("2099-12-31", -(MAX_DAYS - 1));
    const max = emptyModel();
    max.bleeding = [{ date: "2099-12-31", value: "no-bleeding" }];
    max.intervals = [{ kind: "pregnant", start: maxStart, end: "2099-12-31" }];
    const tenYr = emptyModel();
    tenYr.bleeding = [];
    for (let d = 0; d < 3650; d += 28) {
      for (let k = 0; k < 5 && d + k < 3650; k++) tenYr.bleeding.push({ date: addDays("2016-01-01", d + k), value: k === 0 ? "light" : k <= 2 ? "moderate" : "spotting" });
    }
    const named = emptyModel();
    named.patient = { family: 'O"Neil \\ Ünal', given: ["Ana", "María José"], birthDate: "1990-12" };
    // ExportedAt + timed procedure with NO dated facts
    const procOnly = emptyModel();
    procOnly.exportedAt = "2026-06-15T09:30:00-05:00";
    procOnly.procedures = [{ date: "2026-03-10T14:45-05:00", code: "iud-insertion" }, { date: "2035-05", code: "hysterectomy" }];
    // ExportedAt with non-zero seconds + natural decimals + procedures before & after dated span (including Z)
    const rich = emptyModel();
    rich.exportedAt = "2026-06-15T09:30:42+05:30";
    rich.bleeding = [{ date: "2026-01-10", value: "moderate" }];
    rich.bbt = { unit: "Cel", entries: [{ date: "2026-01-10", value: 36.5 }, { date: "2026-01-11", value: 36.52 }] };
    rich.skinTemp = { kind: "deviation", unit: "Cel", entries: [{ date: "2026-01-10", value: -0.31 }, { date: "2026-01-11", value: 0 }] };
    rich.medications = [{ date: "2026-01-10", code: "ibuprofen", status: "taken", dose: { value: 32.5, unit: "mg" } }];
    rich.procedures = [
      { date: "2018-04-02T08:15-04:00", code: "d-and-c" },
      { date: "2026-01-10T11:00-05:00", code: "iud-insertion" },
      { date: "2031-07-19T16:20Z", code: "iud-removal" },
    ];
    for (const m of [emptyModel(), one, max, tenYr, named, procOnly, rich]) {
      const { e, d } = await roundTrip(m);
      expect(e.status).toBe(ST.OK);
      expect(d.status).toBe(ST.OK);
      expect(d.text).toBe(stringifyCardContents(m));
      expect(fromBundle(unwrap(d.text))).toEqual(normalize(m));
    }
    const richDec = (await roundTrip(rich)).d.text;
    expect(richDec).toContain('"type":"collection","timestamp":"2026-06-15T09:30:42+05:30","entry":[');
    const procOnlyDec = (await roundTrip(procOnly)).d.text;
    expect(procOnlyDec).toContain('"type":"collection","timestamp":"2026-06-15T09:30:00-05:00","entry":[');
  });
});

describe("random models (the existing generator)", () => {
  test("3000 random models: byte-exact, or refused LIMIT by the card-size limit", async () => {
    let ok = 0, limited = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const m = randomModel(seed);
      const want = stringifyCardContents(m);
      const { e, d } = await roundTrip(m);
      if (e.status === ST.LIMIT) { expect(e.text).toMatch(CARD_LIMIT); limited++; continue; }
      expect(e.status).toBe(ST.OK);
      if (d.text !== want) throw new Error(`seed ${seed}: decoded Bundle differs`);
      ok++;
    }
    expect(ok).toBeGreaterThan(2750); // near-full random models with times, repeats, escape displays/texts, and text-only tags push ~217 over 4096 B
    console.log(`random models: ${ok} round trips, ${limited} refused LIMIT`);
  }, 600000);
  test("models at the generator's limits all round-trip", async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const m = randomModel(seed, true);
      const { e, d } = await roundTrip(m);
      expect(e.status).toBe(ST.OK);
      expect(d.text).toBe(stringifyCardContents(m));
    }
  }, 300000);
});

describe("Full FHIR Lockdown encoder refusals", () => {
  test("rejects bare Bundle, empty {}, draft CycleLog, duplicate keys, unknown keys, contained, extensions, dangling refs, and bad numbers", async () => {
    const validEnv = stringifyCardContents(SAMPLES[3]!.model);
    const validObj = JSON.parse(validEnv);
    const badPayloads: string[] = [
      "{}",
      JSON.stringify(validObj.bundle), // bare Bundle
      JSON.stringify(SAMPLES[3]!.model), // draft model
      validEnv.replace('"type":"collection"', '"type":"collection","type":"collection"'), // duplicate key
      JSON.stringify({ bundle: { ...validObj.bundle, extra: 1 } }),
      JSON.stringify({ bundle: { ...validObj.bundle, type: "document" } }),
      JSON.stringify({
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } },
            { fullUrl: "resource:1", resource: { resourceType: "Patient", id: "1" } },
          ],
        },
      }),
      JSON.stringify({
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0", telecom: [{ system: "phone", value: "555-0100" }] } },
          ],
        },
      }),
      JSON.stringify({
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0", contained: [{ resourceType: "Organization", id: "o1" }] } },
          ],
        },
      }),
      JSON.stringify({
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0", birthDate: "1990-01-01", _birthDate: { id: "x" } } },
          ],
        },
      }),
      '{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"72514-3","display":"Pain severity - 0-10 verbal numeric rating [Score] - Reported"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-01-01","valueQuantity":{"value":2.0,"unit":"{score}","system":"http://unitsofmeasure.org","code":"{score}"}}}]}}',
      '{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"http://loinc.org","code":"72514-3","display":"Pain severity - 0-10 verbal numeric rating [Score] - Reported"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-01-01","valueQuantity":{"value":-0,"unit":"{score}","system":"http://unitsofmeasure.org","code":"{score}"}}}]}}',
      '{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"basal-body-temperature","display":"Basal body temperature"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-01-01","valueQuantity":{"value":3.65e1,"unit":"Cel","system":"http://unitsofmeasure.org","code":"Cel"}}}]}}',
    ];
    for (const payload of badPayloads) {
      const r = await encodeModel(mod, payload);
      expect(r.status).toBe(ST.MALFORMED);
    }
  });
  test("built-in Observation codes as escape values, SNOMED/LOINC/RxNorm displays & texts, text-only concepts, and vital-signs category", async () => {
    const m = emptyModel(); m.bleeding = [{ date: "2026-01-01", value: "light" }];
    m.symptoms = [
      { date: "2026-01-02", value: { coding: [{ system: SYS.loinc, code: "8310-5", display: "Body temperature" }], text: "Felt feverish" } },
      { date: "2026-01-02", value: { coding: [{ system: SYS.proposed, code: "menstrual-bleeding" }] } },
      { date: "2026-01-02", value: { coding: [{ system: SYS.obsCat, code: "vital-signs", display: "VS" }] } },
      { date: "2026-01-02", value: { coding: [{ system: SYS.loinc, code: "72514-3", display: "Pain" }] } },
      { date: "2026-01-02", value: { coding: [{ system: SYS.sct, code: "399939002", display: "Hirsutism" }], text: "Facial hair growth" } },
      { date: "2026-01-02", value: { text: "Brain fog" } },
    ];
    m.mood = [
      { date: "2026-01-01", value: { coding: [{ system: SYS.sct, code: "84229001" }] } },
      { date: "2026-01-02", value: { coding: [{ system: SYS.proposed, code: "symptom" }] } },
      { date: "2026-01-03", value: { text: "Overwhelmed" } },
    ];
    m.pregnancyTest = [{ date: "2026-01-01", value: { coding: [{ system: SYS.sct, code: "260385009", display: "Negative" }] } }];
    m.medications = [
      { date: "2026-01-01", code: "ibuprofen", status: "taken", dose: { value: 400, unit: "mg" } },
      { date: "2026-01-02", code: { coding: [{ system: SYS.rxnorm, code: "197805", display: "ibuprofen 400 MG Oral Tablet" }], text: "Advil 400mg" }, status: "taken" },
      { date: "2026-01-03", code: { text: "Ginger tea" }, status: "taken" },
    ];
    m.conditions = [
      { code: "pcos", status: "active" },
      { code: { coding: [{ system: SYS.icd10cm, code: "E28.2", display: "Polycystic ovarian syndrome" }], text: "PCOS (clinic dx)" }, status: "active" },
      { code: { text: "Suspected adenomyosis" }, status: "active" },
    ];
    m.custom = [
      { code: { coding: [{ system: SYS.obsCat, code: "vital-signs" }] }, valueType: "boolean", entries: [{ date: "2026-01-01", value: true }, { date: "2026-01-03", value: false }] },
      { code: { text: "Daily tag" }, valueType: "coded", entries: [{ date: "2026-01-01", value: { text: "Walked 5km" } }, { date: "2026-01-02", value: { text: "Yoga" } }] },
    ];
    const { e, d } = await roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringifyCardContents(m));
    expect(fromBundle(unwrap(d.text))).toEqual(normalize(m));
    // Verify offline escape displays & texts and text-only concepts survived intact in FHIR JSON
    expect(d.text).toContain('"display":"Body temperature"}],"text":"Felt feverish"');
    expect(d.text).toContain('"display":"Hirsutism"}],"text":"Facial hair growth"');
    expect(d.text).toContain('"display":"ibuprofen 400 MG Oral Tablet"}],"text":"Advil 400mg"');
    expect(d.text).toContain('"valueCodeableConcept":{"text":"Brain fog"}');
    expect(d.text).toContain('"medicationCodeableConcept":{"text":"Ginger tea"}');
    expect(d.text).toContain('"code":{"text":"Daily tag"}');
    // unnormalized input (with displays on built-ins/vital-signs) produces the same card bytes after toBundle normalization
    const rawRes = await encodeModel(mod, stringifyCardContents(m));
    expect(rawRes.status).toBe(ST.OK);
    expect(rawRes.bytes).toEqual(e.bytes);
    // conflicting displays on a non-built-in concept (including SNOMED/custom) are refused
    for (const conflict of [
      {
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } },
            { fullUrl: "resource:1", resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: SYS.proposed, code: "symptom", display: "Symptom" }] }, subject: { reference: "resource:0" }, effectiveDateTime: "2026-01-01", valueCodeableConcept: { coding: [{ system: "urn:x", code: "a", display: "One" }] } } },
            { fullUrl: "resource:2", resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: SYS.proposed, code: "symptom", display: "Symptom" }] }, subject: { reference: "resource:0" }, effectiveDateTime: "2026-01-02", valueCodeableConcept: { coding: [{ system: "urn:x", code: "a", display: "Two" }] } } },
          ],
        },
      },
      {
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            { fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } },
            { fullUrl: "resource:1", resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: SYS.proposed, code: "symptom", display: "Symptom" }] }, subject: { reference: "resource:0" }, effectiveDateTime: "2026-01-01", valueCodeableConcept: { coding: [{ system: SYS.sct, code: "25064002" }], text: "Forbidden on built-in" } } },
          ],
        },
      },
    ]) {
      const r = await encodeModel(mod, JSON.stringify(conflict));
      expect(r.status).toBe(ST.MALFORMED);
    }
  });
  test("a model whose Bundle is over 4 MiB is encoded and decodes (large output is not refused)", async () => {
    const m = emptyModel(); // a ~2,750-byte card and a >4 MiB Bundle
    const extras: CodeableConcept[] = Array.from({ length: 25 }, (_, i) => ({
      coding: [{
        system: `urn:${"x".repeat(200)}`,
        code: `${"c".repeat(100)}${i}`,
        display: "L".repeat(128),
      }],
    }));
    const allSyms = [...SYMPTOM_KIND, ...extras];
    m.symptoms = [];
    for (let d = 0; d < 165; d++) {
      const date = addDays("2026-01-01", d);
      for (const value of allSyms) m.symptoms.push({ date, value });
    }
    expect(errors(m)).toEqual([]);
    const r = await encodeModel(mod, stringifyCardContents(m));
    expect(r.status).toBe(ST.OK);
    const d = await decodeCard(mod, r.bytes);
    expect(d.status).toBe(ST.OK);
    expect(d.bytes.length).toBeGreaterThan(4 * 1024 * 1024);
    expect(d.text).toBe(stringifyCardContents(m));
  });
  test("v4 spellings that normalize: CodeableConcept folding, readable enums, Z/:00 times, display/text stripping & propagation, unsorted lists, absolute skin temperature, exportedAt", async () => {
    const m: any = emptyModel(); m.bleeding = [{ date: "2026-01-01", value: "light" }];
    m.exportedAt = "2026-01-20T08:00:00Z";
    m.source = { name: 'App "ü" \\ 😀', version: null };
    m.conditions = [
      { code: { coding: [{ system: SYS.sct, code: "76498008", display: "Postmenopausal" }] }, status: null, onset: "2019-03" },
      { code: { coding: [{ system: SYS.sct, code: "237055002" }] }, onset: "2028-01-20" },
      { code: { coding: [{ system: "https://app.invalid/cs", code: "x", display: "X" }], text: "Plain X" } },
    ];
    m.intervals = [
      { kind: "breastfeeding", start: "2026-01-01", end: "2026-01-03" },
      { code: { coding: [{ system: SYS.loinc, code: "82810-3" }] }, value: { coding: [{ system: SYS.loinc, code: "LA15173-0" }] }, start: "2026-01-04", end: "2026-01-05" },
    ];
    m.answers = [
      { date: "2026-01-05T09:00:00Z", question: "periods-stopped", value: { coding: [{ system: SYS.loinc, code: "LA32-8", display: "No" }] } },
      { date: "2026-01-05", question: "usual-cycle-length", value: { coding: [{ system: "https://app.invalid/cs", code: "odd", display: "Odd" }], text: "Irregular" } },
      { date: "2026-01-01", question: "age-at-menarche", value: 13 },
    ];
    m.procedures = [
      { date: "2026-01-05", code: "polypectomy" },
      { date: "2019", code: { coding: [{ system: SYS.sct, code: "236886002", display: "Hysterectomy" }] } },
      { date: "2019-12-31", code: "d-and-c" },
      { date: "2019", code: { coding: [{ system: "https://app.invalid/cs", code: "p" }] } },
      { date: "2027-06-01", code: "iud-removal" },
    ];
    m.symptoms = [
      { date: "2026-01-01", value: { coding: [{ system: "https://app.invalid/cs", code: "odd" }] } },
      { date: "2026-01-01", value: { coding: [{ system: SYS.sct, code: "25064002", display: "Headache" }] } },
    ];
    m.medications = [
      { date: "2026-01-01", code: { coding: [{ system: SYS.sct, code: "38268001", display: "Ibuprofen" }] }, status: "taken" },
    ];
    m.bbt = { unit: "Cel", entries: [{ date: "2026-01-01T06:30:00Z", value: 36.5, excluded: true, excludeReason: { coding: [{ system: SYS.proposed, code: "exclude-fever", display: "Fever" }] } }] };
    m.skinTemp = { kind: "absolute", unit: "[degF]", entries: [{ date: "2026-01-01", value: 97 }, { date: "2026-01-03", value: 97.1 }] };
    m.volume = [{ date: "2026-01-01", value: 35 }, { date: "2026-01-02", value: 0 }];
    expect(errors(m)).toEqual([]);
    const { e, d } = await roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringifyCardContents(m));
    expect(fromBundle(unwrap(d.text))).toEqual(normalize(m));
    // the same with the encoder given the unnormalized text
    const r = await encodeModel(mod, stringifyCardContents(m));
    expect(r.status).toBe(ST.OK);
    expect(r.bytes).toEqual(e.bytes);
  });
  test("the reduced flag: SUBSETTED tag, both ways, and a header symbol in the trace", async () => {
    for (const reduced of [false, true]) {
      const m: any = emptyModel(); m.bleeding = [{ date: "2026-01-01", value: "heavy" }]; m.reduced = reduced;
      const { e, d } = await roundTrip(m);
      expect(e.status).toBe(ST.OK);
      expect(d.text).toBe(stringifyCardContents(m));
      expect(d.text.includes('"meta":{"tag":[{"system":"http://terminology.hl7.org/CodeSystem/v3-ObservationValue","code":"SUBSETTED","display":"subsetted"}]}')).toBe(reduced);
      expect(fromBundle(unwrap(d.text)).reduced).toBe(reduced ? true : undefined);
      const t = JSON.parse(traceCard(e.bytes).text);
      expect(t.categories.header).toBeGreaterThan(0);
    }
    // null and absent mean not reduced
    const n: any = emptyModel(); n.bleeding = [{ date: "2026-01-01", value: "heavy" }]; n.reduced = null;
    expect((await encodeModel(mod, stringifyCardContents(n))).bytes).toEqual((await encodeModel(mod, json({ ...n, reduced: false }))).bytes);
  });
  test("entries and times of day: every kind of series, both ways, canonical spelling, and the trace", async () => {
    const m: any = emptyModel();
    const L = SYS.loinc;
    const dt = (d: number) => addDays("2026-03-01", d);
    const t = (h: number, mi: number, off = "-05:00", s = 0) => `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}${s ? ":" + String(s).padStart(2, "0") : ""}${off}`;
    m.bbt = { unit: "Cel", entries: [] };
    m.mood = []; m.symptoms = []; m.medications = [];
    for (let d = 0; d < 40; d++) {
      const date = dt(d);
      // BBT habitual with a DST change on day 20
      m.bbt.entries.push({ date: `${date}T${t(6, 30 + (d % 4), d < 20 ? "-05:00" : "-04:00")}`, value: fromHundredths(3640 + (d % 7)) });
      if (d % 2) m.mood.push({ date: `${date}T${t(22, 0)}`, value: "pleasant" });
      // symptoms at their own times, a cramp twice
      if (d % 3 === 0) {
        m.symptoms.push({ date: `${date}T${t(9, 0)}`, value: "headache" });
        m.symptoms.push({ date: `${date}T${t(21, 0)}`, value: "menstrual-cramp" });
        if (d % 6 === 0) m.symptoms.push({ date: `${date}T${t(7, 15)}`, value: "menstrual-cramp" });
      }
      if (d % 4 === 0) {
        m.medications.push({ date: `${date}T${t(8, 0)}`, code: "ibuprofen", status: "taken" });
        m.medications.push({ date: `${date}T${t(20, 0)}`, code: "ibuprofen", status: "not-taken" });
      }
    }
    // bleeding: spotting in the morning, the flow in the evening; untimed days; seconds
    m.bleeding = [
      { date: `${dt(0)}T${t(8, 2, "-05:00", 41)}`, value: "spotting" },
      { date: `${dt(0)}T${t(19, 30)}`, value: "moderate" },
      { date: dt(1), value: "heavy" },
      { date: `${dt(2)}T08:15:00-05:00`, value: "light" },
      { date: dt(4), value: "no-bleeding" },
    ];
    // two pain scores, one without a time; three untimed scores the next day
    m.pain = [
      { date: `${dt(0)}T${t(20, 0)}`, value: 6 },
      { date: dt(0), value: 4 },
      { date: dt(1), value: 2 },
      { date: dt(1), value: 7 },
      { date: dt(1), value: 5 },
    ];
    const bpSys: CodeableConcept = { coding: [{ system: L, code: "8480-6" }] };
    const bpDia: CodeableConcept = { coding: [{ system: L, code: "8462-4" }] };
    const bpEntries: any[] = [];
    const waterEntries: any[] = [];
    const caffEntries: any[] = [];
    for (let d = 0; d < 40; d++) {
      if (d % 5 === 0) {
        bpEntries.push({ date: `${dt(d)}T${t(7, 10)}`, components: [{ code: bpSys, value: 128 }, { code: bpDia, value: 84 }] });
        bpEntries.push({ date: `${dt(d)}T${t(21, 40)}`, components: [{ code: bpSys, value: 121 }] });
      }
      if (d % 2 === 0) {
        waterEntries.push({ date: `${dt(d)}T${t(9, 0)}`, value: true });
        waterEntries.push({ date: `${dt(d)}T${t(15, 0)}`, value: true });
      }
      if (d % 3 === 0) {
        caffEntries.push({ date: dt(d), value: 80 });
        caffEntries.push({ date: `${dt(d)}T${t(14, 0)}`, value: 120 });
      }
    }
    m.custom = [
      { code: { coding: [{ system: L, code: "85354-9" }] }, valueType: "components", components: [{ code: bpSys, valueType: "quantity", unit: "mm[Hg]" }, { code: bpDia, valueType: "quantity", unit: "mm[Hg]" }], entries: bpEntries },
      { code: { coding: [{ system: "https://app.invalid/cs", code: "water" }] }, valueType: "boolean", entries: waterEntries },
      { code: { coding: [{ system: "https://app.invalid/cs", code: "caffeine" }] }, valueType: "quantity", unit: "mg", entries: caffEntries },
    ];
    m.answers = [
      { date: `${dt(3)}T09:00+00:00`, question: "age-at-menarche", value: 12 },
      { date: `${dt(3)}T10:00Z`, question: "age-at-menarche", value: 13 },
    ];
    m.procedures = [{ date: "2026-03-10T14:45-05:00", code: "iud-insertion" }, { date: "2019", code: "hysterectomy" }];
    expect(errors(m)).toEqual([]);
    const n: any = normalize(m);
    expect(n.bleeding.find((e: any) => e.date.startsWith(dt(2)))).toEqual({ date: `${dt(2)}T08:15-05:00`, value: "light" });
    expect(n.pain.filter((e: any) => e.date.startsWith(dt(0)))).toEqual([{ date: dt(0), value: 4 }, { date: `${dt(0)}T20:00-05:00`, value: 6 }]);
    expect(n.pain.filter((e: any) => e.date.startsWith(dt(1)))).toEqual([{ date: dt(1), value: 2 }, { date: dt(1), value: 5 }, { date: dt(1), value: 7 }]);
    expect(n.symptoms.filter((e: any) => e.date.startsWith(dt(0)))).toEqual([
      { date: `${dt(0)}T07:15-05:00`, value: "menstrual-cramp" },
      { date: `${dt(0)}T09:00-05:00`, value: "headache" },
      { date: `${dt(0)}T21:00-05:00`, value: "menstrual-cramp" },
    ]);
    const { e, d } = await roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringifyCardContents(m));
    expect(fromBundle(unwrap(d.text))).toEqual(n);
    expect(d.text).toContain('"effectiveDateTime":"2026-03-01T08:02:41-05:00"');
    expect(d.text).toContain('"effectiveDateTime":"2026-03-21T06:30:00-04:00"');
    expect(d.text).toContain('"performedDateTime":"2026-03-10T14:45:00-05:00"');
    // the same model spelled canonically gives the same card
    expect((await encodeModel(mod, json(n))).bytes).toEqual(e.bytes);
    const tr = JSON.parse(traceCard(e.bytes).text);
    const tsyms = tr.symbols.filter((x: any) => x.cat === "times");
    expect(tsyms.length).toBeGreaterThan(0);
    expect(tsyms[0].what).toContain("times of day");
    expect(tsyms.some((x: any) => x.what.startsWith("bbt times of day:"))).toBe(true);
    expect(tsyms.some((x: any) => x.what === "mood times of day: 20 of 20 facts, all at 22:00-05:00")).toBe(true);
    expect(tr.symbols.some((x: any) => x.cat === "pain" && x.what === "pain: 3 further entries on 2 days")).toBe(true);
    expect(tr.symbols.some((x: any) => x.cat === "bbt" && x.what === "bbt: one entry a day")).toBe(true);
    // no times and no repeats cost one flag, well under a bit
    const plain = await encodeModel(mod, json(emptyModelWith({ pain: [{ date: "2026-03-01", value: 4 }, { date: "2026-03-02", value: 3 }] })));
    const pt = JSON.parse(traceCard(plain.bytes).text);
    expect(pt.categories.times).toBeLessThan(256);
    expect(pt.symbols.filter((x: any) => x.cat === "times").map((x: any) => x.what)).toEqual(["no times of day and one entry per series per day on this card"]);
  });
  test("quantities below 10^9 at any scale, and any number of entries on one day", async () => {
    const m: any = emptyModel();
    m.custom = [
      { code: { coding: [{ system: "urn:x", code: "big" }] }, valueType: "quantity", unit: "mg", entries: [{ date: "2026-01-01", value: 999999999.999999 }, { date: "2026-01-02", value: -999999999.999999 }, { date: "2026-01-03", value: 0.000001 }] },
      { code: { coding: [{ system: "urn:x", code: "int" }] }, valueType: "quantity", unit: "mg", entries: [{ date: "2026-01-01", value: 999999999 }, { date: "2026-01-02", value: -999999999 }] },
      { code: { coding: [{ system: "urn:x", code: "many" }] }, valueType: "quantity", unit: "mg", entries: Array.from({ length: 5000 }, (_, i) => ({ date: "2026-01-01", value: i })) },
    ];
    expect(errors(m)).toEqual([]);
    const { e, d } = await roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringifyCardContents(m));
    expect(d.text).toContain('"value":999999999.999999');
    expect(fromBundle(unwrap(d.text))).toEqual(normalize(m));
    const bigEnv = JSON.parse(stringifyCardContents(m));
    bigEnv.bundle.entry.push({
      fullUrl: "resource:9999",
      resource: {
        resourceType: "Observation",
        status: "final",
        code: { coding: [{ system: "urn:x", code: "int" }] },
        subject: { reference: "resource:0" },
        effectiveDateTime: "2026-01-03",
        valueQuantity: { value: 1000000000, unit: "mg", system: SYS.ucum, code: "mg" },
      },
    });
    expect((await encodeModel(mod, JSON.stringify(bigEnv))).status).toBe(ST.MALFORMED);
  });
  test("repeats and disagreements are separate facts, carried as recorded, both ways", async () => {
    const L = SYS.loinc, T = "09:00-05:00";
    const dt = (d: number) => addDays("2026-01-01", d);
    const bpSys: CodeableConcept = { coding: [{ system: L, code: "8480-6" }] };
    const bpDia: CodeableConcept = { coding: [{ system: L, code: "8462-4" }] };
    const bp = { code: { coding: [{ system: L, code: "85354-9" }] }, valueType: "components", components: [{ code: bpSys, valueType: "quantity", unit: "mm[Hg]" }, { code: bpDia, valueType: "quantity", unit: "mm[Hg]" }] };
    const m: any = emptyModel();
    // two identical untimed readings; twice-daily readings with no times; one reading repeated at one time
    m.custom = [{
      ...bp,
      entries: [
        { date: dt(0), components: [{ code: bpSys, value: 120 }, { code: bpDia, value: 80 }] },
        { date: dt(0), components: [{ code: bpSys, value: 120 }, { code: bpDia, value: 80 }] },
        { date: dt(1), components: [{ code: bpSys, value: 128 }, { code: bpDia, value: 84 }] },
        { date: dt(1), components: [{ code: bpSys, value: 121 }, { code: bpDia, value: 79 }] },
        { date: `${dt(2)}T${T}`, components: [{ code: bpSys, value: 118 }, { code: bpDia, value: 76 }] },
        { date: `${dt(2)}T${T}`, components: [{ code: bpSys, value: 118 }, { code: bpDia, value: 76 }] },
      ],
    }];
    // bleeding: disagreeing states at one time; an untimed state disagreeing with a timed one; every state at one time
    m.bleeding = [
      { date: `${dt(0)}T${T}`, value: "light" },
      { date: `${dt(0)}T${T}`, value: "heavy" },
      { date: dt(1), value: "no-bleeding" },
      { date: `${dt(1)}T20:00-05:00`, value: "light" },
      { date: dt(2), value: "flow-none" },
      { date: dt(2), value: "no-bleeding" },
      { date: dt(2), value: "bleeding" },
      { date: dt(2), value: "spotting" },
      { date: dt(2), value: "spotting" },
      { date: dt(2), value: "heavy" },
      { date: dt(3), value: "light" },
      { date: dt(3), value: "light" },
    ];
    // a medication taken and not taken at one time; the same one twice untimed; one symptom twice
    m.medications = [
      { date: `${dt(0)}T${T}`, code: "ibuprofen", status: "taken" },
      { date: `${dt(0)}T${T}`, code: "ibuprofen", status: "not-taken" },
      { date: dt(1), code: "ibuprofen", status: "taken" },
      { date: dt(1), code: { coding: [{ system: SYS.sct, code: "38268001" }] }, status: "taken" },
    ];
    m.symptoms = [
      { date: dt(0), value: "headache" },
      { date: dt(0), value: { coding: [{ system: SYS.sct, code: "25064002", display: "Headache" }] } },
    ];
    m.pain = [{ date: dt(0), value: 3 }, { date: dt(0), value: 3 }];
    m.conditions = [
      { code: "uterine-fibroids", status: "active" },
      { code: "uterine-fibroids", status: "resolved" },
      { code: "uterine-fibroids" },
      { code: { coding: [{ system: SYS.sct, code: "95315005" }] } },
    ];
    m.procedures = [
      { date: "2026-01-02", code: "iud-insertion" },
      { date: "2026-01-02", code: { coding: [{ system: SYS.sct, code: "65200003" }] } },
    ];
    m.answers = [
      { date: `${dt(0)}T${T}`, question: "periods-per-year", value: 12 },
      { date: `${dt(0)}T${T}`, question: "periods-per-year", value: 11 },
      { date: `${dt(0)}T${T}`, question: "periods-per-year", value: 12 },
    ];
    expect(errors(m)).toEqual([]);
    const n: any = normalize(m);
    // (normalize orders components by code: diastolic 8462-4 before systolic 8480-6)
    expect(n.custom[0].entries.filter((e: any) => e.date === dt(0))).toEqual([
      { date: dt(0), components: [{ code: bpDia, value: 80 }, { code: bpSys, value: 120 }] },
      { date: dt(0), components: [{ code: bpDia, value: 80 }, { code: bpSys, value: 120 }] },
    ]);
    expect(n.custom[0].entries.filter((e: any) => e.date === dt(1))).toEqual([
      { date: dt(1), components: [{ code: bpDia, value: 79 }, { code: bpSys, value: 121 }] },
      { date: dt(1), components: [{ code: bpDia, value: 84 }, { code: bpSys, value: 128 }] },
    ]);
    expect(n.symptoms).toEqual([
      { date: dt(0), value: "headache" },
      { date: dt(0), value: "headache" },
    ]);
    expect(n.pain).toEqual([{ date: dt(0), value: 3 }, { date: dt(0), value: 3 }]);
    expect(n.conditions).toHaveLength(4);
    expect(n.procedures).toHaveLength(2);
    expect(n.answers.map((a: any) => a.value)).toEqual([11, 12, 12]);
    const { e, d } = await roundTrip(m);
    expect(e.status).toBe(ST.OK);
    const b = toBundle(m);
    expect(d.text).toBe(stringifyCardContents(m));
    expect(fromBundle(unwrap(d.text))).toEqual(n);
    expect((await encodeModel(mod, json(n))).bytes).toEqual(e.bytes);
    // each repeat is its own Observation
    const obs = b.entry.map((x: any) => x.resource).filter((r: any) => r.resourceType === "Observation");
    expect(obs.filter((r: any) => r.code.coding[0].code === "85354-9")).toHaveLength(6);
    expect(obs.filter((r: any) => r.code.coding[0].code === "menstrual-bleeding")).toHaveLength(12);
    expect(b.entry.filter((x: any) => x.resource.resourceType === "Condition")).toHaveLength(4);
  });
  test("one time for a whole series costs a few bytes", async () => {
    const m: any = emptyModel();
    const entries: any[] = [];
    for (let d = 0; d < 365; d++) entries.push({ date: addDays("2026-01-01", d), value: fromHundredths(3640 + (d % 9)) });
    m.bbt = { unit: "Cel", entries };
    const a = (await encodeModel(mod, json(m))).bytes.length;
    m.bbt.entries = entries.map((e) => ({ date: `${e.date}T06:45-05:00`, value: e.value }));
    const b = (await encodeModel(mod, json(m))).bytes.length;
    expect(b - a).toBeLessThanOrEqual(4);
  });
  test("readings with components: partial readings, every component valueType, vital signs, round trip", async () => {
    const L = SYS.loinc;
    const dt = (d: number) => addDays("2026-01-01", d);
    const m: any = emptyModel(); m.bleeding = [{ date: dt(0), value: "light" }];
    const bpSys: CodeableConcept = { coding: [{ system: L, code: "8480-6" }] };
    const bpDia: CodeableConcept = { coding: [{ system: L, code: "8462-4" }] };
    const cOk: CodeableConcept = { coding: [{ system: "https://app.invalid/cs", code: "ok" }] };
    const cHow: CodeableConcept = { coding: [{ system: "https://app.invalid/cs", code: "how" }] };
    const cN: CodeableConcept = { coding: [{ system: "https://app.invalid/cs", code: "n" }] };
    const cNever: CodeableConcept = { coding: [{ system: "https://app.invalid/cs", code: "never" }] };
    const bpEntries: any[] = [];
    const chkEntries: any[] = [];
    const hrEntries: any[] = [];
    for (let d = 0; d < 40; d++) {
      if (d % 3 === 0) {
        const comps: any[] = [{ code: bpSys, value: 120 + (d % 7) }];
        if (d % 9) comps.push({ code: bpDia, value: 80 - (d % 5) });
        bpEntries.push({ date: dt(d), components: comps });
      }
      if (d % 4 === 0) {
        const comps: any[] = [{ code: cOk, value: d % 8 === 0 }];
        if (d % 12) comps.push({ code: cHow, value: d % 3 === 0 ? { coding: [{ system: "https://app.invalid/cs", code: "v0", display: "Zero" }] } : { coding: [{ system: "https://app.invalid/cs", code: `v${d % 3}` }] } });
        if (d % 5) comps.push({ code: cN, value: fromHundredths(1250 + d * 10) });
        chkEntries.push({ date: dt(d), components: comps });
      }
      hrEntries.push({ date: dt(d), value: 60 + (d % 5) });
    }
    m.custom = [
      { code: { coding: [{ system: L, code: "85354-9" }] }, valueType: "components", components: [{ code: bpSys, valueType: "quantity", unit: "mm[Hg]" }, { code: bpDia, valueType: "quantity", unit: "mm[Hg]" }], entries: bpEntries },
      { code: { coding: [{ system: "https://app.invalid/cs", code: "check" }] }, valueType: "components", components: [{ code: cOk, valueType: "boolean" }, { code: cHow, valueType: "coded" }, { code: cN, valueType: "quantity", unit: "mg" }, { code: cNever, valueType: "boolean" }], entries: chkEntries },
      { code: { coding: [{ system: L, code: "8867-4" }] }, valueType: "quantity", unit: "/min", entries: hrEntries },
      { code: { coding: [{ system: L, code: "40443-4" }] }, valueType: "quantity", unit: "/min", entries: [{ date: dt(0), value: 58 }, { date: dt(2), value: 57 }] },
    ];
    expect(errors(m)).toEqual([]);
    const { e, d } = await roundTrip(m);
    expect(e.status).toBe(ST.OK);
    expect(d.text).toBe(stringifyCardContents(m));
    expect(fromBundle(unwrap(d.text))).toEqual(normalize(m));
    // the component recorded on no day is dropped; the others are in canonical order
    const checkSeries = normalize(m).custom!.find((c) => "coding" in c.code && c.code.coding[0].code === "check");
    expect(checkSeries?.valueType).toBe("components");
    if (checkSeries?.valueType === "components") {
      expect(checkSeries.components.map((k) => ("coding" in k.code ? k.code.coding[0].code : ""))).toEqual(["how", "n", "ok"]);
    }
    // vital signs carry the category, the app's reading does not
    const b = unwrap(d.text);
    for (const x of b.entry.map((y: any) => y.resource).filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].system === L && ["85354-9", "8867-4", "40443-4"].includes(r.code.coding[0].code)))
      expect(x.category?.[0]?.coding?.[0]?.code).toBe("vital-signs");
    expect(b.entry.some((y: any) => y.resource.code?.coding?.[0]?.code === "check" && !y.resource.category && y.resource.component?.length)).toBe(true);
    // a reading entry with empty components array is refused
    const zEnv = JSON.parse(d.text);
    zEnv.bundle.entry.push({
      fullUrl: "resource:9999",
      resource: {
        resourceType: "Observation",
        status: "final",
        code: { coding: [{ system: "https://app.invalid/cs", code: "check" }] },
        subject: { reference: "resource:0" },
        effectiveDateTime: dt(1),
        component: [],
      },
    });
    expect((await encodeModel(mod, JSON.stringify(zEnv))).status).toBe(ST.MALFORMED);
    // the trace describes each reading in the custom category
    const t = JSON.parse(traceCard(e.bytes).text);
    expect(t.symbols.some((x: any) => x.cat === "custom" && x.day === 0 && x.what.length > 0)).toBe(true);
  });
  test("a model whose card exceeds 4096 bytes is refused with LIMIT", async () => {
    const r = await encodeModel(mod, json(maxCustom(1)));
    expect(r.status).toBe(ST.LIMIT);
  });
});

describe("canonical form", () => {
  test("appending a zero byte or any byte is refused; a shortened card is refused or is another model's canonical card", async () => {
    const card = (await encodeModel(mod, json(SAMPLES[1].model))).bytes;
    expect((await decodeCard(mod, card)).status).toBe(ST.OK);
    for (const v of [new Uint8Array([...card, 0]), new Uint8Array([...card, 7])]) expect((await decodeCard(mod, v)).status).not.toBe(ST.OK);
    // Cards are not prefix-free: the first bytes of a card can be the whole card of another model.
    for (const s of SAMPLES) {
      const c = (await encodeModel(mod, json(s.model))).bytes;
      const short = c.slice(0, -1);
      const d = await decodeCard(mod, short);
      if (d.status !== ST.OK) continue;
      expect(d.text).not.toBe((await decodeCard(mod, c)).text);
      expect((await encodeModel(mod, d.text)).bytes).toEqual(short);
    }
  });
  test("the other coding mode encodes the same content but is refused", async () => {
    for (const s of SAMPLES.slice(0, 4)) {
      const plain = callTools("cy_encode_mode", enc.encode(json(s.model)), [1]);
      expect(plain.status).toBe(ST.OK);
      const d = await decodeCard(mod, plain.bytes);
      expect(d.status).toBe(ST.MALFORMED);
      expect(d.text).toMatch(/canonical/);
    }
  });
  test("a plain-mode card is accepted when it is the shorter one", async () => {
    const m = uniformNoise(3, 120);
    const sizes = JSON.parse(callTools("cy_sizes", enc.encode(json(m))).text);
    const e = await encodeModel(mod, json(m));
    expect(e.bytes.length).toBe(Math.min(sizes.modelled, sizes.plain));
    expect((await decodeCard(mod, e.bytes)).text).toBe(stringifyCardContents(m));
  });
});

describe("worst-case bounds", () => {
  test("card size is never above the plain coding (by construction); adversarial and random models", async () => {
    for (const m of [alternating(), uniformNoise(1), uniformNoise(2), ...[1, 2, 3, 4, 5].map((s) => randomModel(s))]) {
      const s = JSON.parse(callTools("cy_sizes", enc.encode(json(m))).text);
      const e = await encodeModel(mod, json(m));
      if (e.status === ST.LIMIT) continue;
      expect(e.bytes.length).toBeLessThanOrEqual(s.plain);
      expect(e.bytes.length).toBeLessThanOrEqual(s.modelled);
    }
  });
  test("worst cases under the model's limits terminate; instruction counts reported, cost report flags them", async () => {
    const imod = new WebAssembly.Module(asBufferSource(instrument(new Uint8Array(await Bun.file(MODULE).arrayBuffer()))));
    const count = (card: Uint8Array) => {
      const ex = new WebAssembly.Instance(imod, {}).exports as any;
      const ptr = ex.shc_alloc(card.length); new Uint8Array(ex.memory.buffer, ptr, card.length).set(card);
      ex.__icount.value = 0n; const rec = ex.shc_decode(ptr, card.length);
      return [Number(ex.__icount.value), new DataView(ex.memory.buffer).getInt32(rec, true)];
    };
    // all 34 set series scanning a 24-item vocabulary on every day
    const stale = () => {
      const m = emptyModel(); m.bleeding = [{ date: "2026-01-01", value: "light" }];
      m.custom = [];
      for (let c = 0; c < 32; c++) {
        const entries: { date: string; value: CodeableConcept }[] = [];
        for (let d = 0; d < 400; d++) entries.push({ date: addDays("2026-01-01", d), value: { coding: [{ system: "urn:w", code: `v${d < 24 ? d : 0}` }] } });
        m.custom.push({ code: { coding: [{ system: "urn:w", code: `s${c}` }] }, valueType: "coded", entries });
      }
      m.symptoms = [];
      for (let d = 0; d < 400; d++) m.symptoms.push({ date: addDays("2026-01-01", d), value: keyToCC(d < 24 ? BUILTIN_SYMPTOMS[d].id : BUILTIN_SYMPTOMS[0].id) });
      return m;
    };
    // new concepts whose 128-character codes are spelled byte by byte (FORMAT.md 5.3 measures the 4 KB version)
    const longcodes = (k: number) => {
      const m = emptyModel(); m.bleeding = [{ date: "2026-01-01", value: "light" }]; let i = 0;
      m.symptoms = [];
      for (let d = 0; d < 400 && i < k; d++) {
        const n = Math.min(8, k - i);
        const date = addDays("2026-01-01", d);
        for (let j = 0; j < n; j++) m.symptoms.push({ date, value: { coding: [{ system: "urn:x", code: `${(i++).toString(36).padStart(4, "0")}${"😀".repeat(124)}` }] } });
      }
      return m;
    };
    const rows: string[] = [];
    for (const [label, m] of [["set scanning", stale()], ["long codes, 300", longcodes(300)], ["power-tracker", SAMPLES[0].model], ["wellness-diary", SAMPLES.find((s) => s.name === "wellness-diary")!.model], ["at limits", randomModel(2, true)]] as [string, CycleLog][]) {
      const e = await encodeModel(mod, json(m));
      expect(e.status).toBe(ST.OK);
      const [n, st] = count(e.bytes);
      expect(st).toBe(ST.OK);
      const t = await decodeCard(mod, e.bytes);
      expect(t.milliseconds).toBeLessThan(CALL_MS);
      const c = JSON.parse(callTools("cy_cost", e.bytes, [0]).text);
      expect(c.estInstructions).toBeGreaterThanOrEqual(n); // the estimate errs high
      rows.push(`${label}: ${e.bytes.length} B, work ${c.work}, ${(n / 1e6).toFixed(0)} M instructions (estimate ${(c.estInstructions / 1e6).toFixed(0)} M), ${t.milliseconds.toFixed(0)} ms`);
    }
    console.log("worst cases:\n  " + rows.join("\n  "));
  }, 900000);
  test("cy_cost: the same figures for a model and for its card", async () => {
    const j = json(SAMPLES[0].model);
    const a = JSON.parse(callTools("cy_cost", enc.encode(j), [1]).text);
    const b = JSON.parse(callTools("cy_cost", (await encodeModel(mod, j)).bytes, [0]).text);
    // memoryBytes for a model also counts encoding it, so it is at least the card's
    expect(a.memoryBytes).toBeGreaterThanOrEqual(b.memoryBytes);
    expect({ ...a, memoryBytes: 0 }).toEqual({ ...b, memoryBytes: 0 });
    for (const k of ["card", "work", "decisions", "facts", "bundleBytes", "memoryBytes", "estInstructions"]) expect(Number.isInteger(a[k])).toBe(true);
    expect(a.bundleBytes).toBe(enc.encode(stringifyCardContents(SAMPLES[0].model)).length);
  });
});

describe("decoder fuzzing", () => {
  test("35,000 random and mutated cards: a status for each, no trap, bounded time and memory, accepted ones canonical", async () => {
    const cards = await Promise.all(SAMPLES.map(async (s) => (await encodeModel(mod, json(s.model))).bytes));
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
      const res = await decodeCard(mod, inp); // throws (fails the test) on a trap
      st[res.status]++;
      maxMs = Math.max(maxMs, res.milliseconds);
      maxMem = Math.max(maxMem, res.memoryBytes);
      if (res.milliseconds > CALL_MS) throw new Error(`decode took ${res.milliseconds} ms`);
      if (res.memoryBytes > MAX_MEMORY) throw new Error(`memory ${res.memoryBytes} over 64 MiB`);
      if (res.status === ST.OK) {
        // independent canonical check: re-encode decoded card contents (and round-trip bundle through TypeScript inverse when present)
        const env = JSON.parse(res.text);
        const reinput = env.bundle !== undefined
          ? JSON.stringify(env.shlink !== undefined ? { bundle: toBundle(fromBundle(env.bundle)), shlink: env.shlink } : { bundle: toBundle(fromBundle(env.bundle)) })
          : res.text;
        const again = await encodeModel(mod, reinput);
        if (Buffer.compare(Buffer.from(again.bytes), Buffer.from(inp)) !== 0) throw new Error(`accepted a non-canonical card ${Buffer.from(inp).toString("hex")}`);
      }
    }
    expect(st[ST.OK] + st[ST.MALFORMED] + st[ST.UNSUPPORTED] + st[ST.LIMIT]).toBe(35000);
    console.log(`decoder fuzz: statuses ${JSON.stringify(st)}, worst ${maxMs.toFixed(1)} ms, ${(maxMem / 2 ** 20).toFixed(1)} MiB`);
  }, 900000);
});

describe("encoder fuzzing", () => {
  test("malformed and adversarial JSON: a status for each, no trap, bounded time and memory", async () => {
    const r = rng(7);
    const base = SAMPLES.map((s) => json(s.model));
    const inputs: string[] = [
      "", "{", "[]", "null", "0", '"x"', "{}", '{"start":"2026-01-01"}', '{"days":365}', "[".repeat(5000) + "]".repeat(5000),
      '{"pain":[{"date":"2026-01-01","value":1e400}]}',
      '{"pain":[' + Array.from({ length: 1000 }, (_, i) => `{"date":"${addDays("2026-01-01", i)}","value":1}`).join(",") + "]}",
      '{"symptoms":[{"date":"2026-01-01","value":{"coding":[{"system":"urn:x","code":"' + "a".repeat(100000) + '"}]}}]}',
      '{"symptoms":[{"date":"2026-01-01","value":{"coding":[{"system":"urn:x","code":"a","display":"\\ud800"}]}}]}',
      '{"symptoms":[{"date":"2026-01-01","value":{"text":"' + "a".repeat(100000) + '"}}]}',
      '{"bleeding":[{"date":"2026-01-01","value":"light"}],"bleeding":[{"date":"2026-01-01","value":"heavy"}]}', '{}  x',
      '{"bleeding":[{"date":"\\u0032026-01-01","value":"light"}]}', '{"patient":{"family":"\\"\\\\","given":["\\u00e9"]}}',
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
      const res = await encodeModel(mod, s);
      expect([ST.OK, ST.MALFORMED, ST.LIMIT] as number[]).toContain(res.status);
      maxMs = Math.max(maxMs, res.milliseconds); maxMem = Math.max(maxMem, res.memoryBytes);
      if (res.milliseconds > CALL_MS) throw new Error(`encode took ${res.milliseconds} ms`);
      if (res.status === ST.OK) expect((await decodeCard(mod, res.bytes)).status).toBe(ST.OK);
    }
    expect(maxMem).toBeLessThanOrEqual(MAX_MEMORY);
    console.log(`encoder fuzz: ${inputs.length} inputs, worst ${maxMs.toFixed(1)} ms, ${(maxMem / 2 ** 20).toFixed(1)} MiB`);
  }, 600000);
});

describe("determinism", () => {
  test("same input, same bytes: repeated instances, and the tools module agrees", async () => {
    const cards = await Promise.all(SAMPLES.map(async (s) => (await encodeModel(mod, json(s.model))).bytes));
    for (const [i, s] of SAMPLES.entries()) {
      for (let k = 0; k < 3; k++) expect(Buffer.from((await encodeModel(mod, json(s.model))).bytes).equals(Buffer.from(cards[i]))).toBe(true);
      expect(Buffer.from((await callCodecExport(tools, "shc_encode", json(s.model))).bytes).equals(Buffer.from(cards[i]))).toBe(true);
      const a = (await decodeCard(mod, cards[i])).text;
      const b = (await decodeCard(mod, cards[i])).text;
      const c = (await callCodecExport(tools, "shc_decode", cards[i])).text;
      expect(a).toBe(b);
      expect(a).toBe(c);
    }
  });
  test("Node's V8 decodes every sample to the same bytes as Bun's engine", async () => {
    const cards = await Promise.all(SAMPLES.map(async (s) => (await encodeModel(mod, json(s.model))).bytes));
    const node = spawnSync("node", [new URL("./node-decode.mjs", import.meta.url).pathname], {
      input: JSON.stringify({ module: MODULE.pathname, cards: cards.map((c) => Buffer.from(c).toString("hex")) }),
      encoding: "utf8",
    });
    if (node.error || node.status !== 0) throw new Error(`node failed: ${node.stderr}`);
    const res = JSON.parse(node.stdout);
    for (const [i, s] of SAMPLES.entries()) {
      expect(res[i].status).toBe(0);
      expect(res[i].sha256).toBe(sha(stringifyCardContents(s.model)));
    }
  });
});

const emptyModelWith = (x: any) => ({ ...emptyModel(), ...x });

describe("trace", () => {
  test("per-category totals add up to the card, and symbols are described", async () => {
    for (const s of SAMPLES) {
      const card = (await encodeModel(mod, json(s.model))).bytes;
      const t = JSON.parse(traceCard(card).text);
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
  test("the category names, and each wave-2 field in its own category", async () => {
    const dt = (d: number) => addDays("2026-01-01", d);
    const m: any = emptyModel(); m.bleeding = [{ date: dt(0), value: "heavy" }, { date: dt(1), value: "moderate" }];
    m.source = { name: "App", version: "2" };
    m.exportedAt = "2026-01-30T10:00-05:00";
    m.conditions = [{ code: "pcos", status: "active", onset: "2019" }];
    m.procedures = [{ date: "2020-05", code: "hysterectomy" }, { date: "2026-01-10", code: "iud-insertion" }];
    m.answers = [{ date: dt(3), question: "age-at-menarche", value: 12 }];
    m.volume = [{ date: dt(0), value: 40 }, { date: dt(1), value: 25 }];
    const skEntries: { date: string; value: number }[] = [];
    for (let d = 0; d < 30; d++) if (d % 3) skEntries.push({ date: dt(d), value: fromHundredths(-10 + d) });
    m.skinTemp = { kind: "deviation", unit: "Cel", entries: skEntries };
    const t = JSON.parse(traceCard((await encodeModel(mod, json(m))).bytes).text);
    expect(Object.keys(t.categories).sort()).toEqual(["header", "patient", "source", "conditions", "intervals", "procedures",
      "answers", "bleeding", "volume", "pain", "symptoms", "bbt", "skinTemp", "mucus", "ovulationTest", "progesteroneTest",
      "pregnancyTest", "sex", "mood", "energy", "sleep", "pill", "medications", "custom", "times", "declarations", "stringPool"].sort());
    for (const c of ["source", "conditions", "answers", "volume", "skinTemp", "procedures"]) {
      expect(t.categories[c]).toBeGreaterThan(0);
      expect(t.symbols.some((x: any) => x.cat === c && x.what.length > 0)).toBe(true);
    }
    expect(t.symbols.some((x: any) => x.cat === "procedures" && x.what.includes("hysterectomy"))).toBe(true);
    expect(t.symbols.some((x: any) => x.cat === "answers" && x.what.includes("age-at-menarche"))).toBe(true);
  });
});

describe("shlink canonicality and wire envelopes (0xC0 / 0xC1)", () => {
  const SAMPLE_KEY = "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA";
  const shl = {
    url: "https://shl.example.org/m/k9x2v4p8q1r7n5m3",
    key: SAMPLE_KEY,
    exp: 1798761600,
    flag: "LP",
    label: "Full OB-GYN Cycle Chart",
  };

  test("0xC1 with empty clinical model is rejected as non-canonical (must use 0xC0)", async () => {
    // Construct a synthetic 0xC1 card by taking the 0xC0 shlink-only card's pool+bits and appending an empty clinical RC stream
    const linkEnc = await encodeModel(mod, JSON.stringify({ shlink: shl }));
    expect(linkEnc.status).toBe(ST.OK);
    expect(linkEnc.bytes[0]).toBe(0xc0);
    const emptyClin = await encodeModel(mod, stringifyCardContents(emptyModel()));
    expect(emptyClin.status).toBe(ST.OK);
    // linkEnc = [0xC0, ...pool_sec, ...shl_bits]; emptyClin = [0x00, ...rc_bytes]
    // Find where shl_bits starts by checking pool_sec length (lead byte mode=0..2, low6<63 -> len=1+low6)
    const pLead = linkEnc.bytes[1]!;
    const pLen = 1 + (pLead & 0x3f);
    const poolSec = linkEnc.bytes.slice(1, 1 + pLen);
    const shlBits = linkEnc.bytes.slice(1 + pLen);
    const rcBytes = emptyClin.bytes.slice(1);
    const forged = new Uint8Array(1 + poolSec.length + 1 + shlBits.length + rcBytes.length);
    forged[0] = 0xc1;
    forged.set(poolSec, 1);
    forged[1 + poolSec.length] = shlBits.length;
    forged.set(shlBits, 2 + poolSec.length);
    forged.set(rcBytes, 2 + poolSec.length + shlBits.length);
    expect((await decodeCard(mod, forged)).status).toBe(ST.MALFORMED);
  });

  test("0xC3..0xFF headers are rejected with UNSUPPORTED and truncated 0xC2 with MALFORMED", async () => {
    expect((await decodeCard(mod, new Uint8Array([0xc2, 0x00]))).status).toBe(ST.MALFORMED);
    for (const h of [0xc3, 0xd0, 0xff]) {
      expect((await decodeCard(mod, new Uint8Array([h, 0x00]))).status).toBe(ST.UNSUPPORTED);
    }
  });

  test("v3 open-world zero-coercion lossless mode (0xC2): mixed non-cycle-log Observations + Conditions round-trip verbatim", async () => {
    const openWorld = {
      bundle: {
        resourceType: "Bundle",
        meta: {
          profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
        },
        type: "collection",
        entry: [
          {
            fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Patient",
              id: "pat-open-1",
              name: [{ family: "Chen", given: ["Mei"] }],
              gender: "female",
              birthDate: "1992-07-14",
              telecom: [{ system: "phone", value: "+1-555-0142" }],
            },
          },
          {
            fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
            resource: {
              resourceType: "Observation",
              id: "obs-hba1c",
              status: "final",
              category: [
                {
                  coding: [
                    {
                      system: "http://terminology.hl7.org/CodeSystem/observation-category",
                      code: "laboratory",
                      display: "Laboratory",
                    },
                  ],
                },
              ],
              code: {
                coding: [
                  {
                    system: "http://loinc.org",
                    code: "4548-4",
                    display: "Hemoglobin A1c/Hemoglobin.total in Blood",
                  },
                ],
              },
              subject: { reference: "Patient/pat-open-1" },
              effectiveDateTime: "2026-03-10",
              valueQuantity: {
                value: 5.4,
                unit: "%",
                system: "http://unitsofmeasure.org",
                code: "%",
              },
              extension: [
                { url: "https://example.org/StructureDefinition/lab-note", valueString: "fasting" },
              ],
            },
          },
          {
            fullUrl: "urn:uuid:33333333-3333-4333-8333-333333333333",
            resource: {
              resourceType: "Condition",
              id: "cond-t2d",
              clinicalStatus: {
                coding: [
                  {
                    system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
                    code: "active",
                  },
                ],
              },
              verificationStatus: {
                coding: [
                  {
                    system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
                    code: "confirmed",
                  },
                ],
              },
              code: {
                coding: [
                  {
                    system: "http://snomed.info/sct",
                    code: "44054006",
                    display: "Diabetes mellitus type 2",
                  },
                ],
              },
              subject: { reference: "Patient/pat-open-1" },
              onsetDateTime: "2022-05-01",
            },
          },
        ],
      },
    };
    const e = await encodeModel(mod, JSON.stringify(openWorld));
    expect(e.status, `open-world encode failed: ${e.text}`).toBe(ST.OK);
    expect(e.bytes[0]).toBe(0xc2);
    const d = await decodeCard(mod, e.bytes);
    expect(d.status, `open-world decode failed: ${d.text}`).toBe(ST.OK);
    expect(JSON.parse(d.text)).toEqual(openWorld);
    // Bit-for-bit idempotence
    const re = await encodeModel(mod, d.text);
    expect(re.status).toBe(ST.OK);
    expect(re.bytes).toEqual(e.bytes);
  });
});
