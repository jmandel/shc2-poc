import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { BudgetStep } from "./budget.ts";
import { qrVersionForBytes } from "./transport.ts";
import { preview, bundleRecipe } from "./card-issuer.ts";
import { compileShape } from "./card-shape.ts";
import cgm from "../cards/cgm-agp.json";
import ecg from "../cards/ecg-strip.json";
import { pack } from "./card.ts";
import { encodeCodec, FHIR_GENERIC_CODEC_ID, runCodec } from "./host.ts";
import { sha256Sync } from "./sha256.ts";

import { BUDGET_STEPS as CGM_STEPS } from "../codecs/cgm-agp/budget.ts";
import type { CgmCardContents } from "../codecs/cgm-agp/types.ts";
import { buildCgmCardContents, extractReadings as extractCgmReadings } from "../codecs/cgm-agp/test-helpers.ts";

import { BUDGET_STEPS as IPS_STEPS } from "../codecs/ips-full/budget.ts";
import type {
  IpsFullModel,
  Shc2IpsBundle,
  Shc2IpsComposition,
  Shc2IpsCondition,
} from "../codecs/ips-full/types.ts";

import { BUDGET_STEPS as BP_STEPS } from "../codecs/bp-smbp/budget.ts";
import type {
  Shc2BpSmbpBundleEntry,
  Shc2BpSmbpCardContents,
  Shc2BpSmbpCodeableConcept,
  Shc2BpSmbpReading,
  Shc2BpSmbpReadingComponent,
} from "../codecs/bp-smbp/types.ts";

import { BUDGET_STEPS as EYE_STEPS } from "../codecs/eye-exam/budget.ts";
import type { Shc2EyeExamCardContents } from "../codecs/eye-exam/types.ts";

import { BUDGET_STEPS as ECG_STEPS } from "../codecs/ecg-strip/budget.ts";
import type {
  EcgStripBundleCard,
  EcgStripCardContents,
  Shc2EcgStripLeadObservation,
} from "../codecs/ecg-strip/types.ts";
import { buildEcgStripCard, periodMsFromSampleRate } from "../codecs/ecg-strip/test-helpers.ts";

import { BUDGET_STEPS as GROWTH_STEPS } from "../codecs/growth-chart/budget.ts";
import type {
  Shc2GrowthChartCardContents,
  Shc2GrowthChartObservation,
} from "../codecs/growth-chart/types.ts";

import { BUDGET_STEPS as GENERIC_STEPS } from "../codecs/fhir-generic/budget.ts";
import type { FhirBundle, FhirGenericInput } from "../codecs/fhir-generic/types.ts";

const ROOT = join(import.meta.dir, "..");

import { decodeLocalMerkle, encodeLocalMerkle } from "./merkle-local.ts";

function makeHashCardEncoder(codecName: string): (model: unknown) => Promise<Uint8Array> {
  const memo = new Map<string, Uint8Array>();
  return async (model: unknown) => {
    const key = JSON.stringify(model);
    const hit = memo.get(key);
    if (hit) return hit;
    const enc = await encodeLocalMerkle(model, codecName);
    memo.set(key, enc.cardRaw);
    return enc.cardRaw;
  };
}

async function encodeGenericPayloadWasm(model: FhirGenericInput): Promise<Uint8Array> {
  return (await encodeLocalMerkle(model, null)).bytes;
}

async function encodeGenericCardBytes(model: FhirGenericInput): Promise<Uint8Array> {
  return (await encodeLocalMerkle(model, null)).cardRaw;
}

function loadExample<T>(codecName: string, filename: string): T {
  return JSON.parse(readFileSync(join(ROOT, "codecs", codecName, "examples", filename), "utf8")) as T;
}

/**
 * Verifies universal step invariants (non-mutation, determinism, idempotency, honest receipts,
 * and valid real WASM encoding on every produced model).
 */
async function assertUniversalStepInvariants<M>(
  codecName: string,
  steps: readonly BudgetStep<M>[],
  model: M,
  encodeCard: (m: M) => Uint8Array | Promise<Uint8Array>,
): Promise<void> {
  const snapshot = JSON.stringify(model);

  // Individual pass
  for (const step of steps) {
    const r1 = step.apply(model);
    expect(JSON.stringify(model), `${codecName}/${step.id} mutated input`).toBe(snapshot);
    expect(typeof r1.receipt).toBe("string");
    expect(r1.receipt.length).toBeGreaterThan(0);

    // Determinism
    const r1Repeat = step.apply(model);
    expect(r1Repeat).toEqual(r1);

    // Idempotency
    const r2 = step.apply(r1.model);
    expect(r2.changed, `${codecName}/${step.id} is not idempotent`).toBe(false);
    expect(r2.model, `${codecName}/${step.id} changed model on 2nd apply`).toEqual(r1.model);

    // Real encoder must accept every produced model
    const encoded = await encodeCard(r1.model);
    expect(encoded.length).toBeGreaterThan(0);
  }

  // Cumulative pass
  let cur = model;
  for (const step of steps) {
    const before = JSON.stringify(cur);
    const res = step.apply(cur);
    expect(JSON.stringify(cur), `${codecName}/${step.id} mutated cumulative input`).toBe(before);
    const second = step.apply(res.model);
    expect(second.changed, `${codecName}/${step.id} cumulative apply not idempotent`).toBe(false);
    const encoded = await encodeCard(res.model);
    expect(encoded.length).toBeGreaterThan(0);
    cur = res.model;
  }
}


