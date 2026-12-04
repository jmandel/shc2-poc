// bun test site/shared — the non-DOM logic behind the lab and the explainer.
import { describe, expect, test } from "bun:test";
import { addDays, dayEntries, normalize, perDaySeries, validate, type CycleYear } from "../../codecs/cycle-year/model.ts";
import { repeatsModel } from "./repeats-record.ts";
import { SAMPLES } from "../../codecs/cycle-year/sample.ts";
import { stringify, toBundle } from "../../codecs/cycle-year/to-bundle.ts";
import { compile, decodeInput, encodeModelJson, traceInput } from "./codec.ts";
import { applyResolution, applyTimes, FULL_RESOLUTION, editModel, hasData, hasTimes, lastDays, multiEntryDays, oneEntryADay, spans, TOGGLES, type TimesSetting, type ToggleId } from "./model-edit.ts";
import { capacity, digitCount, qrFor, versionFor } from "./qrfit.ts";
import { categoryName, categoryRows, cycleRows, cycleSpans, moments, onsets, parseTrace, reconcile, symbolsForDay } from "./trace.ts";
import { PAGE_NAMES, retiredTerms, sampleTitle, TERMS } from "./terms.ts";
import { FILE_NAME, safeFileName } from "./share.ts";
import { MODULE, TOOLS } from "../../codecs/cycle-year/codec-host.ts";
import { CHECK_BYTES, pack } from "../../src/card.ts";

const sample = (name: string) => structuredClone(SAMPLES.find((s) => s.name === name)!.model);
const codec = await compile(new Uint8Array(await Bun.file(MODULE).arrayBuffer()));
const tools = await compile(new Uint8Array(await Bun.file(TOOLS).arrayBuffer()));
const valid = (m: CycleYear) => { const e = validate(m).filter((p) => p.level === "error"); if (e.length) throw new Error(JSON.stringify(e.slice(0, 3))); };

describe("time span", () => {
  test("spans end on the window's last day and fold the whole window", () => {
    const m = sample("copper-iud"); // 2025-12-08, 365 days: last day 2026-12-07
    const s = spans(m);
    expect(s.map((x) => x.key)).toEqual(["1m", "3m", "6m", "9m", "all"]);
    expect(s[0]!.days).toBe(30); // 2026-11-08 .. 2026-12-07
    expect(s.at(-1)!.days).toBe(365);
    const pcos = spans(sample("pcos")); // 400 days: 12 months is shorter than the window
    expect(pcos.map((x) => x.key)).toContain("12m");
    expect(pcos.at(-1)).toEqual({ key: "all", label: "whole window (400 days)", days: 400 });
  });

  test("lastDays keeps the end of every series, clips intervals, and keeps procedures as dated history", () => {
    const m = sample("copper-iud");
    const cut = lastDays(m, 91);
    valid(cut);
    expect(cut.days).toBe(91);
    expect(addDays(cut.start, 90)).toBe(addDays(m.start, 364));
    expect(cut.bleeding).toEqual(m.bleeding.slice(-91));
    expect(cut.symptoms).toEqual(m.symptoms.slice(-91));
    expect(cut.bbt?.values ?? null).toEqual(m.bbt && m.bbt.values.slice(-91).some((v) => v != null) ? m.bbt.values.slice(-91) : null);
    // copper IUD interval days 100–364 becomes 0–90; the condom interval is gone; the insertion keeps its date, now before the window.
    expect(cut.intervals).toEqual([{ kind: "copper-iud", start: 0, end: 90 }]);
    expect(cut.procedures).toEqual(m.procedures);
    expect(cut.procedures[0]!.date < cut.start).toBe(true);
    expect(cut.patient).toEqual(m.patient);
  });

  test("completeness statements are clipped and answers shifted with the window", () => {
    const m = sample("calendar-only");
    const cut = lastDays(m, 120); // 2026-09-03 .. 2026-12-31
    valid(cut);
    expect(cut.coverage).toEqual([{ series: "bleeding", start: 0, end: 119, status: "complete" }]);
    expect(cut.answers).toEqual([]); // answered on day 0, before the new window
    const half = lastDays(m, 250); // from 2026-04-26: the incomplete summer is inside
    valid(half);
    expect(half.coverage.map((c) => c.status)).toEqual(["complete", "incomplete", "complete"]);
    expect(half.coverage[0]!.start).toBe(0);
    expect(lastDays(sample("smart-cup-hmb"), 91).volume).toEqual(sample("smart-cup-hmb").volume.slice(-91));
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
    for (const t of TOGGLES) {
      if (!hasData(m, t.id)) continue;
      const off = editModel(m, { spanDays: m.days, off: [t.id] });
      valid(off);
      expect(hasData(off, t.id)).toBe(false);
      for (const other of TOGGLES) if (other.id !== t.id) expect(hasData(off, other.id)).toBe(hasData(m, other.id));
    }
  });

  test("the new categories switch off cleanly", () => {
    for (const name of ["smart-cup-hmb", "wearable", "calendar-only", "post-ablation", "pcos"]) {
      const m = sample(name);
      for (const t of TOGGLES) {
        if (!hasData(m, t.id)) continue;
        const off = editModel(m, { spanDays: m.days, off: [t.id] });
        valid(off);
        expect(hasData(off, t.id)).toBe(false);
        for (const other of TOGGLES) if (other.id !== t.id) expect(hasData(off, other.id)).toBe(hasData(m, other.id));
      }
    }
  });

  test("own-vocabulary: custom off removes the custom series; identity off removes the patient", () => {
    const m = sample("own-vocabulary");
    const e = editModel(m, { spanDays: m.days, off: ["custom", "identity"] as ToggleId[] });
    expect(e.custom).toEqual([]);
    expect(e.patient).toBeNull();
    // labels only for concepts still mentioned
    expect(Object.keys(e.labels).length).toBeLessThan(Object.keys(m.labels).length);
  });
});

