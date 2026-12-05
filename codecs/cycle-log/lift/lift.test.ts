/**
 * lift.test.ts — the lifter's guarantees.
 *
 *   bun test codecs/cycle-log/lift/lift.test.ts
 *
 * Optional inputs (tests skip when unset):
 *   R4_DEFINITIONS        a directory with profiles-resources.json and profiles-types.json (FHIR R4)
 */
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { MAX_DAYS, OBS, SYS, addDays, ccToKey, collectDisplays, collectEscapeTexts, datePart, datedSpan, normalize, type CycleLog } from "../model.ts";
import { PROFILE_URL, stringify, toBundle } from "../to-bundle.ts";
import { SAMPLES } from "../sample.ts";
import { randomModel } from "../codec-fixtures.ts";
import { lift, LOSES, MODIFIER_HANDLING, REASONS, ALLOW_GROUPS, type LiftResult } from "./lift.ts";
import { equivalentBundles, CONFORMANT, SPELLING } from "./equiv.ts";
import { VARIANTS } from "./variants.ts";

const canon = (m: CycleLog) => JSON.stringify(normalize(m));
const bundleOf = (m: CycleLog) => JSON.parse(stringify(toBundle(m)));
const lossless = (r: LiftResult) => r.ok && !r.report.loses && r.report.counts.excluded === 0;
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

