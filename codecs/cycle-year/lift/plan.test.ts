/**
 * plan.test.ts — the downscoping planner and its steps.
 *
 *   bun test codecs/cycle-year/lift/plan.test.ts
 */
import { describe, expect, test } from "bun:test";
import { addDays, dayEntries, errors, normalize, perDaySeries, type CycleYear } from "../model.ts";
import { toBundle } from "../to-bundle.ts";
import { SAMPLES } from "../sample.ts";
import { randomModel } from "../codec-fixtures.ts";
import { MODULE, encodeModel, load } from "../codec-host.ts";
import { lift } from "./lift.ts";
import { apply, capacity, cardBytes, explain, explainRows, moduleEncoder, parseTarget, plan, pointModel, versionFor, type PlanResult } from "./plan.ts";
import { APPROVED_STEPS, OMITTING_KINDS, PARTS, PRIORITY, STEP_KINDS, applyStep, approvalOf, candidates, effectOf, optionKey, partOf, priorityOrder, vals, weight, type Step } from "./steps.ts";

const sample = (n: string) => structuredClone(SAMPLES.find((s) => s.name === n)!.model);
const canon = (m: CycleYear) => JSON.stringify(normalize(m));
const V22 = { version: 22, level: "L" as const, form: "viewer" as const };
const BP = "http://loinc.org|85354-9";

/** The class rule on every round: the chosen step is fresh, and no lower-class candidate saves bytes. */
function classRule(r: PlanResult) {
  for (const round of r.rounds!) {
    const chosen = round.candidates.find((c) => c.id === round.chosen)!;
    expect(chosen.fresh).toBe(true);
    for (const c of round.candidates) if (c.lossClass < chosen.lossClass) expect(c.saved).toBeLessThanOrEqual(0);
  }
}

describe("capacity", () => {
  test("matches the design table and grows with the version", () => {
    expect(capacity(22, "L", "bare")).toBe(983); // DESIGN.md: 983 bytes at 22-L
    expect(capacity(22, "M", "bare")).toBe(762);
    expect(capacity(22, "L", "viewer")).toBe(949);
    for (let v = 2; v <= 40; v++) expect(capacity(v, "L", "viewer")).toBeGreaterThanOrEqual(capacity(v - 1, "L", "viewer"));
    for (let v = 5; v <= 40; v++) expect(capacity(v, "L", "viewer")).toBeGreaterThan(capacity(v - 1, "L", "viewer"));
    expect(versionFor(capacity(25, "L", "bare"), "L", "bare")).toBe(25);
    expect(parseTarget("v22-L", "viewer")).toEqual(V22);
    expect(parseTarget("900")).toEqual({ bytes: 900 });
  });
});

