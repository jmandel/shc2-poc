#!/usr/bin/env bun
// Positive Bundles are maintained as FHIR sources. Derive each negative case
// from the comprehensive fixture by changing one feature at a time.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SHC2_CGM_PROFILES } from "../test-helpers.ts";

const POS_DIR = join(import.meta.dir, "fixtures", "positive");
const NEG_DIR = join(import.meta.dir, "fixtures", "negative");
mkdirSync(NEG_DIR, { recursive: true });
const posComprehensive = JSON.parse(readFileSync(join(POS_DIR, "pos-comprehensive-resource-n.json"), "utf8"));

// Helper to clone positive comprehensive fixture and apply a single targeted negative mutation
function writeNeg(filename: string, mutate: (b: any) => void) {
  const b = structuredClone(posComprehensive);
  mutate(b);
  writeFileSync(join(NEG_DIR, filename), JSON.stringify(b, null, 2) + "\n");
}

const firstReadingIndex = posComprehensive.entry.findIndex(
  (e: any) => e.resource?.code?.coding?.some((c: any) => c.system === "http://loinc.org" && c.code === "99504-3"),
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
      id: "99",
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

console.log("Generated 10 negative fixtures for cgm-agp.");
