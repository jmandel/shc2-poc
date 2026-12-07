import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import {
  BUDGET_TARGETS,
  CODEC_BUDGET_STEPS,
  classifyStepLossBadge,
  computeBudgetAnalysis,
  getBudgetStepsForCodec,
  hasBudgetSteps,
} from "./src/budget-ui.ts";
import { detectFromBundleMatch, FROM_BUNDLE_PROCESSORS, selectPrimaryComposition } from "./src/pipeline.ts";
import { DOMAIN_PRESETS, FHIR_GENERIC_WASM_SHA256, GENERIC_PRESETS } from "./src/generated/presets.ts";
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";
import { pack } from "../src/card.ts";
import { buildBundleRefMap } from "../src/from-bundle.ts";
import { encodeCodec, hex, sha256 } from "../src/host.ts";
import { measureExtensions } from "../site/extensions.ts";

const extsPromise = measureExtensions();

async function makeDomainEncoder(codecName: string) {
  const exts = await extsPromise;
  const ext = exts.find((e) => e.name === codecName);
  if (!ext) throw new Error(`Missing measured extension: ${codecName}`);
  const mod = await WebAssembly.compile(ext.wasmRaw);

  return async (model: unknown): Promise<Uint8Array> => {
    const { bytes } = await encodeCodec(mod, model);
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
    expect(fit25.original.cardBytes).toBe(1908);
    expect(fit25.original.qrVersion).toBe(33);
    expect(fit25.active.fits).toBe(true);
    expect(fit25.active.cardBytes).toBe(1039);
    expect(fit25.active.qrVersion).toBe(24);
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
    expect(fit22.active.appliedStepIds).toEqual(["thin-7d-window", "thin-tir-exact-step3"]);
    expect(fit22.active.cardBytes).toBe(848);
    expect(fit22.active.qrVersion).toBe(21);

    // 4. Manual override: uniform 15-min cadence only (keeps full 14-day span!)
    const manual15m = await computeBudgetAnalysis({
      codecName: "cgm-agp",
      originalModel,
      steps,
      encodeCardBytes: encodeCard,
      mode: "manual",
      targetQrVersion: 25,
      manualStepIds: ["thin-15m-uniform"],
    });
    expect(manual15m.active.appliedStepIds).toEqual(["thin-15m-uniform"]);
    expect(manual15m.active.cardBytes).toBe(1009);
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
    expect(fit25.active.cardBytes).toBe(871);
    expect(fit25.active.qrVersion).toBe(21);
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

  test("fhir-generic strips generated narratives and server meta losslessly via live fhir-generic.wasm shc_encode without triggering shlink CTA", async () => {
    const steps = getBudgetStepsForCodec("fhir-generic")!;
    const wasmRaw = new Uint8Array(readFileSync(`${import.meta.dir}/../codecs/fhir-generic/fhir-generic.wasm`));
    expect(hex(await sha256(wasmRaw))).toBe(FHIR_GENERIC_WASM_SHA256);
    const mod = await WebAssembly.compile(wasmRaw);

    // Realistic Bundle with high-entropy generated narrative XHTML + server meta that pushes over V22-L even under Zstd-19
    const uniqueLines = Array.from(
      { length: 45 },
      (_, i) => `<li>Visit #${1000 + i} (${2020 + (i % 6)}-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}): A1c=${(5.1 + (i % 37) * 0.13).toFixed(2)}% BP=${110 + (i * 7) % 45}/${68 + (i * 5) % 25} Dr. Clinician-${i * 19 + 3}</li>`,
    ).join("");
    const noisyBundle = {
      resourceType: "Bundle",
      type: "collection",
      meta: {
        versionId: "42",
        lastUpdated: "2026-04-15T10:00:00Z",
        source: "https://ehr.example.org/fhir/tenant-987654321",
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
              div: `<div xmlns="http://www.w3.org/1999/xhtml"><ul>${uniqueLines}</ul></div>`,
            },
            name: [{ family: "Rivera", given: ["Elena"] }],
          },
        },
      ],
    };

    const encodeGeneric = async (m: unknown) => {
      const env = m as { bundle?: any; shlink?: any };
      const prepared = env.bundle ? prepareBundle(env.bundle, { preserveIds: false }).bundle : undefined;
      const { bytes } = await encodeCodec(mod, prepared ? { ...env, bundle: prepared } : env);
      return pack({ codec: { id: 1 }, input: bytes });
    };

    const fit22 = await computeBudgetAnalysis({
      codecName: "fhir-generic",
      originalModel: { bundle: noisyBundle },
      steps,
      encodeCardBytes: encodeGeneric,
      mode: "manual",
      targetQrVersion: 22,
      manualStepIds: ["strip-generated-narratives", "strip-server-meta"],
    });
    expect(fit22.active.appliedStepIds).toEqual(["strip-generated-narratives", "strip-server-meta"]);
    expect(fit22.savedBytes).toBeGreaterThan(200);
    expect(fit22.active.fits).toBe(true);
    expect(fit22.shlinkRecommended).toBe(false);
    expect(fit22.appliedLossBadges.every((b) => b.kind === "lossless")).toBe(true);
  });
});

