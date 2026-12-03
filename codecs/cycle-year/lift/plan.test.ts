/**
 * plan.test.ts — the downscoping planner and its steps.
 *
 *   bun test codecs/cycle-year/lift/plan.test.ts
 */
import { describe, expect, test } from "bun:test";
import { errors, normalize, type CycleYear } from "../model.ts";
import { toBundle } from "../to-bundle.ts";
import { SAMPLES } from "../sample.ts";
import { randomModel } from "../codec-fixtures.ts";
import { MODULE, load } from "../codec-host.ts";
import { lift } from "./lift.ts";
import { REDUCTION_SYSTEM, apply, capacity, cardBytes, explain, parseTarget, plan, versionFor } from "./plan.ts";
import { PRIORITY, applyStep, candidates } from "./steps.ts";

const sample = (n: string) => structuredClone(SAMPLES.find((s) => s.name === n)!.model);
const canon = (m: CycleYear) => JSON.stringify(normalize(m));
const V22 = { version: 22, level: "L" as const, form: "viewer" as const };

describe("capacity", () => {
  test("matches the design table and grows with the version", () => {
    expect(capacity(22, "L", "bare")).toBe(983); // DESIGN.md: 983 bytes at 22-L
    expect(capacity(22, "M", "bare")).toBe(762);
    expect(capacity(22, "L", "viewer")).toBeLessThan(983);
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
    const models = [...SAMPLES.map((s) => s.model), ...[5, 9, 17].map((s) => randomModel(s))];
    for (const m of models) for (const c of candidates(normalize(m))) {
      const r = applyStep(m, c);
      const errs = errors(r);
      if (errs.length) throw new Error(`${c.id}: ${errs[0].path}: ${errs[0].message}`);
      cardBytes(mod, r);
    }
  }, 60_000);

  test("omitting a part removes completeness statements about it; 'all complete' becomes what it entails", () => {
    const m = sample("power-tracker");
    m.coverage = [{ series: "all", start: 0, end: 364, status: "complete" }, { series: "bleeding", start: 100, end: 200, status: "incomplete" }, { series: "mood", start: 0, end: 50, status: "complete" }];
    const r = applyStep(m, { kind: "omit", scope: "mood" });
    const cov = r.coverage!;
    expect(cov.some((c) => c.series === "all")).toBe(false);
    expect(cov.some((c) => c.series === "mood")).toBe(false);
    // bleeding: complete outside its own incomplete statement, which still overrides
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

  test("the priority table names every part a card can drop, bleeding last", () => {
    expect(PRIORITY.at(-1)!.part).toBe("bleeding");
    for (const s of SAMPLES) for (const c of candidates(s.model).filter((c) => c.kind === "omit")) {
      const part = c.scope.startsWith("custom:") ? "custom" : c.scope;
      expect(PRIORITY.some((p) => p.part === part)).toBe(true);
    }
  });
});

describe("plan", () => {
  test("power-tracker fits Version 22-L with the viewer link; the plan replays; the card says it was reduced", async () => {
    const m = sample("power-tracker");
    const r = await plan(m, V22);
    expect(r.met).toBe(true);
    expect(r.card).toBeLessThanOrEqual(capacity(22, "L", "viewer"));
    expect(r.version).toBeLessThanOrEqual(22);
    // deterministic and replayable from the step list alone
    const replay = apply(m, JSON.parse(JSON.stringify(r.plan.map(({ kind, scope, param }) => ({ kind, scope, param })))));
    expect(canon(replay)).toBe(canon(r.model));
    expect(cardBytes(await load(MODULE), replay)).toBe(r.card);
    // the marker is on the card and survives the Bundle round trip
    const marker = r.model.intervals!.find((iv) => "code" in iv && iv.code === `${REDUCTION_SYSTEM}|reduced`);
    expect(marker).toBeDefined();
    expect(lift(toBundle(r.model), { strict: true }).ok).toBe(true);
    // never a higher class while a lower one that helps is available (checked on every round of the search)
    for (const round of r.rounds) {
      const chosen = round.candidates.find((c) => c.id === round.chosen)!;
      const lowest = Math.min(...round.candidates.filter((c) => c.gain > 0).map((c) => c.lossClass));
      expect(chosen.lossClass).toBe(lowest);
    }
    expect(explain(r)).toContain("| 1 |");
  }, 60_000);

  test("the frontier only goes down, from the untouched card to the smallest reachable", async () => {
    const r = await plan(sample("own-vocabulary"), V22);
    for (let i = 1; i < r.frontier.length; i++) expect(r.frontier[i].bytes).toBeLessThan(r.frontier[i - 1].bytes);
    expect(r.frontier[0].steps).toEqual([]);
    expect(r.frontier.at(-1)!.bytes).toBeLessThan(200);
  }, 60_000);

  test("hints: maxLossClass, forbid, pin, priority, preferWindowOverSeries", async () => {
    const m = sample("power-tracker");
    const low = await plan(m, V22, { maxLossClass: 2, frontier: false });
    expect(low.plan.every((s) => s.lossClass <= 2)).toBe(true);
    expect(low.met).toBe(false);
    expect(low.report[0]).toContain("UNREACHABLE");
    const pinned = await plan(m, V22, { pin: ["sleep", "bbt"], frontier: false });
    expect(pinned.plan.some((s) => s.scope === "sleep" || s.scope === "bbt")).toBe(false);
    expect(canon({ ...pinned.model, intervals: [] } as any).includes('"sleep"')).toBe(true);
    const noOmit = await plan(m, { version: 15, level: "L" }, { forbid: [4], frontier: false });
    expect(noOmit.plan.some((s) => s.lossClass === 4)).toBe(false);
    const reorder = await plan(m, { version: 18, level: "L" }, { priority: ["bbt"], frontier: false, maxLossClass: 4, forbid: [2, 3, 1] });
    expect(reorder.plan.find((s) => s.lossClass === 4)!.scope).toBe("bbt");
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

  test("without the marker the card is smaller and the report says it cannot be told apart", async () => {
    const m = sample("wellness-diary");
    const a = await plan(m, V22, { frontier: false });
    const b = await plan(m, V22, { frontier: false, marker: false });
    expect(b.model.intervals!.some((iv) => "code" in iv && iv.code.startsWith(REDUCTION_SYSTEM))).toBe(false);
    expect(b.report.join("\n")).toContain("cannot tell");
    expect(a.met && b.met).toBe(true);
  }, 60_000);

  test("lift then plan: the guide's shape of Bundle into a small code", async () => {
    const b = toBundle(sample("copper-iud"));
    const r = lift(b);
    const p = await plan(r.model!, { version: 8, level: "L", form: "viewer" });
    expect(p.card).toBeLessThanOrEqual(capacity(8, "L", "viewer"));
  }, 60_000);
});