describe("steps", () => {
  test("every candidate step on every persona and some random models gives a valid model that encodes", async () => {
    const mod = await load(MODULE);
    const models = [...SAMPLES.map((s) => s.model), ...[5, 9, 17, 23].map((s) => randomModel(s))];
    for (const m of models) for (const c of candidates(normalize(m))) {
      const r = applyStep(m, c);
      const errs = errors(r);
      if (errs.length) throw new Error(`${c.id}: ${errs[0].path}: ${errs[0].message}`);
      const e = encodeModel(mod, JSON.stringify(normalize(r)));
      if (e.status && e.status !== 3) throw new Error(`${c.id}: ${e.text}`); // 3: LIMIT, a card over 4,096 bytes (a step on a near-limit random model may grow it)
    }
  }, 120_000);

  test("components: blood pressure is never split, other readings may lose one component", () => {
    const m = sample("vitals-follow-up");
    const cs = candidates(m);
    expect(cs.some((c) => c.kind === "omit" && c.scope === `custom:${BP}` && c.component)).toBe(false);
    expect(cs.some((c) => c.kind === "omit" && c.scope === `custom:${BP}` && !c.component)).toBe(true);
    // an app's own reading with several components may lose one
    const app: CycleYear = { ...normalize(m), custom: [{ code: "https://app.invalid/cs|check-in", shape: "components",
      components: [{ code: "https://app.invalid/cs|stress", shape: "quantity", unit: "{score}", scale: 0 }, { code: "https://app.invalid/cs|slept-well", shape: "boolean" }],
      values: [[3, true], [5, false], null, [2, null]] }] };
    const omitOne = candidates(app).find((c) => c.kind === "omit" && c.component === "https://app.invalid/cs|slept-well")!;
    const after = applyStep(app, omitOne).custom![0] as any;
    expect(after.components.map((k: any) => k.code)).toEqual(["https://app.invalid/cs|stress"]);
    expect(after.values.slice(0, 4)).toEqual([[3], [5], null, [2]]);
  });

  test("omitting a part removes completeness statements about it; 'all complete' becomes what it entails", () => {
    const m = sample("power-tracker");
    m.coverage = [{ series: "all", start: 0, end: 364, status: "complete" }, { series: "bleeding", start: 100, end: 200, status: "incomplete" }, { series: "mood", start: 0, end: 50, status: "complete" }];
    const r = applyStep(m, { kind: "omit", scope: "mood" });
    const cov = r.coverage!;
    expect(cov.some((c) => c.series === "all")).toBe(false);
    expect(cov.some((c) => c.series === "mood")).toBe(false);
    expect(cov.filter((c) => c.series === "bleeding")).toEqual(expect.arrayContaining([
      { series: "bleeding", start: 0, end: 99, status: "complete" }, { series: "bleeding", start: 100, end: 200, status: "incomplete" }, { series: "bleeding", start: 201, end: 364, status: "complete" }]));
    expect(cov.some((c) => c.series === "sleep" && c.status === "complete")).toBe(true);
  });

  test("shortening the window clips statements, intervals and answers; procedures in the cut become history", () => {
    const m = sample("copper-iud");
    m.coverage = [{ series: "bleeding", start: 0, end: 364, status: "complete" }];
    const cut = candidates(m).find((c) => c.kind === "window")!;
    const r = applyStep(m, cut);
    expect(r.start > m.start).toBe(true);
    expect(r.coverage).toEqual([{ series: "bleeding", start: 0, end: r.days - 1, status: "complete" }]);
    expect(r.procedures!.length).toBe(normalize(m).procedures!.length);
  });

  test("priority: one table with vital signs placed, bleeding last; custom:<code> ranks one series; unlisted parts follow in default order", () => {
    expect(PRIORITY.at(-1)!.part).toBe("bleeding");
    expect(PARTS).toContain("vitals");
    expect(partOf(`custom:${BP}`)).toBe("vitals");
    expect(partOf("custom:https://app.invalid/cs|x")).toBe("custom");
    for (const s of SAMPLES) for (const c of candidates(s.model).filter((c) => c.kind === "omit")) expect(PARTS).toContain(partOf(c.scope));
    const order = priorityOrder({ priority: ["bleeding", `custom:${BP}`] });
    expect(order.slice(0, 2)).toEqual(["bleeding", `custom:${BP}`]);
    expect(order.slice(2)).toEqual(PARTS.filter((p) => p !== "bleeding"));
    expect(weight(`custom:${BP}`, { priority: ["bleeding", `custom:${BP}`] })).toBe(2);
    expect(weight("custom:http://loinc.org|8867-4", { priority: ["bleeding", `custom:${BP}`] })).toBe(order.indexOf("vitals") + 1);
  });
});

