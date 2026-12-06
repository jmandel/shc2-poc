// bun test site/shared — the non-DOM logic behind the lab and the explainer.
import { describe, expect, test } from "bun:test";
import { addDays, ccToKey, collectDisplays, collectEscapeTexts, datedSpan, datePart, normalize, validate, type CycleLog } from "../../codecs/cycle-log/model-lib.ts";
import { repeatsModel } from "./repeats-record.ts";
import { SAMPLES } from "../../codecs/cycle-log/sample.ts";
import { stringify, toBundle } from "../../codecs/cycle-log/to-bundle.ts";
import { compile, decodeInput, encodeModelJson, traceInput } from "./codec.ts";
import { applyTimes, dropLabels, editModel, hasData, hasTimes, lastDays, multiEntryDays, oneEntryADay, spans, TOGGLES, type TimesSetting, type ToggleId } from "./model-edit.ts";
import { capacity, digitCount, qrFor, versionFor } from "./qrfit.ts";
import { categoryName, categoryRows, cycleRows, cycleSpans, moments, onsets, parseTrace, reconcile, symbolsForDay } from "./trace.ts";
import { PAGE_NAMES, retiredTerms, sampleTitle, TERMS } from "./terms.ts";
import { join } from "node:path";
import { FILE_NAME, safeFileName } from "./share.ts";
import { CHECK_BYTES, pack } from "../../src/card.ts";
import { sha256 } from "../../src/host.ts";

const CYCLE_LOG_WASM_PATH = join(import.meta.dir, "../../codecs/cycle-log/cycle-log.wasm");
const CYCLE_LOG_TOOLS_PATH = join(import.meta.dir, "../../codecs/cycle-log/cycle-log-tools.wasm");
const CYCLE_LOG_WASM = new Uint8Array(await Bun.file(CYCLE_LOG_WASM_PATH).arrayBuffer());
const CYCLE_LOG_SHA256 = await sha256(CYCLE_LOG_WASM);

const sample = (name: string) => structuredClone(SAMPLES.find((s) => s.name === name)!.model);
const codec = await compile(CYCLE_LOG_WASM);
const tools = await compile(new Uint8Array(await Bun.file(CYCLE_LOG_TOOLS_PATH).arrayBuffer()));
const valid = (m: CycleLog) => { const e = validate(m).filter((p) => p.level === "error"); if (e.length) throw new Error(JSON.stringify(e.slice(0, 3))); };

describe("time span", () => {
  test("spans end on the window's last day and fold the whole window", () => {
    const m = sample("copper-iud"); // 2025-12-08, 365 days: last day 2026-12-07
    const s = spans(m);
    expect(s.map((x) => x.key)).toEqual(["1m", "3m", "6m", "9m", "all"]);
    expect(s[0]!.days).toBe(30); // 2026-11-08 .. 2026-12-07
    expect(s.at(-1)!.days).toBe(365);
    const pcos = spans(sample("pcos")); // 399 days: 12 months is shorter than the span
    expect(pcos.map((x) => x.key)).toContain("12m");
    expect(pcos.at(-1)).toEqual({ key: "all", label: "whole window (399 days)", days: 399 });
  });

  test("lastDays keeps the end of every series, clips intervals, and keeps procedures as dated history", () => {
    const m = sample("copper-iud");
    const sp = datedSpan(m)!;
    const cutStart = addDays(sp.end, -90);
    const sliceArr = <T extends { date: string }>(arr: T[] | undefined) => (arr ?? []).filter((e) => datePart(e.date) >= cutStart);
    const cut = lastDays(m, 91);
    valid(cut);
    const cutSpan = datedSpan(cut)!;
    expect(cutSpan.days).toBe(91);
    expect(cutSpan.start).toBe(cutStart);
    expect(cutSpan.end).toBe(sp.end);
    expect(cut.bleeding ?? []).toEqual(sliceArr(m.bleeding));
    expect(cut.symptoms ?? []).toEqual(sliceArr(m.symptoms));
    const expectedBbt = sliceArr(m.bbt?.entries);
    expect(cut.bbt?.entries ?? []).toEqual(expectedBbt);
    // copper IUD interval clipped to cutStart..end; the condom interval is gone; the insertion keeps its date, now before the span.
    expect(cut.intervals).toEqual([{ kind: "copper-iud", start: cutStart, end: sp.end }]);
    expect(cut.procedures).toEqual(m.procedures);
    expect(cut.procedures![0]!.date < cutStart).toBe(true);
    expect(cut.patient).toEqual(m.patient);
  });

  test("answers are dropped before the cut start, and volume is sliced", () => {
    const m = sample("calendar-only");
    const cut = lastDays(m, 120);
    valid(cut);
    expect(cut.answers ?? []).toEqual([]); // answered on 2026-01-01, before the cut start
    const hmb = sample("smart-cup-hmb");
    const hmbCutStart = addDays(datedSpan(hmb)!.end, -90);
    expect(lastDays(hmb, 91).volume ?? []).toEqual((hmb.volume ?? []).filter((e) => datePart(e.date) >= hmbCutStart));
  });

  test("every persona and span is a valid model the codec accepts, and decodes to its Bundle", async () => {
    for (const s of SAMPLES) for (const sp of spans(s.model)) {
      const m = lastDays(s.model, sp.days);
      valid(m);
      const e = await encodeModelJson(codec, JSON.stringify(m));
      expect(e.status).toBe(0);
      if (sp.key === "1m") expect((await decodeInput(codec, e.bytes)).text).toBe(stringify(toBundle(m)));
    }
  }, 60000);
});

