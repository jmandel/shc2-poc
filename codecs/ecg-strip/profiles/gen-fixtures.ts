#!/usr/bin/env bun
// Generates positive and negative closed FHIR R4 Bundle fixtures for `codecs/ecg-strip/profiles/`.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEcgStripCard } from "../test-helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

function writeJson(dir: string, name: string, obj: unknown): void {
  writeFileSync(join(dir, name), JSON.stringify(obj, null, 2) + "\n", "utf8");
}

// 1. Positive: Multi-lead (resource:N) with Patient, Device, verified SNOMED interpretation, note, and custom V4R lead
const posMultiLead = buildEcgStripCard({
  patient: { family: "Alvarez", given: ["Elena"], birthDate: "1974-03-19" },
  source: { name: "CardioLab 12-Lead Recorder", version: "2.4" },
  recordedAt: "2026-05-01T10:30:00Z",
  sampleRateHz: 500,
  microvoltsPerUnit: 5,
  interpretation: {
    system: "http://snomed.info/sct",
    code: "426783006",
    display: "ECG: sinus rhythm",
    text: "Normal sinus rhythm (72 bpm)",
  },
  note: "Resting simultaneous multi-lead ECG with right-sided V4R",
  leads: [
    { lead: "I", samples: [0, 3, 14, 62, -18, 5, 1, 0] },
    { lead: "II", samples: [0, 5, 24, 110, -28, 8, 2, 0] },
    { lead: "V1", samples: [0, -2, -10, -45, 16, -4, -1, 0] },
    { lead: "V2", samples: [0, 4, 18, 84, -22, 6, 1, 0] },
    { lead: "V5", samples: [0, 6, 28, 128, -32, 9, 2, 0] },
    { lead: "V6", samples: [0, 5, 22, 98, -24, 7, 2, 0] },
    {
      lead: {
        coding: [
          {
            system: "urn:iso:std:iso:11073:10101",
            code: "131341",
            display: "MDC_ECG_ELEC_POTL_V5R",
          },
        ],
        text: "Right-sided precordial V5R",
      },
      samples: [0, 2, 10, 44, -14, 4, 1, 0],
    },
  ],
}).bundle;
writeJson(POS_DIR, "pos-multi-lead-resource-n.json", posMultiLead);

// 2. Positive: 6-lead wearable limb ECG with direct I/II + 4 codec-derived Einthoven/Goldberger leads
const posWearable6Lead = buildEcgStripCard({
  patient: { family: "Patel", given: ["Priya"], birthDate: "1981-06-14" },
  source: { name: "Wearable 6-Lead Limb ECG", version: "6L-250Hz" },
  recordedAt: "2026-04-14T09:42:00Z",
  sampleRateHz: 250,
  microvoltsPerUnit: 10,
  deriveLimbLeads: true,
  interpretation: {
    system: "http://snomed.info/sct",
    code: "426783006",
    display: "ECG: sinus rhythm",
    text: "Normal sinus rhythm (6-lead limb)",
  },
  leads: [
    { lead: "I", samples: [0, 3, -5, 96, -13, 24, 1, -2] },
    { lead: "II", samples: [0, 6, -4, 132, -19, 31, -2, -3] },
  ],
}).bundle;
writeJson(POS_DIR, "pos-wearable-6lead-derived.json", posWearable6Lead);

// 3. Positive: Minimal anonymous Patient + single lead II using urn:uuid: references
const uuidPat = "urn:uuid:11111111-2222-4333-8444-555555555551";
const uuidObs = "urn:uuid:11111111-2222-4333-8444-555555555552";
const posMinimalUuid = buildEcgStripCard({
  recordedAt: "2026-05-01T14:30:00Z",
  sampleRateHz: 250,
  microvoltsPerUnit: 5,
  leads: [{ lead: "II", samples: [0, 4, 18, 92, -30, 5, 2, 0] }],
}).bundle;
posMinimalUuid.entry[0]!.fullUrl = uuidPat;
delete posMinimalUuid.entry[0]!.resource.id;
posMinimalUuid.entry[1]!.fullUrl = uuidObs;
delete posMinimalUuid.entry[1]!.resource.id;
(posMinimalUuid.entry[1]!.resource as any).subject = { reference: uuidPat };
writeJson(POS_DIR, "pos-minimal-urn-uuid.json", posMinimalUuid);