// Test the existing transform library on individual and cumulative inputs.
// This is an offline coverage check. Issuance never searches for a fit.
async function evaluateBudgetSteps<M>(source: M, steps: readonly BudgetStep<M>[], encode:(m:M)=>Promise<Uint8Array>) {
  const original={cardBytes:(await encode(source)).length};
  async function measure(plan:readonly BudgetStep<M>[]) {
    let model=source;
    const appliedStepIds=[];
    for(const step of plan) {
      const result=step.apply(model);
      if(result.changed)appliedStepIds.push(step.id);
      model=result.model;
    }
    const cardBytes=(await encode(model)).length;
    return {savedBytes:original.cardBytes-cardBytes,measurement:{cardBytes,model,appliedStepIds}};
  }
  const individual=[];
  for(const step of steps)individual.push(await measure([step]));
  return {original,individual, cumulative:[await measure(steps)]};
}

describe("codecs/cgm-agp/budget.ts", () => {
  const encodeCgm = makeHashCardEncoder("cgm-agp");

  test("universal invariants on real CGM examples", async () => {
    const libre14 = loadExample<CgmCardContents>("cgm-agp", "libre-14d.json");
    const t1d14 = loadExample<CgmCardContents>("cgm-agp", "t1d-variable-14d.json");
    const clinic3d = loadExample<CgmCardContents>("cgm-agp", "clinic-3d-compact.json");
    await assertUniversalStepInvariants("cgm-agp", CGM_STEPS, libre14, encodeCgm);
    await assertUniversalStepInvariants("cgm-agp", CGM_STEPS, t1d14, encodeCgm);
    await assertUniversalStepInvariants("cgm-agp", CGM_STEPS, clinic3d, encodeCgm);
  }, 180_000);


  test("an explicit 15 minute CGM selection fits V25", async () => {
    const source=loadExample<any>("cgm-agp", "libre-14d.json");
    const candidate=preview(source.bundle,compileShape(cgm),[bundleRecipe(CGM_STEPS.find(s=>s.id==="thin-15m-uniform")!)]);
    expect(candidate.assessment.match).toBe("strict");
    expect(candidate.issues).toEqual([]);
    expect(qrVersionForBytes((await encodeCgm(source)).length)).toBeGreaterThan(25);
    expect(qrVersionForBytes((await encodeCgm({...source,bundle:candidate.bundle})).length) ?? 41).toBeLessThanOrEqual(25);
  },180_000);
  test("[H1] thin-tir-exact-step3 precedes uniform 15m cadence; 0.00% TIR drift for quantization and accurate unweighted AGP for uniform 15m", () => {
    const tirIdx = CGM_STEPS.findIndex((s) => s.id === "thin-tir-exact-step3");
    const cadenceIdx = CGM_STEPS.findIndex((s) => s.id === "thin-15m-uniform");
    expect(tirIdx).toBeGreaterThanOrEqual(0);
    expect(cadenceIdx).toBeGreaterThan(tirIdx);

    const t1d14 = loadExample<CgmCardContents>("cgm-agp", "t1d-variable-14d.json");
    const origReadings = extractCgmReadings(t1d14);
    const step15m = CGM_STEPS[cadenceIdx]!;
    const res15m = step15m.apply(t1d14);
    expect(res15m.changed).toBe(true);
    const unifReadings = extractCgmReadings(res15m.model);
    expect(unifReadings.length).toBeLessThan(origReadings.length);

    // Uniform 15m cadence keeps unweighted AGP TIR/TBR/TAR percentages accurate within 1 pp
    const agpPcts = (readings: Array<{ mgdl: number }>) => {
      const n = readings.length;
      const tbr = (readings.filter((r) => r.mgdl < 70).length / n) * 100;
      const tir = (readings.filter((r) => r.mgdl >= 70 && r.mgdl <= 180).length / n) * 100;
      const tar = (readings.filter((r) => r.mgdl > 180).length / n) * 100;
      return { tbr, tir, tar };
    };
    const origPct = agpPcts(origReadings);
    const unifPct = agpPcts(unifReadings);
    expect(Math.abs(unifPct.tbr - origPct.tbr)).toBeLessThan(1.0);
    expect(Math.abs(unifPct.tir - origPct.tir)).toBeLessThan(1.0);
    expect(Math.abs(unifPct.tar - origPct.tar)).toBeLessThan(1.0);

    const stepTir = CGM_STEPS[tirIdx]!;
    const resTir = stepTir.apply(t1d14);
    expect(resTir.changed).toBe(true);
    const tirReadings = extractCgmReadings(resTir.model);

    const bucket = (g: number) => (g < 54 ? 0 : g < 70 ? 1 : g <= 180 ? 2 : g <= 250 ? 3 : 4);
    for (let i = 0; i < origReadings.length; i++) {
      const before = origReadings[i]!.mgdl;
      const after = tirReadings[i]!.mgdl;
      if (before < 90) {
        expect(after).toBe(before);
      }
      expect(bucket(after)).toBe(bucket(before));
    }
  });

  test("thin-14d-window trims > 14-day synthetic trace and stays valid", async () => {
    const clinic = loadExample<CgmCardContents>("cgm-agp", "clinic-3d-compact.json");
    const patEntry = clinic.bundle.entry.find((e) => e.resource.resourceType === "Patient");
    const pat = patEntry?.resource.resourceType === "Patient" ? patEntry.resource : undefined;
    // Build a 20-day trace at 1-hour spacing (481 readings)
    const startMs = Date.parse("2024-08-01T00:00:00-05:00");
    const readings = Array.from({ length: 20 * 24 + 1 }, (_, i) => {
      const d = new Date(startMs + i * 3600_000 - 5 * 3600_000);
      const iso = d.toISOString().slice(0, 19) + "-05:00";
      return { time: iso, mgdl: 100 + (i % 40) };
    });
    const trace20d: CgmCardContents = buildCgmCardContents({
      patient: pat
        ? {
            identifier: pat.identifier,
            name: pat.name,
            gender: pat.gender,
            birthDate: pat.birthDate,
          }
        : undefined,
      readings,
    });
    await assertUniversalStepInvariants("cgm-agp-20d", CGM_STEPS, trace20d, encodeCgm);

    const step14 = CGM_STEPS.find((s) => s.id === "thin-14d-window")!;
    const res = step14.apply(trace20d);
    expect(res.changed).toBe(true);
    expect(extractCgmReadings(res.model).length).toBeLessThan(extractCgmReadings(trace20d).length);
  }, 180_000);
});

