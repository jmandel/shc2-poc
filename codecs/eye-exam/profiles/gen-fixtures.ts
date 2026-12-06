#!/usr/bin/env bun
/**
 * gen-fixtures.ts — Generates positive (3) and negative (11) closed-profile test fixtures
 * for `codecs/eye-exam/profiles/fixtures/`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildEyeExamBundle,
  DAR_UNKNOWN_EXTENSION,
  EYE_EXAM_PROFILES,
} from "../test-helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function writeJson(dir: string, name: string, obj: unknown) {
  writeFileSync(join(dir, name), `${JSON.stringify(obj, null, 2)}\n`);
}

// Positive 1: Comprehensive resource:N Bundle (from normal-tension-glaucoma + full diurnal/prism/VF/OCT coverage)
const ntgExample = JSON.parse(
  readFileSync(join(CODEC_DIR, "examples", "normal-tension-glaucoma.json"), "utf8"),
) as { bundle: any };
const poagExample = JSON.parse(
  readFileSync(join(CODEC_DIR, "examples", "poag-glaucoma-3yr.json"), "utf8"),
) as { bundle: any };

const posComprehensive = clone(ntgExample.bundle);
writeJson(POS_DIR, "pos-comprehensive-resource-n.json", posComprehensive);

// Positive 2: Minimal pure-Rx urn:uuid Bundle with DAR unknown prescriber (0 Practitioner entries)
const U_PAT = "urn:uuid:11111111-2222-4333-8444-555555555501";
const U_VP = "urn:uuid:11111111-2222-4333-8444-555555555502";

const posMinimalRxUuid = {
  resourceType: "Bundle",
  meta: { profile: [EYE_EXAM_PROFILES.bundle] },
  type: "collection",
  entry: [
    {
      fullUrl: U_PAT,
      resource: {
        resourceType: "Patient",
        meta: { profile: [EYE_EXAM_PROFILES.patient] },
      },
    },
    {
      fullUrl: U_VP,
      resource: {
        resourceType: "VisionPrescription",
        meta: { profile: [EYE_EXAM_PROFILES.visionPrescription] },
        extension: [
          {
            url: EYE_EXAM_PROFILES.rxExpirationExt,
            valueDate: "2028-04-10",
          },
        ],
        status: "active",
        created: "2026-04-10",
        patient: { reference: U_PAT },
        dateWritten: "2026-04-10",
        prescriber: clone(DAR_UNKNOWN_EXTENSION),
        lensSpecification: [
          {
            product: {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct",
                  code: "lens",
                  display: "Lens",
                },
              ],
            },
            eye: "right",
            sphere: -2.25,
          },
        ],
      },
    },
  ],
};
writeJson(POS_DIR, "pos-minimal-rx-dar-urn-uuid.json", posMinimalRxUuid);

// Positive 3: Refuted glaucoma Condition + Organization performer + custom tonometry escape (urn:uuid)
const U_PAT3 = "urn:uuid:22222222-3333-4444-8555-666666666601";
const U_ORG3 = "urn:uuid:22222222-3333-4444-8555-666666666602";
const U_COND3 = "urn:uuid:22222222-3333-4444-8555-666666666603";
const U_IOP3 = "urn:uuid:22222222-3333-4444-8555-666666666604";

const posRefutedOrgUuid = {
  resourceType: "Bundle",
  meta: { profile: [EYE_EXAM_PROFILES.bundle] },
  type: "collection",
  entry: [
    {
      fullUrl: U_PAT3,
      resource: {
        resourceType: "Patient",
        meta: { profile: [EYE_EXAM_PROFILES.patient] },
        name: [{ family: "Kowalski", given: ["Arthur"] }],
        gender: "male",
        birthDate: "1951-09-22",
      },
    },
    {
      fullUrl: U_ORG3,
      resource: {
        resourceType: "Organization",
        meta: { profile: [EYE_EXAM_PROFILES.organization] },
        name: "Community Eye Screening Clinic",
        telecom: [{ system: "phone", value: "+1-312-555-0199" }],
      },
    },
    {
      fullUrl: U_COND3,
      resource: {
        resourceType: "Condition",
        meta: { profile: [EYE_EXAM_PROFILES.condition] },
        verificationStatus: {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
              code: "refuted",
              display: "Refuted",
            },
          ],
        },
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
        code: {
          coding: [
            {
              system: "http://snomed.info/sct",
              code: "23986001",
              display: "Glaucoma",
            },
          ],
          text: "No glaucoma",
        },
        subject: { reference: U_PAT3 },
      },
    },
    {
      fullUrl: U_IOP3,
      resource: {
        resourceType: "Observation",
        meta: { profile: [EYE_EXAM_PROFILES.iopObs] },
        status: "final",
        category: [
          {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/observation-category",
                code: "exam",
                display: "Exam",
              },
            ],
          },
        ],
        code: {
          coding: [
            {
              system: "http://loinc.org",
              code: "79892-6",
              display: "Right eye Intraocular pressure",
            },
            {
              system: "http://snomed.info/sct",
              code: "41633001",
              display: "Intraocular pressure",
            },
          ],
        },
        subject: { reference: U_PAT3 },
        effectiveDateTime: "2026-04-12",
        performer: [{ reference: U_ORG3 }],
        valueQuantity: {
          value: 15.5,
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        },
        bodySite: {
          coding: [
            {
              system: "http://snomed.info/sct",
              code: "1290032005",
              display: "Structure of right eye proper",
            },
          ],
        },
        method: {
          text: "Pascal dynamic contour tonometry",
        },
      },
    },
  ],
};
writeJson(POS_DIR, "pos-refuted-dx-org-perf-urn-uuid.json", posRefutedOrgUuid);

// Build a clean small base Bundle for negative mutations
const baseSmall = buildEyeExamBundle({
  patient: { family: "Okafor", given: ["Amara"], birthDate: "1986-02-19", gender: "female" },
  glaucomaDiagnosis: "poag",
  visits: [
    {
      effectiveDateTime: "2026-04-12",
      od: { iopMmHg: 15, tonometryMethod: "goldmann" },
    },
  ],
  prescriptions: [
    {
      dateWritten: "2026-04-12",
      expires: "2028-04-12",
      lensSpecifications: [{ product: "lens", eye: "right", sphere: -1.5 }],
    },
  ],
});

// Negative 1: Missing 1..1 VisionPrescription.prescriber
{
  const b = clone(baseSmall) as any;
  const vp = b.entry.find((e: any) => e.resource.resourceType === "VisionPrescription")!.resource;
  delete vp.prescriber;
  writeJson(NEG_DIR, "neg-missing-prescriber.json", b);
}

// Negative 2: Non-existent hl7.org visionprescription-expirationDate extension
{
  const b = clone(baseSmall) as any;
  const vp = b.entry.find((e: any) => e.resource.resourceType === "VisionPrescription")!.resource;
  vp.extension = [
    {
      url: "http://hl7.org/fhir/StructureDefinition/visionprescription-expirationDate",
      valueDate: "2028-04-12",
    },
  ];
  writeJson(NEG_DIR, "neg-fake-hl7-expiration-ext.json", b);
}

// Negative 3: entered-in-error Observation status
{
  const b = clone(baseSmall) as any;
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation")!.resource;
  obs.status = "entered-in-error";
  writeJson(NEG_DIR, "neg-entered-in-error-obs.json", b);
}

// Negative 4: entered-in-error Condition verificationStatus
{
  const b = clone(baseSmall) as any;
  const cond = b.entry.find((e: any) => e.resource.resourceType === "Condition")!.resource;
  delete cond.clinicalStatus;
  cond.verificationStatus.coding[0] = {
    system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
    code: "entered-in-error",
    display: "Entered in Error",
  };
  writeJson(NEG_DIR, "neg-entered-in-error-condition.json", b);
}

// Negative 5: Contained resource inside Observation
{
  const b = clone(baseSmall) as any;
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation")!.resource;
  obs.contained = [{ resourceType: "Practitioner", id: "p1", name: [{ text: "Dr. Contained" }] }];
  writeJson(NEG_DIR, "neg-contained-resource.json", b);
}

// Negative 6: Primitive extension (_birthDate) on Patient
{
  const b = clone(baseSmall) as any;
  b.entry[0].resource._birthDate = {
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
        valueCode: "masked",
      },
    ],
  };
  writeJson(NEG_DIR, "neg-primitive-extension.json", b);
}

// Negative 7: Two Patient resources in Bundle
{
  const b = clone(baseSmall) as any;
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "Patient",
      id: "99",
      meta: { profile: [EYE_EXAM_PROFILES.patient] },
      name: [{ family: "Duplicate" }],
    },
  });
  writeJson(NEG_DIR, "neg-two-patients.json", b);
}

// Negative 8: Dangling subject reference
{
  const b = clone(baseSmall) as any;
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation")!.resource;
  obs.subject = { reference: "resource:99" };
  writeJson(NEG_DIR, "neg-dangling-reference.json", b);
}

// Negative 9: Unsupported resourceType (AllergyIntolerance)
{
  const b = clone(baseSmall) as any;
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "AllergyIntolerance",
      id: "99",
      clinicalStatus: {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical",
            code: "active",
          },
        ],
      },
      patient: { reference: "resource:0" },
    },
  });
  writeJson(NEG_DIR, "neg-unsupported-entry.json", b);
}

// Negative 10: Wrong UCUM unit on IOP Observation
{
  const b = clone(baseSmall) as any;
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation")!.resource;
  obs.valueQuantity = {
    value: 15,
    unit: "cm",
    system: "http://unitsofmeasure.org",
    code: "cm",
  };
  writeJson(NEG_DIR, "neg-wrong-iop-unit.json", b);
}

// Negative 11: Closed-out Patient.telecom field
{
  const b = clone(baseSmall) as any;
  b.entry[0].resource.telecom = [{ system: "phone", value: "+1-555-0100" }];
  writeJson(NEG_DIR, "neg-patient-telecom.json", b);
}

console.log(
  `Generated 3 positive and 11 negative fixtures (poag entries=${poagExample.bundle.entry.length})`,
);