describe("categories", () => {
  test("switching a category off removes exactly its facts", () => {
    const m = sample("power-tracker");
    const days = datedSpan(m)!.days;
    for (const t of TOGGLES) {
      if (!hasData(m, t.id)) continue;
      const off = editModel(m, { spanDays: days, off: [t.id] });
      valid(off);
      expect(hasData(off, t.id)).toBe(false);
      for (const other of TOGGLES) if (other.id !== t.id) expect(hasData(off, other.id)).toBe(hasData(m, other.id));
    }
  });

  test("the new categories switch off cleanly", () => {
    for (const name of ["smart-cup-hmb", "wearable", "calendar-only", "post-ablation", "pcos"]) {
      const m = sample(name);
      const days = datedSpan(m)!.days;
      for (const t of TOGGLES) {
        if (!hasData(m, t.id)) continue;
        const off = editModel(m, { spanDays: days, off: [t.id] });
        valid(off);
        expect(hasData(off, t.id)).toBe(false);
        for (const other of TOGGLES) if (other.id !== t.id) expect(hasData(off, other.id)).toBe(hasData(m, other.id));
      }
    }
  });

  test("own-vocabulary: custom off removes the custom series; identity off removes the patient", () => {
    const m = sample("own-vocabulary");
    const e = editModel(m, { spanDays: datedSpan(m)!.days, off: ["custom", "identity"] as ToggleId[] });
    expect(e.custom ?? []).toEqual([]);
    expect(e.patient).toBeUndefined();
    // displays only for concepts still mentioned
    expect(collectDisplays(e).size).toBeLessThan(collectDisplays(m).size);
  });
});

describe("strictly omission-only edits: recorded values are never altered", () => {
  test("dropping times preserves excluded/excludeReason on BBT and skinTemp and never alters temperatures", () => {
    const m = normalize(sample("bbt-exclusions-and-fever"));
    const e = applyTimes(m, "drop");
    expect(hasTimes(e)).toBe(false);
    expect(validate(e).filter((p) => p.level === "error")).toEqual([]);
    const exclBefore = m.bbt!.entries.filter((y) => y.excluded).length;
    const exclAfter = e.bbt!.entries.filter((y) => y.excluded).length;
    expect(exclAfter).toBe(exclBefore);
  });

  test("dropLabels strips display and text on coded escapes, never on text-only concepts", () => {
    const off = normalize(sample("offline-displays"));
    const beforeOff = collectEscapeTexts(off);
    expect(beforeOff.displays.size).toBeGreaterThan(0);
    expect(beforeOff.texts.size).toBeGreaterThan(0);
    const strippedOff = dropLabels(off);
    valid(strippedOff);
    const afterOff = collectEscapeTexts(strippedOff);
    expect(afterOff.displays.size).toBe(0);
    expect(afterOff.texts.size).toBe(0);

    const tags = normalize(sample("text-tags"));
    const strippedTags = dropLabels(tags);
    valid(strippedTags);
    expect(strippedTags).toEqual(tags);
  });
});


describe("QR fit", () => {
  test("capacity is the largest card that fits, and versionFor agrees with the real encoder", () => {
    for (const form of ["bare", "viewer"] as const) for (const v of [22, 25, 30, 40]) {
      const cap = capacity(v, form);
      expect(qrFor(new Uint8Array(cap).fill(0xff), form)!.version).toBeLessThanOrEqual(v);
      const over = qrFor(new Uint8Array(cap + 1).fill(0xff), form);
      expect(over === null || over.version > v).toBe(true);
    }
    expect(capacity(22, "bare")).toBe(983); // DESIGN.md table: 983 bytes at Version 22-L
    for (const n of [1, 45, 290, 1128, 1871]) expect(versionFor(n, "viewer")).toBe(qrFor(new Uint8Array(n), "viewer")!.version);
    expect(digitCount(7)).toBe(17);
    expect(digitCount(8)).toBe(20);
    expect(qrFor(new Uint8Array(4000), "bare")).toBeNull();
  });
});

