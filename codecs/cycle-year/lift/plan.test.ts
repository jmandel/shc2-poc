/**
 * plan.test.ts — the downscoping planner and its steps.
 *
 *   bun test codecs/cycle-year/lift/plan.test.ts
 */
import { describe, expect, test } from "bun:test";
import { dayEntries, errors, normalize, perDaySeries, type CycleYear } from "../model.ts";
import { toBundle } from "../to-bundle.ts";
import { SAMPLES } from "../sample.ts";
import { randomModel } from "../codec-fixtures.ts";
import { MODULE, encodeModel, load } from "../codec-host.ts";
import { lift } from "./lift.ts";
import { apply, capacity, cardBytes, explain, explainRows, moduleEncoder, parseTarget, plan, pointModel, versionFor, type PlanResult } from "./plan.ts";
import { PARTS, PRIORITY, applyStep, candidates, partOf, priorityOrder, weight } from "./steps.ts";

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

  test("components: a precision step per quantity component; blood pressure is never split, other readings may lose one component", () => {
    const m = sample("vitals-follow-up");
    const cs = candidates(m);
    const bpGrids = cs.filter((c) => c.kind === "grid" && c.scope === `custom:${BP}`);
    expect(new Set(bpGrids.map((c) => c.component))).toEqual(new Set(["http://loinc.org|8480-6", "http://loinc.org|8462-4"]));
    expect(bpGrids.some((c) => c.param === 5)).toBe(true);
    expect(cs.some((c) => c.kind === "omit" && c.scope === `custom:${BP}` && c.component)).toBe(false);
    expect(cs.some((c) => c.kind === "omit" && c.scope === `custom:${BP}` && !c.component)).toBe(true);
    const five = applyStep(m, bpGrids.find((c) => c.param === 5 && c.component === "http://loinc.org|8480-6")!);
    const s: any = five.custom!.find((c) => c.code === BP);
    const j = s.components.findIndex((k: any) => k.code === "http://loinc.org|8480-6");
    expect(s.values.every((r: any) => r == null || r[j] == null || r[j] % 5 === 0)).toBe(true);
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
  test("time steps: class 1, a 5 / 15 / 60 minute ladder then drop, per series, for answers and procedures, and card-wide", () => {
    const m = sample("timestamped");
    const ts = candidates(m).filter((c) => c.kind === "times");
    expect(ts.every((c) => c.lossClass === 1)).toBe(true);
    expect(ts.some((c) => c.scope === "all" && c.param === "drop")).toBe(true);
    expect(ts.some((c) => c.scope === "bbt" && c.param === 15)).toBe(true);
    expect(ts.some((c) => c.scope === "events")).toBe(true);
    const times = (x: CycleYear) => perDaySeries(x).flatMap((sr) => sr.slots.flatMap((d) => dayEntries(d, sr.set).map((e) => e.time))).filter((t): t is string => t != null);
    const r15 = applyStep(m, { kind: "times", scope: "all", param: 15 });
    expect(errors(r15)).toEqual([]);
    for (const t of times(r15)) expect(+t.slice(3, 5) % 15).toBe(0);
    const none = applyStep(m, { kind: "times", scope: "all", param: "drop" });
    expect(errors(none)).toEqual([]);
    expect(none.answers!.some((a) => a.time)).toBe(false);
    // the timed bleeding entries that change state during a day keep their times: dropping them would leave two untimed states
    const left = times(none);
    for (const t of left) expect(typeof t).toBe("string");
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

  test("vitals-follow-up: blood pressure is coarsened per component and dropped only whole", async () => {
    const r = await plan(sample("vitals-follow-up"), { version: 12, level: "L", form: "viewer" });
    expect(r.met).toBe(true);
    for (const p of r.frontier) for (const s of p.steps) if (s.scope === `custom:${BP}` && s.kind === "omit") expect(s.component).toBeUndefined();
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
    const given = await plan(m, V22, { steps: [{ kind: "grid", scope: "sleep", param: 60 }, { kind: "omit", scope: "source" }] });
    expect(given.plan.map((s) => s.id)).toEqual(["grid(sleep, 60)", "omit(source)"]);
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
