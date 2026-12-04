/**
 * lift.test.ts — the lifter's guarantees.
 *
 *   bun test codecs/cycle-year/lift/lift.test.ts
 *
 * Optional inputs (tests skip when unset):
 *   CYCLE_GUIDE_EXAMPLES  a directory with the Period Tracking guide's generated examples
 *                         (in the guide: EXAMPLE_OUT=<dir>/Bundle-period-tracking-longitudinal-example.json bun scripts/gen-example.ts)
 *   R4_DEFINITIONS        a directory with profiles-resources.json and profiles-types.json (FHIR R4)
 */
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { OBS, SYS, normalize, type CycleYear } from "../model.ts";
import { stringify, toBundle } from "../to-bundle.ts";
import { SAMPLES } from "../sample.ts";
import { randomModel } from "../codec-fixtures.ts";
import { lift, LOSES, MODIFIER_HANDLING, REASONS, ALLOW_GROUPS, type LiftResult } from "./lift.ts";
import { equivalentBundles, EQUIVALENCES } from "./equiv.ts";
import { VARIANTS } from "./variants.ts";

const canon = (m: CycleYear) => JSON.stringify(normalize(m));
const bundleOf = (m: CycleYear) => JSON.parse(stringify(toBundle(m)));
const clean = (r: LiftResult) => r.ok && r.report.counts.changed === 0 && r.report.counts.excluded === 0 && r.report.bundle.length === 0;
const sample = (name: string) => SAMPLES.find((s) => s.name === name)!.model;

describe("lift(toBundle(m)) = m", () => {
  for (const s of SAMPLES) test(s.name, () => {
    const b = bundleOf(s.model);
    const r = lift(b, { strict: true });
    expect(r.refusal).toBeUndefined();
    expect(canon(r.model!)).toBe(canon(s.model));
    expect(r.report.counts.exact).toBe(b.entry.length);
    expect(equivalentBundles(b, toBundle(r.model!)).equal).toBe(true);
  }, 20_000);
  test("random models, seeds 1–120", () => {
    for (let seed = 1; seed <= 120; seed++) {
      const m = randomModel(seed);
      const r = lift(bundleOf(m), { strict: true });
      if (!r.ok || canon(r.model!) !== canon(m)) throw new Error(`seed ${seed}: ${r.refusal ?? "model differs"}`);
    }
  }, 60_000);
  test("random models at the limits, seeds 1–6", () => {
    for (let seed = 1; seed <= 6; seed++) {
      const m = (randomModel as any)(seed, true);
      const r = lift(bundleOf(m), { strict: true });
      if (!r.ok || canon(r.model!) !== canon(m)) throw new Error(`seed ${seed}: ${r.refusal ?? "model differs"}`);
    }
  }, 30_000);
});

const BASES: [string, CycleYear][] = [
  ...["power-tracker", "copper-iud", "near-empty", "own-vocabulary", "calendar-only", "smart-cup-hmb", "perimenopause", "wellness-diary", "post-ablation", "vitals-follow-up"].map((n) => [n, sample(n)] as [string, CycleYear]),
  ...[3, 7, 11, 19, 23, 42].map((s) => [`random ${s}`, randomModel(s)] as [string, CycleYear]),
];

describe("reshaped and degraded variants", () => {
  for (const v of VARIANTS) test(`${v.name} (${v.expect})`, () => {
    let applied = 0;
    for (const [name, m] of BASES) {
      const b = v.make(bundleOf(m), name.length);
      if (!b) continue;
      applied++;
      const where = `${v.name} on ${name}`;
      const r = lift(b);
      const reduced = v.reduced ?? v.expect !== "same";
      const want = canon({ ...(v.model ? v.model(m, b) : m), reduced });
      if (v.expect === "blocked") {
        if (r.ok) throw new Error(`${where}: not refused`);
        expect(r.report.blocked.length).toBeGreaterThan(0);
        const r2 = lift(b, { allow: v.allow });
        if (!r2.ok) throw new Error(`${where}: still refused with allow ${v.allow}: ${r2.refusal}`);
        expect(canon(r2.model!)).toBe(want);
        expect(r2.report.loses).toBe(true);
        continue;
      }
      if (!r.ok) throw new Error(`${where}: refused: ${r.refusal}`);
      if (canon(r.model!) !== want) throw new Error(`${where}: model differs (reduced ${r.model!.reduced}, expected ${reduced})`);
      expect(r.report.loses).toBe(reduced);
      const eq = equivalentBundles(b, toBundle(r.model!));
      if (v.expect === "same") {
        if (!clean(r)) throw new Error(`${where}: not all exact: ${JSON.stringify(r.report.byReason)} ${JSON.stringify(r.report.bundle)}`);
        if (!eq.equal) throw new Error(`${where}: not equivalent: ${eq.onlyInA.slice(0, 2).join("\n")} vs ${eq.onlyInB.slice(0, 2).join("\n")}`);
      } else {
        if (clean(r)) throw new Error(`${where}: no change reported`);
        for (const reason of v.reasons ?? []) if (!r.report.byReason[reason]) throw new Error(`${where}: reason ${reason} not reported (${Object.keys(r.report.byReason)})`);
        expect(eq.equal).toBe(false);
        expect(lift(b, { strict: true }).ok).toBe(false);
      }
      // idempotence
      const again = lift(toBundle(r.model!), { strict: true });
      if (!again.ok || canon(again.model!) !== canon(r.model!)) throw new Error(`${where}: not idempotent`);
    }
    expect(applied).toBeGreaterThan(0);
  }, 60_000);
});

