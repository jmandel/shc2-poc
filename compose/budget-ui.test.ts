import { describe, expect, test } from "bun:test";
import {
  BUDGET_TARGETS,
  CODEC_BUDGET_STEPS,
  classifyStepLossBadge,
  computeBudgetAnalysis,
  getBudgetStepsForCodec,
  hasBudgetSteps,
} from "./src/budget-ui.ts";
import { DOMAIN_PRESETS, GENERIC_PRESETS } from "./src/generated/presets.ts";
import { encodeGenericWire } from "../codecs/fhir-generic/wire.ts";
import { pack } from "../src/card.ts";
import { measureExtensions } from "../site/extensions.ts";

const extsPromise = measureExtensions();

async function makeDomainEncoder(codecName: string) {
  const exts = await extsPromise;
  const ext = exts.find((e) => e.name === codecName);
  if (!ext) throw new Error(`Missing measured extension: ${codecName}`);
  const mod = await WebAssembly.compile(ext.wasmRaw);
  const dec = new TextDecoder();
  const encUtf8 = new TextEncoder();

  return (model: unknown): Uint8Array => {
    const inst = new WebAssembly.Instance(mod, {});
    const ex = inst.exports as {
      memory: WebAssembly.Memory;
      shc_alloc: (n: number) => number;
      shc_encode: (p: number, n: number) => number;
    };
    const inp = encUtf8.encode(JSON.stringify(model));
    const ptr = ex.shc_alloc(Math.max(inp.length, 1)) >>> 0;
    if (inp.length) new Uint8Array(ex.memory.buffer, ptr, inp.length).set(inp);
    const rec = ex.shc_encode(ptr, inp.length) >>> 0;
    const dv = new DataView(ex.memory.buffer);
    const status = dv.getInt32(rec, true);
    const outPtr = dv.getUint32(rec + 4, true);
    const outLen = dv.getUint32(rec + 8, true);
    const bytes = new Uint8Array(ex.memory.buffer, outPtr, outLen).slice();
    if (status !== 0) {
      throw new Error(`${codecName}.wasm shc_encode failed: ${dec.decode(bytes)}`);
    }
    return pack({ codec: { sha256: ext.sha256Bytes }, input: bytes });
  };
}

describe("compose budget-ui registry & presets", () => {
  test("registers all 9 codecs with BUDGET_STEPS and returns null for compact codecs", () => {
    const expected9 = [
      "cgm-agp",
      "ecg-strip",
      "ips-full",
      "bp-smbp",
      "eye-exam",
      "growth-chart",
      "genetic-pedigree",
      "oncology-mcode",
      "fhir-generic",
    ];
    expect(Object.keys(CODEC_BUDGET_STEPS).sort()).toEqual(expected9.sort());
    for (const name of expected9) {
      expect(hasBudgetSteps(name)).toBe(true);
      const steps = getBudgetStepsForCodec(name);
      expect(steps && steps.length > 0).toBe(true);
    }
    for (const compact of ["insurance-card", "cied-implant", "adi-polst", "dental-chart", "pgx-cpic", "cycle-log"]) {
      expect(hasBudgetSteps(compact)).toBe(false);
      expect(getBudgetStepsForCodec(compact)).toBeNull();
    }
    expect(BUDGET_TARGETS.map((t) => t.value)).toEqual(["off", 22, 25, 35]);
  });

  test("classifies loss-kind UI badges across all 4 visual tiers", () => {
    expect(classifyStepLossBadge({ id: "strip-generated-narratives", lossKind: "lossless-semantic" }).cssClass).toBe(
      "is-lossless",
    );
    expect(classifyStepLossBadge({ id: "drop-strip-notes", lossKind: "omission-only" }).cssClass).toBe(
      "is-drop-notes",
    );
    expect(classifyStepLossBadge({ id: "thin-7d-window", lossKind: "omission-only" }).cssClass).toBe("is-filter");
    expect(classifyStepLossBadge({ id: "quantize-10uv", lossKind: "coarsening" }).cssClass).toBe("is-coarsening");
  });

  test("includes cgm-agp/libre-14d right alongside cgm-agp/clinic-3d-compact in DOMAIN_PRESETS", () => {
    const clinicIdx = DOMAIN_PRESETS.findIndex((p) => p.codecName === "cgm-agp" && p.sampleName === "clinic-3d-compact");
    const libreIdx = DOMAIN_PRESETS.findIndex((p) => p.codecName === "cgm-agp" && p.sampleName === "libre-14d");
    expect(clinicIdx).toBeGreaterThanOrEqual(0);
    expect(libreIdx).toBe(clinicIdx + 1);
    expect(DOMAIN_PRESETS[libreIdx]!.defaultShlTargetId).toBe("cgm-14d-libre");
    expect(GENERIC_PRESETS.length).toBeGreaterThanOrEqual(6);
  });
});