describe("codecs/ips-full/budget.ts", () => {
  const encodeIps = makeHashCardEncoder("ips-full");

  function getIpsProblems(model: IpsFullModel): Shc2IpsCondition[] {
    if (!("bundle" in model) || !model.bundle) return [];
    return model.bundle.entry
      .filter((e): e is { fullUrl: string; resource: Shc2IpsCondition } => e.resource.resourceType === "Condition")
      .map((e) => e.resource);
  }

  function withIpsProblems(
    base: IpsFullModel,
    problems: Array<Omit<Shc2IpsCondition, "resourceType" | "id" | "category" | "subject">>,
  ): IpsFullModel {
    const next = structuredClone(base);
    if (!("bundle" in next) || !next.bundle) throw new Error("Expected IPS bundle");
    const bundle: Shc2IpsBundle = next.bundle;
    delete bundle.identifier;
    const comp = bundle.entry[0]!.resource as Shc2IpsComposition;
    const problemSec = comp.section.find((s) => s.code.coding?.some((c) => c.code === "11450-4"))!;
    // Remove existing Conditions
    bundle.entry = bundle.entry.filter((e) => e.resource.resourceType !== "Condition");
    const newRefs: Array<{ reference: string }> = [];
    let nextId = 500;
    for (const p of problems) {
      const id = String(nextId++);
      const fullUrl = `resource:${id}`;
      const cond: Shc2IpsCondition = {
        resourceType: "Condition",
        id,
        category: [
          {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/condition-category",
                code: "problem-list-item",
                display: "Problem List Item",
              },
            ],
          },
        ],
        subject: { reference: "resource:1" },
        ...p,
      };
      bundle.entry.push({ fullUrl, resource: cond });
      newRefs.push({ reference: fullUrl });
    }
    delete problemSec.emptyReason;
    problemSec.entry = newRefs;
    return next;
  }

  test("universal invariants on epatient-dave, ed-trauma-transfer, and shlink-only", async () => {
    const dave = loadExample<IpsFullModel>("ips-full", "epatient-dave.json");
    const trauma = loadExample<IpsFullModel>("ips-full", "ed-trauma-transfer.json");
    const shlinkOnly = loadExample<IpsFullModel>("ips-full", "shlink-only-compact.json");
    await assertUniversalStepInvariants("ips-full", IPS_STEPS, dave, encodeIps);
    // Filtering all medication history cannot establish "no known medications".
    const active = IPS_STEPS.find(step => step.id === "keep-active-medications-only")!;
    expect(() => active.apply(trauma)).toThrow("Cannot empty a mandatory IPS section");
    await assertUniversalStepInvariants("ips-full", IPS_STEPS.filter(step => step !== active), trauma, encodeIps);
    await assertUniversalStepInvariants("ips-full", IPS_STEPS, shlinkOnly, encodeIps);
  }, 180_000);

  test("epatient-dave stays valid and shrinks cleanly through BUDGET_STEPS", async () => {
    const dave = loadExample<IpsFullModel>("ips-full", "epatient-dave.json");
    const evalRes = await evaluateBudgetSteps(dave, IPS_STEPS, encodeIps);
    const finalCum = evalRes.cumulative[evalRes.cumulative.length - 1]!;
    expect(finalCum.savedBytes).toBeGreaterThan(0);
    expect(finalCum.measurement.cardBytes).toBeLessThan(evalRes.original.cardBytes);
    expect(finalCum.measurement.appliedStepIds).toContain("drop-medication-notes");
    expect(finalCum.measurement.appliedStepIds).toContain("keep-active-problems-only");
  }, 180_000);

  test("drop-redundant-notes-and-custom-displays drops exact duplicate text while preserving distinct clinician text", async () => {
    const base = loadExample<IpsFullModel>("ips-full", "hybrid-ips-with-shlink.json");
    const augmented = withIpsProblems(base, [
      {
        code: {
          coding: [{ system: "http://snomed.info/sct", code: "44054006", display: "Diabetes mellitus type 2" }],
          text: "diabetes mellitus type 2", // exact case-insensitive duplicate -> drop
        },
        clinicalStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
        },
      },
      {
        code: {
          coding: [{ system: "http://snomed.info/sct", code: "38341003", display: "Hypertensive disorder" }],
          text: "Uncontrolled essential hypertension", // distinct wording -> preserve
        },
        clinicalStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
        },
      },
    ]);
    await assertUniversalStepInvariants("ips-full-dup", IPS_STEPS, augmented, encodeIps);

    const step = IPS_STEPS.find((s) => s.id === "drop-redundant-notes-and-custom-displays")!;
    const res = step.apply(augmented);
    expect(res.changed).toBe(true);
    const problems = getIpsProblems(res.model);
    expect(problems[0]!.code.text).toBeUndefined();
    expect(problems[1]!.code.text).toBe("Uncontrolled essential hypertension");
  }, 180_000);

  test("[H7] keep-active-problems-only excludes refuted (and legacy entered-in-error) problems even when clinicalStatus is omitted", async () => {
    const base = loadExample<IpsFullModel>("ips-full", "hybrid-ips-with-shlink.json");
    const augmented = withIpsProblems(base, [
      {
        code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
        clinicalStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
        },
        verificationStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
        },
      },
      {
        // Refuted diagnosis with omitted clinicalStatus
        code: { coding: [{ system: "http://snomed.info/sct", code: "195967001" }] },
        verificationStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "refuted" }],
        },
      },
      {
        // Resolved diagnosis with abatementDateTime
        code: { coding: [{ system: "http://snomed.info/sct", code: "38341003" }] },
        clinicalStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "resolved" }],
        },
        abatementDateTime: "2024-06-01",
      },
      {
        // Confirmed problem with omitted clinicalStatus -> retained
        code: { coding: [{ system: "http://snomed.info/sct", code: "73211009" }] },
        verificationStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
        },
      },
    ]);
    await assertUniversalStepInvariants("ips-full-ver-status", IPS_STEPS, augmented, encodeIps);

    const step = IPS_STEPS.find((s) => s.id === "keep-active-problems-only")!;
    const res = step.apply(augmented);
    expect(res.changed).toBe(true);
    expect(getIpsProblems(res.model).map((p) => p.code.coding![0]!.code)).toEqual(["44054006", "73211009"]);

    // Defensive guard: even if an unvalidated caller passes legacy verificationStatus: "entered-in-error", keep-active-problems-only still strips it
    const withLegacyEie = withIpsProblems(base, [
      {
        code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
        clinicalStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
        },
        verificationStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
        },
      },
      {
        code: { coding: [{ system: "http://snomed.info/sct", code: "195967001" }] },
        verificationStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "refuted" }],
        },
      },
      {
        code: { coding: [{ system: "http://snomed.info/sct", code: "38341003" }] },
        clinicalStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "resolved" }],
        },
        abatementDateTime: "2024-06-01",
      },
      {
        code: { coding: [{ system: "http://snomed.info/sct", code: "73211009" }] },
        verificationStatus: {
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
        },
      },
      {
        code: { coding: [{ system: "http://snomed.info/sct", code: "59621000" }] },
        verificationStatus: {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
              code: "entered-in-error" as any,
            },
          ],
        },
      },
    ]);
    const resEie = step.apply(withLegacyEie);
    expect(getIpsProblems(resEie.model).map((p) => p.code.coding![0]!.code)).toEqual(["44054006", "73211009"]);
  }, 180_000);
});