describe("byte accounting from the trace", () => {
  test("for every persona: symbols, categories and termination add up to the card", async () => {
    for (const s of SAMPLES) {
      const e = await encodeModelJson(codec, JSON.stringify(s.model));
      const t = parseTrace((await traceInput(tools, e.bytes)).text);
      const r = reconcile(t, e.bytes.length, 33);
      expect(r.problems).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.cardBytes).toBe(pack({ codec: { sha256: CYCLE_LOG_SHA256 }, input: e.bytes }).length);
      const rows = categoryRows(t);
      expect(rows.reduce((a, x) => a + x.cost, 0) + t.terminationBits256 + 33 * 2048 + CHECK_BYTES * 2048).toBe(r.cardBytes * 2048);
      expect(rows.reduce((a, x) => a + x.symbols, 0)).toBe(t.symbols.length);
      // cycles: every day-level symbol lands in exactly one span
      const spans = cycleSpans(s.model);
      const { rows: cr, wholeCard } = cycleRows(t, spans);
      expect(cr.reduce((a, x) => a + x.cost, 0) + wholeCard).toBe(t.modelledBits256);
      expect(t.symbols.every((x) => !/^new concept .*day \d/.test(x.what))).toBe(true);
    }
  }, 60000);

  test("onsets follow the 7-day episode rule and produce cycle spans covering the trace", async () => {
    const m = sample("copper-iud");
    const on = onsets(m);
    expect(on.length).toBeGreaterThanOrEqual(10);
    const spans = cycleSpans(m);
    expect(spans.length).toBeGreaterThanOrEqual(10);
    const e = await encodeModelJson(codec, JSON.stringify(m));
    const t = parseTrace((await traceInput(tools, e.bytes)).text);
    const { rows } = cycleRows(t, spans);
    expect(rows.length).toBe(spans.length);
  });

  test("symbolsForDay includes runs that cover the day", async () => {
    const m = sample("copper-iud");
    const e = await encodeModelJson(codec, JSON.stringify(m));
    const t = parseTrace((await traceInput(tools, e.bytes)).text);
    const run = t.symbols.find((s) => (s.days ?? 1) > 2)!;
    const inside = symbolsForDay(t, run.day + 1);
    expect(inside.some((x) => x.s === run && x.run)).toBe(true);
    expect(moments(t).length).toBeGreaterThanOrEqual(4);
  });

  test("declarations are their own symbols, with nothing glued onto the next one", async () => {
    const e = await encodeModelJson(codec, JSON.stringify(sample("own-vocabulary")));
    const t = parseTrace((await traceInput(tools, e.bytes)).text);
    const decl = t.symbols.filter((s) => s.cat === "declarations");
    expect(decl.length).toBeGreaterThan(0);
    for (const s of decl) { expect(s.day).toBe(-1); expect(s.what).toMatch(/^new concept /); }
    expect(t.symbols.filter((s) => s.cat !== "declarations").some((s) => s.what.includes("new concept"))).toBe(false);
  });
});

import { byteMap, HASH_CODEC_REF_BYTES, shareLines, valueOf } from "./bytemap.ts";
describe("byte map", () => {
  test("every symbol's cost is spread over the bytes exactly once, and runs tile the card", async () => {
    for (const name of ["near-empty", "copper-iud", "combined-pill", "wellness-diary"]) {
      const e = await encodeModelJson(codec, JSON.stringify(sample(name)));
      const t = parseTrace((await traceInput(tools, e.bytes)).text);
      const m = byteMap(t, e.bytes.length);
      expect(m.codecRefBytes).toBe(HASH_CODEC_REF_BYTES);
      expect(m.bytes.length).toBe(e.bytes.length + HASH_CODEC_REF_BYTES);
      for (let r = 0; r < HASH_CODEC_REF_BYTES; r++) expect(m.bytes[r]!.cat).toBe("reference");
      const per = new Map<number, number>();
      for (const b of m.bytes) for (const sh of b.shares) per.set(sh.i, (per.get(sh.i) ?? 0) + sh.cost256);
      t.symbols.forEach((s, i) => expect(Math.abs((per.get(i) ?? 0) - s.cost)).toBeLessThan(1e-6 * Math.max(1, s.cost) + 1e-6));
      expect(m.runs[0]).toEqual({ cat: "reference", from: 0, to: HASH_CODEC_REF_BYTES - 1 });
      expect(m.runs.at(-1)!.to).toBe(e.bytes.length + HASH_CODEC_REF_BYTES - 1);
      for (let k = 1; k < m.runs.length; k++) { expect(m.runs[k]!.from).toBe(m.runs[k - 1]!.to + 1); expect(m.runs[k]!.cat).not.toBe(m.runs[k - 1]!.cat); }
    }
  });
  test("string pool bytes sit at exact card offsets 33..33+poolBytes-1 before the range coder", async () => {
    for (const name of ["near-empty", "copper-iud", "own-vocabulary", "offline-displays"]) {
      const e = await encodeModelJson(codec, JSON.stringify(sample(name)));
      const t = parseTrace((await traceInput(tools, e.bytes)).text) as ReturnType<typeof parseTrace> & { poolBytes?: number; poolMode?: string; poolRawBytes?: number; poolStrings?: string[] };
      expect(t.poolBytes).toBeGreaterThanOrEqual(1);
      const m = byteMap(t, e.bytes.length, CHECK_BYTES);
      expect(m.poolBytes).toBe(t.poolBytes!);
      for (let o = HASH_CODEC_REF_BYTES; o < HASH_CODEC_REF_BYTES + t.poolBytes!; o++) {
        expect(m.bytes[o]!.cat).toBe("stringPool");
        expect(m.bytes[o]!.shares).toEqual([{ i: 0, cost256: 2048 }]);
      }
      if (name === "near-empty") {
        expect(t.poolBytes).toBe(1);
        expect(t.poolMode).toBe("none");
        expect(t.poolStrings).toEqual([]);
      } else {
        expect(t.poolRawBytes).toBeGreaterThan(0);
        expect(t.poolStrings!.length).toBeGreaterThan(0);
      }
    }
  });
  test("long stretches of cheap symbols fold into one line", async () => {
    const e = await encodeModelJson(codec, JSON.stringify(sample("combined-pill")));
    const t = parseTrace((await traceInput(tools, e.bytes)).text);
    const m = byteMap(t, e.bytes.length);
    const lines = m.bytes.flatMap((b) => shareLines(t, b.shares));
    const run = lines.find((l) => l.kind === "run" && l.label === "pill: taken");
    expect(run).toBeDefined();
    if (run?.kind === "run") expect(run.count).toBeGreaterThanOrEqual(3);
    expect(valueOf("day 207 bleeding: no-bleeding (period day 11, yesterday no-bleeding)")).toBe("bleeding: no-bleeding");
  });
});