describe("compose computeBudgetAnalysis live wiring", () => {
  test("cgm-agp/libre-14d fits V25-L, V22-L, shlink reserve, and manual override", async () => {
    const preset = DOMAIN_PRESETS.find((p) => p.codecName === "cgm-agp" && p.sampleName === "libre-14d")!;
    const originalModel = JSON.parse(preset.modelJson);
    const originalSnap = JSON.stringify(originalModel);
    const steps = getBudgetStepsForCodec("cgm-agp")!;
    const encodeCard = await makeDomainEncoder("cgm-agp");

    // 1. Auto V25-L
    const fit25 = await computeBudgetAnalysis({
      codecName: "cgm-agp",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "auto",
      targetQrVersion: 25,
    });
    expect(fit25.original.cardBytes).toBe(1884);
    expect(fit25.original.qrVersion).toBe(32);
    expect(fit25.active.fits).toBe(true);
    expect(fit25.active.cardBytes).toBe(1015);
    expect(fit25.active.qrVersion).toBe(23);
    expect(fit25.savedBytes).toBe(869);
    expect(fit25.shlinkRecommended).toBe(true);
    expect(fit25.active.appliedStepIds).toEqual(["thin-7d-window"]);

    // Original model is never mutated
    expect(JSON.stringify(originalModel)).toBe(originalSnap);

    // 2. Auto V25-L with 110 B shlink reserved
    const fit25WithShl = await computeBudgetAnalysis({
      codecName: "cgm-agp",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "auto",
      targetQrVersion: 25,
      reserveShlinkBytes: 110,
      reserveOnOriginal: true,
    });
    expect(fit25WithShl.active.fits).toBe(true);
    expect(fit25WithShl.active.qrVersion).toBeLessThanOrEqual(25);

    // 3. Auto V22-L requires 2 steps
    const fit22 = await computeBudgetAnalysis({
      codecName: "cgm-agp",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "auto",
      targetQrVersion: 22,
    });
    expect(fit22.active.fits).toBe(true);
    expect(fit22.active.appliedStepIds).toEqual(["thin-7d-window", "thin-15m-preserve-excursions"]);
    expect(fit22.active.qrVersion).toBeLessThanOrEqual(22);

    // 4. Manual override: 15-min cadence only (keeps full 14-day span!)
    const manual15m = await computeBudgetAnalysis({
      codecName: "cgm-agp",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "manual",
      targetQrVersion: 25,
      manualStepIds: ["thin-15m-preserve-excursions"],
    });
    expect(manual15m.active.appliedStepIds).toEqual(["thin-15m-preserve-excursions"]);
    expect(manual15m.active.cardBytes).toBe(1035);
    expect(manual15m.active.qrVersion).toBe(23);
    expect(manual15m.shlinkRecommended).toBe(true);
  });

  test("ecg-strip/afib fits V25-L and reports exceeds when V22-L + 110 B shlink reserve", async () => {
    const preset = DOMAIN_PRESETS.find((p) => p.codecName === "ecg-strip" && p.sampleName === "afib")!;
    const originalModel = JSON.parse(preset.modelJson);
    const steps = getBudgetStepsForCodec("ecg-strip")!;
    const encodeCard = await makeDomainEncoder("ecg-strip");

    const fit25 = await computeBudgetAnalysis({
      codecName: "ecg-strip",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "auto",
      targetQrVersion: 25,
    });
    expect(fit25.original.cardBytes).toBe(1771);
    expect(fit25.original.qrVersion).toBe(31);
    expect(fit25.active.fits).toBe(true);
    expect(fit25.active.cardBytes).toBe(904);
    expect(fit25.active.qrVersion).toBe(22);
    expect(fit25.appliedSteps.length).toBe(3);
    expect(fit25.shlinkRecommended).toBe(true);

    const fit22WithShl = await computeBudgetAnalysis({
      codecName: "ecg-strip",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "auto",
      targetQrVersion: 22,
      reserveShlinkBytes: 110,
      reserveOnOriginal: true,
    });
    expect(fit22WithShl.active.fits).toBe(false);
    expect(fit22WithShl.active.qrVersion).toBe(23);
  });

  test("ips-full/us-polypharmacy-ips already fits V25-L and supports manual problem filtering", async () => {
    const preset = DOMAIN_PRESETS.find((p) => p.codecName === "ips-full" && p.sampleName === "us-polypharmacy-ips")!;
    const originalModel = JSON.parse(preset.modelJson);
    const steps = getBudgetStepsForCodec("ips-full")!;
    const encodeCard = await makeDomainEncoder("ips-full");

    const fit25 = await computeBudgetAnalysis({
      codecName: "ips-full",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "auto",
      targetQrVersion: 25,
    });
    expect(fit25.active.fits).toBe(true);
    expect(fit25.appliedSteps.length).toBe(0);
    expect(fit25.shlinkRecommended).toBe(false);

    const manual = await computeBudgetAnalysis({
      codecName: "ips-full",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "manual",
      targetQrVersion: null,
      manualStepIds: ["keep-active-problems-only"],
    });
    expect(manual.active.appliedStepIds).toEqual(["keep-active-problems-only"]);
    expect(manual.savedBytes).toBeGreaterThan(0);
    expect(manual.shlinkRecommended).toBe(true);
  });

  test("fhir-generic strips generated narratives and server meta losslessly without triggering shlink CTA", async () => {
    const steps = getBudgetStepsForCodec("fhir-generic")!;
    const noisyBundle = {
      resourceType: "Bundle",
      type: "collection",
      meta: {
        versionId: "42",
        lastUpdated: "2026-04-15T10:00:00Z",
        source: "https://ehr.example.org/fhir",
        profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
      },
      entry: [
        {
          fullUrl: "https://ehr.example.org/fhir/Patient/p1",
          resource: {
            resourceType: "Patient",
            id: "p1",
            meta: { versionId: "7", lastUpdated: "2026-04-15T09:30:00Z" },
            text: {
              status: "generated",
              div: `<div xmlns="http://www.w3.org/1999/xhtml">${"Generated summary narrative ".repeat(40)}</div>`,
            },
            name: [{ family: "Rivera", given: ["Elena"] }],
          },
        },
      ],
    };

    const encodeGeneric = (m: unknown) =>
      pack({ codec: { id: 1 }, input: encodeGenericWire(m as any, { compress: "none" }).payload });

    const fit22 = await computeBudgetAnalysis({
      codecName: "fhir-generic",
      originalModel: noisyBundle,
      steps,
      encodeCardBytes: encodeGeneric,
      mode: "auto",
      targetQrVersion: 22,
    });
    expect(fit22.active.appliedStepIds).toContain("strip-generated-narratives");
    expect(fit22.savedBytes).toBeGreaterThan(500);
    expect(fit22.shlinkRecommended).toBe(false);
    expect(fit22.appliedLossBadges.every((b) => b.kind === "lossless")).toBe(true);
  });
});