describe("codecs/bp-smbp/budget.ts", () => {
  const encodeBp = makeHashCardEncoder("bp-smbp");

  const SITTING_POSTURE: Shc2BpSmbpCodeableConcept = {
    coding: [{ system: "http://snomed.info/sct", code: "33586001", display: "Sitting position" }],
  };
  const STANDING_POSTURE: Shc2BpSmbpCodeableConcept = {
    coding: [{ system: "http://snomed.info/sct", code: "10904000", display: "Orthostatic body position" }],
  };

  function buildBpCard(
    base: Shc2BpSmbpCardContents,
    readings: Array<{
      time: string;
      systolicMmHg: number;
      diastolicMmHg: number;
      posture?: Shc2BpSmbpCodeableConcept;
      irregularPulse?: true;
    }>,
  ): Shc2BpSmbpCardContents {
    const next = structuredClone(base);
    const patientEntry = next.bundle.entry.find((e) => e.resource.resourceType === "Patient")!;
    const newEntries: Shc2BpSmbpBundleEntry[] = [patientEntry];
    for (let i = 0; i < readings.length; i++) {
      const r = readings[i]!;
      const component: Shc2BpSmbpReadingComponent[] = [
        {
          code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
          valueQuantity: { value: r.systolicMmHg, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
        },
        {
          code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
          valueQuantity: { value: r.diastolicMmHg, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
        },
        {
          code: {
            coding: [{ system: "http://loinc.org", code: "8361-8", display: "Bdy position with respect to gravity" }],
          },
          valueCodeableConcept: r.posture ?? SITTING_POSTURE,
        },
      ];
      if (r.irregularPulse) {
        component.push({
          code: {
            coding: [
              {
                system: "https://lab.smarthealth.cards/CodeSystem/bp-smbp",
                code: "irregular-pulse",
                display: "Irregular pulse detected",
              },
            ],
          },
          valueBoolean: true,
        });
      }
      const obs: Shc2BpSmbpReading = {
        resourceType: "Observation",
        id: String(i + 1),
        meta: { profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading"] },
        status: "final",
        category: [
          {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/observation-category",
                code: "vital-signs",
                display: "Vital Signs",
              },
            ],
          },
        ],
        code: {
          coding: [
            {
              system: "http://loinc.org",
              code: "85354-9",
              display: "Blood pressure panel with all children optional",
            },
          ],
        },
        subject: { reference: patientEntry.fullUrl },
        effectiveDateTime: r.time,
        issued: r.time,
        performer: [{ reference: patientEntry.fullUrl }],
        component,
      };
      newEntries.push({ fullUrl: `resource:${i + 1}`, resource: obs });
    }
    next.bundle.entry = newEntries;
    return next;
  }

  function extractBpReadings(card: Shc2BpSmbpCardContents): Shc2BpSmbpReading[] {
    return card.bundle.entry
      .filter(
        (e): e is Shc2BpSmbpBundleEntry & { resource: Shc2BpSmbpReading } =>
          e.resource.resourceType === "Observation" &&
          e.resource.code.coding?.some((c) => c.system === "http://loinc.org" && c.code === "85354-9") === true,
      )
      .map((e) => e.resource);
  }

  function getBpSystolic(r: Shc2BpSmbpReading): number {
    for (const c of r.component) {
      if ("valueQuantity" in c && c.code.coding?.some((x) => x.code === "8480-6")) {
        return c.valueQuantity.value;
      }
    }
    throw new Error("Missing systolic component");
  }

  function isBpIrregularPulse(r: Shc2BpSmbpReading): boolean {
    return r.component.some(
      (c) => "valueBoolean" in c && c.code.coding?.some((x) => x.code === "irregular-pulse") && c.valueBoolean === true,
    );
  }

  test("universal invariants and real savings on stage2-90d and synthetic duplicate AM/PM readings", async () => {
    const stage2 = loadExample<Shc2BpSmbpCardContents>("bp-smbp", "stage2-90d.json");
    await assertUniversalStepInvariants("bp-smbp", BP_STEPS, stage2, encodeBp);

    const evalRes = await evaluateBudgetSteps(stage2, BP_STEPS, encodeBp);
    const last = evalRes.cumulative[evalRes.cumulative.length - 1]!;
    expect(last.savedBytes).toBeGreaterThan(0);
    expect(last.measurement.appliedStepIds).toEqual(["drop-reading-notes", "keep-last-30d", "keep-last-14d"]);

    // Synthetic duplicate sitting AM/PM + standing orthostatic reading
    const dupLog = buildBpCard(loadExample<Shc2BpSmbpCardContents>("bp-smbp", "minimal-7d.json"), [
      { time: "2026-04-01T07:10:00-05:00", systolicMmHg: 132, diastolicMmHg: 82 },
      { time: "2026-04-01T07:15:00-05:00", systolicMmHg: 141, diastolicMmHg: 86 },
      { time: "2026-04-01T07:20:00-05:00", systolicMmHg: 120, diastolicMmHg: 76, posture: STANDING_POSTURE },
      { time: "2026-04-01T19:00:00-05:00", systolicMmHg: 138, diastolicMmHg: 84 },
      { time: "2026-04-01T19:05:00-05:00", systolicMmHg: 130, diastolicMmHg: 80 },
    ]);
    await assertUniversalStepInvariants("bp-smbp-dup", BP_STEPS, dupLog, encodeBp);
    const collapseStep = BP_STEPS.find((s) => s.id === "keep-one-am-pm-per-day")!;
    expect(collapseStep.clinicalRisk).toBe("moderate");
    expect(collapseStep.description.toLowerCase()).toContain("bias");
    const collapsed = collapseStep.apply(dupLog);
    expect(collapsed.changed).toBe(true);
    expect(extractBpReadings(collapsed.model).map(getBpSystolic)).toEqual([141, 120, 138]);
  }, 180_000);

  test("[M2] keep-one-am-pm-per-day never discards readings with irregularPulse: true", async () => {
    const dupWithAfib = buildBpCard(loadExample<Shc2BpSmbpCardContents>("bp-smbp", "minimal-7d.json"), [
      { time: "2026-04-01T07:10:00-05:00", systolicMmHg: 126, diastolicMmHg: 78, irregularPulse: true },
      { time: "2026-04-01T07:15:00-05:00", systolicMmHg: 142, diastolicMmHg: 86 },
      { time: "2026-04-01T07:20:00-05:00", systolicMmHg: 134, diastolicMmHg: 82 },
      { time: "2026-04-01T19:00:00-05:00", systolicMmHg: 148, diastolicMmHg: 88, irregularPulse: true },
      { time: "2026-04-01T19:05:00-05:00", systolicMmHg: 136, diastolicMmHg: 84 },
    ]);
    await assertUniversalStepInvariants("bp-smbp-afib", BP_STEPS, dupWithAfib, encodeBp);
    const collapseStep = BP_STEPS.find((s) => s.id === "keep-one-am-pm-per-day")!;
    const collapsed = collapseStep.apply(dupWithAfib);
    expect(collapsed.changed).toBe(true);
    const keptReadings = extractBpReadings(collapsed.model);
    // 134 (lower non-irregular AM reading) dropped; both irregularPulse readings preserved!
    expect(keptReadings.map(getBpSystolic)).toEqual([126, 142, 148, 136]);
    expect(keptReadings.filter(isBpIrregularPulse)).toHaveLength(2);
  }, 180_000);
});

describe("codecs/eye-exam/budget.ts", () => {
  const encodeEye = makeHashCardEncoder("eye-exam");
  const getVisitTimestamps = (card: Shc2EyeExamCardContents): string[] => {
    const seen = new Set<string>();
    for (const e of card.bundle.entry) {
      const r = e.resource;
      if (r.resourceType === "Observation" && typeof r.effectiveDateTime === "string" && r.bodySite !== undefined) {
        seen.add(r.effectiveDateTime);
      }
    }
    return [...seen];
  };
  const countPrescriptions = (card: Shc2EyeExamCardContents): number =>
    card.bundle.entry.filter((e) => e.resource.resourceType === "VisionPrescription").length;

  test("universal invariants and real savings on poag-glaucoma-3yr and glasses-and-contacts-rx", async () => {
    const poag = loadExample<Shc2EyeExamCardContents>("eye-exam", "poag-glaucoma-3yr.json");
    const rxOnly = loadExample<Shc2EyeExamCardContents>("eye-exam", "glasses-and-contacts-rx.json");
    await assertUniversalStepInvariants("eye-exam", EYE_STEPS, poag, encodeEye);
    await assertUniversalStepInvariants("eye-exam", EYE_STEPS, rxOnly, encodeEye);

    const evalRes = await evaluateBudgetSteps(poag, EYE_STEPS, encodeEye);
    const last = evalRes.cumulative[evalRes.cumulative.length - 1]!;
    expect(last.savedBytes).toBeGreaterThan(0);
    expect(getVisitTimestamps(last.measurement.model)).toHaveLength(1);

    const rxLatest = EYE_STEPS.find((s) => s.id === "keep-latest-visit-and-rx")!.apply(rxOnly);
    expect(rxLatest.changed).toBe(true);
    expect(countPrescriptions(rxLatest.model)).toBe(1);
    expect((await encodeEye(rxLatest.model)).length).toBeGreaterThan(0);
  });

  test("[L3] unsorted eye-exam draft visits are sorted chronologically before slicing last 3 or latest", () => {
    const poag = loadExample<Shc2EyeExamCardContents>("eye-exam", "poag-glaucoma-3yr.json");
    const unsorted = structuredClone(poag);
    const nonVisit = unsorted.bundle.entry.filter(
      (e) => !(e.resource.resourceType === "Observation" && typeof e.resource.effectiveDateTime === "string" && e.resource.bodySite !== undefined),
    );
    const visitObs = unsorted.bundle.entry
      .filter(
        (e) => e.resource.resourceType === "Observation" && typeof e.resource.effectiveDateTime === "string" && e.resource.bodySite !== undefined,
      )
      .reverse();
    unsorted.bundle.entry = [...nonVisit, ...visitObs];
    const expectedChron = getVisitTimestamps(poag).sort();

    const last3 = EYE_STEPS.find((s) => s.id === "keep-last-3-visits")!.apply(unsorted);
    expect(last3.changed).toBe(true);
    expect(getVisitTimestamps(last3.model).sort()).toEqual(expectedChron.slice(-3));

    const latest = EYE_STEPS.find((s) => s.id === "keep-latest-visit-and-rx")!.apply(unsorted);
    expect(latest.changed).toBe(true);
    expect(getVisitTimestamps(latest.model)).toEqual(expectedChron.slice(-1));
  });
});

describe("codecs/ecg-strip/budget.ts", () => {
  const encodeEcg = makeHashCardEncoder("ecg-strip");
  const getPrimaryLead = (card: EcgStripCardContents): Shc2EcgStripLeadObservation => {
    const bundle = (card as EcgStripBundleCard).bundle;
    return bundle.entry.find(
      (e) =>
        e.resource.resourceType === "Observation" &&
        !("meta" in e.resource && e.resource.meta && "tag" in e.resource.meta && Array.isArray(e.resource.meta.tag) && e.resource.meta.tag.some((t) => t.code === "codec-derived")),
    )!.resource as Shc2EcgStripLeadObservation;
  };
  const getSamples = (obs: Shc2EcgStripLeadObservation): number[] =>
    obs.valueSampledData.data.trim().split(/\s+/).map(Number);

  test("universal invariants on afib, nsr, and 500 Hz synthetic strip", async () => {
    const afib = loadExample<EcgStripBundleCard>("ecg-strip", "afib.json");
    const nsr = loadExample<EcgStripBundleCard>("ecg-strip", "nsr.json");
    await assertUniversalStepInvariants("ecg-strip", ECG_STEPS, afib, encodeEcg);
    await assertUniversalStepInvariants("ecg-strip", ECG_STEPS, nsr, encodeEcg);

    const afibLead = getPrimaryLead(afib);
    // Verify 500 Hz strip splits cleanly into 500 -> 250 Hz and 250 -> 125 Hz 2x anti-aliased steps
    const strip500 = buildEcgStripCard({
      recordedAt: afibLead.effectiveDateTime,
      sampleRateHz: 500,
      microvoltsPerUnit: 5,
      leads: [{ lead: "MLII", samples: getSamples(afibLead).slice(0, 1000) }],
    });
    await assertUniversalStepInvariants("ecg-strip-500hz", ECG_STEPS, strip500, encodeEcg);
    const ds250 = ECG_STEPS.find((s) => s.id === "downsample-to-250hz")!.apply(strip500);
    expect(ds250.changed).toBe(true);
    expect(getPrimaryLead(ds250.model).valueSampledData.period).toBe(periodMsFromSampleRate(250));

    const ds125 = ECG_STEPS.find((s) => s.id === "downsample-half-rate")!.apply(ds250.model);
    expect(ds125.changed).toBe(true);
    expect(getPrimaryLead(ds125.model).valueSampledData.period).toBe(periodMsFromSampleRate(125));
  }, 180_000);

  test("[H3] ECG anti-aliasing filter attenuates Nyquist noise, preserves DC, and guards odd sample rates", async () => {
    const nsr = loadExample<EcgStripBundleCard>("ecg-strip", "nsr.json");
    const nsrLead = getPrimaryLead(nsr);

    // Nyquist oscillation (+100, -100, ...) would alias to constant +100 under naive point-dropping,
    // but [1, 2, 1]/4 triangular pre-filter attenuates interior samples to 0!
    const nyquistStrip = buildEcgStripCard({
      recordedAt: nsrLead.effectiveDateTime,
      sampleRateHz: 500,
      microvoltsPerUnit: 5,
      leads: [
        {
          lead: "MLII",
          samples: Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 100 : -100)),
        },
      ],
    });
    const filtered = ECG_STEPS.find((s) => s.id === "downsample-to-250hz")!.apply(nyquistStrip);
    expect(filtered.changed).toBe(true);
    const outSamples = getSamples(getPrimaryLead(filtered.model));
    // Interior samples (indices 1..end-1) are exactly 0 instead of aliased +100
    expect(outSamples.slice(1, -1)).toEqual(Array(outSamples.length - 2).fill(0));

    // DC signal is preserved exactly
    const dcStrip = buildEcgStripCard({
      recordedAt: nsrLead.effectiveDateTime,
      sampleRateHz: 500,
      microvoltsPerUnit: 5,
      leads: [{ lead: "MLII", samples: Array(20).fill(42) }],
    });
    const dcOut = ECG_STEPS.find((s) => s.id === "downsample-to-250hz")!.apply(dcStrip);
    expect(getSamples(getPrimaryLead(dcOut.model))).toEqual(Array(10).fill(42));

    // Odd sample rate (333 Hz) is strictly guarded so timing/QTc never suffers rounding drift
    const oddStrip = buildEcgStripCard({
      recordedAt: nsrLead.effectiveDateTime,
      sampleRateHz: 333,
      microvoltsPerUnit: 5,
      leads: [{ lead: "MLII", samples: getSamples(nsrLead).slice(0, 333) }],
    });
    await assertUniversalStepInvariants("ecg-strip-odd333", ECG_STEPS, oddStrip, encodeEcg);
    const oddStep1 = ECG_STEPS.find((s) => s.id === "downsample-to-250hz")!.apply(oddStrip);
    const oddStep2 = ECG_STEPS.find((s) => s.id === "downsample-half-rate")!.apply(oddStrip);
    expect(oddStep1.changed).toBe(false);
    expect(oddStep2.changed).toBe(false);
    expect(getPrimaryLead(oddStep1.model).valueSampledData.period).toBe(periodMsFromSampleRate(333));
    expect(getPrimaryLead(oddStep2.model).valueSampledData.period).toBe(periodMsFromSampleRate(333));
  }, 180_000);


  test("an explicit ECG selection fits V25", async () => {
    const source=loadExample<any>("ecg-strip", "afib.json");
    const candidate=preview(source.bundle,compileShape(ecg),[bundleRecipe(ECG_STEPS.find(s=>s.id==="downsample-half-rate")!)]);
    expect(candidate.assessment.match).toBe("strict");
    expect(candidate.issues).toEqual([]);
    expect(qrVersionForBytes((await encodeEcg(source)).length)).toBeGreaterThan(25);
    expect(qrVersionForBytes((await encodeEcg({...source,bundle:candidate.bundle})).length) ?? 41).toBeLessThanOrEqual(25);
  },180_000);
});

