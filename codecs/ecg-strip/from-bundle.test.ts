import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../src/host.ts";
import { FromBundleSafetyError } from "../../src/from-bundle.ts";
import { orderBudgetStepsByRisk } from "../../src/budget.ts";
import { BUDGET_STEPS } from "./budget.ts";
import {
  canProject,
  ECG_STRIP_FROM_BUNDLE,
  fromBundle,
  FromBundleStrictError,
  SHC2_ECG_STRIP_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const DIR = fileURLToPath(new URL(".", import.meta.url));
const POS_DIR = join(DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(DIR, "profiles", "fixtures", "negative");

const wasmBytes = new Uint8Array(
  await Bun.file(new URL("./ecg-strip.wasm", import.meta.url)).arrayBuffer(),
);
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("ecg-strip from-bundle", () => {
  test("exports conform to FromBundleProcessor contract", () => {
    expect(ECG_STRIP_FROM_BUNDLE.codecName).toBe("ecg-strip");
    expect(ECG_STRIP_FROM_BUNDLE.canProject).toBe(canProject);
    expect(ECG_STRIP_FROM_BUNDLE.fromBundle).toBe(fromBundle);
    expect(SHC2_ECG_STRIP_BUNDLE_PROFILE).toBe(
      "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle",
    );
  });

  const posFiles = readdirSync(POS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const f of posFiles) {
    test(`positive fixture ${f}: strict projection (0 clinicalUnmapped) + WASM round-trip + wire parity + non-mutation`, async () => {
      const bundle = JSON.parse(readFileSync(join(POS_DIR, f), "utf8"));
      const snapshot = structuredClone(bundle);

      expect(canProject(bundle)).toBe(100);

      const res = fromBundle(bundle, { strict: true });
      expect(res.codecName).toBe("ecg-strip");
      expect(res.clinicalUnmapped).toEqual([]);
      expect(res.mappedEntries).toBe(res.sourceEntries);
      expect(bundle).toEqual(snapshot);

      const encProjected = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
      expect(encProjected.status).toBe(0);

      const encDirect = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle }));
      expect(encDirect.status).toBe(0);
      expect(encProjected.bytes).toEqual(encDirect.bytes);

      const dec = await callCodecExport(wasmMod, "shc_decode", encProjected.bytes);
      expect(dec.status).toBe(0);
      const reEnc = await callCodecExport(wasmMod, "shc_encode", new TextDecoder().decode(dec.bytes));
      expect(reEnc.status).toBe(0);
      expect(reEnc.bytes).toEqual(encProjected.bytes);
    });
  }

  const negFiles = readdirSync(NEG_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const f of negFiles) {
    test(`negative fixture ${f}: rejected in strict mode`, () => {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, f), "utf8"));
      expect(() => fromBundle(bundle, { strict: true })).toThrow();
    });
  }

  test("detects ECG strip without meta.profile; rejects non-ECG PHD plethysmogram and PDF-only EKG reports", () => {
    const bundleNoProfile = JSON.parse(readFileSync(join(POS_DIR, posFiles[0]!), "utf8"));
    delete bundleNoProfile.meta;
    for (const e of bundleNoProfile.entry) {
      delete e.resource.meta;
    }
    expect(canProject(bundleNoProfile)).toBeGreaterThanOrEqual(90);

    // Non-ECG PHD SpO2 plethysmogram (MDC 150452)
    const plethBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "Patient/1", resource: { resourceType: "Patient", id: "1" } },
        {
          fullUrl: "Observation/pleth",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "urn:iso:std:iso:11073:10101", code: "150452", display: "MDC_PULS_OXIM_PLETH" }] },
            subject: { reference: "Patient/1" },
            effectiveDateTime: "2018-08-02T02:25:24-04:00",
            valueSampledData: {
              origin: { value: -3.4, unit: "{unitless} 1", system: "http://unitsofmeasure.org", code: "1" },
              period: 2,
              factor: 3,
              dimensions: 1,
              data: "123 110 97 99 112 118",
            },
          },
        },
      ],
    };
    expect(canProject(plethBundle)).toBe(0);

    // PDF-only EKG Bundle (MedCom / EU ECG style without valueSampledData)
    const pdfOnlyEkg = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        { fullUrl: "Patient/1", resource: { resourceType: "Patient", id: "1" } },
        {
          fullUrl: "Observation/ekg-pdf",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "11524-6", display: "EKG study" }] },
            subject: { reference: "Patient/1" },
            effectiveDateTime: "2026-01-14T10:00:00+01:00",
            valueString: "Normal ECG",
          },
        },
      ],
    };
    expect(canProject(pdfOnlyEkg)).toBe(0);
    expect(() => fromBundle(pdfOnlyEkg)).toThrow(/no discrete ECG valueSampledData/i);
  });

  test("refuses multi-patient Bundles cleanly", () => {
    const multiPat = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "Patient/1", resource: { resourceType: "Patient", id: "1" } },
        { fullUrl: "Patient/2", resource: { resourceType: "Patient", id: "2" } },
      ],
    };
    expect(canProject(multiPat)).toBe(0);
    expect(() => fromBundle(multiPat)).toThrow(/Multi-patient/i);
  });

  test("projects upstream PHD RTSA ECG Observation (non-zero origin, factor > 1, NBSP, lowerLimit/upperLimit) honestly and encodes via real WASM", async () => {
    const phdBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "Patient/patientExample-1",
          resource: {
            resourceType: "Patient",
            id: "patientExample-1",
            name: [{ family: "Piggy", given: ["Sisansarah"] }],
          },
        },
        {
          fullUrl: "Device/phd-1",
          resource: {
            resourceType: "Device",
            id: "phd-1",
            manufacturer: "Diabetes Care",
            modelNumber: "Gluc-23",
            serialNumber: "20130200002A",
          },
        },
        {
          fullUrl: "Observation/rtsa-example-2",
          resource: {
            resourceType: "Observation",
            id: "rtsa-example-2",
            extension: [
              {
                url: "http://hl7.org/fhir/StructureDefinition/observation-gatewayDevice",
                valueReference: { reference: "Device/phg-1" },
              },
            ],
            status: "final",
            category: [{ coding: [{ system: "http://hl7.org/fhir/uv/phd/CodeSystem/PhdObservationCategories", code: "phd" }] }],
            code: {
              coding: [{ system: "urn:iso:std:iso:11073:10101", code: "131329", display: "MDC_ECG_ELEC_POTL_I" }],
              text: "ECG Waveform",
            },
            subject: { reference: "Patient/patientExample-1" },
            effectiveDateTime: "2018-08-02T02:25:24-04:00",
            performer: [{ reference: "Patient/patientExample-1" }],
            valueSampledData: {
              origin: { value: -3300, unit: "mV", system: "http://unitsofmeasure.org", code: "mV" },
              period: 10,
              factor: 1.612,
              lowerLimit: -500,
              upperLimit: 500,
              dimensions: 1,
              data: "2041 2043 2037 2047 2060 2062\u00a02051 2023 2014 2027",
            },
            device: { reference: "Device/phd-1" },
          },
        },
      ],
    };

    expect(canProject(phdBundle)).toBeGreaterThanOrEqual(90);
    const snapshot = structuredClone(phdBundle);
    const res = fromBundle(phdBundle);
    expect(phdBundle).toEqual(snapshot);

    // Honestly logs origin/factor rescaling, lowerLimit/upperLimit, extension, performer, Device.serialNumber
    expect(res.clinicalUnmapped.some((u) => u.path === "valueSampledData")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "valueSampledData.lowerLimit/upperLimit")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "extension")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "performer")).toBe(true);
    expect(() => fromBundle(phdBundle, { strict: true })).toThrow(FromBundleStrictError);

    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
    expect(enc.status).toBe(0);
    const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
    expect(dec.status).toBe(0);
  });

  test("fails closed with FromBundleSafetyError on unrepresented modifierExtension or safety-critical extension", () => {
    const baseBundle = JSON.parse(readFileSync(join(POS_DIR, posFiles[0]!), "utf8"));
    const withModExt = structuredClone(baseBundle);
    delete withModExt.meta;
    withModExt.entry[1].resource.modifierExtension = [
      { url: "https://example.org/fhir/StructureDefinition/unmapped-ecg-modifier", valueBoolean: true },
    ];
    expect(() => fromBundle(withModExt)).toThrow(FromBundleSafetyError);

    const withSafetyExt = structuredClone(baseBundle);
    delete withSafetyExt.meta;
    withSafetyExt.entry[1].resource.extension = [
      { url: "http://hl7.org/fhir/StructureDefinition/request-doNotPerform", valueBoolean: true },
    ];
    expect(() => fromBundle(withSafetyExt)).toThrow(FromBundleSafetyError);
  });

  test("annotates BUDGET_STEPS with clinicalRisk and preserves low-before-moderate ordering under orderBudgetStepsByRisk", () => {
    expect(BUDGET_STEPS.map((s) => [s.id, s.clinicalRisk])).toEqual([
      ["drop-strip-notes", "low"],
      ["quantize-10uv", "low"],
      ["downsample-to-250hz", "moderate"],
      ["downsample-half-rate", "moderate"],
    ]);
    expect(orderBudgetStepsByRisk(BUDGET_STEPS).map((s) => s.id)).toEqual([
      "drop-strip-notes",
      "quantize-10uv",
      "downsample-to-250hz",
      "downsample-half-rate",
    ]);
  });
});
