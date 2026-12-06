import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  BUDGET_LOSS_RANK,
  evaluateBudgetSteps,
  fitToBudget,
  measureCardQrVersion,
  type BudgetStep,
} from "./budget.ts";
import { pack } from "./card.ts";
import { runCodec } from "./host.ts";
import { sha256Sync } from "./sha256.ts";

import { BUDGET_STEPS as CGM_STEPS } from "../codecs/cgm-agp/budget.ts";
import type { CgmRecord } from "../codecs/cgm-agp/model.d.ts";

import { BUDGET_STEPS as IPS_STEPS } from "../codecs/ips-full/budget.ts";
import type { IpsClinicalModel, IpsFullModel } from "../codecs/ips-full/model.d.ts";

import { BUDGET_STEPS as BP_STEPS } from "../codecs/bp-smbp/budget.ts";
import type { BpSmbpRecord } from "../codecs/bp-smbp/model.d.ts";

import { BUDGET_STEPS as EYE_STEPS } from "../codecs/eye-exam/budget.ts";
import type { EyeExamRecord } from "../codecs/eye-exam/model.d.ts";

import { BUDGET_STEPS as ECG_STEPS } from "../codecs/ecg-strip/budget.ts";
import type { EcgStrip, EcgStripInput } from "../codecs/ecg-strip/model.d.ts";

import { BUDGET_STEPS as GROWTH_STEPS } from "../codecs/growth-chart/budget.ts";
import type { GrowthChart } from "../codecs/growth-chart/model.d.ts";

import { BUDGET_STEPS as PEDIGREE_STEPS } from "../codecs/genetic-pedigree/budget.ts";
import type { GeneticPedigree } from "../codecs/genetic-pedigree/model.d.ts";

import { BUDGET_STEPS as ONC_STEPS } from "../codecs/oncology-mcode/budget.ts";
import type { OncologySummary } from "../codecs/oncology-mcode/model.d.ts";

import { BUDGET_STEPS as GENERIC_STEPS } from "../codecs/fhir-generic/budget.ts";
import { encodeGenericPayload } from "../codecs/fhir-generic/encode.ts";
import type { FhirBundle, FhirGenericInput } from "../codecs/fhir-generic/model.d.ts";

const ROOT = join(import.meta.dir, "..");
const utf8 = new TextEncoder();
const decUtf8 = new TextDecoder("utf-8", { fatal: true });

interface LoadedWasmCodec {
  wasm: Uint8Array;
  sha256: Uint8Array;
  module: WebAssembly.Module;
}

const wasmCache = new Map<string, LoadedWasmCodec>();

function loadWasmCodec(name: string): LoadedWasmCodec {
  const cached = wasmCache.get(name);
  if (cached) return cached;
  const wasm = new Uint8Array(readFileSync(join(ROOT, "codecs", name, `${name}.wasm`)));
  const sha256 = sha256Sync(wasm);
  const module = new WebAssembly.Module(wasm);
  const loaded = { wasm, sha256, module };
  wasmCache.set(name, loaded);
  return loaded;
}

function wasmEncodeWire(codec: LoadedWasmCodec, model: unknown): Uint8Array {
  const input = utf8.encode(JSON.stringify(model));
  const inst = new WebAssembly.Instance(codec.module, {});
  const ex = inst.exports as {
    memory: WebAssembly.Memory;
    shc_alloc: (n: number) => number;
    shc_encode?: (p: number, n: number) => number;
  };
  if (typeof ex.shc_encode !== "function") {
    throw new Error("codec missing shc_encode export");
  }
  const ptr = ex.shc_alloc(Math.max(input.length, 1)) >>> 0;
  if (input.length > 0) {
    new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
  }
  const rec = ex.shc_encode(ptr, input.length) >>> 0;
  const dv = new DataView(ex.memory.buffer);
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  const bytes = new Uint8Array(ex.memory.buffer, outPtr, outLen).slice();
  if (status !== 0) {
    throw new Error(`shc_encode failed (status=${status}): ${decUtf8.decode(bytes)}`);
  }
  return bytes;
}