describe("codecs/growth-chart/budget.ts", () => {
  const encodeGrowth = makeHashCardEncoder("growth-chart");
  const DIRECT_CODES = new Set(["8302-2", "29463-7", "9843-4", "85151-9"]);
  const getVisitDates = (card: Shc2GrowthChartCardContents): string[] => {
    const dates = new Set<string>();
    for (const e of card.bundle.entry) {
      if (e.resource.resourceType !== "Observation") continue;
      const obs = e.resource as Shc2GrowthChartObservation;
      const codes = (obs.code.coding ?? []).map((c) => c.code);
      if (typeof obs.effectiveDateTime === "string" && codes.some((c) => DIRECT_CODES.has(c))) {
        dates.add(obs.effectiveDateTime);
      }
    }
    return [...dates].sort();
  };

  test("universal invariants and savings on full-childhood-0-to-18y and preterm-catchup-0-to-3y", async () => {
    const full18 = loadExample<Shc2GrowthChartCardContents>("growth-chart", "full-childhood-0-to-18y.json");
    const preterm = loadExample<Shc2GrowthChartCardContents>("growth-chart", "preterm-catchup-0-to-3y.json");
    await assertUniversalStepInvariants("growth-chart", GROWTH_STEPS, full18, encodeGrowth);
    await assertUniversalStepInvariants("growth-chart", GROWTH_STEPS, preterm, encodeGrowth);

    const origDates = getVisitDates(full18);
    const eval18 = await evaluateBudgetSteps(full18, GROWTH_STEPS, encodeGrowth);
    const last18 = eval18.cumulative[eval18.cumulative.length - 1]!;
    const keptDates = getVisitDates(last18.measurement.model);
    expect(last18.savedBytes).toBeGreaterThan(0);
    expect(keptDates.length).toBeLessThan(origDates.length);
    // Preserves first visit and last 6 visits
    expect(keptDates[0]).toBe(origDates[0]);
    expect(keptDates.slice(-6)).toEqual(origDates.slice(-6));

    const evalPre = await evaluateBudgetSteps(preterm, GROWTH_STEPS, encodeGrowth);
    expect(evalPre.individual[0]!.savedBytes).toBeGreaterThan(0);
  });

  test("[L3] unsorted growth-chart bundle entries are sorted chronologically before keeping key checkpoints", () => {
    const full18 = loadExample<Shc2GrowthChartCardContents>("growth-chart", "full-childhood-0-to-18y.json");
    const origDates = getVisitDates(full18);
    const unsorted = structuredClone(full18);
    unsorted.bundle.entry = [...unsorted.bundle.entry].reverse();
    const res = GROWTH_STEPS.find((s) => s.id === "keep-key-age-checkpoints")!.apply(unsorted);
    expect(res.changed).toBe(true);
    const keptDates = getVisitDates(res.model);
    expect(keptDates[0]).toBe(origDates[0]);
    expect(keptDates.slice(-6)).toEqual(origDates.slice(-6));
  });

  test("keep-key-age-checkpoints drops a derived BMI exactly when a measurement it derives from is dropped", () => {
    const full18 = loadExample<Shc2GrowthChartCardContents>("growth-chart", "full-childhood-0-to-18y.json");
    const isBmi = (r: { code?: { coding?: { code: string }[] } }) =>
      (r.code?.coding ?? []).some((c) => c.code === "39156-5");
    const res = GROWTH_STEPS.find((s) => s.id === "keep-key-age-checkpoints")!.apply(full18);
    expect(res.changed).toBe(true);

    const keptUrls = new Set(res.model.bundle.entry.map((e) => e.fullUrl));
    const expectedBmis = full18.bundle.entry.filter(
      (e) =>
        e.resource.resourceType === "Observation" &&
        isBmi(e.resource) &&
        (e.resource.derivedFrom ?? []).every((r) =>
          res.model.bundle.entry.some((k) => k.fullUrl === r.reference),
        ),
    );
    const keptBmis = res.model.bundle.entry.filter((e) => e.resource.resourceType === "Observation" && isBmi(e.resource));
    expect(keptBmis.map((e) => e.fullUrl)).toEqual(expectedBmis.map((e) => e.fullUrl));
    expect(keptBmis.length).toBeGreaterThan(0);
    for (const e of res.model.bundle.entry) {
      if (e.resource.resourceType !== "Observation") continue;
      for (const r of e.resource.derivedFrom ?? []) expect(keptUrls.has(r.reference)).toBe(true);
    }
    expect(res.receipt).toMatch(/derived BMI Observation\(s\) computed from them/);
  });
});