describe("resolution: only the roundings the owner approved", () => {
  test("sleep to 5 minutes, basal and skin temperature to 0.05 or 0.1; nothing else changes", () => {
    const own = sample("own-vocabulary"); // minute-precision sleep
    expect(own.sleep.some((v) => v != null && v % 5 !== 0)).toBe(true);
    const c = applyResolution(own, { ...FULL_RESOLUTION, sleepStep: 5 });
    expect(c.sleep.every((v) => v == null || v % 5 === 0)).toBe(true);
    const p = sample("power-tracker");
    for (const step of [5, 10] as const) {
      const t = applyResolution(p, { ...FULL_RESOLUTION, bbtStep: step });
      expect(t.bbt!.values.every((v) => v == null || v % step === 0)).toBe(true);
      expect(t.mood).toEqual(normalize(p).mood);
    }
    expect(applyResolution(p, FULL_RESOLUTION)).toEqual(normalize(p));
    const w = applyResolution(sample("wearable"), { ...FULL_RESOLUTION, skinTempStep: 10 });
    expect(w.skinTemp!.values.every((v) => v == null || v % 10 === 0)).toBe(true);
  });
  test("times to the minute or to 5 minutes, as the planner rounds them", () => {
    const m = normalize(sample("timestamped"));
    for (const g of [1, 5] as const) {
      const e = applyTimes(m, g);
      for (const sr of perDaySeries(e)) for (const slot of sr.slots) for (const x of dayEntries(slot, sr.set)) if (x.time) {
        expect(x.time.length, x.time).toBe(11);
        expect(+x.time.slice(3, 5) % g).toBe(0);
      }
    }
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
      const r = reconcile(t, e.bytes.length);
      expect(r.problems).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.cardBytes).toBe(pack({ codec: { id: 1 }, input: e.bytes }).length);
      const rows = categoryRows(t);
      expect(rows.reduce((a, x) => a + x.cost, 0) + t.terminationBits256 + 2048 + CHECK_BYTES * 2048).toBe(r.cardBytes * 2048);
      expect(rows.reduce((a, x) => a + x.symbols, 0)).toBe(t.symbols.length);
      // cycles: every day-level symbol lands in exactly one span
      const spans = cycleSpans(s.model);
      const { rows: cr, wholeCard } = cycleRows(t, spans);
      expect(cr.reduce((a, x) => a + x.cost, 0) + wholeCard).toBe(t.modelledBits256);
      expect(t.symbols.every((x) => !/^new concept .*day \d/.test(x.what))).toBe(true);
    }
  }, 60000);

  test("onsets follow the codec's 7-day episode rule and match the trace's cycle lengths", async () => {
    const m = sample("copper-iud");
    const on = onsets(m);
    const e = await encodeModelJson(codec, JSON.stringify(m));
    const t = parseTrace((await traceInput(tools, e.bytes)).text);
    const lengths = t.symbols.filter((s) => /^cycle \d+ length/.test(s.what)).map((s) => Number(/length: (\d+)/.exec(s.what)![1]));
    expect(lengths).toEqual(on.slice(1).map((d, i) => d - on[i]!));
    expect(t.symbols.find((s) => /first period starts/.test(s.what))!.what).toContain(`day ${on[0]}`);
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

import { byteMap, shareLines, valueOf } from "./bytemap.ts";
describe("byte map", () => {
  test("every symbol's cost is spread over the bytes exactly once, and runs tile the card", async () => {
    for (const name of ["near-empty", "copper-iud", "combined-pill", "wellness-diary"]) {
      const e = await encodeModelJson(codec, JSON.stringify(sample(name)));
      const t = parseTrace((await traceInput(tools, e.bytes)).text);
      const m = byteMap(t, e.bytes.length);
      expect(m.bytes.length).toBe(e.bytes.length + 1);
      expect(m.bytes[0]!.cat).toBe("reference");
      const per = new Map<number, number>();
      for (const b of m.bytes) for (const sh of b.shares) per.set(sh.i, (per.get(sh.i) ?? 0) + sh.cost256);
      t.symbols.forEach((s, i) => expect(Math.abs((per.get(i) ?? 0) - s.cost)).toBeLessThan(1e-6 * Math.max(1, s.cost) + 1e-6));
      expect(m.runs[0]!.from).toBe(0);
      expect(m.runs.at(-1)!.to).toBe(e.bytes.length);
      for (let k = 1; k < m.runs.length; k++) { expect(m.runs[k]!.from).toBe(m.runs[k - 1]!.to + 1); expect(m.runs[k]!.cat).not.toBe(m.runs[k - 1]!.cat); }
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
  const errorsOf = (m: CycleYear) => validate(m).filter((p) => p.level === "error").map((p) => `${p.path}: ${p.message}`);
  const timesSettings: TimesSetting[] = ["keep", 1, 5, "drop"];
  for (const name of ["timestamped", "bp-twice-daily"]) {
    test(`${name}: every span, category off, times setting and one entry a day gives a model the codec accepts`, () => {
      const m = named(name);
      expect(hasTimes(m)).toBe(true);
      expect(multiEntryDays(m)).toBeGreaterThan(0);
      for (const sp of spans(m)) expect(errorsOf(editModel(m, { spanDays: sp.days, off: [] }))).toEqual([]);
      for (const t of TOGGLES) expect(errorsOf(editModel(m, { spanDays: m.days, off: [t.id] }))).toEqual([]);
      for (const times of timesSettings) for (const oneEntry of [false, true]) {
        const e = editModel(m, { spanDays: m.days, off: [], resolution: { sleepStep: 5, bbtStep: 10, skinTempStep: 10 }, times, oneEntry });
        expect(errorsOf(e), `${times} ${oneEntry}`).toEqual([]);
        if (times === "drop") expect(hasTimes(e)).toBe(false);
        if (oneEntry) expect(multiEntryDays(e)).toBe(0);
      }
      expect(errorsOf(editModel(m, { spanDays: 30, off: ["bbt", "context", "answers"], times: "drop" }))).toEqual([]);
    });
  }
  test("dropping times keeps every entry: twice-daily blood pressure stays two readings a day, untimed; repeats and disagreements stay", () => {
    const m = named("bp-twice-daily");
    const bp = (x: CycleYear) => x.custom.find((c) => c.code === "http://loinc.org|85354-9")!.values;
    const count = (x: CycleYear) => bp(x).reduce((n: number, slot) => n + dayEntries(slot, false).length, 0);
    const dropped = applyTimes(m, "drop");
    expect(count(dropped)).toBe(count(m));
    expect(errorsOf(dropped)).toEqual([]);
    const r = normalize(repeatsModel());
    for (const times of timesSettings) {
      const e = editModel(r, { spanDays: r.days, off: [], times });
      expect(errorsOf(e)).toEqual([]);
      expect(e.bleeding.reduce((n: number, slot) => n + dayEntries(slot, false).length, 0)).toBe(r.bleeding.reduce((n: number, slot) => n + dayEntries(slot, false).length, 0));
      expect(e.answers.length).toBe(r.answers.length);
    }
  });

  test("one entry a day: bleeding keeps the heaviest, a single-valued series the latest, and a day ends in the plain form", () => {
    const m = named("timestamped");
    const e = oneEntryADay(m);
    const d = m.bleeding.findIndex((x) => Array.isArray(x) && x.length > 1);
    expect(d).toBeGreaterThanOrEqual(0);
    const heaviest = (m.bleeding[d] as any[]).map((x) => x.value).sort((a, b) => ["no-bleeding", "flow-none", "bleeding", "spotting", "light", "moderate", "heavy"].indexOf(b) - ["no-bleeding", "flow-none", "bleeding", "spotting", "light", "moderate", "heavy"].indexOf(a))[0];
    const got = e.bleeding[d] as any;
    expect(Array.isArray(got) ? got[0].value : got).toBe(heaviest);
  });
});