describe("times of day", () => {
  test("time steps: class 1, to the minute or 5 minutes, or dropped; per series, for answers and procedures, and card-wide", () => {
    const m = sample("timestamped");
    const ts = candidates(m).filter((c) => c.kind === "times");
    expect(ts.every((c) => c.lossClass === 1 && ["drop", 1, 5].includes(c.param as any))).toBe(true);
    expect(ts.some((c) => c.param === 5)).toBe(true);
    const five = applyStep(m, { kind: "times", scope: "all", param: 5 });
    expect(errors(five)).toEqual([]);
    expect(ts.some((c) => c.scope === "all")).toBe(true);
    expect(ts.some((c) => c.scope === "events")).toBe(true);
    const times = (x: CycleYear) => perDaySeries(x).flatMap((sr) => sr.slots.flatMap((d) => dayEntries(d, sr.set).map((e) => e.time))).filter((t): t is string => t != null);
    const none = applyStep(m, { kind: "times", scope: "all", param: "drop" });
    expect(errors(none)).toEqual([]);
    expect(none.answers!.some((a) => a.time)).toBe(false);
    expect(times(none)).toEqual([]);
    const cut = applyStep(m, candidates(m).find((c) => c.kind === "window")!);
    expect(errors(cut)).toEqual([]);
  });
  test("thin to one entry a day: whole readings, never mixed; a set keeps each item once", () => {
    const bp = sample("bp-twice-daily");
    const th = candidates(bp).filter((c) => c.kind === "thin");
    expect(th.every((c) => c.lossClass === 5)).toBe(true);
    const max = th.find((c) => c.scope === `custom:${BP}` && c.param === "max")!;
    const r = applyStep(bp, max);
    expect(errors(r)).toEqual([]);
    const before: any = bp.custom!.find((c) => c.code === BP), after: any = r.custom!.find((c) => c.code === BP);
    after.values.forEach((d: any, i: number) => {
      const es = dayEntries(d, false);
      expect(es.length).toBeLessThanOrEqual(1);
      if (es.length) expect(dayEntries(before.values[i], false).some((e) => JSON.stringify(e.value) === JSON.stringify(es[0].value))).toBe(true);
    });
  });
  test("timestamped drops its times first, before any other loss, to reach Version 22-L with the viewer link", async () => {
    const r = await plan(sample("timestamped"), V22, { frontier: false });
    expect(r.met).toBe(true);
    expect(r.plan[0].lossClass).toBeLessThanOrEqual(1);
    classRule(r);
  }, 60_000);
});

describe("plan", () => {
  test("power-tracker fits Version 22-L with the viewer link; the plan replays; the card says it was reduced", async () => {
    const m = sample("power-tracker");
    const r = await plan(m, V22);
    expect(r.met).toBe(true);
    expect(r.card).toBeLessThanOrEqual(capacity(22, "L", "viewer"));
    const replay = apply(m, JSON.parse(JSON.stringify(r.plan.map(({ kind, scope, component, param }) => ({ kind, scope, component, param })))));
    expect(canon(replay)).toBe(canon(r.model));
    expect(await cardBytes(replay)).toBe(r.card);
    expect(r.model.reduced).toBe(true);
    const b = toBundle(r.model);
    expect(b.meta.tag[0].code).toBe("SUBSETTED");
    const back = lift(b, { strict: true });
    expect(back.ok && back.model!.reduced).toBe(true);
    classRule(r);
    expect(explain(r)).toContain("| 1 |");
    expect(explain(r)).toContain("only that it was reduced");
  }, 60_000);

  test("class 0 alone does not set the flag; an already reduced model stays reduced", async () => {
    const m = sample("own-vocabulary");
    expect(apply(m, [{ kind: "labels", scope: "redundant" }]).reduced).toBe(false);
    const r = await plan(m, { bytes: 1 }, { maxLossClass: 0, frontier: false });
    expect(r.plan.every((s) => s.lossClass === 0)).toBe(true);
    expect(r.model.reduced).toBe(false);
    expect(apply(m, [{ kind: "omit", scope: "source" }]).reduced).toBe(true);
    expect(apply({ ...m, reduced: true }, []).reduced).toBe(true);
    // a model the lift already flagged: planning adds nothing to say, and says so
    const pre = await plan({ ...sample("copper-iud"), reduced: true }, V22, { frontier: false });
    expect(pre.model.reduced).toBe(true);
    expect(explainRows(pre).receiver).toContain("from before planning");
  }, 60_000);

  test("the frontier only goes down, from the untouched card to the smallest reachable", async () => {
    const r = await plan(sample("own-vocabulary"), V22);
    for (let i = 1; i < r.frontier.length; i++) expect(r.frontier[i].bytes).toBeLessThan(r.frontier[i - 1].bytes);
    expect(r.frontier[0].steps).toEqual([]);
    expect(r.frontier.at(-1)!.bytes).toBeLessThan(200);
    classRule(r);
  }, 60_000);

  test("vitals-follow-up: blood pressure is dropped only whole, never coarsened", async () => {
    const r = await plan(sample("vitals-follow-up"), { version: 12, level: "L", form: "viewer" });
    expect(r.met).toBe(true);
    for (const p of r.frontier) for (const s of p.steps) if (s.scope === `custom:${BP}`) { expect(s.kind === "omit" || s.kind === "thin" || s.kind === "times").toBe(true); expect(s.component).toBeUndefined(); }
    classRule(r);
  }, 60_000);

  test("hints: maxLossClass, forbid, pin, priority, preferWindowOverSeries", async () => {
    const m = sample("power-tracker");
    const low = await plan(m, { version: 20, level: "L", form: "viewer" }, { maxLossClass: 3, frontier: false });
    expect(low.plan.every((s) => s.lossClass <= 3)).toBe(true);
    expect(low.met).toBe(false);
    expect(low.report[0]).toContain("UNREACHABLE");
    const pinned = await plan(m, V22, { pin: ["sleep", "bbt"], frontier: false });
    expect(pinned.plan.some((s) => s.scope === "sleep" || s.scope === "bbt")).toBe(false);
    const noOmit = await plan(m, { version: 15, level: "L" }, { forbid: [5], frontier: false });
    expect(noOmit.plan.some((s) => s.lossClass === 5)).toBe(false);
    const reorder = await plan(m, { version: 18, level: "L" }, { priority: ["bbt"], frontier: false, maxLossClass: 5, forbid: [1, 2, 3, 4] });
    expect(reorder.plan.find((s) => s.lossClass === 5)!.scope).toBe("bbt");
    const win = await plan(m, { version: 18, level: "L" }, { preferWindowOverSeries: true, frontier: false });
    expect(win.plan.some((s) => s.kind === "window")).toBe(true);
    expect(win.plan.some((s) => s.kind === "omit")).toBe(false);
  }, 120_000);

  test("an explicit plan is executed as given; a caller's chooser decides", async () => {
    const m = sample("wearable");
    const given = await plan(m, V22, { steps: [{ kind: "omit", scope: "sleep" }, { kind: "omit", scope: "source" }] });
    expect(given.plan.map((s) => s.id)).toEqual(["omit(sleep)", "omit(source)"]);
    const onlyWindow = await plan(m, { version: 10, level: "L" }, { choose: (c) => c.find((x) => x.kind === "window") ?? null, frontier: false });
    expect(onlyWindow.plan.length).toBeGreaterThan(0);
    expect(onlyWindow.plan.every((s) => s.kind === "window")).toBe(true);
  }, 60_000);

  test("lift then plan: a lifted Bundle into a small code", async () => {
    const r = lift(toBundle(sample("copper-iud")));
    const p = await plan(r.model!, { version: 8, level: "L", form: "viewer" });
    expect(p.card).toBeLessThanOrEqual(capacity(8, "L", "viewer"));
  }, 60_000);
});