describe("codecs/fhir-generic/budget.ts", () => {
  test("universal invariants on real fhir-generic examples", async () => {
    const imm = loadExample<FhirGenericInput>("fhir-generic", "immunization-4doses.json");
    const ips = loadExample<FhirGenericInput>("fhir-generic", "ips-with-urls.json");
    const shlinkOnly = loadExample<FhirGenericInput>("fhir-generic", "shlink-only.json");
    await assertUniversalStepInvariants("fhir-generic", GENERIC_STEPS, imm, encodeGenericCardBytes);
    await assertUniversalStepInvariants("fhir-generic", GENERIC_STEPS, ips, encodeGenericCardBytes);
    await assertUniversalStepInvariants("fhir-generic", GENERIC_STEPS, shlinkOnly, encodeGenericCardBytes);
  }, 180_000);

  test("strip-generated-narratives drops status:'generated' and 'extensions' while strictly preserving status:'additional'; strip-server-meta preserves profile/tag/security", async () => {
    const bundle: FhirBundle = {
      resourceType: "Bundle",
      type: "document",
      meta: {
        versionId: "42",
        lastUpdated: "2026-04-01T12:00:00Z",
        source: "https://ehr.example.org/fhir",
        profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
        tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED" }],
        security: [{ system: "http://terminology.hl7.org/CodeSystem/v3-Confidentiality", code: "R" }],
      },
      entry: [
        {
          fullUrl: "resource:0",
          resource: {
            resourceType: "Composition",
            id: "0",
            status: "final",
            type: { text: "Patient summary" },
            date: "2026-04-01T12:00:00Z",
            title: "IPS",
            meta: { versionId: "7", lastUpdated: "2026-04-01T12:00:00Z" },
            text: { status: "generated", div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Auto summary</div>" },
            section: [
              {
                title: "Problems",
                text: { status: "generated", div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Generated list</div>" },
                section: [
                  {
                    title: "Clinician Addendum",
                    text: {
                      status: "additional",
                      div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Critical uncoded clinical note</div>",
                    },
                  },
                ],
              },
              {
                title: "Extensions Narrative",
                text: {
                  status: "extensions",
                  div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Extension-derived narrative</div>",
                },
              },
            ],
          },
        },
        {
          fullUrl: "resource:1",
          resource: {
            resourceType: "Patient",
            id: "1",
            meta: { source: "urn:source:ehr", profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Patient-uv-ips"] },
            text: { status: "additional", div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Patient additional note</div>" },
            contained: [
              {
                resourceType: "Organization",
                id: "org1",
                meta: { versionId: "1" },
                text: { status: "generated", div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Generated org</div>" },
                name: "Clinic",
              },
            ],
            name: [{ family: "Example", given: ["Ada"] }],
          },
        },
      ],
    };

    const richInput: FhirGenericInput = { bundle };
    await assertUniversalStepInvariants("fhir-generic-rich", GENERIC_STEPS, richInput, encodeGenericCardBytes);

    const evalRes = await evaluateBudgetSteps(richInput, GENERIC_STEPS, encodeGenericCardBytes);
    expect(evalRes.individual[0]!.savedBytes).toBeGreaterThan(0);
    expect(evalRes.individual[1]!.savedBytes).toBeGreaterThan(0);

    const finalInput = evalRes.cumulative.at(-1)!.measurement.model as FhirGenericInput;
    const finalBundle = finalInput.bundle as FhirBundle;
    const comp = finalBundle.entry[0]!.resource as any;
    const pat = finalBundle.entry[1]!.resource as any;

    // Auto-generated narratives (`generated` and `extensions`) stripped
    expect(comp.text).toBeUndefined();
    expect(comp.section[0].text).toBeUndefined();
    expect(comp.section[1].text).toBeUndefined();
    expect(pat.contained[0].text).toBeUndefined();

    // Non-generated narratives (`additional`) and CodeableConcept.text strictly preserved
    expect(comp.type.text).toBe("Patient summary");
    expect(comp.section[0].section[0].text.status).toBe("additional");
    expect(pat.text.status).toBe("additional");

    // Server meta stripped; profile/tag/security preserved; empty meta objects removed
    expect(finalBundle.meta).toEqual({
      profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
      tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED" }],
      security: [{ system: "http://terminology.hl7.org/CodeSystem/v3-Confidentiality", code: "R" }],
    });
    expect(comp.meta).toBeUndefined();
    expect(pat.meta).toEqual({ profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Patient-uv-ips"] });
    expect(pat.contained[0].meta).toBeUndefined();

    // Real shc2-merkle-decode.wasm decode succeeds on encoded narrowed bundle
    const wire = await encodeGenericPayloadWasm(finalInput);
    const decoded = await decodeLocalMerkle(wire);
    expect(decoded.bundle?.resourceType).toBe("Bundle");
  }, 180_000);
});
