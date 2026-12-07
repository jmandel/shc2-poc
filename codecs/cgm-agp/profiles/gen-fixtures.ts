#!/usr/bin/env bun
/**
 * Deterministically generates positive and negative FHIR R4 Bundle fixtures
 * for `codecs/cgm-agp/profiles/fixtures/` using `cgm-agp.wasm`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../../src/host.ts";
import type { CgmCardContents, Shc2CgmAgpBundle } from "../model.d.ts";
import { SHC2_CGM_PROFILES } from "../test-helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "cgm-agp.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

// 1. Positive comprehensive fixture (resource:N addressing, full Bundle/Patient/Device metadata,
//    all 7 derived AGP summary Observations + 8 raw glucose readings spanning all 5 TIR bands).
const comprehensiveInput: CgmCardContents = {
  bundle: {
    resourceType: "Bundle",
    meta: { profile: [SHC2_CGM_PROFILES.bundle] },
    identifier: {
      system: "urn:ietf:rfc:3986",
      value: "urn:uuid:3a7b4f10-8c2d-4e91-b50a-1d2e3f4a5b6c",
    },
    type: "collection",
    timestamp: "2026-05-01T14:30:00Z",
    entry: [
      {
        fullUrl: "resource:0",
        resource: {
          resourceType: "Patient",
          id: "0",
          meta: { profile: [SHC2_CGM_PROFILES.patient] },
          identifier: [{ system: "https://clinic.example/mrn", value: "MRN-90412" }],
          name: [{ family: "Okafor", given: ["David", "Chidi"] }],
          gender: "male",
          birthDate: "1969-09-12",
        },
      },
      {
        fullUrl: "resource:1",
        resource: {
          resourceType: "Device",
          id: "1",
          meta: { profile: [SHC2_CGM_PROFILES.device] },
          identifier: [{ system: "https://abbott.example/devices", value: "0G24Y2AUU" }],
          udiCarrier: [
            {
              deviceIdentifier: "00357599818015",
              carrierHRF: "(01)00357599818015(21)0G24Y2AUU",
            },
          ],
          manufacturer: "Abbott Diabetes Care",
          serialNumber: "0G24Y2AUU",
          deviceName: [{ name: "FreeStyle Libre 3 Sensor", type: "user-friendly-name" }],
          modelNumber: "Libre 3",
        },
      },
      ...[
        { time: "2026-05-01T08:00:00-05:00", mgdl: 50 }, // very low (<54)
        { time: "2026-05-01T08:05:00-05:00", mgdl: 64 }, // low (54-69)
        { time: "2026-05-01T08:10:00-05:00", mgdl: 98 }, // target (70-180)
        { time: "2026-05-01T08:15:00-05:00", mgdl: 124 }, // target
        { time: "2026-05-01T08:20:00-05:00", mgdl: 152 }, // target
        { time: "2026-05-01T08:25:00-05:00", mgdl: 196 }, // high (181-250)
        { time: "2026-05-01T08:30:00-05:00", mgdl: 268 }, // very high (>250)
        { time: "2026-05-01T08:35:00-05:00", mgdl: 138 }, // target
      ].map((pt, i) => ({
        fullUrl: `resource:${i + 2}`,
        resource: {
          resourceType: "Observation" as const,
          id: `g-${i}`,
          meta: { profile: [SHC2_CGM_PROFILES.sensorReading] },
          status: "final" as const,
          category: [
            {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/observation-category" as const,
                  code: "laboratory" as const,
                  display: "Laboratory",
                },
              ],
            },
          ],
          code: {
            coding: [
              {
                system: "http://loinc.org" as const,
                code: "99504-3" as const,
                display: "Glucose [Mass/volume] in Interstitial fluid",
              },
            ],
          },
          subject: { reference: "resource:0" },
          device: { reference: "resource:1" },
          effectiveDateTime: pt.time,
          valueQuantity: {
            value: pt.mgdl,
            unit: "mg/dl" as const,
            system: "http://unitsofmeasure.org" as const,
            code: "mg/dL" as const,
          },
        },
      })),
    ],
  },
};

const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(comprehensiveInput));
if (enc.status !== 0) throw new Error(`shc_encode failed: ${enc.text}`);
const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
if (dec.status !== 0) throw new Error(`shc_decode failed: ${dec.text}`);
const posComprehensive = (JSON.parse(dec.text) as { bundle: Shc2CgmAgpBundle }).bundle;

writeFileSync(
  join(POS_DIR, "pos-comprehensive-resource-n.json"),
  JSON.stringify(posComprehensive, null, 2) + "\n",
);

// 2. Positive minimal fixture (urn:uuid: addressing, no Device, no precomputed AGP summaries,
//    second-precision timestamps — proves upstream EHR CGM Bundles conform & encode directly).
const patUuid = "urn:uuid:10000000-0000-4000-8000-000000000001";
const posMinimalUrnUuid: Shc2CgmAgpBundle = {
  resourceType: "Bundle",
  meta: {
    profile: [SHC2_CGM_PROFILES.bundle],
  },
  type: "collection",
  entry: [
    {
      fullUrl: patUuid,
      resource: {
        resourceType: "Patient",
        meta: { profile: [SHC2_CGM_PROFILES.patient] },
        name: [{ family: "Chen", given: ["Maya"] }],
      },
    },
    ...[
      { id: "r-0", ts: "2026-05-01T08:00:00+00:00", v: 102 },
      { id: "r-1", ts: "2026-05-01T08:05:15+00:00", v: 110 },
      { id: "r-2", ts: "2026-05-01T08:10:30+00:00", v: 118 },
      { id: "r-3", ts: "2026-05-01T08:15:45+00:00", v: 114 },
      { id: "r-4", ts: "2026-05-01T08:20:00+00:00", v: 109 },
      { id: "r-5", ts: "2026-05-01T08:25:15+00:00", v: 105 },
    ].map((pt, idx) => ({
      fullUrl: `urn:uuid:20000000-0000-4000-8000-00000000000${idx + 1}`,
      resource: {
        resourceType: "Observation" as const,
        id: pt.id,
        meta: { profile: [SHC2_CGM_PROFILES.sensorReading] },
        status: "final" as const,
        category: [
          {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/observation-category" as const,
                code: "laboratory" as const,
                display: "Laboratory",
              },
            ],
          },
        ],
        code: {
          coding: [
            {
              system: "http://loinc.org" as const,
              code: "99504-3" as const,
              display: "Glucose [Mass/volume] in Interstitial fluid",
            },
          ],
        },
        subject: { reference: patUuid },
        effectiveDateTime: pt.ts,
        valueQuantity: {
          value: pt.v,
          unit: "mg/dl" as const,
          system: "http://unitsofmeasure.org" as const,
          code: "mg/dL" as const,
        },
      },
    })),
  ],
};

writeFileSync(
  join(POS_DIR, "pos-minimal-urn-uuid.json"),
  JSON.stringify(posMinimalUrnUuid, null, 2) + "\n",
);

// 3. Positive summary-only fixture (0 raw readings + complete ATTD 7-metric summary -> V11-L card).
const summaryOnlyInput: CgmCardContents = {
  bundle: {
    resourceType: "Bundle",
    meta: { profile: [SHC2_CGM_PROFILES.bundle] },
    type: "collection",
    entry: [
      {
        fullUrl: "resource:0",
        resource: {
          resourceType: "Patient",
          id: "0",
          meta: { profile: [SHC2_CGM_PROFILES.patient] },
          name: [{ family: "Okafor", given: ["David"] }],
          birthDate: "1969-09-12",
        },
      },
      ...posComprehensive.entry
        .filter((e: any) => e.resource?.resourceType === "Observation" && e.resource?.id !== "g-0" && !String(e.resource?.id ?? "").startsWith("g-"))
        .map((e: any, idx: number) => {
          const r = structuredClone(e.resource);
          if (r.meta?.tag) delete r.meta.tag;
          if (r.id === "cgm-summary") {
            r.hasMember = [2, 3, 4, 5, 6, 7].map((n) => ({ reference: `resource:${n}` }));
          }
          return { fullUrl: `resource:${idx + 1}`, resource: r };
        }),
    ],
  },
};
const encSum = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(summaryOnlyInput));
if (encSum.status !== 0) throw new Error(`summary-only shc_encode failed: ${encSum.text}`);
const decSum = await callCodecExport(wasmMod, "shc_decode", encSum.bytes);
if (decSum.status !== 0) throw new Error(`summary-only shc_decode failed: ${decSum.text}`);
const posSummaryOnly = (JSON.parse(decSum.text) as { bundle: Shc2CgmAgpBundle }).bundle;
writeFileSync(
  join(POS_DIR, "pos-summary-only.json"),
  JSON.stringify(posSummaryOnly, null, 2) + "\n",
);

// Helper to clone positive comprehensive fixture and apply a single targeted negative mutation
function writeNeg(filename: string, mutate: (b: any) => void) {
  const b = structuredClone(posComprehensive);
  mutate(b);
  writeFileSync(join(NEG_DIR, filename), JSON.stringify(b, null, 2) + "\n");
}

const firstReadingIndex = posComprehensive.entry.findIndex(
  (e: any) => e.resource?.id === "g-0",
);

// 1. Two Patient entries
writeNeg("neg-two-patients.json", (b) => {
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "Patient",
      id: "99",
      meta: { profile: [SHC2_CGM_PROFILES.patient] },
      name: [{ family: "Duplicate", given: ["Second"] }],
    },
  });
});

// 2. entered-in-error glucose reading
writeNeg("neg-entered-in-error-reading.json", (b) => {
  b.entry[firstReadingIndex].resource.status = "entered-in-error";
});

// 3. Wrong unit (mmol/L instead of mg/dL)
writeNeg("neg-wrong-unit-mmol.json", (b) => {
  b.entry[firstReadingIndex].resource.valueQuantity = {
    value: 6.2,
    unit: "mmol/L",
    system: "http://unitsofmeasure.org",
    code: "mmol/L",
  };
});

// 4. Unsupported valueQuantity comparator (<40)
writeNeg("neg-value-comparator.json", (b) => {
  b.entry[firstReadingIndex].resource.valueQuantity.comparator = "<";
});

// 5. Unsupported Patient.telecom
writeNeg("neg-patient-telecom.json", (b) => {
  b.entry[0].resource.telecom = [{ system: "phone", value: "555-0100" }];
});

// 6. Contained resource forbidden
writeNeg("neg-contained-resource.json", (b) => {
  b.entry[firstReadingIndex].resource.contained = [
    {
      resourceType: "Device",
      id: "cdev",
      identifier: [{ value: "C-1" }],
      deviceName: [{ name: "Contained CGM", type: "user-friendly-name" }],
    },
  ];
});

// 7. Unsupported entry resource (Condition)
writeNeg("neg-unsupported-condition.json", (b) => {
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "Condition",
      id: "c-0",
      clinicalStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
      },
      code: { text: "Type 1 diabetes mellitus" },
      subject: { reference: "resource:0" },
    },
  });
});

// 8. Primitive extension on Patient.birthDate
writeNeg("neg-primitive-extension.json", (b) => {
  b.entry[0].resource._birthDate = {
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/patient-birthTime",
        valueDateTime: "1969-09-12T04:15:00Z",
      },
    ],
  };
});

// 9. Dangling reference
writeNeg("neg-dangling-reference.json", (b) => {
  b.entry[firstReadingIndex].resource.device = { reference: "resource:999" };
});

// 10. Unsupported Observation.note on raw reading
writeNeg("neg-reading-note.json", (b) => {
  b.entry[firstReadingIndex].resource.note = [{ text: "Post-breakfast spike" }];
});

console.log("Generated 2 positive fixtures and 10 negative fixtures for cgm-agp.");