describe("API: injected codec, progress, cancelling, result shape", () => {
  test("a compiled module or an encode function replaces the default codec", async () => {
    const m = sample("pcos");
    const bytes = new Uint8Array(await Bun.file(MODULE).arrayBuffer());
    const mod = new WebAssembly.Module(bytes);
    let calls = 0;
    const counting = (json: string) => { calls++; return moduleEncoder(mod)(json); };
    const a = await plan(m, { version: 9, level: "L" }, {}, { compact: true });
    const b = await plan(m, { version: 9, level: "L" }, {}, { codec: mod, compact: true });
    const c = await plan(m, { version: 9, level: "L" }, {}, { codec: counting, compact: true });
    expect(b.card).toBe(a.card);
    expect(c.card).toBe(a.card);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBe(c.stats.encodes);
    // the same encoder again: every size comes from the cache
    const d = await plan(m, { version: 9, level: "L" }, {}, { codec: counting, compact: true });
    expect(d.stats.encodes).toBe(0);
    expect(d.card).toBe(a.card);
    expect(await cardBytes(c.model, mod)).toBe(c.card);
  }, 60_000);

  test("progress is reported every round; an abort rejects; shouldStop returns what was found", async () => {
    const m = sample("power-tracker");
    const seen: number[] = [];
    let met = false;
    await plan(m, V22, { frontier: false }, { onProgress: (p) => { seen.push(p.round); met ||= p.met; } });
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)!).toBeGreaterThan(2);
    expect(met).toBe(true);
    const ac = new AbortController();
    const aborted = plan(m, V22, {}, { signal: ac.signal, onProgress: (p) => { if (p.round === 2) ac.abort(); } });
    await expect(aborted).rejects.toThrow();
    let rounds = 0;
    const stopped = await plan(m, V22, {}, { shouldStop: () => ++rounds > 3 });
    expect(stopped.stopped).toBe(true);
    expect(stopped.frontier.length).toBeLessThanOrEqual(4);
  }, 60_000);

  test("compact results leave out rounds; points can carry their model; explainRows is the table as data", async () => {
    const m = sample("wellness-diary");
    const r = await plan(m, V22, {}, { compact: true, pointModels: true });
    expect(r.rounds).toBeUndefined();
    for (let i = 0; i < r.frontier.length; i += 5) expect(canon(r.frontier[i].model!)).toBe(canon(apply(r.original, r.frontier[i].steps)));
    const plain = await plan(m, V22, { frontier: false });
    expect(plain.rounds!.length).toBeGreaterThan(0);
    expect(canon(pointModel(plain, plain.frontier.length - 1))).toBe(canon(plain.model));
    const rows = explainRows(r);
    expect(rows.steps.length).toBe(r.plan.length);
    expect(rows.frontier.filter((f) => f.planned).length).toBe(1);
    expect(rows.receiver).toContain("only that the card was reduced");
    expect(rows.steps[0]).toMatchObject({ n: 1, id: r.plan[0].id, before: r.plan[0].before, after: r.plan[0].bytes });
  }, 60_000);

  test("lazy measuring meets the same targets as measuring every candidate", async () => {
    for (const n of ["power-tracker", "wellness-diary", "vitals-follow-up"]) {
      const lazy = await plan(sample(n), V22, { frontier: false }, { compact: true });
      const full = await plan(sample(n), V22, { frontier: false }, { compact: true, exhaustive: true });
      expect(lazy.met).toBe(full.met);
    }
  }, 120_000);
});