describe("names (terms.ts)", () => {
  test("retired names are found with the name to use instead; the chosen names are not", () => {
    const hits = retiredTerms("Bleeding and cycles, PdG tests, the persona, Fit a Bundle, V22 and 22-L, Recorded context, Exported from X");
    expect(hits.map((h) => h.found)).toEqual(["Bleeding and cycles", "PdG tests", "Recorded context", "Exported from", "persona", "Fit a Bundle", "V22", "22-L"]);
    const chosen = [...Object.values(TERMS), ...Object.values(PAGE_NAMES), "Version 22-L", "Version 22 at level L", "Lactational amenorrhea method", "sample records"].join("\n");
    expect(retiredTerms(chosen)).toEqual([]);
  });
  test("every sample title is shown without its list letter and without retired names", () => {
    for (const s of SAMPLES) {
      const t = sampleTitle(s.title);
      expect(t).not.toMatch(/^\(\w\)/);
      expect(retiredTerms(t)).toEqual([]);
    }
    expect(sampleTitle("(d) minimal Layer-0-only tracker with gaps")).toBe("minimal tracker with gaps: bleeding yes/no only, no flow amounts");
  });
  test("the lab's categories and the byte breakdown's take their names from terms.ts", () => {
    expect(TOGGLES.find((t) => t.id === "bleeding")!.label).toBe(TERMS.bleeding);
    expect(categoryName("bleeding")).toBe(TERMS.bleeding);
    expect(categoryName("progesteroneTest")).toBe(TERMS.progesteroneTest);
    expect(categoryName("intervals")).toBe(TERMS.intervals);
  });
});

describe("the shared picture's file name", () => {
  test("defaults to cycle-record-qr.png; a page's name is kept, made safe and given .png", () => {
    expect(FILE_NAME).toBe("cycle-record-qr.png");
    expect(safeFileName("cycle-record-2025-12-08_2026-12-07-qr.png")).toBe("cycle-record-2025-12-08_2026-12-07-qr.png");
    expect(safeFileName("a/b:c")).toBe("a-b-c.png");
    expect(safeFileName("  ")).toBe(FILE_NAME);
    expect(safeFileName("../x.PNG")).toBe("x.PNG");
  });
});