// a tiny Bundle builder for the boundary tests
const P = { fullUrl: "urn:uuid:p", resource: { resourceType: "Patient", name: [{ family: "Testperson" }] } };
const subj = { reference: "urn:uuid:p" };
const obs = (code: [string, string], date: string, value: any, extra: any = {}) => ({ resourceType: "Observation", status: "final", code: { coding: [{ system: code[0], code: code[1] }] }, subject: subj, effectiveDateTime: date, ...value, ...extra });
const B = (...rs: any[]) => ({ resourceType: "Bundle", type: "collection", entry: [structuredClone(P), ...rs.map((r, i) => ({ fullUrl: `urn:uuid:e${i}`, resource: r }))] });
const BLEED: [string, string] = [OBS.bleeding.system, OBS.bleeding.code];
const APP = "https://app.invalid/cs";
const reasonsOf = (r: LiftResult) => Object.keys(r.report.byReason).sort();

describe("boundaries", () => {
  test("codes never seen before become custom series of every shape; other value types are left out", () => {
    const r = lift(B(
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
      obs([APP, "headache-yes"], "2026-01-01", { valueBoolean: true }),
      obs([APP, "mood-word"], "2026-01-02", { valueCodeableConcept: { coding: [{ system: APP, code: "calm", display: "Calm" }] } }),
      obs([APP, "steps"], "2026-01-02", { valueQuantity: { value: 8123, unit: "steps", system: SYS.ucum, code: "{steps}" } }),
      obs([APP, "glasses"], "2026-01-03", { valueInteger: 6 }),
      obs([APP, "diary"], "2026-01-03", { valueString: "a long day" }),
    ));
    expect(r.ok).toBe(true);
    const shapes = Object.fromEntries(r.model!.custom!.map((c) => [c.code.split("|")[1], c.shape]));
    expect(shapes).toEqual({ "headache-yes": "boolean", "mood-word": "coded", steps: "quantity", glasses: "quantity" });
    expect(r.model!.labels).toEqual({ [`${APP}|calm`]: "Calm" });
    expect(r.report.byReason["value-type"]).toBe(1);
    expect(r.report.byReason["value-as-quantity"]).toBe(1);
    // the report can be shown without the input
    const diary = r.report.resources.find((x) => x.code?.code === "diary")!;
    expect(diary).toMatchObject({ resourceType: "Observation", outcome: "excluded", code: { system: APP, code: "diary" }, date: "2026-01-03" });
  });

  test("several values on one day: the latest by time is kept; without times all are left out", () => {
    const pain = [OBS.pain.system, OBS.pain.code] as [string, string];
    const q = (v: number) => ({ valueQuantity: { value: v, unit: "{score}", system: SYS.ucum, code: "{score}" } });
    const timed = lift(B(obs(pain, "2026-01-01T08:00:00Z", q(3)), obs(pain, "2026-01-01T20:00:00Z", q(7)), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(timed.model!.pain![0]).toBe(7);
    expect(timed.report.byReason.superseded).toBe(1);
    const untimed = lift(B(obs(pain, "2026-01-01", q(3)), obs(pain, "2026-01-01", q(7)), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(untimed.model!.pain![0]).toBeNull();
    expect(untimed.report.byReason.conflict).toBe(2);
    const excl = lift(B(obs(pain, "2026-01-01T08:00:00Z", q(3)), obs(pain, "2026-01-01T20:00:00Z", q(7))), { sameDay: "exclude" });
    expect(excl.report.byReason.conflict).toBe(2);
  });

  test("bleeding and flow that contradict each other are left out together", () => {
    const flow = (c: string) => obs([OBS.flow.system, OBS.flow.code], "2026-01-01", { valueCodeableConcept: { coding: [{ system: SYS.cycle, code: c }] } });
    const r = lift(B(obs(BLEED, "2026-01-01", { valueBoolean: false }), flow("flow-heavy"), obs(BLEED, "2026-01-02", { valueBoolean: true })));
    expect(r.model!.bleeding![0]).toBeNull();
    expect(r.report.byReason["bleeding-conflict"]).toBe(2);
  });

  test("BBT: a shared time is kept; Z equals +00:00; mixed times are dropped", () => {
    const bbt = (d: string, v: number) => obs([OBS.bbt.system, OBS.bbt.code], d, { valueQuantity: { value: v, unit: "degree Celsius", system: SYS.ucum, code: "Cel" } });
    const same = lift(B(bbt("2026-01-01T06:30:00Z", 36.4), bbt("2026-01-02T06:30:00.000+00:00", 36.45), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(same.model!.bbt).toMatchObject({ unit: "Cel", time: "06:30", offset: "+00:00", values: [3640, 3645] });
    expect(same.report.counts.changed).toBe(0);
    const mixed = lift(B(bbt("2026-01-01T06:30:00Z", 36.4), bbt("2026-01-02T07:10:00Z", 36.45)));
    expect(mixed.model!.bbt!.time).toBeNull();
    expect(mixed.report.byReason["time-dropped"]).toBe(2);
  });

  test("units: exact conversions are carried, others are left out", () => {
    const sleep = (v: number, code: string) => obs([OBS.sleep.system, OBS.sleep.code], "2026-01-0" + (v > 5 ? 1 : 2), { valueQuantity: { value: v, unit: code, system: SYS.ucum, code } });
    const r = lift(B(sleep(7.5, "h"), sleep(3, "[lb_av]")));
    expect(r.model!.sleep![0]).toBe(450);
    expect(r.report.byReason.unit).toBe(1);
  });

  test("Periods: within a day it is that day; over days a coded state becomes an interval, anything else is left out", () => {
    const r = lift(B(
      obs([APP, "cervix"], "", { valueCodeableConcept: { coding: [{ system: APP, code: "high" }] }, effectiveDateTime: undefined, effectivePeriod: { start: "2026-01-02T07:00:00Z", end: "2026-01-02T07:05:00Z" } }),
      obs([APP, "travel"], "", { valueCodeableConcept: { coding: [{ system: APP, code: "abroad" }] }, effectiveDateTime: undefined, effectivePeriod: { start: "2026-01-03", end: "2026-01-09" } }),
      obs([APP, "steps"], "", { valueQuantity: { value: 5, unit: "1", system: SYS.ucum, code: "1" }, effectiveDateTime: undefined, effectivePeriod: { start: "2026-01-03", end: "2026-01-04" } }),
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
    ));
    expect(r.model!.custom![0]).toMatchObject({ code: `${APP}|cervix`, shape: "coded" });
    expect(r.model!.intervals).toEqual([{ code: `${APP}|travel`, value: `${APP}|abroad`, start: 2, end: 8 }]);
    expect(r.report.byReason["period-to-day"]).toBe(1);
    expect(r.report.byReason["spans-days"]).toBe(1);
  });

  test("over 400 days: the oldest facts are left out", () => {
    const r = lift(B(obs(BLEED, "2024-01-01", { valueBoolean: true }), obs(BLEED, "2025-06-01", { valueBoolean: true }), obs(BLEED, "2025-06-30", { valueBoolean: true })));
    expect(r.model!.days).toBe(400);
    expect(r.model!.start).toBe("2024-05-27");
    expect(r.report.byReason["over-400-days"]).toBe(1);
  });

  test("statuses: every status the model cannot hold blocks, and is left out when allowed (never carried as another status)", () => {
    const amended = B(obs(BLEED, "2026-01-01", { valueBoolean: true }, { status: "amended" }), obs(BLEED, "2026-01-02", { valueBoolean: true }));
    expect(lift(amended).ok).toBe(false);
    const ok = lift(amended, { allow: ["not-final"] });
    expect(ok.model!.start).toBe("2026-01-02"); // the amended fact is left out, so the window from the facts starts a day later
    expect(ok.model!.bleeding).toEqual(["bleeding"]);
    const proc = { resourceType: "Procedure", status: "not-done", code: { coding: [{ system: SYS.sct, code: "65200003" }] }, subject: subj, performedDateTime: "2026-01-01" };
    expect(lift(B(proc, obs(BLEED, "2026-01-01", { valueBoolean: true }))).report.blocked[0].reason).toBe("not-done");
    const med = { resourceType: "MedicationStatement", status: "active", medicationReference: { reference: "#m" }, contained: [{ resourceType: "Medication", id: "m", code: { coding: [{ system: SYS.sct, code: "38268001" }] } }], subject: subj, effectiveDateTime: "2026-01-01" };
    const rm = lift(B(med, obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(rm.report.blocked.map((b) => b.reason)).toEqual(["status-not-final"]);
    expect(lift(B(med, obs(BLEED, "2026-01-01", { valueBoolean: true })), { allow: ["not-final"] }).model!.medications![0]).toEqual([]);
    const taken = lift(B({ ...med, status: "completed" }, obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(taken.model!.medications![0]).toEqual([{ code: "38268001", status: "taken" }]);
    expect(reasonsOf(taken)).toEqual(expect.arrayContaining(["medication-inlined", "medication-resource"]));
    const cond = (cs: string, vs?: string) => ({ resourceType: "Condition", clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: cs }] },
      ...(vs ? { verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: vs }] } } : {}), code: { coding: [{ system: SYS.sct, code: "237055002" }] }, subject: subj });
    expect(lift(B(cond("active"), obs(BLEED, "2026-01-01", { valueBoolean: true }))).model!.conditions).toEqual([{ code: "237055002", status: "active" }]);
    expect(lift(B(cond("recurrence"))).report.blocked[0]).toMatchObject({ reason: "condition-status-modifier", detail: "recurrence" });
    expect(lift(B(cond("active", "confirmed"))).report.blocked[0]).toMatchObject({ reason: "verification-status", detail: "confirmed" });
    expect(lift(B(cond("active", "confirmed"), obs(BLEED, "2026-01-01", { valueBoolean: true })), { allow: ["modifier"] }).model!.conditions).toEqual([]);
    expect(lift(B(cond("remission"))).report.blocked[0].reason).toBe("condition-status-modifier");
    expect(lift(B(cond("active", "provisional"))).report.blocked[0].reason).toBe("unconfirmed");
    expect(lift(B(cond("active", "refuted"))).report.blocked[0].reason).toBe("refuted");
  });

  test("two Devices named by facts: no source application is carried", () => {
    const dev = (n: string) => ({ resourceType: "Device", deviceName: [{ name: n, type: "user-friendly-name" }] });
    const b: any = B(obs(BLEED, "2026-01-01", { valueBoolean: true }, { device: { reference: "urn:uuid:d1" } }), obs(BLEED, "2026-01-02", { valueBoolean: true }, { device: { reference: "urn:uuid:d2" } }));
    b.entry.push({ fullUrl: "urn:uuid:d1", resource: dev("App") }, { fullUrl: "urn:uuid:d2", resource: dev("Thermometer") });
    const r = lift(b);
    expect(r.model!.source).toBeNull();
    expect(r.report.byReason["several-devices"]).toBe(2);
  });

  test("a single resource is read as a one-entry collection; strict refuses any change", () => {
    const r = lift(obs(BLEED, "2026-01-01T09:00:00Z", { valueBoolean: true }, { subject: undefined }));
    expect(r.ok).toBe(true);
    expect(r.report.bundle).toEqual([]);
    expect(r.report.byReason["time-dropped"]).toBe(1);
    expect(lift(obs(BLEED, "2026-01-01T09:00:00Z", { valueBoolean: true }), { strict: true }).ok).toBe(false);
  });

  test("every reason is documented and every blocking reason names an allow group", () => {
    for (const [k, v] of Object.entries(REASONS)) { expect(v.text.length).toBeGreaterThan(10); if (v.group) expect(ALLOW_GROUPS[v.group]).toBeDefined(); void k; }
    expect(EQUIVALENCES.length).toBeGreaterThan(10);
  });
});

const VS = { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] };
const L = (c: string): [string, string] => [SYS.loinc, c];
const q = (value: number, code: string) => ({ value, unit: code, system: SYS.ucum, code });
const bpComp = (sys: any, dia: any) => [{ code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, ...sys }, { code: { coding: [{ system: SYS.loinc, code: "8462-4" }] }, ...dia }];
const vitalsOf = (r: LiftResult) => Object.fromEntries(r.model!.custom!.map((c: any) => [c.code.split("|")[1], c]));

describe("reduced is reduced: the lift flags any loss", () => {
  test("LOSES classifies every reason code, and only those", () => {
    expect(Object.keys(LOSES).sort()).toEqual(Object.keys(REASONS).sort());
    for (const v of Object.values(LOSES)) expect(v.why.length).toBeGreaterThan(5);
    for (const [k, v] of Object.entries(REASONS)) if (v.group) expect(LOSES[k].loses).toBe(true);
  });
  const bleed = (d: string, extra: any = {}) => obs(BLEED, d, { valueBoolean: true }, extra);
  const cases: [string, () => any, any?][] = [
    ["a resource left out (no-place)", () => { const b: any = B(bleed("2026-01-01")); b.entry.push({ fullUrl: "urn:uuid:x", resource: { resourceType: "Practitioner" } }); return b; }],
    ["a named change that loses (time-dropped)", () => B(bleed("2026-01-01T08:00:00Z"))],
    ["an element dropped (Patient.gender)", () => { const b: any = B(bleed("2026-01-01")); b.entry[0].resource.gender = "unknown"; return b; }],
    ["a Bundle-level element (timestamp)", () => ({ ...B(bleed("2026-01-01")), timestamp: "2026-01-02T00:00:00Z" })],
    ["a blocked item left out because its group was allowed", () => { const b: any = B(bleed("2026-01-01")); b.entry.push({ fullUrl: "urn:uuid:e", resource: { ...bleed("2026-01-02"), status: "entered-in-error" } }); return b; }, { allow: ["retracted"] }],
    ["a conflict resolved by the latest time (superseded)", () => B(bleed("2026-01-01T08:00:00Z"), obs(BLEED, "2026-01-01T20:00:00Z", { valueBoolean: false }))],
    ["the window capped at 400 days", () => B(bleed("2024-01-01"), bleed("2025-06-30"))],
  ];
  for (const [name, make, opts] of cases) test(`flagged: ${name}`, () => {
    const r = lift(make(), opts ?? {});
    expect(r.ok).toBe(true);
    expect(r.report.loses).toBe(true);
    expect(r.model!.reduced).toBe(true);
    expect(r.report.resources.some((x) => x.loss) || r.report.bundle.some((n) => n.loss)).toBe(true);
    // idempotence: the second lift sees the tag, is reduced, and loses nothing more
    const again = lift(toBundle(r.model!), { strict: true });
    expect(again.ok && again.model!.reduced).toBe(true);
    expect(again.report.loses).toBe(false);
    expect(canon(again.model!)).toBe(canon(r.model!));
  });
  const fine: [string, () => any][] = [
    ["a flow fact without the bleeding fact (layer0-added)", () => B(obs([OBS.flow.system, OBS.flow.code], "2026-01-01", { valueCodeableConcept: { coding: [{ system: SYS.cycle, code: "flow-light" }] } }))],
    ["valueInteger on a custom code (value-as-quantity)", () => B(bleed("2026-01-01"), obs([APP, "glasses"], "2026-01-01", { valueInteger: 6 }))],
    ["a one-day Period of dates (period-to-day)", () => B(obs(BLEED, "", { valueBoolean: true }, { effectiveDateTime: undefined, effectivePeriod: { start: "2026-01-01", end: "2026-01-01" } }))],
    ["an exact unit conversion (E8)", () => B(bleed("2026-01-01"), obs([OBS.sleep.system, OBS.sleep.code], "2026-01-01", { valueQuantity: { value: 7.5, unit: "h", system: SYS.ucum, code: "h" } }))],
    ["a Condition without an asserter (asserter-added)", () => B(bleed("2026-01-01"), { resourceType: "Condition", code: { coding: [{ system: SYS.sct, code: "237055002" }] }, subject: subj })],
  ];
  for (const [name, make] of fine) test(`not flagged: ${name}`, () => {
    const r = lift(make());
    expect(r.ok).toBe(true);
    expect(r.report.loses).toBe(false);
    expect(r.model!.reduced).toBe(false);
  });
  test("strict mode still refuses rather than flags", () => {
    const r = lift(B(bleed("2026-01-01T08:00:00Z")), { strict: true });
    expect(r.ok).toBe(false);
    expect(r.model).toBeNull();
  });
});

describe("the reduced flag", () => {
  const SUB = { system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED" };
  test("the Bundle tag SUBSETTED sets reduced and is exact; with other tags beside it those are named", () => {
    const b: any = B(obs(BLEED, "2026-01-01", { valueBoolean: true }));
    b.meta = { tag: [SUB] };
    const r = lift(b, { strict: true });
    expect(r.ok && r.model!.reduced).toBe(true);
    expect(equivalentBundles(b, toBundle(r.model!)).equal).toBe(true);
    b.meta = { tag: [{ system: "https://app.invalid/tags", code: "export" }, { ...SUB, display: "subsetted" }], lastUpdated: "2026-01-02T00:00:00Z" };
    const r2 = lift(b);
    expect(r2.model!.reduced).toBe(true);
    expect(r2.report.bundle.map((n) => n.path)).toEqual(["Bundle.meta.tag"]);
    expect(lift(B(obs(BLEED, "2026-01-01", { valueBoolean: true }))).model!.reduced).toBe(false);
  });
  test("SUBSETTED on one resource: carried, named, and the card is reduced", () => {
    const r = lift(B(obs(BLEED, "2026-01-01", { valueBoolean: true }, { meta: { tag: [SUB] } })));
    expect(r.model!.reduced).toBe(true);
    expect(r.report.byReason["subsetted-resource"]).toBe(1);
  });
});

describe("vital signs and readings with components", () => {
  test("exact: the profile's own units, with or without the category; blood pressure as components", () => {
    const r = lift(B(
      obs(L("8867-4"), "2026-01-01", { valueQuantity: q(72, "/min") }, { category: [VS] }),
      obs(L("29463-7"), "2026-01-01", { valueQuantity: q(79.4, "kg") }),
      obs(L("85354-9"), "2026-01-01", {}, { category: [VS], component: bpComp({ valueQuantity: q(132, "mm[Hg]") }, { valueQuantity: q(84, "mm[Hg]") }) }),
      obs(L("85354-9"), "2026-01-02", {}, { component: bpComp({ valueQuantity: q(128, "mm[Hg]") }, {}).slice(0, 1) }),
      obs(L("8331-1"), "2026-01-02", { valueQuantity: q(38.2, "Cel") }), // oral temperature: a vital sign without its own profile
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
    ), { strict: true });
    expect(r.refusal).toBeUndefined();
    const v = vitalsOf(r);
    expect(v["8867-4"]).toMatchObject({ shape: "quantity", unit: "/min", values: [72, null] });
    expect(v["29463-7"]).toMatchObject({ unit: "kg", scale: 1, values: [794, null] });
    expect(v["85354-9"].shape).toBe("components");
    expect(v["85354-9"].components.map((k: any) => k.code)).toEqual(["http://loinc.org|8462-4", "http://loinc.org|8480-6"]); // canonical concept order
    expect(v["85354-9"].values).toEqual([[84, 132], [null, 128]]);
    expect(v["8331-1"]).toMatchObject({ unit: "Cel", scale: 1, values: [null, 382] });
  });
  test("converted exactly into the profile's unit (equivalence E8): {beats}/min, m, a fraction for %, cm[Hg]", () => {
    const r = lift(B(
      obs(L("8867-4"), "2026-01-01", { valueQuantity: q(64, "{beats}/min") }),
      obs(L("8302-2"), "2026-01-01", { valueQuantity: q(1.68, "m") }),
      obs(L("2708-6"), "2026-01-01", { valueQuantity: q(0.97, "1") }),
      obs(L("85354-9"), "2026-01-01", {}, { component: bpComp({ valueQuantity: q(12.4, "cm[Hg]") }, { valueQuantity: q(8.1, "cm[Hg]") }) }),
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
    ));
    expect(r.report.counts.changed + r.report.counts.excluded).toBe(0);
    const v = vitalsOf(r);
    expect(v["8867-4"]).toMatchObject({ unit: "/min", values: [64] });
    expect(v["8302-2"]).toMatchObject({ unit: "cm", values: [168] });
    expect(v["2708-6"]).toMatchObject({ unit: "%", values: [97] });
    expect(v["85354-9"].values).toEqual([[81, 124]]);
  });
  test("left out, with the reason", () => {
    const r = lift(B(
      obs(L("29463-7"), "2026-01-01", { valueQuantity: q(12.5, "[stone_av]") }), // not one of kg, g, [lb_av], and no conversion is defined
      obs(L("8867-4"), "2026-01-01", { valueCodeableConcept: { coding: [{ system: APP, code: "fast" }] } }),
      obs(L("85354-9"), "2026-01-01", { valueQuantity: q(120, "mm[Hg]") }, { component: bpComp({ valueQuantity: q(120, "mm[Hg]") }, { valueQuantity: q(80, "mm[Hg]") }) }),
      obs(L("85354-9"), "2026-01-02", {}, { component: bpComp({ valueQuantity: q(16, "kPa") }, { valueQuantity: q(10.7, "kPa") }) }),
      obs(L("85354-9"), "2026-01-03", {}, { component: bpComp({ valueString: "high" }, { valueQuantity: q(80, "mm[Hg]") }) }),
      obs(L("85354-9"), "2026-01-04", { valueQuantity: q(120, "mm[Hg]") }),
      obs([APP, "check-in"], "2026-01-04", {}, { component: Array.from({ length: 17 }, (_, j) => ({ code: { coding: [{ system: APP, code: `c${j}` }] }, valueBoolean: true })) }),
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
    ));
    expect(r.ok).toBe(true);
    expect(r.model!.custom).toEqual([]);
    expect(r.report.byReason).toMatchObject({ unit: 1, "vital-sign-profile": 2, "value-and-components": 1, "profile-component": 2, limit: 1 });
  });
  test("an app's reading keeps what fits and names what it drops; a comparator in a component blocks", () => {
    const comp = (code: string, v: any) => ({ code: { coding: [{ system: APP, code }] }, ...v });
    const r = lift(B(obs([APP, "check-in"], "2026-01-01", {}, { component: [comp("stress", { valueInteger: 3 }), comp("note", { valueString: "fine" }), comp("calm", { valueBoolean: true })] }), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    const s: any = r.model!.custom![0];
    expect(s.components.map((k: any) => k.code.split("|")[1])).toEqual(["calm", "stress"]);
    expect(s.values[0]).toEqual([true, 3]);
    expect(r.report.byReason["component-dropped"]).toBe(1);
    const blocked = lift(B(obs(L("85354-9"), "2026-01-01", {}, { component: bpComp({ valueQuantity: { ...q(180, "mm[Hg]"), comparator: ">" } }, { valueQuantity: q(80, "mm[Hg]") }) })));
    expect(blocked.ok).toBe(false);
    expect(blocked.report.blocked[0].reason).toBe("comparator");
  });
  test("a vital-signs panel with components is a components series of its own; one with only hasMember is left out", () => {
    const panel = obs(L("85353-1"), "2026-01-01", {}, { category: [VS], component: [{ code: { coding: [{ system: SYS.loinc, code: "8867-4" }] }, valueQuantity: q(70, "/min") }, ...bpComp({ valueQuantity: q(118, "mm[Hg]") }, { valueQuantity: q(76, "mm[Hg]") })] });
    const r = lift(B(panel, obs(BLEED, "2026-01-01", { valueBoolean: true })), { strict: true });
    expect(vitalsOf(r)["85353-1"].values).toEqual([[76, 118, 70]]);
    const members = lift(B(obs(L("85353-1"), "2026-01-01", {}, { hasMember: [{ reference: "urn:uuid:e1" }] }), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(members.report.byReason["no-value"]).toBe(1);
  });
  test("8310-5 is BBT (MODEL.md §5): one reading a day is carried; several different ones on a day are a fever log and are left out", () => {
    const t = (d: string, v: number) => obs([OBS.bbt.system, OBS.bbt.code], d, { valueQuantity: q(v, "Cel") });
    const r = lift(B(t("2026-01-01", 36.4), t("2026-01-02T08:00:00Z", 37.9), t("2026-01-02T20:00:00Z", 38.6), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(r.model!.bbt!.values).toEqual([3640, null]);
    expect(r.report.byReason["several-temperatures"]).toBe(2);
  });
});

const GUIDE = Bun.env.CYCLE_GUIDE_EXAMPLES;
describe.skipIf(!GUIDE)("the Period Tracking guide's examples", () => {
  const files = GUIDE ? readdirSync(GUIDE).filter((f) => f.endsWith(".json")) : [];
  for (const f of files) test(f, async () => {
    const b = JSON.parse(await Bun.file(`${GUIDE}/${f}`).text());
    // the longitudinal example blocks on two modifiers the model cannot hold: Device.status and HumanName.use
    const first = lift(b);
    if (!first.ok) expect(first.report.blocked.map((x) => `${x.path}=${x.detail}`).sort()).toEqual(["Device.status=active", "Patient.name[0].use=usual"]);
    const r = first.ok ? first : lift(b, { allow: ["modifier"] });
    if (!r.ok) throw new Error(r.refusal);
    expect(r.report.counts.excluded).toBe(first.ok ? 0 : 1); // the Device
    const again = lift(toBundle(r.model!), { strict: true });
    expect(canon(again.model!)).toBe(canon(r.model!));
    // equivalent exactly when the report names no change; the resources that differ are the changed and left-out ones
    const eq = equivalentBundles(b, toBundle(r.model!));
    expect(eq.equal).toBe(clean(r));
    if (b.resourceType === "Bundle") expect(eq.onlyInA.length).toBe(r.report.counts.changed + r.report.counts.excluded);
    expect(eq.bundle != null).toBe(r.report.bundle.length > 0 || (r.model!.reduced === true && !b.meta?.tag));
    expect(r.model!.reduced).toBe(r.report.loses);
  });
});

const R4 = Bun.env.R4_DEFINITIONS;
describe.skipIf(!R4)("R4 isModifier elements", () => {
  test("every isModifier element of the types the lifter reads has a stated handling", async () => {
    const types = new Set(["Bundle", "Patient", "Device", "Observation", "MedicationStatement", "Procedure", "Condition", "Medication", "Quantity", "HumanName", "Identifier", "ContactPoint", "Address", "BackboneElement", "DomainResource", "Resource"]);
    const found: string[] = [];
    for (const f of ["profiles-resources.json", "profiles-types.json"]) {
      const bundle = JSON.parse(await Bun.file(`${R4}/${f}`).text());
      for (const { resource: sd } of bundle.entry) {
        if (sd.resourceType !== "StructureDefinition" || !types.has(sd.type) || sd.derivation === "constraint") continue;
        for (const e of sd.snapshot.element) if (e.isModifier) found.push(e.path.replace(/^[A-Za-z]+\.(.+\.)?modifierExtension$/, "*.modifierExtension").replace(/^[A-Za-z]+\.implicitRules$/, "*.implicitRules"));
      }
    }
    const missing = [...new Set(found)].filter((p) => !(p in MODIFIER_HANDLING));
    expect(missing).toEqual([]);
  });
});

/* ---- the rule: a modifier is never dropped or rewritten ---- */

/** Values the model does not hold, for every isModifier element that takes a value (R4 4.0.1 value sets). */
const MODIFIER_VALUES: Record<string, any[]> = {
  "Observation.status": ["registered", "preliminary", "amended", "corrected", "cancelled", "entered-in-error", "unknown"],
  "MedicationStatement.status": ["active", "entered-in-error", "intended", "stopped", "on-hold", "unknown"],
  "Procedure.status": ["preparation", "in-progress", "not-done", "on-hold", "stopped", "entered-in-error", "unknown"],
  "Condition.clinicalStatus": ["recurrence", "relapse", "inactive", "remission"].map((code) => ({ coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code }] })),
  "Condition.verificationStatus": ["unconfirmed", "provisional", "differential", "confirmed", "refuted", "entered-in-error"].map((code) => ({ coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code }] })),
  "Device.status": ["active", "inactive", "entered-in-error", "unknown"],
  "Medication.status": ["active", "inactive", "entered-in-error"],
  "Patient.active": [true, false],
  "Patient.deceased[x]": [{ deceasedBoolean: true }, { deceasedBoolean: false }, { deceasedDateTime: "2026-06-01" }],
  "Patient.link": [[{ other: { reference: "Patient/other" }, type: "replaced-by" }]],
  "HumanName.use": ["usual", "official", "temp", "nickname", "anonymous", "old", "maiden"],
  "Identifier.use": ["usual", "official", "temp", "secondary", "old"],
  "ContactPoint.use": ["home", "work", "temp", "old", "mobile"],
  "Address.use": ["home", "work", "temp", "old", "billing"],
  "Quantity.comparator": ["<", "<=", ">=", ">"],
  "*.implicitRules": ["https://app.invalid/rules"],
};
/** The datatype modifiers whose parent is never carried: they go with it, and nothing blocks. */
const WITH_PARENT = new Set(["Identifier.use", "ContactPoint.use", "Address.use"]);
const MX = [{ url: "https://app.invalid/ext/modifier", valueBoolean: true }];

/** A Bundle where one resource of each type contributes to the model, and how to see that contribution. */
function fixture() {
  const b: any = {
    resourceType: "Bundle", type: "collection", entry: [
      { fullUrl: "urn:uuid:p", resource: { resourceType: "Patient", name: [{ family: "Testperson", given: ["Sam"] }], birthDate: "1990" } },
      { fullUrl: "urn:uuid:d", resource: { resourceType: "Device", deviceName: [{ name: "App", type: "user-friendly-name" }] } },
      { fullUrl: "urn:uuid:o1", resource: obs(BLEED, "2026-01-01", { valueBoolean: true }, { device: { reference: "urn:uuid:d" } }) },
      { fullUrl: "urn:uuid:o2", resource: obs([APP, "level"], "2026-01-02", { valueQuantity: q(5, "mg") }, { device: { reference: "urn:uuid:d" } }) },
      { fullUrl: "urn:uuid:ms", resource: { resourceType: "MedicationStatement", status: "completed", medicationCodeableConcept: { coding: [{ system: SYS.sct, code: "38268001" }] }, subject: subj, effectiveDateTime: "2026-01-01" } },
      { fullUrl: "urn:uuid:mr", resource: { resourceType: "MedicationStatement", status: "completed", medicationReference: { reference: "#m" }, contained: [{ resourceType: "Medication", id: "m", code: { coding: [{ system: SYS.sct, code: "90332006" }] } }], subject: subj, effectiveDateTime: "2026-01-02" } },
      { fullUrl: "urn:uuid:pr", resource: { resourceType: "Procedure", status: "completed", code: { coding: [{ system: SYS.sct, code: "65200003" }] }, subject: subj, performedDateTime: "2026-01-01" } },
      { fullUrl: "urn:uuid:c", resource: { resourceType: "Condition", code: { coding: [{ system: SYS.sct, code: "237055002" }] }, subject: subj, asserter: subj } },
    ],
  };
  const at: Record<string, any> = {
    Patient: b.entry[0].resource, Device: b.entry[1].resource, Observation: b.entry[3].resource, MedicationStatement: b.entry[4].resource,
    Medication: b.entry[5].resource.contained[0], Procedure: b.entry[6].resource, Condition: b.entry[7].resource, Bundle: b,
  };
  const present: Record<string, (m: CycleYear) => boolean> = {
    Patient: (m) => m.patient != null, Device: (m) => m.source != null, Observation: (m) => m.custom!.some((c) => c.code === `${APP}|level`),
    MedicationStatement: (m) => m.medications![0].length > 0, Medication: (m) => m.medications![1].length > 0,
    Procedure: (m) => m.procedures!.length > 0, Condition: (m) => m.conditions!.length > 0, Bundle: () => false,
  };
  return { b, at, present };
}
/** Put `value` at the element path under `root` (arrays for repeating backbone elements). */
function setAt(root: any, segs: string[], leaf: string, value: any) {
  let o = root;
  for (const s of segs) {
    if (o[s] == null) o[s] = [{}];
    o = Array.isArray(o[s]) ? o[s][0] : o[s];
  }
  if (leaf.endsWith("[x]")) Object.assign(o, value); else o[leaf] = value;
}

describe.skipIf(!R4)("the rule: modifier elements are always preserved", () => {
  test("for every isModifier element and every value the model does not hold, the resource is refused or absent, never carried without it", async () => {
    const types = ["Bundle", "Patient", "Device", "Observation", "MedicationStatement", "Procedure", "Condition", "Medication"];
    const cases: { path: string; type: string; apply: (f: ReturnType<typeof fixture>) => void }[] = [];
    const elements: string[] = [];
    for (const f of ["profiles-resources.json", "profiles-types.json"]) {
      const bundle = JSON.parse(await Bun.file(`${R4}/${f}`).text());
      for (const { resource: sd } of bundle.entry) {
        if (sd.resourceType !== "StructureDefinition" || sd.derivation === "constraint") continue;
        if (!types.includes(sd.type) && !["HumanName", "Identifier", "ContactPoint", "Address", "Quantity"].includes(sd.type)) continue;
        for (const e of sd.snapshot.element) if (e.isModifier && e.id === e.path) elements.push(e.path);
      }
    }
    for (const path of new Set(elements)) {
      const [type, ...rest] = path.split(".");
      const leaf = rest[rest.length - 1], segs = rest.slice(0, -1);
      if (leaf === "modifierExtension") {
        if (!types.includes(type)) continue; // Element / BackboneElement themselves: covered through every resource path
        cases.push({ path, type, apply: (f) => setAt(type === "Bundle" && segs[0] === "entry" ? f.b.entry[3] : f.at[type], type === "Bundle" && segs[0] === "entry" ? segs.slice(1) : segs, leaf, MX) });
        continue;
      }
      const key = leaf === "implicitRules" ? "*.implicitRules" : path;
      const values = MODIFIER_VALUES[key];
      if (!values) throw new Error(`no test values for the modifier ${path}`);
      for (const v of values) {
        if (path === "HumanName.use") cases.push({ path: `${path}=${v}`, type: "Patient", apply: (f) => { f.at.Patient.name[0].use = v; } });
        else if (path === "Identifier.use") cases.push({ path: `${path}=${v}`, type: "Patient", apply: (f) => { f.at.Patient.identifier = [{ use: v, system: "https://app.invalid/id", value: "1" }]; } });
        else if (path === "ContactPoint.use") cases.push({ path: `${path}=${v}`, type: "Patient", apply: (f) => { f.at.Patient.telecom = [{ use: v, system: "phone", value: "555" }]; } });
        else if (path === "Address.use") cases.push({ path: `${path}=${v}`, type: "Patient", apply: (f) => { f.at.Patient.address = [{ use: v, city: "Town" }]; } });
        else if (path === "Quantity.comparator") cases.push({ path: `${path}=${v}`, type: "Observation", apply: (f) => { f.at.Observation.valueQuantity.comparator = v; } });
        else if (types.includes(type)) cases.push({ path: `${path}=${JSON.stringify(v)}`, type, apply: (f) => setAt(f.at[type], segs, leaf, v) });
      }
    }
    expect(cases.length).toBeGreaterThan(60);
    const base = fixture();
    const clean0 = lift(base.b);
    expect(clean0.ok).toBe(true);
    for (const t of types) if (t !== "Bundle") expect(base.present[t](clean0.model!)).toBe(true);
    for (const c of cases) {
      const f = fixture();
      c.apply(f);
      const r = lift(f.b);
      const withParent = WITH_PARENT.has(c.path.split("=")[0]);
      if (withParent) {
        if (!r.ok) throw new Error(`${c.path}: refused: ${r.refusal}`);
        expect(f.present.Patient(r.model!)).toBe(true); // the Patient is carried; the identifier / telecom / address is dropped whole
        continue;
      }
      if (r.ok) throw new Error(`${c.path}: not refused`);
      const allowed = lift(f.b, { allow: "all" });
      if (!allowed.ok) throw new Error(`${c.path}: refused even when allowed: ${allowed.refusal}`);
      if (c.path.startsWith("HumanName.use")) { expect(allowed.model!.patient?.family).toBeUndefined(); continue; }
      if (f.present[c.type](allowed.model!)) throw new Error(`${c.path}: carried without its modifier`);
      expect(allowed.model!.reduced).toBe(true);
    }
  });
});