/* ------------------------------------------------------------------ */
/* The owner's rule: a card never carries a value that was not recorded */
/* ------------------------------------------------------------------ */

/** The owner's approved altering options: temperatures to 0.05 / 0.1, times to 1 / 5 minutes, sleep to 5 minutes. */
const TEMPERATURE_CODES = ["60834-9", "60835-6", "60836-4", "60838-0", "60955-2", "61009-7", "75539-7", "75987-8", "76010-8", "76011-6", "76278-1", "8309-7", "8328-7", "8329-5", "8330-3", "8331-1", "8332-9", "8333-7", "8334-5", "91371-5", "98657-0", "98663-8"].map((c) => `custom:http://loinc.org|${c}`);
const APPROVED_ALTERING = (s: Step) => (s.kind === "times" && (s.param === 1 || s.param === 5))
  || (s.kind === "grid" && (s.scope === "bbt" || s.scope === "skinTemp") && (s.param === 5 || s.param === 10))
  || (s.kind === "grid" && !s.component && TEMPERATURE_CODES.includes(s.scope) && (s.param === 0.05 || s.param === 0.1))
  || (s.kind === "grid" && s.scope === "sleep" && s.param === 5);
/** Every step kind (Step["kind"]); a new kind must be classified in STEP_KINDS. */
const KINDS: Step["kind"][] = ["times", "thin", "labels", "flow-none", "grid", "history", "points", "parent", "flow", "bands", "negatives", "omit", "window"];

/** A bleeding state as the facts it is written as (MAPPING.md): a reduced state may only leave facts out. */
const BLEED_FACTS: Record<string, string[]> = { "no-bleeding": ["b:false"], "flow-none": ["b:false", "f:none"], bleeding: ["b:true"], spotting: ["b:true", "f:spotting"], light: ["b:true", "f:light"], moderate: ["b:true", "f:moderate"], heavy: ["b:true", "f:heavy"] };
/**
 * Where `reduced` says anything `original` does not, entry by entry in absolute dates: every entry of
 * the reduced card is an entry of the original with the same value (or, for a bleeding state, a subset
 * of its facts; for a reading, a subset of its components) and the same time or none; repeats match
 * one each. The owner's approved roundings are the only differences allowed: a temperature within
 * 0.05 degree, sleep within 2.5 minutes, a time of day within 2.5 minutes (same offset). Labels, patient, source, conditions, procedures, answers, intervals and completeness
 * statements likewise. Returns the problems found (empty: reduced ⊆ original).
 */