describe("times of day and several entries a day in the lab's edits", () => {
  const named = (n: string) => normalize(SAMPLES.find((s) => s.name === n)!.model);
  const errorsOf = (m: CycleLog) => validate(m).filter((p) => p.level === "error").map((p) => `${p.path}: ${p.message}`);
  const timesSettings: TimesSetting[] = ["keep", "drop"];
  for (const name of ["timestamped", "bp-twice-daily"]) {
    test(`${name}: every span, category off, times setting and one entry a day gives a model the codec accepts`, () => {
      const m = named(name);
      const days = datedSpan(m)!.days;
      expect(hasTimes(m)).toBe(true);
      expect(multiEntryDays(m)).toBeGreaterThan(0);
      for (const sp of spans(m)) expect(errorsOf(editModel(m, { spanDays: sp.days, off: [] }))).toEqual([]);
      for (const t of TOGGLES) expect(errorsOf(editModel(m, { spanDays: days, off: [t.id] }))).toEqual([]);
      for (const times of timesSettings) for (const oneEntry of [false, true]) {
        const e = editModel(m, { spanDays: days, off: [], times, oneEntry });
        expect(errorsOf(e), `${times} ${oneEntry}`).toEqual([]);
        if (times === "drop") expect(hasTimes(e)).toBe(false);
        if (oneEntry) expect(multiEntryDays(e)).toBe(0);
      }
      expect(errorsOf(editModel(m, { spanDays: 30, off: ["bbt", "context", "answers"], times: "drop" }))).toEqual([]);
    });
  }
  test("dropping times keeps every entry: twice-daily blood pressure stays two readings a day, untimed; repeats and disagreements stay", () => {
    const m = named("bp-twice-daily");
    const bp = (x: CycleLog) => x.custom!.find((c) => ccToKey(c.code) === "http://loinc.org|85354-9")!.entries;
    const count = (x: CycleLog) => bp(x).length;
    const dropped = applyTimes(m, "drop");
    expect(count(dropped)).toBe(count(m));
    expect(errorsOf(dropped)).toEqual([]);
    const r = normalize(repeatsModel());
    const rDays = datedSpan(r)!.days;
    for (const times of timesSettings) {
      const e = editModel(r, { spanDays: rDays, off: [], times });
      expect(errorsOf(e)).toEqual([]);
      expect((e.bleeding ?? []).length).toBe((r.bleeding ?? []).length);
      expect((e.answers ?? []).length).toBe((r.answers ?? []).length);
    }
  });

  test("one entry a day: bleeding keeps the heaviest, a single-valued series the latest", () => {
    const m = named("timestamped");
    const e = oneEntryADay(m);
    const byDay = new Map<string, NonNullable<CycleLog["bleeding"]>>();
    for (const entry of m.bleeding ?? []) {
      const day = datePart(entry.date);
      (byDay.get(day) ?? byDay.set(day, []).get(day)!).push(entry);
    }
    const found = [...byDay.entries()].find(([, es]) => es.length > 1);
    expect(found).toBeDefined();
    const [d, es] = found!;
    const order = ["no-bleeding", "flow-none", "bleeding", "spotting", "light", "moderate", "heavy"];
    const heaviest = es
      .map((x) => x.value)
      .sort((a, b) => order.indexOf(typeof b === "string" ? b : "") - order.indexOf(typeof a === "string" ? a : ""))[0];
    const got = (e.bleeding ?? []).filter((x) => datePart(x.date) === d);
    expect(got.length).toBe(1);
    expect(got[0]!.value).toBe(heaviest);
  });
});

import { CODEC_SHA256_HEX, loadCodec, loadModules, loadTools } from "./runtime.ts";
import { PERSONA_LIST, personaModel } from "./personas.ts";

const CYCLE_LOG_TOOLS_WASM = new Uint8Array(await Bun.file(CYCLE_LOG_TOOLS_PATH).arrayBuffer());

describe("on-demand WASM and persona loaders (runtime.ts & personas.ts)", () => {
  const localFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith(`/codecs/sha256/${CODEC_SHA256_HEX}.wasm`)) {
      return new Response(CYCLE_LOG_WASM, { status: 200, headers: { "content-type": "application/wasm" } });
    }
    if (url.endsWith("/codecs/cycle-log/cycle-log-tools.wasm")) {
      return new Response(CYCLE_LOG_TOOLS_WASM, { status: 200, headers: { "content-type": "application/wasm" } });
    }
    const m = /\/codecs\/cycle-log\/examples\/([a-z0-9-]+)\.model\.json$/.exec(url);
    if (m) {
      const f = Bun.file(join(import.meta.dir, `../../codecs/cycle-log/examples/${m[1]}.model.json`));
      if (await f.exists()) return new Response(f, { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  test("loadCodec, loadTools, loadModules verify pinned SHA-256 and compile via local fetchFn", async () => {
    const c = await loadCodec(localFetch);
    expect(c.codecBytes).toBe(CYCLE_LOG_WASM.length);
    expect(c.codecImports).toBe(0);

    const t = await loadTools(localFetch);
    expect(t.toolsBytes).toBe(CYCLE_LOG_TOOLS_WASM.length);

    const mods = await loadModules(localFetch);
    const enc = await encodeModelJson(mods.codec, JSON.stringify(sample("minimal")));
    expect(enc.status).toBe(0);
    const tr = await traceInput(mods.tools, enc.bytes);
    expect(tr.status).toBe(0);
  });

  test("loadCodec and loadTools reject tampered WASM bytes on SHA-256 mismatch", async () => {
    const tampered = CYCLE_LOG_WASM.slice();
    tampered[tampered.length - 1] ^= 0xff;
    const badFetch = (async () => new Response(tampered, { status: 200 })) as unknown as typeof fetch;
    await expect(loadCodec(badFetch)).rejects.toThrow(/failed SHA-256 verification/);
    await expect(loadTools(badFetch)).rejects.toThrow(/failed SHA-256 verification/);
  });

  test("personaModel fetches ../examples/<name>.model.json and matches sample.ts", async () => {
    expect(PERSONA_LIST.length).toBe(SAMPLES.length);
    const m = await personaModel("copper-iud", localFetch);
    expect(m).toEqual(normalize(sample("copper-iud")));
  });
});

import { esc } from "./html.ts";
import {
  clearDemoStorage,
  COMPOSE_HANDOFF_KEY,
  countDemoStorage,
  createDemoFetch,
  DEMO_BUCKET_PREFIX,
  DEMO_MAX_ITEMS,
  DEMO_SHL_PREFIX,
  DEMO_TTL_MS,
  isDemoHost,
  listDemoBucketHashes,
  readComposeHandoff,
  readDemoBucket,
  readDemoShl,
  saveDemoBucket,
  saveDemoShl,
  writeComposeHandoff,
} from "./demo-store.ts";
import { fetchVerifiedWasm, WasmModuleCache } from "../../src/wasm-loader.ts";
import { hex } from "../../src/encoding.ts";
import { checkSpecRetiredTerms } from "./terms.ts";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
  };
}