describe("compose pipeline detectFromBundleMatch", () => {
  const ipsPatient = {
    resourceType: "Patient",
    id: "pat-1",
    name: [{ family: "Rivera", given: ["Elena"] }],
    birthDate: "1986-07-19",
    gender: "female",
  };

  const ipsComposition = {
    resourceType: "Composition",
    id: "comp-ips",
    status: "final",
    type: {
      coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }],
    },
    subject: { reference: "Patient/pat-1" },
    date: "2026-04-15T10:00:00Z",
    title: "International Patient Summary",
    section: [
      {
        title: "Problem List",
        code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
        entry: [{ reference: "Condition/cond-1" }],
      },
    ],
  };

  const sampleCondition = {
    resourceType: "Condition",
    id: "cond-1",
    clinicalStatus: {
      coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
    },
    code: {
      coding: [{ system: "http://snomed.info/sct", code: "44054006", display: "Type 2 diabetes mellitus" }],
    },
    subject: { reference: "Patient/pat-1" },
  };

  test("registers all 14 closed-profile codecs in FROM_BUNDLE_PROCESSORS", () => {
    expect(FROM_BUNDLE_PROCESSORS.map((p) => p.codecName).sort()).toEqual([
      "adi-polst",
      "bp-smbp",
      "cgm-agp",
      "cied-implant",
      "cycle-log",
      "dental-chart",
      "ecg-strip",
      "eye-exam",
      "genetic-pedigree",
      "growth-chart",
      "insurance-card",
      "ips-full",
      "oncology-mcode",
      "pgx-cpic",
    ]);
  });

  test("matches single-patient IPS Bundle for ips-full projection", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        { fullUrl: "urn:uuid:comp-ips", resource: ipsComposition },
        { fullUrl: "urn:uuid:pat-1", resource: ipsPatient },
        { fullUrl: "urn:uuid:cond-1", resource: sampleCondition },
      ],
    };

    const detection = detectFromBundleMatch(JSON.stringify(bundle));
    expect(detection?.kind).toBe("match");
    if (detection?.kind === "match") {
      expect(detection.processor.codecName).toBe("ips-full");
      expect(detection.score).toBeGreaterThanOrEqual(50);
    }
  });

  test("prefers IPS Composition (LOINC 60591-5) over an earlier non-IPS Composition", () => {
    const nonIpsComp = {
      resourceType: "Composition",
      id: "comp-note",
      status: "final",
      type: {
        coding: [{ system: "http://loinc.org", code: "11506-3", display: "Progress note" }],
      },
      date: "2026-04-14T09:00:00Z",
      title: "Prior Progress Note",
    };

    const ipsWithContainedPatient = {
      ...ipsComposition,
      subject: { reference: "#pat-contained" },
      contained: [{ ...ipsPatient, id: "pat-contained" }],
    };

    const bundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        { fullUrl: "urn:uuid:comp-note", resource: nonIpsComp },
        { fullUrl: "urn:uuid:comp-ips", resource: ipsWithContainedPatient },
        { fullUrl: "urn:uuid:cond-1", resource: { ...sampleCondition, subject: undefined } },
      ],
    };

    const refMap = buildBundleRefMap(bundle);
    const selected = selectPrimaryComposition(refMap);
    expect(selected?.id).toBe("comp-ips");

    // Also verify end-to-end match when IPS Composition (60591-5) appears after a non-IPS Composition
    const multiCompBundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        { fullUrl: "urn:uuid:comp-note", resource: nonIpsComp },
        { fullUrl: "urn:uuid:comp-ips", resource: ipsComposition },
        { fullUrl: "urn:uuid:pat-1", resource: ipsPatient },
        { fullUrl: "urn:uuid:cond-1", resource: sampleCondition },
      ],
    };
    expect(selectPrimaryComposition(buildBundleRefMap(multiCompBundle))?.id).toBe("comp-ips");
    const detection = detectFromBundleMatch(JSON.stringify(multiCompBundle));
    expect(detection?.kind).toBe("match");
    if (detection?.kind === "match") {
      expect(detection.processor.codecName).toBe("ips-full");
    }
  });

  test("hard-refuses multi-patient Bundles (blocks domain projection)", () => {
    const multiPatientBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:comp-ips", resource: ipsComposition },
        { fullUrl: "urn:uuid:pat-1", resource: ipsPatient },
        {
          fullUrl: "urn:uuid:pat-2",
          resource: {
            resourceType: "Patient",
            id: "pat-2",
            name: [{ family: "Chen", given: ["Marcus"] }],
          },
        },
        { fullUrl: "urn:uuid:cond-1", resource: sampleCondition },
      ],
    };

    const detection = detectFromBundleMatch(JSON.stringify(multiPatientBundle));
    expect(detection?.kind).toBe("blocked");
    if (detection?.kind === "blocked") {
      expect(detection.reason).toMatch(/Multi-patient/i);
    }

    // Invalid JSON and non-Bundle objects return null
    expect(detectFromBundleMatch("{not valid json")).toBeNull();
    expect(detectFromBundleMatch(JSON.stringify(ipsPatient))).toBeNull();
  });
});