function makeHashCardEncoder(codecName: string): (model: unknown) => Uint8Array {
  const codec = loadWasmCodec(codecName);
  return (model: unknown) => {
    const wire = wasmEncodeWire(codec, model);
    return pack({ codec: { sha256: codec.sha256 }, input: wire });
  };
}

function encodeGenericCardBytes(model: FhirGenericInput): Uint8Array {
  const wire = encodeGenericPayload(model);
  return pack({ codec: { id: 1 }, input: wire });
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

describe("src/budget.ts core contract", () => {
  test("BUDGET_LOSS_RANK orders loss kinds 0..3", () => {
    expect(BUDGET_LOSS_RANK["lossless-semantic"]).toBe(0);
    expect(BUDGET_LOSS_RANK["omission-only"]).toBe(1);
    expect(BUDGET_LOSS_RANK["coarsening"]).toBe(2);
    expect(BUDGET_LOSS_RANK["hybrid-offload"]).toBe(3);
  });

  test("measureCardQrVersion computes exact QR version and returns null beyond V40", () => {
    const small = new Uint8Array(64).fill(0x42);
    const vSmall = measureCardQrVersion(small);
    expect(vSmall).not.toBeNull();
    expect(vSmall!).toBeLessThan(15);

    const vWithReserve = measureCardQrVersion(small, { extraBytes: 200 });
    expect(vWithReserve).not.toBeNull();
    expect(vWithReserve!).toBeGreaterThan(vSmall!);

    const huge = new Uint8Array(4000).fill(0x55);
    expect(measureCardQrVersion(huge)).toBeNull();
  });

  test("fitToBudget returns original immediately when already fitting, respects maxLossKind & reserveShlinkBytes", async () => {
    type ToyModel = { payload: number; tag?: string };
    const encodeToy = (m: ToyModel) => new Uint8Array(m.payload).fill(0x11);

    const steps: BudgetStep<ToyModel>[] = [
      {
        id: "lossless-trim",
        label: "Lossless trim",
        description: "Trim 100 bytes losslessly",
        lossKind: "lossless-semantic",
        clinicalRisk: "none",
        setsSubsetted: false,
        apply(m) {
          if (m.tag === "trimmed") return { model: { ...m }, changed: false, receipt: "Already trimmed" };
          return {
            model: { payload: Math.max(10, m.payload - 100), tag: "trimmed" },
            changed: true,
            receipt: "Trimmed 100 lossless bytes",
          };
        },
      },
      {
        id: "omit-history",
        label: "Omit history",
        description: "Omit 400 bytes",
        lossKind: "omission-only",
        clinicalRisk: "low",
        setsSubsetted: true,
        apply(m) {
          if (m.payload <= 900) return { model: { ...m }, changed: false, receipt: "Already compact" };
          return {
            model: { ...m, payload: 900 },
            changed: true,
            receipt: "Omitted historical entries",
          };
        },
      },
      {
        id: "coarsen-grid",
        label: "Coarsen grid",
        description: "Coarsen to 500 bytes",
        lossKind: "coarsening",
        clinicalRisk: "moderate",
        setsSubsetted: true,
        apply(m) {
          if (m.payload <= 500) return { model: { ...m }, changed: false, receipt: "Already coarsened" };
          return {
            model: { ...m, payload: 500 },
            changed: true,
            receipt: "Coarsened grid to 500 bytes",
          };
        },
      },
    ];

    // Already fits V25
    const alreadyFits = await fitToBudget({ payload: 300 }, steps, encodeToy, { targetQrVersion: 25 });
    expect(alreadyFits.fits).toBe(true);
    expect(alreadyFits.appliedStepIds).toEqual([]);
    expect(alreadyFits.receipts).toEqual([]);
    expect(alreadyFits.subsetted).toBe(false);
    expect(alreadyFits.shlinkRecommended).toBe(false);

    // Oversized (1600 bytes > V25-L) with maxLossKind = "lossless-semantic" cannot fit
    const losslessOnly = await fitToBudget({ payload: 1600 }, steps, encodeToy, {
      targetQrVersion: 25,
      maxLossKind: "lossless-semantic",
    });
    expect(losslessOnly.fits).toBe(false);
    expect(losslessOnly.appliedStepIds).toEqual(["lossless-trim"]);
    expect(losslessOnly.cardBytes).toBe(1500);
    expect(losslessOnly.subsetted).toBe(false);
    expect(losslessOnly.shlinkRecommended).toBe(false);

    // With default maxLossKind ("coarsening"), stops at omit-history (900 bytes fits V25-L)
    const fitted = await fitToBudget({ payload: 1600 }, steps, encodeToy, { targetQrVersion: 25 });
    expect(fitted.fits).toBe(true);
    expect(fitted.appliedStepIds).toEqual(["lossless-trim", "omit-history"]);
    expect(fitted.subsetted).toBe(true);
    expect(fitted.shlinkRecommended).toBe(true);
    expect(fitted.qrVersion).not.toBeNull();
    expect(fitted.qrVersion!).toBeLessThanOrEqual(25);

    // With large reserveShlinkBytes = 400, 900 + 400 = 1300 bytes overflows V25-L, forcing coarsening to 500
    const fittedWithReserve = await fitToBudget({ payload: 1600 }, steps, encodeToy, {
      targetQrVersion: 25,
      reserveShlinkBytes: 400,
    });
    expect(fittedWithReserve.fits).toBe(true);
    expect(fittedWithReserve.appliedStepIds).toEqual(["lossless-trim", "omit-history", "coarsen-grid"]);
    expect(fittedWithReserve.cardBytes).toBe(500);
    expect(fittedWithReserve.shlinkRecommended).toBe(true);

    // evaluateBudgetSteps reports original, individual, and cumulative accurately
    const evalRes = await evaluateBudgetSteps({ payload: 1600 }, steps, encodeToy, {
      targetQrVersion: 25,
      reserveShlinkBytes: 100,
    });
    expect(evalRes.original.cardBytes).toBe(1600);
    expect(evalRes.individual).toHaveLength(3);
    expect(evalRes.cumulative).toHaveLength(3);
    expect(evalRes.individual[0]!.savedBytes).toBe(100);
    expect(evalRes.individual[1]!.savedBytes).toBe(700);
    expect(evalRes.cumulative[2]!.savedBytes).toBe(1100);
    expect(evalRes.cumulative[0]!.measurement.subsetted).toBe(false);
    expect(evalRes.cumulative[1]!.measurement.subsetted).toBe(true);
  });
});

describe("codecs/cgm-agp/budget.ts", () => {
  const encodeCgm = makeHashCardEncoder("cgm-agp");

  test("universal invariants on real CGM examples", async () => {
    const libre14 = loadExample<CgmRecord>("cgm-agp", "libre-14d.json");
    const t1d14 = loadExample<CgmRecord>("cgm-agp", "t1d-variable-14d.json");
    const clinic3d = loadExample<CgmRecord>("cgm-agp", "clinic-3d-compact.json");
    await assertUniversalStepInvariants("cgm-agp", CGM_STEPS, libre14, encodeCgm);
    await assertUniversalStepInvariants("cgm-agp", CGM_STEPS, t1d14, encodeCgm);
    await assertUniversalStepInvariants("cgm-agp", CGM_STEPS, clinic3d, encodeCgm);
  });

  test("libre-14d (V32-L) fits <= V25-L via fitToBudget with shlinkRecommended: true", async () => {
    const libre14 = loadExample<CgmRecord>("cgm-agp", "libre-14d.json");
    const evalRes = await evaluateBudgetSteps(libre14, CGM_STEPS, encodeCgm, { targetQrVersion: 25 });
    expect(evalRes.original.fits).toBe(false);
    expect(evalRes.original.qrVersion).toBeGreaterThan(25);

    const fitted = await fitToBudget(libre14, CGM_STEPS, encodeCgm, { targetQrVersion: 25 });
    expect(fitted.fits).toBe(true);
    expect(fitted.qrVersion).not.toBeNull();
    expect(fitted.qrVersion!).toBeLessThanOrEqual(25);
    expect(fitted.subsetted).toBe(true);
    expect(fitted.shlinkRecommended).toBe(true);
    expect(fitted.appliedStepIds.length).toBeGreaterThan(0);
    expect(fitted.cardBytes).toBeLessThan(evalRes.original.cardBytes);
  });

  test("thin-15m-preserve-excursions keeps 100% of < 70 and > 250 readings; thin-tir-exact-step3 has 0 hypo error and 0.00% TIR drift", () => {
    const t1d14 = loadExample<CgmRecord>("cgm-agp", "t1d-variable-14d.json");
    const step15m = CGM_STEPS.find((s) => s.id === "thin-15m-preserve-excursions")!;
    const res15m = step15m.apply(t1d14);
    expect(res15m.changed).toBe(true);
    expect(res15m.model.readings.length).toBeLessThan(t1d14.readings.length);

    const origExcursions = t1d14.readings.filter((r) => r.mgdl < 70 || r.mgdl > 250);
    const keptExcursions = res15m.model.readings.filter((r) => r.mgdl < 70 || r.mgdl > 250);
    expect(keptExcursions).toEqual(origExcursions);

    const stepTir = CGM_STEPS.find((s) => s.id === "thin-tir-exact-step3")!;
    const resTir = stepTir.apply(t1d14);
    expect(resTir.changed).toBe(true);

    const bucket = (g: number) => (g < 54 ? 0 : g < 70 ? 1 : g <= 180 ? 2 : g <= 250 ? 3 : 4);
    for (let i = 0; i < t1d14.readings.length; i++) {
      const before = t1d14.readings[i]!.mgdl;
      const after = resTir.model.readings[i]!.mgdl;
      if (before < 90) {
        expect(after).toBe(before);
      }
      expect(bucket(after)).toBe(bucket(before));
    }
  });

  test("thin-14d-window trims > 14-day synthetic trace and stays valid", async () => {
    const clinic = loadExample<CgmRecord>("cgm-agp", "clinic-3d-compact.json");
    // Build a 20-day trace at 1-hour spacing (480 readings)
    const startMs = Date.parse("2024-08-01T00:00-05:00");
    const readings = Array.from({ length: 20 * 24 + 1 }, (_, i) => {
      const d = new Date(startMs + i * 3600_000 - 5 * 3600_000);
      const iso = d.toISOString().slice(0, 16) + "-05:00";
      return { time: iso, mgdl: 100 + (i % 40) };
    });
    const trace20d: CgmRecord = { ...clinic, nominalIntervalMin: 60, readings };
    await assertUniversalStepInvariants("cgm-agp-20d", CGM_STEPS, trace20d, encodeCgm);

    const step14 = CGM_STEPS.find((s) => s.id === "thin-14d-window")!;
    const res = step14.apply(trace20d);
    expect(res.changed).toBe(true);
    expect(res.model.readings.length).toBeLessThan(trace20d.readings.length);
  });
});

describe("codecs/ips-full/budget.ts", () => {
  const encodeIps = makeHashCardEncoder("ips-full");

  test("universal invariants on epatient-dave, ed-trauma-transfer, and shlink-only", async () => {
    const dave = loadExample<IpsFullModel>("ips-full", "epatient-dave.model.json");
    const trauma = loadExample<IpsFullModel>("ips-full", "ed-trauma-transfer.model.json");
    const shlinkOnly = loadExample<IpsFullModel>("ips-full", "shlink-only-compact.model.json");
    await assertUniversalStepInvariants("ips-full", IPS_STEPS, dave, encodeIps);
    await assertUniversalStepInvariants("ips-full", IPS_STEPS, trauma, encodeIps);
    await assertUniversalStepInvariants("ips-full", IPS_STEPS, shlinkOnly, encodeIps);
  });

  test("epatient-dave stays valid and shrinks cleanly through BUDGET_STEPS", async () => {
    const dave = loadExample<IpsFullModel>("ips-full", "epatient-dave.model.json");
    const evalRes = await evaluateBudgetSteps(dave, IPS_STEPS, encodeIps, { targetQrVersion: 25 });
    const finalCum = evalRes.cumulative[evalRes.cumulative.length - 1]!;
    expect(finalCum.savedBytes).toBeGreaterThan(0);
    expect(finalCum.measurement.cardBytes).toBeLessThan(evalRes.original.cardBytes);
    expect(finalCum.measurement.appliedStepIds).toContain("drop-medication-notes");
    expect(finalCum.measurement.appliedStepIds).toContain("keep-active-problems-only");
    expect(finalCum.measurement.subsetted).toBe(true);
    expect(finalCum.measurement.shlinkRecommended).toBe(true);
  });

  test("drop-redundant-notes-and-custom-displays drops exact duplicate text while preserving distinct clinician text", async () => {
    const base = loadExample<IpsClinicalModel>("ips-full", "hybrid-ips-with-shlink.model.json");
    const augmented: IpsClinicalModel = structuredClone(base);
    augmented.problems = [
      {
        code: {
          coding: [{ system: "http://snomed.info/sct", code: "44054006", display: "Diabetes mellitus type 2" }],
          text: "diabetes mellitus type 2", // exact case-insensitive duplicate -> drop
        },
        clinicalStatus: "active",
      },
      {
        code: {
          coding: [{ system: "http://snomed.info/sct", code: "38341003", display: "Hypertensive disorder" }],
          text: "Uncontrolled essential hypertension", // distinct wording -> preserve
        },
        clinicalStatus: "active",
      },
    ];
    await assertUniversalStepInvariants("ips-full-dup", IPS_STEPS, augmented, encodeIps);

    const step = IPS_STEPS.find((s) => s.id === "drop-redundant-notes-and-custom-displays")!;
    const res = step.apply(augmented);
    expect(res.changed).toBe(true);
    const next = res.model as IpsClinicalModel;
    expect(next.problems![0]!.code.text).toBeUndefined();
    expect(next.problems![1]!.code.text).toBe("Uncontrolled essential hypertension");
  });
});

describe("codecs/bp-smbp/budget.ts", () => {
  const encodeBp = makeHashCardEncoder("bp-smbp");

  test("universal invariants and real savings on stage2-90d and synthetic duplicate AM/PM readings", async () => {
    const stage2 = loadExample<BpSmbpRecord>("bp-smbp", "stage2-90d.json");
    await assertUniversalStepInvariants("bp-smbp", BP_STEPS, stage2, encodeBp);

    const evalRes = await evaluateBudgetSteps(stage2, BP_STEPS, encodeBp, { targetQrVersion: 25 });
    const last = evalRes.cumulative[evalRes.cumulative.length - 1]!;
    expect(last.savedBytes).toBeGreaterThan(0);
    expect(last.measurement.appliedStepIds).toEqual(["drop-reading-notes", "keep-last-30d", "keep-last-14d"]);

    // Synthetic duplicate sitting AM/PM + standing orthostatic reading
    const dupLog: BpSmbpRecord = {
      ...structuredClone(loadExample<BpSmbpRecord>("bp-smbp", "minimal-7d.json")),
      defaultPosture: "sitting",
      readings: [
        { time: "2026-04-01T07:10-05:00", systolicMmHg: 132, diastolicMmHg: 82 },
        { time: "2026-04-01T07:15-05:00", systolicMmHg: 141, diastolicMmHg: 86 },
        { time: "2026-04-01T07:20-05:00", systolicMmHg: 120, diastolicMmHg: 76, posture: "standing" },
        { time: "2026-04-01T19:00-05:00", systolicMmHg: 138, diastolicMmHg: 84 },
        { time: "2026-04-01T19:05-05:00", systolicMmHg: 130, diastolicMmHg: 80 },
      ],
    };
    await assertUniversalStepInvariants("bp-smbp-dup", BP_STEPS, dupLog, encodeBp);
    const collapseStep = BP_STEPS.find((s) => s.id === "keep-one-am-pm-per-day")!;
    const collapsed = collapseStep.apply(dupLog);
    expect(collapsed.changed).toBe(true);
    expect(collapsed.model.readings.map((r) => r.systolicMmHg)).toEqual([141, 120, 138]);
  });
});

describe("codecs/eye-exam/budget.ts", () => {
  const encodeEye = makeHashCardEncoder("eye-exam");

  test("universal invariants and real savings on poag-glaucoma-3yr and glasses-and-contacts-rx", async () => {
    const poag = loadExample<EyeExamRecord>("eye-exam", "poag-glaucoma-3yr.json");
    const rxOnly = loadExample<EyeExamRecord>("eye-exam", "glasses-and-contacts-rx.json");
    await assertUniversalStepInvariants("eye-exam", EYE_STEPS, poag, encodeEye);
    await assertUniversalStepInvariants("eye-exam", EYE_STEPS, rxOnly, encodeEye);

    const evalRes = await evaluateBudgetSteps(poag, EYE_STEPS, encodeEye, { targetQrVersion: 25 });
    const last = evalRes.cumulative[evalRes.cumulative.length - 1]!;
    expect(last.savedBytes).toBeGreaterThan(0);
    expect(last.measurement.model.visits).toHaveLength(1);

    const rxLatest = EYE_STEPS.find((s) => s.id === "keep-latest-visit-and-rx")!.apply(rxOnly);
    expect(rxLatest.changed).toBe(true);
    expect(rxLatest.model.prescriptions).toHaveLength(1);
    expect(encodeEye(rxLatest.model).length).toBeGreaterThan(0);
  });
});

describe("codecs/ecg-strip/budget.ts", () => {
  const encodeEcg = makeHashCardEncoder("ecg-strip");

  test("universal invariants on afib, nsr, and 500 Hz synthetic strip", async () => {
    const afib = loadExample<EcgStrip>("ecg-strip", "afib.json");
    const nsr = loadExample<EcgStrip>("ecg-strip", "nsr.json");
    await assertUniversalStepInvariants("ecg-strip", ECG_STEPS, afib, encodeEcg);
    await assertUniversalStepInvariants("ecg-strip", ECG_STEPS, nsr, encodeEcg);

    // Verify 500 Hz strip is also strictly idempotent under downsample-half-rate
    const strip500: EcgStrip = {
      ...structuredClone(afib),
      sampleRateHz: 500,
      leads: [{ lead: "MLII", samples: afib.leads[0]!.samples.slice(0, 1000) }],
    };
    await assertUniversalStepInvariants("ecg-strip-500hz", ECG_STEPS, strip500, encodeEcg);
    const ds500 = ECG_STEPS.find((s) => s.id === "downsample-half-rate")!.apply(strip500);
    expect(ds500.changed).toBe(true);
    expect((ds500.model as EcgStrip).sampleRateHz).toBe(125);
  });

  test("afib (360 Hz / 5 µV, V33-L) fits <= V25-L via fitToBudget", async () => {
    const afib = loadExample<EcgStripInput>("ecg-strip", "afib.json");
    const evalRes = await evaluateBudgetSteps(afib, ECG_STEPS, encodeEcg, { targetQrVersion: 25 });
    expect(evalRes.original.fits).toBe(false);
    expect(evalRes.original.qrVersion).toBeGreaterThan(25);

    const fitted = await fitToBudget(afib, ECG_STEPS, encodeEcg, { targetQrVersion: 25 });
    expect(fitted.fits).toBe(true);
    expect(fitted.qrVersion).not.toBeNull();
    expect(fitted.qrVersion!).toBeLessThanOrEqual(25);
    expect(fitted.subsetted).toBe(true);
    expect(fitted.shlinkRecommended).toBe(true);
    expect(fitted.cardBytes).toBeLessThan(evalRes.original.cardBytes);
  });
});

describe("codecs/growth-chart/budget.ts", () => {
  const encodeGrowth = makeHashCardEncoder("growth-chart");

  test("universal invariants and savings on full-childhood-0-to-18y and preterm-catchup-0-to-3y", async () => {
    const full18 = loadExample<GrowthChart>("growth-chart", "full-childhood-0-to-18y.json");
    const preterm = loadExample<GrowthChart>("growth-chart", "preterm-catchup-0-to-3y.json");
    await assertUniversalStepInvariants("growth-chart", GROWTH_STEPS, full18, encodeGrowth);
    await assertUniversalStepInvariants("growth-chart", GROWTH_STEPS, preterm, encodeGrowth);

    const eval18 = await evaluateBudgetSteps(full18, GROWTH_STEPS, encodeGrowth);
    const last18 = eval18.cumulative[eval18.cumulative.length - 1]!;
    expect(last18.savedBytes).toBeGreaterThan(0);
    expect(last18.measurement.model.visits.length).toBeLessThan(full18.visits.length);
    // Preserves first visit and last 6 visits
    expect(last18.measurement.model.visits[0]!.date).toBe(full18.visits[0]!.date);
    expect(last18.measurement.model.visits.slice(-6).map((v) => v.date)).toEqual(
      full18.visits.slice(-6).map((v) => v.date),
    );

    const evalPre = await evaluateBudgetSteps(preterm, GROWTH_STEPS, encodeGrowth);
    expect(evalPre.individual[0]!.savedBytes).toBeGreaterThan(0);
  });
});

describe("codecs/genetic-pedigree/budget.ts", () => {
  const encodePedigree = makeHashCardEncoder("genetic-pedigree");

  test("universal invariants and savings on lynch-syndrome-4gen, brca1-hboc-3gen, and synthetic twin/consanguinity graph", async () => {
    const lynch = loadExample<GeneticPedigree>("genetic-pedigree", "lynch-syndrome-4gen.json");
    const brca1 = loadExample<GeneticPedigree>("genetic-pedigree", "brca1-hboc-3gen.json");
    await assertUniversalStepInvariants("genetic-pedigree", PEDIGREE_STEPS, lynch, encodePedigree);
    await assertUniversalStepInvariants("genetic-pedigree", PEDIGREE_STEPS, brca1, encodePedigree);

    const evalLynch = await evaluateBudgetSteps(lynch, PEDIGREE_STEPS, encodePedigree);
    const lastLynch = evalLynch.cumulative[evalLynch.cumulative.length - 1]!;
    expect(lastLynch.savedBytes).toBeGreaterThan(0);
    expect(lastLynch.measurement.model.members.length).toBeLessThan(lynch.members.length);

    // Synthetic graph with unaffected twin, consanguineous partner, and condition === "other"
    const synth: GeneticPedigree = {
      recordedDate: "2026-04-12",
      ancestryNotes: "Mixed European",
      members: [
        {
          id: "P0",
          sex: "female",
          vitalStatus: "living",
          relationToProband: "self",
          motherIndex: 1,
          fatherIndex: 2,
          conditions: [{ condition: "other", customLabel: "Rare connective tissue disorder" }],
        },
        { id: "M1", sex: "female", vitalStatus: "living", relationToProband: "mother", consanguineousPartnerIndex: 2 },
        { id: "F1", sex: "male", vitalStatus: "living", relationToProband: "father", consanguineousPartnerIndex: 1 },
        {
          id: "S1",
          sex: "female",
          vitalStatus: "living",
          relationToProband: "sister",
          motherIndex: 1,
          fatherIndex: 2,
          twinGroup: 1,
          monozygotic: true,
          conditions: [{ condition: "breast-cancer", customLabel: "ER+ invasive ductal" }],
        },
        {
          id: "S2",
          sex: "female",
          vitalStatus: "living",
          relationToProband: "sister",
          motherIndex: 1,
          fatherIndex: 2,
          twinGroup: 1,
          monozygotic: true,
        },
        {
          id: "C1",
          sex: "male",
          vitalStatus: "living",
          relationToProband: "nephew",
          motherIndex: 4, // child of unaffected S2 -> both C1 and S2 prune in fixed-point!
        },
      ],
    };
    await assertUniversalStepInvariants("genetic-pedigree-synth", PEDIGREE_STEPS, synth, encodePedigree);

    const afterNotes = PEDIGREE_STEPS[0]!.apply(synth);
    expect(afterNotes.changed).toBe(true);
    // Required customLabel for condition === "other" is preserved; optional customLabel on breast-cancer dropped
    expect(afterNotes.model.members[0]!.conditions![0]!.customLabel).toBe("Rare connective tissue disorder");
    expect(afterNotes.model.members[3]!.conditions![0]!.customLabel).toBeUndefined();

    const afterPrune = PEDIGREE_STEPS[1]!.apply(afterNotes.model);
    expect(afterPrune.changed).toBe(true);
    expect(afterPrune.model.members.map((m) => m.id)).toEqual(["P0", "M1", "F1", "S1"]);
    // Singleton twin group on S1 cleaned up cleanly
    expect(afterPrune.model.members[3]!.twinGroup).toBeUndefined();
    expect(afterPrune.model.members[3]!.monozygotic).toBeUndefined();
    expect(afterPrune.model.members[1]!.consanguineousPartnerIndex).toBe(2);
  });
});

describe("codecs/oncology-mcode/budget.ts", () => {
  const encodeOnc = makeHashCardEncoder("oncology-mcode");

  test("universal invariants and savings on breast-cancer-survivorship and multi-regimen summary", async () => {
    const breast = loadExample<OncologySummary>("oncology-mcode", "breast-cancer-survivorship.json");
    await assertUniversalStepInvariants("oncology-mcode", ONC_STEPS, breast, encodeOnc);

    const evalBreast = await evaluateBudgetSteps(breast, ONC_STEPS, encodeOnc);
    expect(evalBreast.individual[0]!.savedBytes).toBeGreaterThan(0);

    const multiRegimen: OncologySummary = {
      ...structuredClone(breast),
      regimens: [
        { name: "Regimen 1", intent: "neoadjuvant", status: "completed", startDate: "2021-01-01", endDate: "2021-05-01" },
        { name: "Regimen 2", intent: "adjuvant", status: "stopped", startDate: "2021-06-01", endDate: "2021-09-01" },
        { name: "Regimen 3", intent: "palliative", status: "completed", startDate: "2022-01-01", endDate: "2023-08-01" },
        { name: "Regimen 4", intent: "maintenance", status: "active", startDate: "2024-01-01" },
        { name: "Regimen 5", intent: "palliative", status: "on-hold", startDate: "2025-02-01" },
      ],
    };
    await assertUniversalStepInvariants("oncology-mcode-multi", ONC_STEPS, multiRegimen, encodeOnc);
    const narrowed = ONC_STEPS[1]!.apply(multiRegimen);
    expect(narrowed.changed).toBe(true);
    expect(narrowed.model.regimens!.map((r) => r.name)).toEqual(["Regimen 3", "Regimen 4", "Regimen 5"]);
  });
});

describe("codecs/fhir-generic/budget.ts", () => {
  const genericWasm = loadWasmCodec("fhir-generic").wasm;

  test("universal invariants on real fhir-generic examples", async () => {
    const imm = loadExample<FhirGenericInput>("fhir-generic", "immunization-4doses.json");
    const ips = loadExample<FhirGenericInput>("fhir-generic", "ips-with-urls.json");
    const shlinkOnly = loadExample<FhirGenericInput>("fhir-generic", "shlink-only.json");
    await assertUniversalStepInvariants("fhir-generic", GENERIC_STEPS, imm, encodeGenericCardBytes);
    await assertUniversalStepInvariants("fhir-generic", GENERIC_STEPS, ips, encodeGenericCardBytes);
    await assertUniversalStepInvariants("fhir-generic", GENERIC_STEPS, shlinkOnly, encodeGenericCardBytes);
  });

  test("strip-generated-narratives drops status:'generated' while strictly preserving status:'additional' and 'extensions'; strip-server-meta preserves profile/tag/security", async () => {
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

    await assertUniversalStepInvariants("fhir-generic-rich", GENERIC_STEPS, bundle, encodeGenericCardBytes);

    const evalRes = await evaluateBudgetSteps(bundle, GENERIC_STEPS, encodeGenericCardBytes);
    expect(evalRes.individual[0]!.savedBytes).toBeGreaterThan(0);
    expect(evalRes.individual[1]!.savedBytes).toBeGreaterThan(0);

    const finalBundle = evalRes.cumulative[1]!.measurement.model as FhirBundle;
    const comp = finalBundle.entry[0]!.resource as any;
    const pat = finalBundle.entry[1]!.resource as any;

    // Generated narratives stripped
    expect(comp.text).toBeUndefined();
    expect(comp.section[0].text).toBeUndefined();
    expect(pat.contained[0].text).toBeUndefined();

    // Non-generated narratives and CodeableConcept.text strictly preserved
    expect(comp.type.text).toBe("Patient summary");
    expect(comp.section[0].section[0].text.status).toBe("additional");
    expect(comp.section[1].text.status).toBe("extensions");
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

    // Real fhir-generic.wasm decode succeeds on encoded narrowed bundle
    const wire = encodeGenericPayload(finalBundle);
    const decoded = await runCodec(genericWasm, wire);
    expect(decoded.bundle?.resourceType).toBe("Bundle");
  });
});