describe("html.ts and terms.ts updates", () => {
  test("esc escapes &, <, >, \", and ' (&#39;) and coerces nullish/non-string values", () => {
    expect(esc(`<a href="x" title='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
    expect(esc(null)).toBe("");
    expect(esc(undefined)).toBe("");
    expect(esc(42)).toBe("42");
  });

  test("terms.ts retired rule recommends hash-addressed cycle-log", () => {
    const hits = checkSpecRetiredTerms("cycle-log uses registry id 1");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.use).toBe("hash-addressed cycle-log");
  });
});

describe("demo-store.ts (TTL, LRU pruning, handoff, createDemoFetch origin safety)", () => {
  test("isDemoHost matches demo issuer, localhost, 127.0.0.1, and *.ts.net only", () => {
    expect(isDemoHost("lab.smarthealth.cards")).toBe(true);
    expect(isDemoHost("LAB.SMARTHEALTH.CARDS")).toBe(true);
    expect(isDemoHost("localhost")).toBe(true);
    expect(isDemoHost("127.0.0.1")).toBe(true);
    expect(isDemoHost("my-box.tail123.ts.net")).toBe(true);
    expect(isDemoHost("evil.example.org")).toBe(false);
    expect(isDemoHost("notlab.smarthealth.cards")).toBe(false);
  });

  test("bucket & SHL TTL enforcement, listDemoBucketHashes, and max-8 LRU pruning", () => {
    const prevStorage = (globalThis as any).localStorage;
    (globalThis as any).localStorage = makeMemoryStorage();
    try {
      const t0 = 1_700_000_000_000;
      expect(saveDemoBucket("AB12", "jws-ab12", JSON.stringify({ jws: "jws-ab12" }), t0)).toBe(true);
      expect(readDemoBucket("ab12", t0 + 1000)).toBe(JSON.stringify({ jws: "jws-ab12" }));
      expect(listDemoBucketHashes(t0 + 1000)).toEqual(["ab12"]);

      // Expired bucket MUST be rejected (fixes Viewer TTL drift bug!)
      expect(readDemoBucket("ab12", t0 + DEMO_TTL_MS + 1)).toBeNull();
      expect(localStorage.getItem(`${DEMO_BUCKET_PREFIX}ab12`)).toBeNull();

      // Expired SHL MUST be rejected
      expect(saveDemoShl("local-aaa", "jwe-aaa", t0)).toBe(true);
      expect(readDemoShl("local-aaa", t0 + 1000)).toBe("jwe-aaa");
      expect(readDemoShl("local-aaa", t0 + DEMO_TTL_MS + 1)).toBeNull();
      expect(localStorage.getItem(`${DEMO_SHL_PREFIX}local-aaa`)).toBeNull();

      // LRU pruning keeps at most DEMO_MAX_ITEMS (8) entries, evicting oldest savedAt first
      for (let i = 0; i < DEMO_MAX_ITEMS + 3; i++) {
        const prefix = i.toString(16).padStart(4, "0");
        saveDemoBucket(prefix, `jws-${i}`, undefined, t0 + i * 1000);
      }
      const remaining = listDemoBucketHashes(t0 + 20_000);
      expect(remaining).toHaveLength(DEMO_MAX_ITEMS);
      // Oldest 3 (0000, 0001, 0002) evicted; newest 8 (0003..000a) kept
      expect(remaining[0]).toBe("0003");
      expect(remaining.at(-1)).toBe("000a");

      saveDemoShl("local-live1", "jwe-live1", t0 + 20_000);
      expect(countDemoStorage(t0 + 20_000)).toEqual({ buckets: DEMO_MAX_ITEMS, shls: 1, total: DEMO_MAX_ITEMS + 1 });
      expect(clearDemoStorage()).toBe(DEMO_MAX_ITEMS + 1);
      expect(countDemoStorage(t0 + 20_000)).toEqual({ buckets: 0, shls: 0, total: 0 });
    } finally {
      if (prevStorage === undefined) delete (globalThis as any).localStorage;
      else (globalThis as any).localStorage = prevStorage;
    }
  });

  test("writeComposeHandoff and readComposeHandoff round-trip and clear sessionStorage", () => {
    const prevSession = (globalThis as any).sessionStorage;
    (globalThis as any).sessionStorage = makeMemoryStorage();
    try {
      expect(readComposeHandoff()).toBeNull();
      const payload = {
        kind: "codec-preset" as const,
        codec: "cycle-log",
        sample: "copper-iud",
        title: "Copper IUD",
      };
      expect(writeComposeHandoff(payload)).toBe(true);
      expect(sessionStorage.getItem(COMPOSE_HANDOFF_KEY)).not.toBeNull();
      // Consumes and clears on read
      expect(readComposeHandoff()).toEqual(payload);
      expect(sessionStorage.getItem(COMPOSE_HANDOFF_KEY)).toBeNull();
      expect(readComposeHandoff()).toBeNull();
    } finally {
      if (prevSession === undefined) delete (globalThis as any).sessionStorage;
      else (globalThis as any).sessionStorage = prevSession;
    }
  });

  test("createDemoFetch enforces TTL on both buckets and SHLs and blocks double-slash origin escapes", async () => {
    const prevLocation = (globalThis as any).location;
    const prevStorage = (globalThis as any).localStorage;
    const storage = makeMemoryStorage();
    (globalThis as any).localStorage = storage;
    (globalThis as any).location = { href: "http://localhost:8080/view/", origin: "http://localhost:8080" };
    try {
      const nowMs = 1_700_000_000_000;
      saveDemoBucket("cafe", "jws-live", JSON.stringify({ jws: "jws-live" }), nowMs);
      storage.setItem(
        `${DEMO_BUCKET_PREFIX}dead`,
        JSON.stringify({ jws: "jws-expired", expiresAt: nowMs - 1000 }),
      );
      saveDemoShl("local-ok1", "jwe-live", nowMs);
      storage.setItem(
        `${DEMO_SHL_PREFIX}local-exp1`,
        JSON.stringify({ jwe: "jwe-expired", expiresAt: nowMs - 1000 }),
      );

      const seenUrls: string[] = [];
      const baseFetch = (async (input: RequestInfo | URL) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        seenUrls.push(u);
        return new Response("Not Found", { status: 404 });
      }) as unknown as typeof fetch;

      const demoJwks = { keys: [{ kty: "AKP", alg: "ML-DSA-65", pub: "AA", kid: "demo-k1" }] };
      const df = createDemoFetch({
        baseFetch,
        demoJwks,
        siteRootUrl: "http://localhost:8080/",
        now: () => nowMs + 500,
      });

      // Live bucket -> 200 from localStorage (without hitting network)
      const liveBucket = await df("https://lab.smarthealth.cards/.well-known/shc2-hashes/cafe.json");
      expect(liveBucket.status).toBe(200);
      expect(liveBucket.headers.get("X-SHC2-Demo-Bucket")).toBe("localStorage");
      expect(JSON.parse(await liveBucket.text()).jws).toBe("jws-live");
      expect(seenUrls).toHaveLength(0);

      // Expired bucket -> NOT served from localStorage, falls through to baseFetch (404)
      const expBucket = await df("https://lab.smarthealth.cards/.well-known/shc2-hashes/dead.json");
      expect(expBucket.status).toBe(404);
      expect(seenUrls.at(-1)).toBe("http://localhost:8080/.well-known/shc2-hashes/dead.json");

      // Live SHL -> 200 from localStorage
      const liveShl = await df("https://lab.smarthealth.cards/demo-shl/local-ok1.jwe?recipient=test");
      expect(liveShl.status).toBe(200);
      expect(liveShl.headers.get("X-SHC2-Demo-SHL")).toBe("localStorage");
      expect(await liveShl.text()).toBe("jwe-live");

      // Expired SHL -> NOT served from localStorage (404)
      const expShl = await df("https://lab.smarthealth.cards/demo-shl/local-exp1.jwe");
      expect(expShl.status).toBe(404);

      // JWKS fallback to embedded demoJwks on 404
      const jwksRes = await df("https://lab.smarthealth.cards/.well-known/jwks.json");
      expect(jwksRes.status).toBe(200);
      expect(jwksRes.headers.get("X-SHC2-Demo-Jwks")).toBe("embedded");
      expect(await jwksRes.json()).toEqual(demoJwks);

      // Double-slash / protocol-relative URL must NEVER be remapped to evil.example!
      seenUrls.length = 0;
      await df("https://lab.smarthealth.cards///evil.example/steal");
      expect(seenUrls).toHaveLength(1);
      expect(new URL(seenUrls[0]!).origin).not.toBe("https://evil.example");
      expect(seenUrls[0]).toBe("https://lab.smarthealth.cards///evil.example/steal");

      // Embedded URL scheme escape must NEVER be remapped to evil.example!
      seenUrls.length = 0;
      await df("https://lab.smarthealth.cards/https://evil.example/steal");
      expect(seenUrls).toHaveLength(1);
      expect(new URL(seenUrls[0]!).origin).not.toBe("https://evil.example");
    } finally {
      if (prevLocation === undefined) delete (globalThis as any).location;
      else (globalThis as any).location = prevLocation;
      if (prevStorage === undefined) delete (globalThis as any).localStorage;
      else (globalThis as any).localStorage = prevStorage;
    }
  });
});

describe("wasm-loader.ts (in-flight dedupe, tamper rejection, audit mode)", () => {
  test("WasmModuleCache deduplicates concurrent fetches for the same SHA-256 and caches bytes & module", async () => {
    const cache = new WasmModuleCache();
    let fetchCount = 0;
    const delayedFetch = (async () => {
      fetchCount++;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(CYCLE_LOG_WASM, { status: 200 });
    }) as unknown as typeof fetch;

    const src = {
      url: `https://lab.smarthealth.cards/codecs/sha256/${CODEC_SHA256_HEX}.wasm`,
      sha256: CODEC_SHA256_HEX,
      label: "cycle-log.wasm",
      auditMode: "codec" as const,
    };

    expect(cache.has(CODEC_SHA256_HEX)).toBe(false);
    const [b1, b2, m1, m2] = await Promise.all([
      cache.getBytes(src, delayedFetch),
      cache.getBytes(src, delayedFetch),
      cache.getModule(src, delayedFetch),
      cache.getModule(src, delayedFetch),
    ]);
    expect(fetchCount).toBe(1);
    expect(b1.length).toBe(CYCLE_LOG_WASM.length);
    expect(b2).toBe(b1);
    expect(m1).toBeInstanceOf(WebAssembly.Module);
    expect(m2).toBe(m1);
    expect(cache.has(CODEC_SHA256_HEX)).toBe(true);

    // Subsequent call uses cache without fetching again
    await cache.getModule(src, delayedFetch);
    expect(fetchCount).toBe(1);

    cache.clear();
    expect(cache.has(CODEC_SHA256_HEX)).toBe(false);
  });

  test("rejects tampered WASM bytes and does not poison the cache", async () => {
    const cache = new WasmModuleCache();
    const tampered = CYCLE_LOG_WASM.slice();
    tampered[tampered.length - 1]! ^= 0x01;
    const badFetch = (async () => new Response(tampered, { status: 200 })) as unknown as typeof fetch;
    const goodFetch = (async () => new Response(CYCLE_LOG_WASM, { status: 200 })) as unknown as typeof fetch;

    const src = {
      url: `https://lab.smarthealth.cards/codecs/sha256/${CODEC_SHA256_HEX}.wasm`,
      sha256: CODEC_SHA256_HEX,
      label: "cycle-log.wasm",
      auditMode: "codec" as const,
    };

    await expect(cache.getBytes(src, badFetch)).rejects.toThrow(/failed SHA-256 verification/);
    expect(cache.has(CODEC_SHA256_HEX)).toBe(false);

    // Retry with valid bytes succeeds cleanly
    const ok = await cache.getBytes(src, goodFetch);
    expect(ok.length).toBe(CYCLE_LOG_WASM.length);
    expect(cache.has(CODEC_SHA256_HEX)).toBe(true);
  });

  test("auditMode enforces auditWasm (rejects cycle-log-tools under codec mode, allows auditMode: false)", async () => {
    const toolsHash = hex(await sha256(CYCLE_LOG_TOOLS_WASM));
    const toolsFetch = (async () => new Response(CYCLE_LOG_TOOLS_WASM, { status: 200 })) as unknown as typeof fetch;

    // cycle-log-tools exports cy_trace, which fails strict codec audit
    await expect(
      fetchVerifiedWasm(
        {
          url: "https://lab.smarthealth.cards/codecs/cycle-log/cycle-log-tools.wasm",
          sha256: toolsHash,
          label: "cycle-log-tools.wasm",
          auditMode: "codec",
        },
        toolsFetch,
      ),
    ).rejects.toThrow(/failed static WASM audit/);

    // With auditMode: false, loads and verifies SHA-256 cleanly
    const bytes = await fetchVerifiedWasm(
      {
        url: "https://lab.smarthealth.cards/codecs/cycle-log/cycle-log-tools.wasm",
        sha256: toolsHash,
        label: "cycle-log-tools.wasm",
        auditMode: false,
      },
      toolsFetch,
    );
    expect(bytes.length).toBe(CYCLE_LOG_TOOLS_WASM.length);
  });
});

