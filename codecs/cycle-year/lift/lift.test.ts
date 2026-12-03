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
import { lift, MODIFIER_HANDLING, REASONS, ALLOW_GROUPS, type LiftResult } from "./lift.ts";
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
  ...["power-tracker", "copper-iud", "near-empty", "own-vocabulary", "calendar-only", "smart-cup-hmb", "perimenopause", "wellness-diary", "post-ablation"].map((n) => [n, sample(n)] as [string, CycleYear]),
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
      if (v.expect === "blocked") {
        if (r.ok) throw new Error(`${where}: not refused`);
        expect(r.report.blocked.length).toBeGreaterThan(0);
        const r2 = lift(b, { allow: v.allow });
        if (!r2.ok) throw new Error(`${where}: still refused with allow ${v.allow}: ${r2.refusal}`);
        expect(canon(r2.model!)).toBe(canon(m));
        expect(r2.report.counts.excluded).toBeGreaterThan(0);
        continue;
      }
      if (!r.ok) throw new Error(`${where}: refused: ${r.refusal}`);
      if (canon(r.model!) !== canon(m)) throw new Error(`${where}: model differs`);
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
const B = (...rs: any[]) => ({ resourceType: "Bundle", type: "collection", entry: [P, ...rs.map((r, i) => ({ fullUrl: `urn:uuid:e${i}`, resource: r }))] });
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
      obs([SYS.loinc, "8867-4"], "2026-01-03", { valueQuantity: { value: 61, unit: "/min", system: SYS.ucum, code: "/min" } }),
    ));
    expect(r.ok).toBe(true);
    const shapes = Object.fromEntries(r.model!.custom!.map((c) => [c.code.split("|")[1], c.shape]));
    expect(shapes).toEqual({ "headache-yes": "boolean", "mood-word": "coded", steps: "quantity", glasses: "quantity" });
    expect(r.model!.labels).toEqual({ [`${APP}|calm`]: "Calm" });
    expect(r.report.byReason["value-type"]).toBe(1);
    expect(r.report.byReason["vital-sign-code"]).toBe(1);
    expect(r.report.byReason["value-as-quantity"]).toBe(1);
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

  test("statuses: amended carried when allowed, not-done blocked, active medication read as taken, Condition statuses", () => {
    const amended = B(obs(BLEED, "2026-01-01", { valueBoolean: true }, { status: "amended" }));
    expect(lift(amended).ok).toBe(false);
    const ok = lift(amended, { allow: ["not-final"] });
    expect(ok.model!.bleeding![0]).toBe("bleeding");
    const proc = { resourceType: "Procedure", status: "not-done", code: { coding: [{ system: SYS.sct, code: "65200003" }] }, subject: subj, performedDateTime: "2026-01-01" };
    expect(lift(B(proc, obs(BLEED, "2026-01-01", { valueBoolean: true }))).report.blocked[0].reason).toBe("not-done");
    const med = { resourceType: "MedicationStatement", status: "active", medicationReference: { reference: "#m" }, contained: [{ resourceType: "Medication", id: "m", code: { coding: [{ system: SYS.sct, code: "38268001" }] } }], subject: subj, effectiveDateTime: "2026-01-01" };
    const rm = lift(B(med, obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(rm.model!.medications![0]).toEqual([{ code: "38268001", status: "taken" }]);
    expect(reasonsOf(rm)).toEqual(expect.arrayContaining(["medication-inlined", "status-read", "medication-resource"]));
    const cond = (cs: string, vs?: string) => ({ resourceType: "Condition", clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: cs }] },
      ...(vs ? { verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: vs }] } } : {}), code: { coding: [{ system: SYS.sct, code: "237055002" }] }, subject: subj });
    const rc = lift(B(cond("recurrence", "confirmed"), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(rc.model!.conditions).toEqual([{ code: "237055002", status: "active" }]);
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

const GUIDE = Bun.env.CYCLE_GUIDE_EXAMPLES;
describe.skipIf(!GUIDE)("the Period Tracking guide's examples", () => {
  const files = GUIDE ? readdirSync(GUIDE).filter((f) => f.endsWith(".json")) : [];
  for (const f of files) test(f, async () => {
    const b = JSON.parse(await Bun.file(`${GUIDE}/${f}`).text());
    const r = lift(b);
    if (!r.ok) throw new Error(r.refusal);
    expect(r.report.counts.excluded).toBe(0);
    const again = lift(toBundle(r.model!), { strict: true });
    expect(canon(again.model!)).toBe(canon(r.model!));
    // equivalent exactly when the report names no change; the resources that differ are the changed ones
    const eq = equivalentBundles(b, toBundle(r.model!));
    expect(eq.equal).toBe(clean(r));
    if (b.resourceType === "Bundle") expect(eq.onlyInA.length).toBe(r.report.counts.changed);
    expect(eq.bundle != null).toBe(r.report.bundle.length > 0);
  });
});

const R4 = Bun.env.R4_DEFINITIONS;
describe.skipIf(!R4)("R4 isModifier elements", () => {
  test("every isModifier element of the types the lifter reads has a stated handling", async () => {
    const types = new Set(["Bundle", "Patient", "Device", "Observation", "MedicationStatement", "Procedure", "Condition", "Medication", "Quantity", "HumanName", "Identifier", "BackboneElement", "DomainResource", "Resource"]);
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