// ── 10 Targeted Negative Fixtures ──

// 1. entered-in-error Observation status
const negEnteredInError = structuredClone(posMultiLead) as any;
negEnteredInError.entry[2].resource.status = "entered-in-error";
writeJson(NEG_DIR, "neg-entered-in-error.json", negEnteredInError);

// 2. Two Patient entries
const negTwoPatients = structuredClone(posMinimalUuid) as any;
negTwoPatients.entry.push({
  fullUrl: "urn:uuid:11111111-2222-4333-8444-555555555599",
  resource: {
    resourceType: "Patient",
    meta: { profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient"] },
  },
});
writeJson(NEG_DIR, "neg-two-patients.json", negTwoPatients);

// 3. Contained resource
const negContained = structuredClone(posMinimalUuid) as any;
negContained.entry[1].resource.contained = [
  { resourceType: "Device", id: "c1", deviceName: [{ name: "Hidden", type: "user-friendly-name" }] },
];
writeJson(NEG_DIR, "neg-contained-resource.json", negContained);

// 4. Primitive extension (_birthDate)
const negPrimitiveExt = structuredClone(posMultiLead) as any;
negPrimitiveExt.entry[0].resource._birthDate = {
  extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }],
};
writeJson(NEG_DIR, "neg-primitive-extension.json", negPrimitiveExt);

// 5. Dangling reference
const negDanglingRef = structuredClone(posMinimalUuid) as any;
negDanglingRef.entry[1].resource.subject = { reference: "resource:999" };
writeJson(NEG_DIR, "neg-dangling-reference.json", negDanglingRef);

// 6. Unsupported resource entry (Condition)
const negUnsupportedEntry = structuredClone(posMinimalUuid) as any;
negUnsupportedEntry.entry.push({
  fullUrl: "urn:uuid:11111111-2222-4333-8444-555555555588",
  resource: {
    resourceType: "Condition",
    clinicalStatus: {
      coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
    },
    code: { text: "Palpitations" },
    subject: { reference: uuidPat },
  },
});
writeJson(NEG_DIR, "neg-unsupported-entry.json", negUnsupportedEntry);

// 7. Disallowed Patient.telecom
const negPatientTelecom = structuredClone(posMultiLead) as any;
negPatientTelecom.entry[0].resource.telecom = [{ system: "phone", value: "555-0100" }];
writeJson(NEG_DIR, "neg-patient-telecom.json", negPatientTelecom);

// 8. Missing valueSampledData.data
const negMissingData = structuredClone(posMinimalUuid) as any;
delete negMissingData.entry[1].resource.valueSampledData.data;
writeJson(NEG_DIR, "neg-missing-sampled-data.json", negMissingData);

// 9. Derived limb lead missing codec-derived meta.tag
const negDerivedMissingTag = structuredClone(posWearable6Lead) as any;
delete negDerivedMissingTag.entry[4].resource.meta.tag;
writeJson(NEG_DIR, "neg-derived-missing-tag.json", negDerivedMissingTag);

// 10. Partial derived limb lead set (only III instead of all 4)
const negPartialDerived = structuredClone(posWearable6Lead) as any;
negPartialDerived.entry = negPartialDerived.entry.slice(0, 5); // Patient, Device, I, II, III only
writeJson(NEG_DIR, "neg-partial-derived-leads.json", negPartialDerived);

console.log("Generated 3 positive and 10 negative fixtures cleanly.");
