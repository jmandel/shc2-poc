#!/usr/bin/env bun
/**
 * Generates positive and negative FHIR R4 Bundle fixtures for `codecs/cycle-log/profiles/`
 * from `cycle-log` models and targeted closed-profile mutations.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SAMPLES } from "../sample.ts";
import { toBundle } from "../to-bundle.ts";
import { lastDays } from "../trim.ts";
import type { CycleLog } from "../model-lib.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

const PFX = "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-";

function writeJson(path: string, obj: unknown): void {
  writeFileSync(path, `${JSON.stringify(obj, null, 2)}\n`);
}

function profileFor(resourceType: string): string {
  switch (resourceType) {
    case "Patient":
      return `${PFX}patient`;
    case "Device":
      return `${PFX}device`;
    case "Condition":
      return `${PFX}condition`;
    case "Procedure":
      return `${PFX}procedure`;
    case "MedicationStatement":
      return `${PFX}medication-statement`;
    case "Observation":
      return `${PFX}observation`;
    default:
      throw new Error(`unexpected resourceType ${resourceType}`);
  }
}

function addProfiles(bundle: any): any {
  const b = structuredClone(bundle);
  b.meta = { ...(b.meta ?? {}), profile: [`${PFX}bundle`] };
  for (const e of b.entry) {
    e.resource.meta = { profile: [profileFor(e.resource.resourceType)] };
  }
  return b;
}

function rewriteToUuid(bundle: any): any {
  const b = structuredClone(bundle);
  const map = new Map<string, string>();
  b.entry.forEach((e: any, idx: number) => {
    const uuid = `urn:uuid:00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`;
    map.set(e.fullUrl, uuid);
    e.fullUrl = uuid;
    delete e.resource.id; // Exercise UUID inputs without resource IDs.
  });
  const rewriteRefs = (v: any): void => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      v.forEach(rewriteRefs);
      return;
    }
    if (typeof v.reference === "string" && map.has(v.reference)) {
      v.reference = map.get(v.reference);
    }
    for (const val of Object.values(v)) rewriteRefs(val);
  };
  for (const e of b.entry) rewriteRefs(e.resource);
  return b;
}

rmSync(POS_DIR, { recursive: true, force: true });
rmSync(NEG_DIR, { recursive: true, force: true });
mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

// 1. Minimal urn:uuid: + meta.profile fixture
const minimalNamedModel: CycleLog = {
  patient: { family: "Rivera", given: ["Maya"], birthDate: "1994-06-15" },
  bleeding: [
    { date: "2026-01-16", value: "moderate" },
    { date: "2026-01-17", value: "light" },
    { date: "2026-01-18", value: "spotting" },
    { date: "2026-01-19", value: "no-bleeding" },
  ],
};
const posMinimalUuid = addProfiles(rewriteToUuid(toBundle(minimalNamedModel)));
writeJson(join(POS_DIR, "pos-minimal-uuid.json"), posMinimalUuid);

// 2. Minimal decoded resource:N fixture (anonymous Patient id "0", no meta.profile)
const minimalSample = SAMPLES.find((s) => s.name === "minimal")!.model;
const posMinimalDecoded = toBundle(minimalSample);
writeJson(join(POS_DIR, "pos-minimal-decoded.json"), posMinimalDecoded);

// 3. Comprehensive multi-resource fixture covering every resource type, vital-signs BP panel,
//    BBT exclusion, wearable skinTemp, MedicationStatement with dose, Condition, Procedure,
//    Interval, screening Answer, SUBSETTED tag, exportedAt timestamp, and text-only escape.
const comprehensiveModel: CycleLog = {
  exportedAt: "2026-03-01T08:30:00-05:00",
  reduced: true,
  patient: { family: "Okafor", given: ["Amara", "Grace"], birthDate: "1991-09-12" },
  source: { name: "CycleTracker", version: "4.2.1" },
  conditions: [
    { code: "pcos", status: "active", onset: "2021-05" },
    { code: "iron-deficiency-anemia", status: "resolved", onset: "2023" },
  ],
  procedures: [
    { date: "2024-04-10", code: "iud-insertion" },
  ],
  intervals: [
    { kind: "copper-iud", start: "2026-02-01", end: "2026-02-28" },
  ],
  answers: [
    { date: "2026-02-01", question: "usual-cycle-length", value: "26-32" },
    { date: "2026-02-01", question: "age-at-menarche", value: 13 },
  ],
  bleeding: [
    { date: "2026-02-02", value: "heavy" },
    { date: "2026-02-03", value: "moderate" },
    { date: "2026-02-04", value: "flow-none" },
  ],
  volume: [{ date: "2026-02-02", value: 45 }],
  pain: [{ date: "2026-02-02T09:15:00-05:00", value: 6 }],
  symptoms: [
    { date: "2026-02-02", value: "menstrual-cramp" },
    { date: "2026-02-02", value: { text: "heating pad helped" } },
  ],
  bbt: {
    unit: "Cel",
    entries: [
      { date: "2026-02-02T06:45:00-05:00", value: 36.42 },
      { date: "2026-02-03T08:10:00-05:00", value: 37.85, excluded: true, excludeReason: "fever" },
    ],
  },
  skinTemp: {
    kind: "deviation",
    unit: "Cel",
    entries: [{ date: "2026-02-02", value: -0.18 }],
  },
  mucus: [{ date: "2026-02-14", value: "egg-white" }],
  ovulationTest: [{ date: "2026-02-14", value: "lh-surge" }],
  progesteroneTest: [{ date: "2026-02-19", value: "positive" }],
  pregnancyTest: [{ date: "2026-02-28", value: "negative" }],
  sex: [{ date: "2026-02-14", value: "unprotected" }],
  mood: [{ date: "2026-02-02", value: "unpleasant" }],
  energy: [{ date: "2026-02-02", value: "low" }],
  sleep: [{ date: "2026-02-02", value: 440 }],
  pill: [{ date: "2026-02-02", value: "taken" }],
  medications: [
    { date: "2026-02-02T09:30:00-05:00", code: "ibuprofen", status: "taken", dose: { value: 400, unit: "mg" } },
    { date: "2026-02-03T09:30:00-05:00", code: "iron", status: "not-taken" },
  ],
  custom: [
    {
      code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel with all children optional" }] },
      valueType: "components",
      components: [
        { code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] }, valueType: "quantity", unit: "mm[Hg]" },
        { code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] }, valueType: "quantity", unit: "mm[Hg]" },
      ],
      entries: [
        {
          date: "2026-02-02T08:00:00-05:00",
          components: [
            { code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] }, value: 118 },
            { code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] }, value: 76 },
          ],
        },
      ],
    },
  ],
};
const posComprehensive = addProfiles(toBundle(comprehensiveModel));
writeJson(join(POS_DIR, "pos-comprehensive.json"), posComprehensive);

// 4. 14-day power-tracker slice (real synthetic persona bundle)
const pt = lastDays(SAMPLES.find((s) => s.name === "power-tracker")!.model, 14);
const posPowerTracker = toBundle(pt);
writeJson(join(POS_DIR, "pos-power-tracker-14d.json"), posPowerTracker);

// ---------------------------------------------------------------------------
// Negative fixtures (10 targeted closed-profile violations)
// ---------------------------------------------------------------------------

// 1. Two Patient entries
{
  const b = structuredClone(posMinimalUuid);
  b.entry.push({
    fullUrl: "urn:uuid:99999999-0000-4000-8000-000000000001",
    resource: {
      resourceType: "Patient",
      id: "pat-2",
      meta: { profile: [`${PFX}patient`] },
      name: [{ family: "Second" }],
    },
  });
  writeJson(join(NEG_DIR, "neg-two-patients.json"), b);
}

// 2. Observation status entered-in-error
{
  const b = structuredClone(posMinimalUuid);
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation")!;
  obs.resource.status = "entered-in-error";
  writeJson(join(NEG_DIR, "neg-entered-in-error.json"), b);
}

// 3. Disallowed Patient.telecom
{
  const b = structuredClone(posMinimalUuid);
  b.entry[0].resource.telecom = [{ system: "phone", value: "555-0100" }];
  writeJson(join(NEG_DIR, "neg-patient-telecom.json"), b);
}

// 4. Contained resource
{
  const b = structuredClone(posMinimalUuid);
  b.entry[0].resource.contained = [{ resourceType: "Organization", id: "org-1", name: "Clinic" }];
  writeJson(join(NEG_DIR, "neg-contained-resource.json"), b);
}

// 5. Unsupported entry resourceType (AllergyIntolerance)
{
  const b = structuredClone(posMinimalUuid);
  b.entry.push({
    fullUrl: "urn:uuid:99999999-0000-4000-8000-000000000005",
    resource: {
      resourceType: "AllergyIntolerance",
      clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active" }] },
      code: { text: "Latex" },
      patient: { reference: b.entry[0].fullUrl },
    },
  });
  writeJson(join(NEG_DIR, "neg-unsupported-entry.json"), b);
}

// 6. Primitive extension on Patient.birthDate
{
  const b = structuredClone(posMinimalUuid);
  b.entry[0].resource._birthDate = {
    extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }],
  };
  writeJson(join(NEG_DIR, "neg-primitive-extension.json"), b);
}

// 7. Dangling reference in Observation.subject
{
  const b = structuredClone(posMinimalUuid);
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation")!;
  obs.resource.subject = { reference: "urn:uuid:99999999-9999-4999-8999-999999999999" };
  writeJson(join(NEG_DIR, "neg-dangling-ref.json"), b);
}

// 8. Unknown extension on Observation
{
  const b = structuredClone(posMinimalUuid);
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation")!;
  obs.resource.extension = [{ url: "http://example.org/fhir/StructureDefinition/extra", valueString: "nope" }];
  writeJson(join(NEG_DIR, "neg-unknown-extension.json"), b);
}

// 9. MedicationStatement disallowed status ("active")
{
  const b = structuredClone(posComprehensive);
  const med = b.entry.find((e: any) => e.resource.resourceType === "MedicationStatement")!;
  med.resource.status = "active";
  writeJson(join(NEG_DIR, "neg-medication-active.json"), b);
}

// 10. Bundle.entry missing fullUrl
{
  const b = structuredClone(posMinimalUuid);
  delete b.entry[1].fullUrl;
  writeJson(join(NEG_DIR, "neg-missing-fullurl.json"), b);
}

// 11. A valid FHIR id that disagrees with its local address
{
  const b = toBundle({ bleeding: [{ date: "2026-01-16", value: "no-bleeding" }] });
  b.entry[1].resource.id = "99";
  writeJson(join(NEG_DIR, "neg-local-id.json"), b);
}

console.log("Generated 4 positive and 11 negative fixtures in codecs/cycle-log/profiles/fixtures/");