function notInOriginal(reduced: CycleYear, original: CycleYear): string[] {
  const r = normalize(reduced), o = normalize(original), out: string[] = [];
  type E = { key: string; v: any; time: string | null; num?: number; tol?: number };
  const entriesOf = (m: CycleYear) => {
    const es: E[] = [];
    for (const sr of perDaySeries(m)) {
      const c: any = (m.custom ?? []).find((x) => x.code === sr.name);
      const unit = sr.name === "bbt" ? m.bbt?.unit : sr.name === "skinTemp" ? `${m.skinTemp?.kind} ${m.skinTemp?.unit}` : c?.shape === "quantity" ? c.unit : "";
      const val = (v: any): any => {
        if (sr.name === "bleeding") return BLEED_FACTS[v];
        if (c?.shape === "quantity") return `${v / 10 ** c.scale} ${unit}`;
        if (c?.shape === "components") return Object.fromEntries(c.components.map((k: any, j: number) => [k.code, v[j] == null ? null : k.shape === "quantity" ? `${v[j] / 10 ** k.scale} ${k.unit}` : v[j]]).filter(([, x]: any) => x != null));
        return `${JSON.stringify(v)} ${unit ?? ""}`;
      };
      const num = (v: any): { num?: number; tol?: number } =>
        sr.name === "bbt" || sr.name === "skinTemp" ? { num: v / 100, tol: 0.05 } : sr.name === "sleep" ? { num: v, tol: 2.5 }
        : c?.shape === "quantity" && TEMPERATURE_CODES.includes(`custom:${c.code}`) ? { num: v / 10 ** c.scale, tol: 0.05 } : {};
      sr.slots.forEach((slot, d) => { for (const e of dayEntries(slot, sr.set)) es.push({ key: `${sr.name}@${addDays(m.start, d)}`, v: val(e.value), time: e.time, ...num(e.value) }); });
    }
    return es;
  };
  const covers = (x: any, y: any) => Array.isArray(x) ? x.every((f: string) => y.includes(f)) : typeof x === "object" ? Object.entries(x).every(([k, v]) => y[k] === v) : x === y;
  const minutes = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5) + (t.length === 14 ? +t.slice(6, 8) / 60 : 0);
  const sameTime = (a: string | null | undefined, b: string | null | undefined) => a == null || a === b || (b != null && a.slice(-6) === b.slice(-6) && Math.abs(minutes(a) - minutes(b)) <= 2.5);
  const sameValue = (e: E, p: E) => (e.num != null && p.num != null ? Math.abs(e.num - p.num) <= e.tol! + 1e-9 && e.v.split(" ").slice(1).join(" ") === p.v.split(" ").slice(1).join(" ") : covers(e.v, p.v));
  const pool = entriesOf(o);
  const used = new Set<number>();
  const rs = entriesOf(r).sort((a, b) => (a.time == null ? 1 : 0) - (b.time == null ? 1 : 0));
  for (const e of rs) {
    const i = pool.findIndex((p, j) => !used.has(j) && p.key === e.key && sameValue(e, p) && sameTime(e.time, p.time));
    if (i < 0) out.push(`entry ${e.key} ${JSON.stringify(e.v)} ${e.time ?? ""}`); else used.add(i);
  }
  for (const [k, l] of Object.entries(r.labels ?? {})) if (o.labels?.[k] !== l) out.push(`label ${k}`);
  if (r.patient && JSON.stringify(r.patient) !== JSON.stringify(o.patient)) out.push("patient");
  if (r.source && JSON.stringify(r.source) !== JSON.stringify(o.source)) out.push("source");
  const multiset = (name: string, xs: any[], ys: any[], same: (x: any, y: any) => boolean) => {
    const u = new Set<number>();
    for (const x of xs) { const i = ys.findIndex((y, j) => !u.has(j) && same(x, y)); if (i < 0) out.push(`${name} ${JSON.stringify(x)}`); else u.add(i); }
  };
  multiset("condition", r.conditions ?? [], o.conditions ?? [], (x, y) => JSON.stringify(x) === JSON.stringify(y));
  const proc = (p: any) => JSON.stringify({ ...p, time: undefined });
  multiset("procedure", r.procedures ?? [], o.procedures ?? [], (x, y) => proc(x) === proc(y) && sameTime(x.time, y.time));
  const ans = (m: CycleYear) => (m.answers ?? []).map((a) => ({ ...a, day: addDays(m.start, a.day) }));
  multiset("answer", ans(r), ans(o), (x, y) => x.question === y.question && x.day === y.day && JSON.stringify(x.value) === JSON.stringify(y.value) && sameTime(x.time, y.time));
  const ivKey = (x: any) => ("kind" in x ? x.kind : `${x.code}=${x.value}`);
  for (const iv of r.intervals ?? []) {
    const s = addDays(r.start, iv.start), e = addDays(r.start, iv.end);
    if (!(o.intervals ?? []).some((y) => ivKey(y) === ivKey(iv) && addDays(o.start, y.start) <= s && addDays(o.start, y.end) >= e)) out.push(`interval ${ivKey(iv)} ${s}..${e}`);
  }
  for (const c of r.coverage ?? []) for (let d = c.start; d <= c.end; d++) {
    const day = addDays(r.start, d);
    const by = (series: string) => (o.coverage ?? []).find((y) => y.series === series && addDays(o.start, y.start) <= day && addDays(o.start, y.end) >= day);
    const own = by(c.series), all = by("all");
    if (!(own ? own.status === c.status : c.status === "complete" && all?.status === "complete")) { out.push(`coverage ${c.series} ${day} ${c.status}`); break; }
  }
  return out;
}