const BASES: [string, CycleLog][] = [
  ...["power-tracker", "copper-iud", "near-empty", "own-vocabulary", "calendar-only", "smart-cup-hmb", "perimenopause", "wellness-diary", "post-ablation", "vitals-follow-up"].map((n) => [n, sample(n)] as [string, CycleLog]),
  ...[3, 7, 11, 19, 23, 42].map((s) => [`random ${s}`, randomModel(s)] as [string, CycleLog]),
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
      const loses = v.reduced ?? !(v.expect === "same" || v.expect === "spelling");
      const reduced = Boolean(m.reduced) || loses;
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
      expect(r.report.loses).toBe(loses);
      const eq = equivalentBundles(b, toBundle(r.model!));
      if (v.expect === "same" || v.expect === "spelling") {
        if (v.expect === "same" && !clean(r)) throw new Error(`${where}: not all exact: ${JSON.stringify(r.report.byReason)} ${JSON.stringify(r.report.bundle)}`);
        if (v.expect === "spelling") {
          if (clean(r)) throw new Error(`${where}: no spelling change reported`);
          if (r.report.loses) throw new Error(`${where}: a loss reported: ${JSON.stringify(r.report.losing.byReason)}`);
          for (const reason of v.reasons ?? []) if (!r.report.byReason[reason]) throw new Error(`${where}: reason ${reason} not reported`);
          expect(lift(b, { strict: true }).ok).toBe(false);
        }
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
    const shapes = Object.fromEntries(r.model!.custom!.map((c) => ["coding" in c.code ? c.code.coding[0].code : c.code.text, c.valueType]));
    expect(shapes).toEqual({ "headache-yes": "boolean", "mood-word": "coded", steps: "quantity", glasses: "quantity" });
    expect(Object.fromEntries(collectDisplays(r.model!))).toEqual({ [`${APP}|calm`]: "Calm" });
    expect(r.report.byReason["value-type"]).toBe(1);
    expect(r.report.byReason["value-as-quantity"]).toBe(1);
    // the report can be shown without the input
    const diary = r.report.resources.find((x) => x.code?.code === "diary")!;
    expect(diary).toMatchObject({ resourceType: "Observation", outcome: "excluded", code: { system: APP, code: "diary" }, date: "2026-01-03" });
  });

  test("several entries on one day: each carried with its time; repeats and disagreements are separate entries", () => {
    const pain = [OBS.pain.system, OBS.pain.code] as [string, string];
    const q = (v: number) => ({ valueQuantity: { value: v, unit: "{score}", system: SYS.ucum, code: "{score}" } });
    const timed = lift(B(obs(pain, "2026-01-01T08:00:00+00:00", q(3)), obs(pain, "2026-01-01T20:00:00+00:00", q(7)), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(timed.model!.pain).toEqual([{ date: "2026-01-01T08:00+00:00", value: 3 }, { date: "2026-01-01T20:00+00:00", value: 7 }]);
    expect(timed.report.loses).toBe(false);
    const untimed = lift(B(obs(pain, "2026-01-01", q(3)), obs(pain, "2026-01-01", q(7)), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(untimed.model!.pain).toEqual([{ date: "2026-01-01", value: 3 }, { date: "2026-01-01", value: 7 }]); // the model allows two untimed values of a single-valued series
    const same = lift(B(obs(pain, "2026-01-01", q(3)), obs(pain, "2026-01-01", q(3)), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(same.model!.pain).toEqual([{ date: "2026-01-01", value: 3 }, { date: "2026-01-01", value: 3 }]);
    expect(lossless(same)).toBe(true);
    // bleeding: what was recorded, disagreements included
    const two = lift(B(obs(BLEED, "2026-01-01", { valueBoolean: true }), obs(BLEED, "2026-01-01", { valueBoolean: false }), obs(BLEED, "2026-01-02", { valueBoolean: true })));
    expect(two.model!.bleeding!.filter((e) => datePart(e.date) === "2026-01-01")).toEqual([{ date: "2026-01-01", value: "no-bleeding" }, { date: "2026-01-01", value: "bleeding" }]);
    expect(lossless(two)).toBe(true);
    const against = lift(B(obs(BLEED, "2026-01-01", { valueBoolean: false }), obs(BLEED, "2026-01-01T09:00:00+00:00", { valueBoolean: true }), obs(BLEED, "2026-01-02", { valueBoolean: true })));
    expect(against.model!.bleeding!.filter((e) => datePart(e.date) === "2026-01-01")).toEqual([{ date: "2026-01-01", value: "no-bleeding" }, { date: "2026-01-01T09:00+00:00", value: "bleeding" }]);
    expect(lossless(against)).toBe(true);
    const during = lift(B(obs(BLEED, "2026-01-01T07:00:00+00:00", { valueBoolean: false }), obs(BLEED, "2026-01-01T15:00:00+00:00", { valueBoolean: true })));
    expect(during.model!.bleeding).toEqual([{ date: "2026-01-01T07:00+00:00", value: "no-bleeding" }, { date: "2026-01-01T15:00+00:00", value: "bleeding" }]);
  });

  test("bleeding and flow at one day and time are a multiset of states; a flow fact with no bleeding fact to pair with implies its own", () => {
    const flow = (c: string) => obs([OBS.flow.system, OBS.flow.code], "2026-01-01", { valueCodeableConcept: { coding: [{ system: SYS.proposed, code: c }] } });
    const r = lift(B(obs(BLEED, "2026-01-01", { valueBoolean: false }), flow("flow-heavy"), obs(BLEED, "2026-01-02", { valueBoolean: true })));
    expect(r.model!.bleeding!.filter((e) => datePart(e.date) === "2026-01-01")).toEqual([{ date: "2026-01-01", value: "no-bleeding" }, { date: "2026-01-01", value: "heavy" }]);
    expect(r.report.byReason["layer0-added"]).toBe(1);
    expect(r.report.loses).toBe(false);
    // two true facts, one level, one flow-none and one false: heavy, bleeding, flow-none
    const m = lift(B(obs(BLEED, "2026-01-01", { valueBoolean: true }), obs(BLEED, "2026-01-01", { valueBoolean: true }), obs(BLEED, "2026-01-01", { valueBoolean: false }), flow("flow-heavy"), flow("flow-none")));
    expect(m.model!.bleeding).toEqual([{ date: "2026-01-01", value: "flow-none" }, { date: "2026-01-01", value: "bleeding" }, { date: "2026-01-01", value: "heavy" }]);
    expect(lossless(m)).toBe(true);
    // a round trip of the multiset
    expect(canon(lift(toBundle(m.model!), { strict: true }).model!)).toBe(canon(m.model!));
  });

  test("times of day: one entry per fact with its time; Z and zero fractions are spelling; what cannot be held is named", () => {
    const bbt = (d: string, v: number) => obs([OBS.bbt.system, OBS.bbt.code], d, { valueQuantity: { value: v, unit: "Cel", system: SYS.ucum, code: "Cel" } });
    const sym = (d: string, c: string) => obs([OBS.symptom.system, OBS.symptom.code], d, { valueCodeableConcept: { coding: [{ system: SYS.sct, code: c }] } });
    const r = lift(B(
      bbt("2026-01-01T06:30:00Z", 36.4), bbt("2026-01-02T06:31:15.000-05:00", 36.45), bbt("2026-01-03T06:30-05:00", 36.5),
      obs(BLEED, "2026-01-01T07:00:00+01:00", { valueBoolean: true }),
      obs([OBS.flow.system, OBS.flow.code], "2026-01-01T07:00:00+01:00", { valueCodeableConcept: { coding: [{ system: SYS.proposed, code: "flow-light" }] } }),
      sym("2026-01-03T08:00:00+00:00", "25064002"), sym("2026-01-03T21:00:00+00:00", "84229001"),
      obs(BLEED, "2026-01-03T09:00:00.250+05:20", { valueBoolean: false }),
    ));
    expect(r.ok).toBe(true);
    expect(r.model!.bleeding).toEqual([{ date: "2026-01-01T07:00+01:00", value: "light" }, { date: "2026-01-03", value: "no-bleeding" }]);
    expect(r.model!.bbt!.entries).toEqual([{ date: "2026-01-01T06:30+00:00", value: 36.4 }, { date: "2026-01-02T06:31:15-05:00", value: 36.45 }, { date: "2026-01-03", value: 36.5 }]);
    expect(r.model!.symptoms).toEqual([{ date: "2026-01-03T08:00+00:00", value: "headache" }, { date: "2026-01-03T21:00+00:00", value: "fatigue" }]);
    const dropped = r.report.resources.flatMap((x) => x.notes.filter((n) => n.reason === "time-dropped").map((n) => n.detail));
    expect(dropped).toEqual(expect.arrayContaining([expect.stringContaining("no seconds"), expect.stringContaining("offset +05:20")]));
    expect(r.report.byReason["time-spelling"]).toBe(2);
    expect(r.model!.reduced).toBe(true);
    // answers and any full-date procedure carry their own time (no before-window restriction); partial dates are also allowed
    const a = lift(B(obs(BLEED, "2026-01-01", { valueBoolean: true }),
      obs([SYS.loinc, "92656-8"], "2026-01-02T10:15:00-05:00", { valueQuantity: q(12, "/a") }),
      { resourceType: "Procedure", status: "completed", code: { coding: [{ system: SYS.sct, code: "65200003" }] }, subject: subj, performedDateTime: "2026-01-02T11:00:00-05:00" },
      { resourceType: "Procedure", status: "completed", code: { coding: [{ system: SYS.sct, code: "11401008" }] }, subject: subj, performedDateTime: "2025-06-02T11:00:00-05:00" },
      { resourceType: "Procedure", status: "completed", code: { coding: [{ system: SYS.sct, code: "42010004" }] }, subject: subj, performedDateTime: "2026-01" }), { window: { start: "2026-01-01", end: "2026-01-03" } });
    expect(a.model!.answers![0].date).toBe("2026-01-02T10:15-05:00");
    expect(a.model!.procedures).toEqual([
      { date: "2025-06-02T11:00-05:00", code: "d-and-c" },
      { date: "2026-01", code: "myomectomy" },
      { date: "2026-01-02T11:00-05:00", code: "iud-insertion" },
    ]);
    const exact = lift(toBundle(a.model!), { strict: true });
    expect(canon(exact.model!)).toBe(canon(a.model!));
  });

  test("Bundle.timestamp lifts into exportedAt with Z/.000 spelling equivalence", () => {
    const base = B(obs(BLEED, "2026-01-01", { valueBoolean: true }));
    const ok = lift({ ...base, timestamp: "2026-12-04T14:30:00-06:00" });
    expect(ok.model!.exportedAt).toBe("2026-12-04T14:30-06:00");
    expect(ok.report.loses).toBe(false);
    expect(ok.report.bundle).toEqual([]);
    const z = lift({ ...base, timestamp: "2026-12-04T14:30:00.000Z" });
    expect(z.model!.exportedAt).toBe("2026-12-04T14:30+00:00");
    expect(z.report.loses).toBe(false);
    expect(z.report.byReason["time-spelling"]).toBe(1);
    expect(equivalentBundles({ ...base, timestamp: "2026-12-04T14:30:00.000Z" }, toBundle(z.model!)).equal).toBe(true);
    const frac = lift({ ...base, timestamp: "2026-12-04T14:30:15.250+00:00" });
    expect(frac.model!.exportedAt).toBe("2026-12-04T14:30:15+00:00");
    expect(frac.report.loses).toBe(true);
    expect(frac.report.byReason["time-fraction"]).toBe(1);
    const noSec = lift({ ...base, timestamp: "2026-12-04T14:30-06:00" });
    expect(noSec.model!.exportedAt).toBeUndefined();
    expect(noSec.report.loses).toBe(true);
  });

  test("units: exact conversions are carried, others are left out", () => {
    const sleep = (v: number, code: string) => obs([OBS.sleep.system, OBS.sleep.code], "2026-01-0" + (v > 5 ? 1 : 2), { valueQuantity: { value: v, unit: code, system: SYS.ucum, code } });
    const r = lift(B(sleep(7.5, "h"), sleep(3, "[lb_av]")));
    expect(r.model!.sleep).toEqual([{ date: "2026-01-01", value: 450 }]);
    expect(r.report.byReason.unit).toBe(1);
  });

  test("Periods: within a day it is that day; over days a coded state becomes an interval, anything else is left out", () => {
    const r = lift(B(
      obs([APP, "cervix"], "", { valueCodeableConcept: { coding: [{ system: APP, code: "high" }] }, effectiveDateTime: undefined, effectivePeriod: { start: "2026-01-02T07:00:00Z", end: "2026-01-02T07:05:00Z" } }),
      obs([APP, "travel"], "", { valueCodeableConcept: { coding: [{ system: APP, code: "abroad" }] }, effectiveDateTime: undefined, effectivePeriod: { start: "2026-01-03", end: "2026-01-09" } }),
      obs([APP, "steps"], "", { valueQuantity: { value: 5, unit: "1", system: SYS.ucum, code: "1" }, effectiveDateTime: undefined, effectivePeriod: { start: "2026-01-03", end: "2026-01-04" } }),
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
    ));
    expect(r.model!.custom![0]).toMatchObject({ code: { coding: [{ system: APP, code: "cervix" }] }, valueType: "coded" });
    expect(r.model!.intervals).toEqual([{ code: { coding: [{ system: APP, code: "travel" }] }, value: { coding: [{ system: APP, code: "abroad" }] }, start: "2026-01-03", end: "2026-01-09" }]);
    expect(r.report.byReason["period-to-day"]).toBe(1);
    expect(r.report.byReason["spans-days"]).toBe(1);
  });

  test("over MAX_DAYS (10,000 days): the oldest facts are left out", () => {
    const r = lift(B(obs(BLEED, "2000-01-01", { valueBoolean: true }), obs(BLEED, "2030-06-01", { valueBoolean: true }), obs(BLEED, "2030-06-30", { valueBoolean: true })));
    expect(r.report.window!.days).toBe(MAX_DAYS);
    expect(r.report.window!.start).toBe(addDays("2030-06-30", -(MAX_DAYS - 1)));
    expect(r.model!.bleeding).toEqual([{ date: "2030-06-01", value: "bleeding" }, { date: "2030-06-30", value: "bleeding" }]);
    expect(r.report.byReason["over-400-days"]).toBe(1);
  });

  test("statuses: every status the model cannot hold blocks, and is left out when allowed (never carried as another status)", () => {
    const amended = B(obs(BLEED, "2026-01-01", { valueBoolean: true }, { status: "amended" }), obs(BLEED, "2026-01-02", { valueBoolean: true }));
    expect(lift(amended).ok).toBe(false);
    const ok = lift(amended, { allow: ["not-final"] });
    expect(datedSpan(ok.model!)?.start).toBe("2026-01-02"); // the amended fact is left out
    expect(ok.model!.bleeding).toEqual([{ date: "2026-01-02", value: "bleeding" }]);
    const proc = { resourceType: "Procedure", status: "not-done", code: { coding: [{ system: SYS.sct, code: "65200003" }] }, subject: subj, performedDateTime: "2026-01-01" };
    expect(lift(B(proc, obs(BLEED, "2026-01-01", { valueBoolean: true }))).report.blocked[0].reason).toBe("not-done");
    const med = { resourceType: "MedicationStatement", status: "active", medicationReference: { reference: "#m" }, contained: [{ resourceType: "Medication", id: "m", code: { coding: [{ system: SYS.sct, code: "38268001" }] } }], subject: subj, effectiveDateTime: "2026-01-01" };
    const rm = lift(B(med, obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(rm.report.blocked.map((b) => b.reason)).toEqual(["status-not-final"]);
    expect(lift(B(med, obs(BLEED, "2026-01-01", { valueBoolean: true })), { allow: ["not-final"] }).model!.medications).toBeUndefined();
    const taken = lift(B({ ...med, status: "completed" }, obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(taken.model!.medications).toEqual([{ date: "2026-01-01", code: "ibuprofen", status: "taken" }]);
    expect(reasonsOf(taken)).toEqual(expect.arrayContaining(["medication-inlined", "medication-resource"]));
    const cond = (cs: string, vs?: string) => ({ resourceType: "Condition", clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: cs }] },
      ...(vs ? { verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: vs }] } } : {}), code: { coding: [{ system: SYS.sct, code: "237055002" }] }, subject: subj });
    expect(lift(B(cond("active"), obs(BLEED, "2026-01-01", { valueBoolean: true }))).model!.conditions).toEqual([{ code: "pcos", status: "active" }]);
    expect(lift(B(cond("recurrence"))).report.blocked[0]).toMatchObject({ reason: "condition-status-modifier", detail: "recurrence" });
    expect(lift(B(cond("active", "confirmed"))).report.blocked[0]).toMatchObject({ reason: "verification-status", detail: "confirmed" });
    expect(lift(B(cond("active", "confirmed"), obs(BLEED, "2026-01-01", { valueBoolean: true })), { allow: ["modifier"] }).model!.conditions).toBeUndefined();
    expect(lift(B(cond("remission"))).report.blocked[0].reason).toBe("condition-status-modifier");
    expect(lift(B(cond("active", "provisional"))).report.blocked[0].reason).toBe("unconfirmed");
    expect(lift(B(cond("active", "refuted"))).report.blocked[0].reason).toBe("refuted");
  });

  test("two Devices named by facts: no source application is carried", () => {
    const dev = (n: string) => ({ resourceType: "Device", deviceName: [{ name: n, type: "user-friendly-name" }] });
    const b: any = B(obs(BLEED, "2026-01-01", { valueBoolean: true }, { device: { reference: "urn:uuid:d1" } }), obs(BLEED, "2026-01-02", { valueBoolean: true }, { device: { reference: "urn:uuid:d2" } }));
    b.entry.push({ fullUrl: "urn:uuid:d1", resource: dev("App") }, { fullUrl: "urn:uuid:d2", resource: dev("Thermometer") });
    const r = lift(b);
    expect(r.model!.source).toBeUndefined();
    expect(r.report.byReason["several-devices"]).toBe(2);
  });

  test("a single resource is read as a one-entry collection (a spelling change); strict refuses any change", () => {
    const r = lift(obs(BLEED, "2026-01-01T09:00:00Z", { valueBoolean: true }, { subject: undefined }));
    expect(r.ok).toBe(true);
    expect(r.report.bundle.map((n) => n.reason).sort()).toEqual(["patient-added", "wrapped"]);
    expect(r.report.loses).toBe(false);
    expect(r.model!.bleeding).toEqual([{ date: "2026-01-01T09:00+00:00", value: "bleeding" }]);
    expect(lift(obs(BLEED, "2026-01-01T09:00:00Z", { valueBoolean: true }), { strict: true }).ok).toBe(false);
  });

  test("every reason is documented and every blocking reason names an allow group", () => {
    for (const [k, v] of Object.entries(REASONS)) { expect(v.text.length).toBeGreaterThan(10); if (v.group) expect(ALLOW_GROUPS[v.group]).toBeDefined(); void k; }
    expect(CONFORMANT.length + SPELLING.length).toBeGreaterThan(15);
    for (const sp of SPELLING) for (const r of sp.reason.split(" / ")) expect(LOSES[r]?.loses).toBe(false);
  });
});

const VS = { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] };
const L = (c: string): [string, string] => [SYS.loinc, c];
const q = (value: number, code: string) => ({ value, unit: code, system: SYS.ucum, code });
const bpComp = (sys: any, dia: any) => [{ code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, ...sys }, { code: { coding: [{ system: SYS.loinc, code: "8462-4" }] }, ...dia }];
const vitalsOf = (r: LiftResult) => Object.fromEntries(r.model!.custom!.map((c: any) => [c.code.coding[0].code, c]));

describe("the Period Tracking guide's codes", () => {
  const G = "https://cycle.fhir.me/CodeSystem/cycle";
  const gb = () => B(obs([G, "menstrual-bleeding"], "2026-01-01", { valueBoolean: true }), obs([G, "menstrual-flow"], "2026-01-01", { valueCodeableConcept: { coding: [{ system: G, code: "flow-heavy" }] } }));
  test("by default they are codes the model does not know as built-ins: custom series, carried exactly", () => {
    const r = lift(gb());
    expect(lossless(r)).toBe(true);
    expect(r.model!.bleeding).toBeUndefined();
    expect(r.model!.custom!.map((c) => ccToKey(c.code)).sort()).toEqual([`${G}|menstrual-bleeding`, `${G}|menstrual-flow`]);
  });
  test("with guideCodes they are recoded to the project's concepts, each reported, without flagging the card", () => {
    const r = lift(gb(), { guideCodes: true });
    expect(r.model!.bleeding).toEqual([{ date: "2026-01-01", value: "heavy" }]);
    expect(r.model!.custom).toBeUndefined();
    expect(r.report.byReason["guide-code"]).toBe(2);
    expect(r.model!.reduced).toBeUndefined();
    expect(lift(gb(), { guideCodes: true, strict: true }).ok).toBe(false);
  });
});

describe("reduced is reduced: the lift flags any loss", () => {
  test("LOSES classifies every reason code, and only those", () => {
    expect(Object.keys(LOSES).sort()).toEqual(Object.keys(REASONS).sort());
    for (const v of Object.values(LOSES)) expect(v.why.length).toBeGreaterThan(5);
    for (const [k, v] of Object.entries(REASONS)) if (v.group) expect(LOSES[k].loses).toBe(true);
  });
  const bleed = (d: string, extra: any = {}) => obs(BLEED, d, { valueBoolean: true }, extra);
  const cases: [string, () => any, any?][] = [
    ["a resource left out (no-place)", () => { const b: any = B(bleed("2026-01-01")); b.entry.push({ fullUrl: "urn:uuid:x", resource: { resourceType: "Practitioner" } }); return b; }],
    ["a named change that loses (time-dropped: no UTC offset)", () => B(bleed("2026-01-01T08:00:00"))],
    ["fractional seconds (time-fraction)", () => B(bleed("2026-01-01T08:00:00.250Z"))],
    ["an element dropped (Patient.gender)", () => { const b: any = B(bleed("2026-01-01")); b.entry[0].resource.gender = "unknown"; return b; }],
    ["a Bundle-level element (identifier)", () => ({ ...B(bleed("2026-01-01")), identifier: { system: APP, value: "export-1" } })],
    ["Bundle.timestamp with fractional seconds (time-fraction)", () => ({ ...B(bleed("2026-01-01")), timestamp: "2026-01-02T00:00:00.250+00:00" })],
    ["Bundle.timestamp without seconds (time-dropped)", () => ({ ...B(bleed("2026-01-01")), timestamp: "2026-01-02T00:00+00:00" })],
    ["a blocked item left out because its group was allowed", () => { const b: any = B(bleed("2026-01-01")); b.entry.push({ fullUrl: "urn:uuid:e", resource: { ...bleed("2026-01-02"), status: "entered-in-error" } }); return b; }, { allow: ["retracted"] }],
    ["the window capped at 10,000 days", () => B(bleed("2000-01-01"), bleed("2030-06-30"))],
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
    ["a flow fact without the bleeding fact (layer0-added)", () => B(obs([OBS.flow.system, OBS.flow.code], "2026-01-01", { valueCodeableConcept: { coding: [{ system: SYS.proposed, code: "flow-light" }] } }))],
    ["valueInteger on a custom code (value-as-quantity)", () => B(bleed("2026-01-01"), obs([APP, "glasses"], "2026-01-01", { valueInteger: 6 }))],
    ["a one-day Period of dates (period-to-day)", () => B(obs(BLEED, "", { valueBoolean: true }, { effectiveDateTime: undefined, effectivePeriod: { start: "2026-01-01", end: "2026-01-01" } }))],
    ["an exact unit conversion (E8)", () => B(bleed("2026-01-01"), obs([OBS.sleep.system, OBS.sleep.code], "2026-01-01", { valueQuantity: { value: 7.5, unit: "h", system: SYS.ucum, code: "h" } }))],
    ["a Condition without an asserter (asserter-added)", () => B(bleed("2026-01-01"), { resourceType: "Condition", code: { coding: [{ system: SYS.sct, code: "237055002" }] }, subject: subj })],
    ["Bundle.timestamp in Z (time-spelling)", () => ({ ...B(bleed("2026-01-01")), timestamp: "2026-01-02T00:00:00Z" })],
  ];
  for (const [name, make] of fine) test(`not flagged: ${name}`, () => {
    const r = lift(make());
    expect(r.ok).toBe(true);
    expect(r.report.loses).toBe(false);
    expect(r.model!.reduced).toBeUndefined();
  });
  test("strict mode still refuses rather than flags", () => {
    const r = lift(B(bleed("2026-01-01T08:00:00")), { strict: true });
    expect(r.ok).toBe(false);
    expect(r.model).toBeNull();
  });
});

describe("the reduced flag", () => {
  const SUB = { system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED" };
  test("the Bundle tag SUBSETTED sets reduced and is exact; with other tags beside it those are named", () => {
    const b: any = B(obs(BLEED, "2026-01-01", { valueBoolean: true }));
    b.meta = { tag: [SUB] };
    const r = lift(b);
    expect(lossless(r) && r.model!.reduced).toBe(true);
    expect(equivalentBundles(b, toBundle(r.model!)).equal).toBe(true);
    b.meta = { tag: [{ system: "https://app.invalid/tags", code: "export" }, { ...SUB, display: "subsetted" }], lastUpdated: "2026-01-02T00:00:00Z" };
    const r2 = lift(b);
    expect(r2.model!.reduced).toBe(true);
    expect(r2.report.bundle.filter((n) => n.loss).map((n) => n.path)).toEqual(["Bundle.meta.tag[0]", "Bundle.meta.lastUpdated"]);
    expect(lift(B(obs(BLEED, "2026-01-01", { valueBoolean: true }))).model!.reduced).toBeUndefined();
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
    ));
    expect(r.refusal).toBeUndefined();
    expect(lossless(r)).toBe(true);
    const v = vitalsOf(r);
    expect(v["8867-4"]).toMatchObject({ valueType: "quantity", unit: "/min", entries: [{ date: "2026-01-01", value: 72 }] });
    expect(v["29463-7"]).toMatchObject({ unit: "kg", entries: [{ date: "2026-01-01", value: 79.4 }] });
    expect(v["85354-9"].valueType).toBe("components");
    expect(v["85354-9"].components.map((k: any) => ccToKey(k.code))).toEqual(["http://loinc.org|8462-4", "http://loinc.org|8480-6"]); // canonical concept order
    expect(v["85354-9"].entries).toEqual([
      { date: "2026-01-01", components: [{ code: { coding: [{ system: SYS.loinc, code: "8462-4" }] }, value: 84 }, { code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, value: 132 }] },
      { date: "2026-01-02", components: [{ code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, value: 128 }] },
    ]);
    expect(v["8331-1"]).toMatchObject({ unit: "Cel", entries: [{ date: "2026-01-02", value: 38.2 }] });
  });
  test("converted exactly into the profile's unit (a spelling change): {beats}/min, m, a fraction for %, cm[Hg]", () => {
    const r = lift(B(
      obs(L("8867-4"), "2026-01-01", { valueQuantity: q(64, "{beats}/min") }),
      obs(L("8302-2"), "2026-01-01", { valueQuantity: q(1.68, "m") }),
      obs(L("2708-6"), "2026-01-01", { valueQuantity: q(0.97, "1") }),
      obs(L("85354-9"), "2026-01-01", {}, { component: bpComp({ valueQuantity: q(12.4, "cm[Hg]") }, { valueQuantity: q(8.1, "cm[Hg]") }) }),
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
    ));
    expect(lossless(r)).toBe(true);
    expect(r.report.byReason["unit-converted"]).toBe(4);
    const v = vitalsOf(r);
    expect(v["8867-4"]).toMatchObject({ unit: "/min", entries: [{ date: "2026-01-01", value: 64 }] });
    expect(v["8302-2"]).toMatchObject({ unit: "cm", entries: [{ date: "2026-01-01", value: 168 }] });
    expect(v["2708-6"]).toMatchObject({ unit: "%", entries: [{ date: "2026-01-01", value: 97 }] });
    expect(v["85354-9"].entries).toEqual([{ date: "2026-01-01", components: [{ code: { coding: [{ system: SYS.loinc, code: "8462-4" }] }, value: 81 }, { code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, value: 124 }] }]);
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
    expect(r.model!.custom).toBeUndefined();
    expect(r.report.byReason).toMatchObject({ unit: 1, "vital-sign-profile": 2, "value-and-components": 1, "profile-component": 2, limit: 1 });
  });
  test("an app's reading keeps what fits and names what it drops; a comparator in a component blocks", () => {
    const comp = (code: string, v: any) => ({ code: { coding: [{ system: APP, code }] }, ...v });
    const r = lift(B(obs([APP, "check-in"], "2026-01-01", {}, { component: [comp("stress", { valueInteger: 3 }), comp("note", { valueString: "fine" }), comp("calm", { valueBoolean: true })] }), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    const s: any = r.model!.custom![0];
    expect(s.components.map((k: any) => k.code.coding[0].code)).toEqual(["calm", "stress"]);
    expect(s.entries).toEqual([{ date: "2026-01-01", components: [{ code: { coding: [{ system: APP, code: "calm" }] }, value: true }, { code: { coding: [{ system: APP, code: "stress" }] }, value: 3 }] }]);
    expect(r.report.byReason["component-dropped"]).toBe(1);
    const blocked = lift(B(obs(L("85354-9"), "2026-01-01", {}, { component: bpComp({ valueQuantity: { ...q(180, "mm[Hg]"), comparator: ">" } }, { valueQuantity: q(80, "mm[Hg]") }) })));
    expect(blocked.ok).toBe(false);
    expect(blocked.report.blocked[0].reason).toBe("comparator");
  });
  test("a vital-signs panel with components is a components series of its own; one with only hasMember is left out", () => {
    const panel = obs(L("85353-1"), "2026-01-01", {}, { category: [VS], component: [{ code: { coding: [{ system: SYS.loinc, code: "8867-4" }] }, valueQuantity: q(70, "/min") }, ...bpComp({ valueQuantity: q(118, "mm[Hg]") }, { valueQuantity: q(76, "mm[Hg]") })] });
    const r = lift(B(panel, obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(lossless(r)).toBe(true);
    expect(vitalsOf(r)["85353-1"].entries).toEqual([{ date: "2026-01-01", components: [{ code: { coding: [{ system: SYS.loinc, code: "8462-4" }] }, value: 76 }, { code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, value: 118 }, { code: { coding: [{ system: SYS.loinc, code: "8867-4" }] }, value: 70 }] }]);
    const members = lift(B(obs(L("85353-1"), "2026-01-01", {}, { hasMember: [{ reference: "urn:uuid:e1" }] }), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(members.report.byReason["no-value"]).toBe(1);
  });
  test("basal-body-temperature: several readings on one day are several BBT entries", () => {
    const t = (d: string, v: number) => obs([OBS.bbt.system, OBS.bbt.code], d, { valueQuantity: q(v, "Cel") });
    const r = lift(B(t("2026-01-01", 36.4), t("2026-01-02T08:00:00Z", 37.9), t("2026-01-02T20:00:00Z", 38.6), obs(BLEED, "2026-01-01", { valueBoolean: true })));
    expect(r.model!.bbt!.entries).toEqual([{ date: "2026-01-01", value: 36.4 }, { date: "2026-01-02T08:00+00:00", value: 37.9 }, { date: "2026-01-02T20:00+00:00", value: 38.6 }]);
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
  const present: Record<string, (m: CycleLog) => boolean> = {
    Patient: (m) => m.patient != null,
    Device: (m) => m.source != null,
    Observation: (m) => (m.custom ?? []).some((c) => ccToKey(c.code) === `${APP}|level`),
    MedicationStatement: (m) => (m.medications ?? []).some((e) => datePart(e.date) === "2026-01-01"),
    Medication: (m) => (m.medications ?? []).some((e) => datePart(e.date) === "2026-01-02"),
    Procedure: (m) => (m.procedures?.length ?? 0) > 0,
    Condition: (m) => (m.conditions?.length ?? 0) > 0,
    Bundle: () => false,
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


/* ---- one agreement test with the profiles: conforms ⇔ lifted exactly with no note ---- */
describe.skipIf(!R4)("agreement with the closed profiles", () => {
  test("every mechanical addition, rule mutation and variant: the checker and the lifter agree", async () => {
    const A = await import("../profiles/agreement.ts");
    const ok = (o: { conforms: boolean; lift: string }) => o.conforms === (o.lift === "exact");
    const { outcomes } = await A.runMutations();
    const dis = outcomes.filter((o) => !ok(o)).map((o) => `${o.profile}: ${o.detail} (${o.conforms ? "conforms" : "rejected"}, lift ${o.lift})`);
    expect(dis).toEqual([]);
    const rules = (await A.runRuleMutations()).filter((o) => !ok(o)).map((o) => `${o.detail} (${o.conforms ? "conforms" : "rejected"}, lift ${o.lift})`);
    expect(rules).toEqual([]);
    // variants: a base lifts exactly exactly when it conforms
    for (const v of await A.runVariants()) expect(v.verdicts.exact ?? 0).toBe(v.conforming);
  }, 600_000);
});

describe("wave 6 rules", () => {
  const comp = (code: string, v: any) => ({ code: { coding: [{ system: APP, code }] }, ...v });
  const reading = (code: string, date: string, comps: any[]) => obs([APP, code], date, {}, { component: comps });
  test("readings: repeats and several readings at one time or untimed are separate entries", () => {
    const r = lift(B(
      reading("panel", "2026-01-01", [comp("a", { valueQuantity: q(1, "kg") })]),
      reading("panel", "2026-01-01", [comp("a", { valueQuantity: q(2, "kg") })]),
      reading("panel", "2026-01-01T08:00:00+01:00", [comp("a", { valueQuantity: q(3, "kg") })]),
      reading("panel", "2026-01-02", [comp("a", { valueQuantity: q(4, "kg") })]),
      reading("panel", "2026-01-02", [comp("a", { valueQuantity: q(4, "kg") })]),
    ));
    expect(lossless(r)).toBe(true);
    const c = r.model!.custom!.find((x) => ccToKey(x.code) === `${APP}|panel`)! as any;
    const aCode = { coding: [{ system: APP, code: "a" }] };
    expect(c.entries).toEqual([
      { date: "2026-01-01", components: [{ code: aCode, value: 1 }] },
      { date: "2026-01-01", components: [{ code: aCode, value: 2 }] },
      { date: "2026-01-01T08:00+01:00", components: [{ code: aCode, value: 3 }] },
      { date: "2026-01-02", components: [{ code: aCode, value: 4 }] },
      { date: "2026-01-02", components: [{ code: aCode, value: 4 }] },
    ]);
  });
  test("a component code has one unit on the card: an exact conversion is a spelling change, another unit leaves the component out", () => {
    const r = lift(B(
      reading("one", "2026-01-01", [comp("w", { valueQuantity: q(2, "g") }), comp("x", { valueBoolean: true })]),
      reading("one", "2026-01-02", [comp("w", { valueQuantity: q(3, "g") })]),
      reading("two", "2026-01-01", [comp("w", { valueQuantity: q(0.5, "kg") }), comp("x", { valueBoolean: false })]),
      reading("two", "2026-01-02", [comp("w", { valueQuantity: q(5, "[lb_av]") }), comp("x", { valueBoolean: true })]),
    ));
    expect(r.ok).toBe(true);
    const units = r.model!.custom!.flatMap((c: any) => c.components.filter((k: any) => ccToKey(k.code) === `${APP}|w`).map((k: any) => k.unit));
    expect(units).toEqual(["g", "g"]);
    expect(r.report.losing.byReason["unit-converted"]).toBeUndefined();
    expect(r.report.byReason["unit-converted"]).toBe(1);
    expect(r.report.losing.byReason["component-dropped"]).toBe(1);
  });
  test("quantities: below 10^9 in magnitude, at most 6 decimals", () => {
    const r = lift(B(
      obs([APP, "big"], "2026-01-01", { valueQuantity: q(999999999.999999, "mg") }),
      obs([APP, "big"], "2026-01-02", { valueQuantity: q(1e9, "mg") }),
      obs([APP, "big"], "2026-01-03", { valueQuantity: q(1.0000001, "mg") }),
    ));
    expect(r.ok).toBe(true);
    expect(r.report.byReason["out-of-range"]).toBe(1);
    expect(r.report.byReason["precision"]).toBe(1);
    expect(r.model!.custom![0]).toMatchObject({ unit: "mg", entries: [{ date: "2026-01-01", value: 999999999.999999 }] });
  });
  test("Periods of one state that touch are one interval (a spelling change)", () => {
    const iv = (s: string, e: string) => ({ resourceType: "Observation", status: "final", code: { coding: [{ system: APP, code: "phase" }] }, subject: subj, effectivePeriod: { start: s, end: e }, valueCodeableConcept: { coding: [{ system: APP, code: "on" }] } });
    const r = lift(B(iv("2026-01-01", "2026-01-03"), iv("2026-01-04", "2026-01-06"), obs(BLEED, "2026-01-08", { valueBoolean: true })));
    expect(r.ok).toBe(true);
    expect(r.model!.intervals).toEqual([{ code: { coding: [{ system: APP, code: "phase" }] }, value: { coding: [{ system: APP, code: "on" }] }, start: "2026-01-01", end: "2026-01-06" }]);
    expect(r.report.byReason["state-merged"]).toBe(2);
    expect(r.report.loses).toBe(false);
  });
  test("meta.profile is carried only when it names the resource's own profile", () => {
    const own = { ...obs(BLEED, "2026-01-01", { valueBoolean: true }), meta: { profile: [PROFILE_URL("bleeding")] } };
    const sibling = { ...obs(BLEED, "2026-01-02", { valueBoolean: true }), meta: { profile: [PROFILE_URL("pain")] } };
    const r = lift(B(own, sibling));
    expect(r.ok).toBe(true);
    const dropped = (i: number) => r.report.resources[i].notes.filter((n) => n.reason === "element-dropped").map((n) => n.path);
    expect(dropped(1)).toEqual([]);
    expect(dropped(2)).toEqual(["Observation.meta"]);
  });
});

describe("reference forms", () => {
  const bundle = (patUrl: string, ref: string, extra: any[] = []) => ({ resourceType: "Bundle", type: "collection", entry: [
    { fullUrl: patUrl, resource: { resourceType: "Patient", id: "p1", name: [{ family: "Testperson" }] } },
    { fullUrl: patUrl.replace(/Patient\/p1$/, "Observation/o1").replace(/:p$/, ":o"), resource: { ...obs(BLEED, "2026-01-01", { valueBoolean: true }), id: "o1", subject: { reference: ref } } },
    ...extra] });
  const notes = (r: LiftResult) => r.report.resources[1].notes.map((n) => n.reason);
  test("conformant: the exact fullUrl, or Type/id against a RESTful base", () => {
    expect(notes(lift(bundle("urn:uuid:p", "urn:uuid:p")))).not.toContain("reference-spelling");
    expect(notes(lift(bundle("https://fhir.app.invalid/r4/Patient/p1", "Patient/p1")))).not.toContain("reference-spelling");
    expect(notes(lift(bundle("https://fhir.app.invalid/r4/Patient/p1", "https://fhir.app.invalid/r4/Patient/p1")))).not.toContain("reference-spelling");
  });
  test("a spelling change: Type/id without a RESTful base, or version-specific", () => {
    for (const [url, ref] of [["urn:uuid:p", "Patient/p1"], ["https://fhir.app.invalid/r4/Patient/p1", "Patient/p1/_history/2"]]) {
      const r = lift(bundle(url, ref));
      expect(r.ok).toBe(true);
      expect(r.report.resources[1].notes).toContainEqual({ path: "Observation.subject.reference", reason: "reference-spelling", detail: ref, loss: false });
      expect(r.report.loses).toBe(false);
      expect(lift(bundle(url, ref), { strict: true }).ok).toBe(false);
    }
  });
  test("a type and id two entries share does not resolve", () => {
    const twin = { fullUrl: "urn:uuid:p2", resource: { resourceType: "Patient", id: "p1", name: [{ family: "Other" }] } };
    const r = lift(bundle("urn:uuid:p", "Patient/p1", [twin]));
    expect(notes(r)).not.toContain("reference-spelling");
  });
});

describe("v4 CodeableConcept: escape display & text and text-only concepts", () => {
  test("escape SNOMED, LOINC, RxNorm, and ICD-10-CM concepts preserve both display and text losslessly", () => {
    const b = B(
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
      obs([OBS.symptom.system, OBS.symptom.code], "2026-01-01", {
        valueCodeableConcept: { coding: [{ system: SYS.sct, code: "409668002", display: "Photophobia" }], text: "Light sensitivity" },
      }),
      {
        resourceType: "MedicationStatement", status: "completed", subject: subj, effectiveDateTime: "2026-01-01",
        medicationCodeableConcept: { coding: [{ system: SYS.rxnorm, code: "314076", display: "lisinopril 10 MG Oral Tablet" }], text: "Blood pressure pill" },
      },
      {
        resourceType: "Condition", subject: subj, asserter: subj,
        code: { coding: [{ system: SYS.icd10cm, code: "I10", display: "Essential (primary) hypertension" }], text: "High blood pressure" },
      },
      obs(L("8867-4"), "2026-01-01", { valueQuantity: q(72, "/min") }, {
        category: [VS],
        code: { coding: [{ system: SYS.loinc, code: "8867-4", display: "Heart rate" }], text: "Resting HR" },
      }),
    );
    const r = lift(b);
    expect(r.ok).toBe(true);
    expect(r.report.loses).toBe(false);
    expect(r.model!.symptoms).toEqual([{ date: "2026-01-01", value: { coding: [{ system: SYS.sct, code: "409668002", display: "Photophobia" }], text: "Light sensitivity" } }]);
    expect(r.model!.medications).toEqual([{ date: "2026-01-01", code: { coding: [{ system: SYS.rxnorm, code: "314076", display: "lisinopril 10 MG Oral Tablet" }], text: "Blood pressure pill" }, status: "taken" }]);
    expect(r.model!.conditions).toEqual([{ code: { coding: [{ system: SYS.icd10cm, code: "I10", display: "Essential (primary) hypertension" }], text: "High blood pressure" } }]);
    expect(vitalsOf(r)["8867-4"].code).toEqual({ coding: [{ system: SYS.loinc, code: "8867-4", display: "Heart rate" }], text: "Resting HR" });
    const esc = collectEscapeTexts(r.model!);
    expect(esc.displays.get("409668002")).toBe("Photophobia");
    expect(esc.texts.get("409668002")).toBe("Light sensitivity");
    expect(esc.displays.get(`${SYS.rxnorm}|314076`)).toBe("lisinopril 10 MG Oral Tablet");
    expect(esc.texts.get(`${SYS.rxnorm}|314076`)).toBe("Blood pressure pill");
    // strict round-trip
    const rt = lift(toBundle(r.model!), { strict: true });
    expect(rt.ok).toBe(true);
    expect(canon(rt.model!)).toBe(canon(r.model!));
  });

  test("text-only CodeableConcepts lift cleanly across all slots and round-trip strictly", () => {
    const b = B(
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
      obs([OBS.symptom.system, OBS.symptom.code], "2026-01-01", { valueCodeableConcept: { text: "Brain fog" } }),
      { resourceType: "MedicationStatement", status: "completed", subject: subj, effectiveDateTime: "2026-01-01", medicationCodeableConcept: { text: "Herbal tea" } },
      { resourceType: "Condition", subject: subj, asserter: subj, code: { text: "Seasonal allergies" } },
      { resourceType: "Procedure", status: "completed", subject: subj, performedDateTime: "2025-05", code: { text: "Acupuncture session" } },
      { resourceType: "Observation", status: "final", subject: subj, effectiveDateTime: "2026-01-01", code: { text: "Custom journal tag" }, valueCodeableConcept: { text: "Felt rested" } },
      { resourceType: "Observation", status: "final", subject: subj, effectivePeriod: { start: "2026-01-01", end: "2026-01-03" }, code: { text: "Travel" }, valueCodeableConcept: { text: "Jet lag" } },
      obs([OBS.bbt.system, OBS.bbt.code], "2026-01-01", { valueQuantity: q(36.72, "Cel") }, {
        component: [
          { code: { coding: [{ system: SYS.proposed, code: "reading-excluded" }] }, valueBoolean: true },
          { code: { coding: [{ system: SYS.proposed, code: "reading-exclusion-reason" }] }, valueCodeableConcept: { text: "Woke up twice" } },
        ],
      }),
    );
    const r = lift(b);
    expect(r.ok).toBe(true);
    expect(r.report.loses).toBe(false);
    expect(r.model!.symptoms).toEqual([{ date: "2026-01-01", value: { text: "Brain fog" } }]);
    expect(r.model!.medications).toEqual([{ date: "2026-01-01", code: { text: "Herbal tea" }, status: "taken" }]);
    expect(r.model!.conditions).toEqual([{ code: { text: "Seasonal allergies" } }]);
    expect(r.model!.procedures).toEqual([{ date: "2025-05", code: { text: "Acupuncture session" } }]);
    expect(r.model!.custom).toEqual([{ code: { text: "Custom journal tag" }, valueType: "coded", entries: [{ date: "2026-01-01", value: { text: "Felt rested" } }] }]);
    expect(r.model!.intervals).toEqual([{ code: { text: "Travel" }, value: { text: "Jet lag" }, start: "2026-01-01", end: "2026-01-03" }]);
    expect(r.model!.bbt!.entries[0]).toEqual({ date: "2026-01-01", value: 36.72, excluded: true, excludeReason: { text: "Woke up twice" } });
    const rt = lift(toBundle(r.model!), { strict: true });
    expect(rt.ok).toBe(true);
    expect(canon(rt.model!)).toBe(canon(r.model!));
  });

  test("text on built-in concepts is dropped (loss); text propagation across escape occurrences is spelling (lossless); conflict is loss", () => {
    // built-in symptom with text → text-dropped (loss)
    const builtInText = lift(B(
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
      obs([OBS.symptom.system, OBS.symptom.code], "2026-01-01", { valueCodeableConcept: { coding: [{ system: SYS.sct, code: "25064002" }], text: "Bad headache" } }),
    ));
    expect(builtInText.ok).toBe(true);
    expect(builtInText.model!.symptoms).toEqual([{ date: "2026-01-01", value: "headache" }]);
    expect(builtInText.report.byReason["text-dropped"]).toBe(1);
    expect(builtInText.report.loses).toBe(true);

    // escape text on one of two occurrences → propagated as spelling change (lossless, equivalent)
    const propBundle = B(
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
      obs([OBS.symptom.system, OBS.symptom.code], "2026-01-01", { valueCodeableConcept: { coding: [{ system: SYS.sct, code: "409668002", display: "Photophobia" }], text: "Bright light hurts" } }),
      obs([OBS.symptom.system, OBS.symptom.code], "2026-01-02", { valueCodeableConcept: { coding: [{ system: SYS.sct, code: "409668002", display: "Photophobia" }] } }),
    );
    const prop = lift(propBundle);
    expect(prop.ok).toBe(true);
    expect(prop.report.loses).toBe(false);
    expect(prop.report.byReason["label-added"]).toBe(1);
    expect(equivalentBundles(propBundle, toBundle(prop.model!)).equal).toBe(true);

    // conflicting escape texts → label-conflict (loss)
    const conflict = lift(B(
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
      obs([OBS.symptom.system, OBS.symptom.code], "2026-01-01", { valueCodeableConcept: { coding: [{ system: SYS.sct, code: "409668002" }], text: "Light sensitivity" } }),
      obs([OBS.symptom.system, OBS.symptom.code], "2026-01-02", { valueCodeableConcept: { coding: [{ system: SYS.sct, code: "409668002" }], text: "Glare pain" } }),
    ));
    expect(conflict.ok).toBe(true);
    expect(conflict.report.byReason["label-conflict"]).toBe(1);
    expect(conflict.report.loses).toBe(true);

    // unusable coding with valid text falls back to text-only with coding-dropped (loss)
    const fallback = lift(B(
      obs(BLEED, "2026-01-01", { valueBoolean: true }),
      obs([OBS.symptom.system, OBS.symptom.code], "2026-01-01", { valueCodeableConcept: { coding: [{ system: SYS.sct, code: "not-an-sctid" }], text: "Weird twinge" } }),
    ));
    expect(fallback.ok).toBe(true);
    expect(fallback.model!.symptoms).toEqual([{ date: "2026-01-01", value: { text: "Weird twinge" } }]);
    expect(fallback.report.byReason["coding-dropped"]).toBe(1);
    expect(fallback.report.loses).toBe(true);
  });
});