describe("the approval gate: only the owner's approved options", () => {
  test("every step kind is classified, with a reason; approved: omissions, temperatures to 0.1, times to 5 minutes, sleep to 5 minutes", () => {
    for (const k of KINDS) expect(["omits", "alters"]).toContain(STEP_KINDS[k].effect);
    for (const k of Object.keys(STEP_KINDS)) expect(STEP_KINDS[k].why.length).toBeGreaterThan(20);
    expect([...OMITTING_KINDS].sort()).toEqual(["flow-none", "labels", "negatives", "omit", "thin", "times", "window"]);
    for (const k of ["grid", "history", "points", "parent", "bands", "flow", "times-round"]) expect(STEP_KINDS[k].effect).toBe("alters");
    for (const v of Object.values(APPROVED_STEPS)) expect(["approved", "rejected"]).toContain(v.status);
    for (const smp of SAMPLES) for (const c of candidates(normalize(smp.model), {}, { unapproved: true })) {
      expect(c.effect).toBe(effectOf(c));
      if (c.effect === "omits") expect(c.approval).toBe("approved");
      else expect(c.approval).toBe(APPROVED_ALTERING(c) ? "approved" : "rejected");
    }
  });

  test("option keys name the part and rung, so the table can decide per rung", () => {
    expect(optionKey({ kind: "grid", scope: "bbt", param: 5 })).toBe("grid:bbt:0.05");
    expect(optionKey({ kind: "grid", scope: `custom:${BP}`, component: "http://loinc.org|8462-4", param: 5 })).toBe(`grid:${BP}>http://loinc.org|8462-4:5`);
    expect(optionKey({ kind: "times", scope: "all", param: 15 })).toBe("times:round:15:all");
    expect(approvalOf({ kind: "times", scope: "bbt", param: "drop" })).toBe("approved");
    expect(approvalOf({ kind: "times", scope: "all", param: 1 })).toBe("approved");
    expect(approvalOf({ kind: "times", scope: "all", param: 5 })).toBe("approved");
    expect(approvalOf({ kind: "times", scope: "all", param: 15 })).toBe("rejected");
    expect(approvalOf({ kind: "grid", scope: "bbt", param: 5 })).toBe("approved");
    expect(approvalOf({ kind: "grid", scope: "bbt", param: 10 })).toBe("approved");
    expect(approvalOf({ kind: "grid", scope: "skinTemp", param: 10 })).toBe("approved");
    expect(approvalOf({ kind: "grid", scope: "custom:http://loinc.org|8331-1", param: 0.1 })).toBe("approved");
    expect(approvalOf({ kind: "grid", scope: "custom:http://loinc.org|8331-1", param: 0.2 })).toBe("rejected");
    expect(approvalOf({ kind: "grid", scope: "sleep", param: 5 })).toBe("approved");
    expect(approvalOf({ kind: "grid", scope: "sleep", param: 15 })).toBe("rejected");
    expect(approvalOf({ kind: "grid", scope: `custom:${BP}`, component: "http://loinc.org|8462-4", param: 2 })).toBe("rejected");
    expect(approvalOf({ kind: "grid", scope: "custom:http://loinc.org|8867-4", param: 2 })).toBe("rejected");
    expect(approvalOf({ kind: "grid", scope: "volume", param: 5 })).toBe("rejected");
  });

  test("apply() and an explicit plan refuse an unapproved option; experimental: true applies it (measurement only)", async () => {
    const m = sample("bp-twice-daily");
    const altering: any[] = [
      { kind: "grid", scope: `custom:${BP}`, component: "http://loinc.org|8462-4", param: 5 }, { kind: "grid", scope: "volume", param: 10 },
      { kind: "history", scope: "history", param: "year" }, { kind: "points", scope: "mood", param: 3 }, { kind: "bands", scope: "pain" },
      { kind: "flow", scope: "bleeding" }, { kind: "parent", scope: "sex", param: "unspecified" }, { kind: "times", scope: "all", param: 15 },
    ];
    for (const s of altering) {
      expect(() => apply(m, [{ kind: "omit", scope: "source" }, s])).toThrow(/plan refused: .*rejected by the owner/);
      expect(() => applyStep(m, s)).toThrow(/rejected by the owner/);
      await expect(plan(m, V22, { steps: [s] })).rejects.toThrow(/plan refused/);
    }
    const r = apply(m, [altering[0]], { experimental: true });
    const c: any = r.custom!.find((x) => x.code === BP);
    const j = c.components.findIndex((k: any) => k.code === "http://loinc.org|8462-4");
    expect(vals(c.values).every((x: any) => x == null || x[j] == null || x[j] % 5 === 0)).toBe(true);
  }, 60_000);

  test("plan() proposes approved options only, whatever the hints", async () => {
    for (const n of ["bp-twice-daily", "power-tracker"]) {
      const r = await plan(sample(n), { version: 5, level: "L" }, { maxLossClass: 6, forbid: [] });
      for (const p of r.frontier) for (const s of p.steps) expect(approvalOf(s)).toBe("approved");
      for (const round of r.rounds!) for (const c of round.candidates) expect(c.id).not.toMatch(/^(history|points|parent|bands|flow)\(|^times\(.*, (15|60)\)$|^grid\((sleep, (15|30|60)|volume|custom)/);
    }
  }, 120_000);

  test("every frontier point of every persona and of random models: reduced ⊆ original, entry by entry", async () => {
    const models: [string, CycleYear][] = [...SAMPLES.map((s) => [s.name, s.model] as [string, CycleYear]), ...[5, 9, 17].map((s) => [`random ${s}`, randomModel(s)] as [string, CycleYear])];
    for (const [name, m] of models) {
      const r = await plan(m, V22, {}, { compact: true, pointModels: true });
      for (const p of r.frontier) {
        for (const s of p.steps) expect(approvalOf(s)).toBe("approved");
        const bad = notInOriginal(p.model!, r.original);
        if (bad.length) throw new Error(`${name}, point with ${p.steps.map((s) => s.id).join(" + ") || "no steps"}: ${bad.slice(0, 3).join("; ")}`);
      }
    }
  }, 600_000);

  test("a coarser rung replaces an earlier one: values are rounded once, from the recorded ones", () => {
    const m = normalize(sample("power-tracker"));
    const twice = apply(m, [{ kind: "grid", scope: "bbt", param: 5 }, { kind: "grid", scope: "bbt", param: 10 }]);
    expect(canon(twice)).toBe(canon(apply(m, [{ kind: "grid", scope: "bbt", param: 10 }])));
    const before = vals(m.bbt!.values), after = vals(twice.bbt!.values);
    expect(after.length).toBe(before.length);
    expect(notInOriginal(twice, m)).toEqual([]);
  });

  test("the subset check catches an altered value", () => {
    const m = normalize(sample("bp-twice-daily"));
    const changed: any = structuredClone(m);
    const c = changed.custom.find((x: any) => x.code === BP);
    const d = c.values.findIndex((v: any) => v != null);
    const es = dayEntries(c.values[d], false);
    c.values[d] = es.map((e, i) => ({ ...e, value: i === 0 ? e.value.map((v: any) => (v == null ? v : v + 1)) : e.value, ...(e.time == null ? {} : { time: e.time }) }));
    expect(notInOriginal(changed, m).length).toBeGreaterThan(0);
    expect(notInOriginal(m, m)).toEqual([]);
  });
});
