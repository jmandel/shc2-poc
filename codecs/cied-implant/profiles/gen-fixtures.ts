#!/usr/bin/env bun
/**
 * gen-fixtures.ts — Generates positive (3) and negative (10) closed-profile test fixtures
 * for `codecs/cied-implant/profiles/fixtures/`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

const crtdExample = JSON.parse(
  readFileSync(join(CODEC_DIR, "examples", "crt-d-heart-failure.json"), "utf8"),
) as { bundle: any };
const icdExample = JSON.parse(
  readFileSync(join(CODEC_DIR, "examples", "icd-abandoned-lead-mri-unsafe.json"), "utf8"),
) as { bundle: any };

// Positive 1: Comprehensive CRT-D with US Core extra fields (distinctIdentifier, manufactureDate, expirationDate, lotNumber)
const posCrtd = clone(crtdExample.bundle);
posCrtd.entry[1].resource.distinctIdentifier = "PZR704219S-DI";
posCrtd.entry[1].resource.manufactureDate = "2024-11-15";
posCrtd.entry[1].resource.expirationDate = "2026-11-15";
posCrtd.entry[1].resource.lotNumber = "LOT-2024-11A";
writeJson(POS_DIR, "pos-crtd-comprehensive.json", posCrtd);

// Positive 2: MR Unsafe ICD with active + abandoned inactive unparented lead
const posIcd = clone(icdExample.bundle);
writeJson(POS_DIR, "pos-icd-abandoned-mri-unsafe.json", posIcd);

// Positive 3: Minimal 3-entry urn:uuid Bundle with Bundle.identifier + Bundle.timestamp
const U_PAT = "urn:uuid:11111111-2222-4333-8444-555555555501";
const U_GEN = "urn:uuid:11111111-2222-4333-8444-555555555502";
const U_MRI = "urn:uuid:11111111-2222-4333-8444-555555555503";

const posMinimalUuid = {
  resourceType: "Bundle",
  meta: {
    profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle"],
  },
  identifier: {
    system: "https://lab.smarthealth.cards/cied-cards",
    value: "CARD-2025-0918-MICRA",
  },
  type: "collection",
  timestamp: "2025-09-18T14:30:00Z",
  entry: [
    {
      fullUrl: U_PAT,
      resource: {
        resourceType: "Patient",
        meta: {
          profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-patient"],
        },
        identifier: [
          {
            system: "urn:oid:2.16.840.1.113883.19.5",
            value: "P-288412",
          },
        ],
        name: [
          {
            family: "Okafor",
            given: ["Chidi"],
          },
        ],
        gender: "male",
        birthDate: "1952-11-04",
      },
    },
    {
      fullUrl: U_GEN,
      resource: {
        resourceType: "Device",
        meta: {
          profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-generator"],
        },
        status: "active",
        manufacturer: "Medtronic",
        serialNumber: "MCV2884120",
        modelNumber: "Micra VR2 MC2VR01",
        type: {
          coding: [
            {
              system: "http://snomed.info/sct",
              code: "1204291003",
              display: "Leadless implantable cardiac pacemaker",
            },
          ],
          text: "Leadless cardiac pacemaker",
        },
        property: [
          {
            type: {
              coding: [
                {
                  system: "urn:iso:std:iso:11073:10101",
                  code: "720901",
                  display: "MDC_IDC_DEV_IMPLANT_DT",
                },
              ],
              text: "Implant date",
            },
            valueCode: [{ text: "2025-09-18" }],
          },
          {
            type: {
              coding: [
                {
                  system: "http://snomed.info/sct",
                  code: "363698007",
                  display: "Finding site",
                },
              ],
              text: "Implant site",
            },
            valueCode: [
              {
                coding: [
                  {
                    system: "http://snomed.info/sct",
                    code: "53085002",
                    display: "Right cardiac ventricular structure",
                  },
                  {
                    system: "https://lab.smarthealth.cards/CodeSystem/cied-implant",
                    code: "site-intracardiac-rv",
                    display: "Intracardiac right ventricle",
                  },
                ],
                text: "Intracardiac right ventricle",
              },
            ],
          },
          {
            type: {
              coding: [
                {
                  system: "https://lab.smarthealth.cards/CodeSystem/cied-implant",
                  code: "mri-safety-status",
                  display: "MRI safety status",
                },
              ],
              text: "MRI safety status",
            },
            valueCode: [
              {
                coding: [
                  {
                    system: "https://lab.smarthealth.cards/CodeSystem/cied-implant",
                    code: "mr-conditional",
                    display: "MR Conditional",
                  },
                ],
                text: "MR Conditional",
              },
            ],
          },
        ],
        patient: { reference: U_PAT },
      },
    },
    {
      fullUrl: U_MRI,
      resource: {
        resourceType: "Observation",
        meta: {
          profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-mri-safety"],
        },
        status: "final",
        category: [
          {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/observation-category",
                code: "procedure",
                display: "Procedure",
              },
            ],
          },
        ],
        code: {
          coding: [
            {
              system: "https://lab.smarthealth.cards/CodeSystem/cied-implant",
              code: "mri-safety-status",
              display: "MRI safety status",
            },
          ],
          text: "CIED MRI Safety Status",
        },
        subject: { reference: U_PAT },
        effectiveDateTime: "2025-09-18",
        valueCodeableConcept: {
          coding: [
            {
              system: "https://lab.smarthealth.cards/CodeSystem/cied-implant",
              code: "mr-conditional",
              display: "MR Conditional",
            },
          ],
          text: "MR Conditional",
        },
        device: { reference: U_GEN },
      },
    },
  ],
};
writeJson(POS_DIR, "pos-leadless-minimal-uuid.json", posMinimalUuid);

// Positive 4: Optional fields omitted (Rule A: no Patient.gender, no generator implantDate/implantSite,
// no lead chamber/implantDate, no effectiveDateTime on MRI Safety — zero synthetic placeholders!)
{
  const b = clone(posMinimalUuid) as any;
  delete b.entry[0].resource.gender;
  b.entry[1].resource.property = b.entry[1].resource.property.filter(
    (p: any) => p.type?.coding?.some((c: any) => c.code === "mri-safety-status"),
  );
  delete b.entry[2].resource.effectiveDateTime;
  b.entry.splice(2, 0, {
    fullUrl: "urn:uuid:11111111-2222-4333-8444-555555555504",
    resource: {
      resourceType: "Device",
      meta: {
        profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead"],
      },
      status: "active",
      manufacturer: "Medtronic",
      serialNumber: "L-900112",
      modelNumber: "CapSureFix Novus 5076",
      type: {
        coding: [
          {
            system: "http://snomed.info/sct",
            code: "360129009",
            display: "Cardiac pacemaker lead",
          },
        ],
        text: "Pacing and sensing lead",
      },
      property: [
        {
          type: {
            coding: [
              {
                system: "urn:iso:std:iso:11073:10101",
                code: "720970",
                display: "MDC_IDC_LEAD_CONNECTION_STATUS",
              },
            ],
            text: "Lead status",
          },
          valueCode: [
            {
              coding: [
                {
                  system: "urn:iso:std:iso:11073:10101",
                  code: "753985",
                  display: "MDC_IDC_ENUM_LEAD_STATUS_Connected",
                },
              ],
              text: "active",
            },
          ],
        },
      ],
      patient: { reference: U_PAT },
      parent: { reference: U_GEN },
    },
  });
  writeJson(POS_DIR, "pos-optional-fields.json", b);
}

// Negative 1: 2nd Patient entry
{
  const b = clone(posMinimalUuid);
  const p2 = clone(b.entry[0]);
  p2.fullUrl = "urn:uuid:11111111-2222-4333-8444-555555555599";
  b.entry.push(p2);
  writeJson(NEG_DIR, "neg-two-patients.json", b);
}

// Negative 2: entered-in-error on Lead Device
{
  const b = clone(posIcd);
  b.entry[3].resource.status = "entered-in-error";
  writeJson(NEG_DIR, "neg-entered-in-error-device.json", b);
}

// Negative 3: entered-in-error on MRI Safety Observation
{
  const b = clone(posMinimalUuid);
  b.entry[2].resource.status = "entered-in-error";
  writeJson(NEG_DIR, "neg-entered-in-error-obs.json", b);
}

// Negative 4: Patient.telecom present (closed out)
{
  const b = clone(posMinimalUuid);
  (b.entry[0].resource as any).telecom = [{ system: "phone", value: "+1-555-0100" }];
  writeJson(NEG_DIR, "neg-patient-telecom.json", b);
}

// Negative 5: contained resource
{
  const b = clone(posMinimalUuid);
  (b.entry[1].resource as any).contained = [
    { resourceType: "Organization", id: "c1", active: true, name: "Contained Clinic" },
  ];
  writeJson(NEG_DIR, "neg-contained-resource.json", b);
}

// Negative 6: unsupported Condition entry resource
{
  const b = clone(posMinimalUuid);
  b.entry.push({
    fullUrl: "urn:uuid:11111111-2222-4333-8444-555555555588",
    resource: {
      resourceType: "Condition",
      clinicalStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
      },
      code: { text: "Complete heart block" },
      subject: { reference: U_PAT },
    } as any,
  });
  writeJson(NEG_DIR, "neg-unsupported-entry.json", b);
}

// Negative 7: FHIR primitive extension (_birthDate)
{
  const b = clone(posMinimalUuid);
  (b.entry[0].resource as any)._birthDate = {
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
        valueCode: "unknown",
      },
    ],
  };
  writeJson(NEG_DIR, "neg-primitive-extension.json", b);
}

// Negative 8: dangling reference
{
  const b = clone(posMinimalUuid);
  b.entry[2].resource.device = { reference: "urn:uuid:99999999-9999-4999-8999-999999999999" };
  writeJson(NEG_DIR, "neg-dangling-ref.json", b);
}

// Negative 9: unauthorized extension on Observation
{
  const b = clone(posMinimalUuid);
  (b.entry[2].resource as any).extension = [
    {
      url: "https://example.org/StructureDefinition/extra-mri-note",
      valueString: "unauthorized",
    },
  ];
  writeJson(NEG_DIR, "neg-unauthorized-extension.json", b);
}

// Negative 10: Patient missing required US Core identifier
{
  const b = clone(posMinimalUuid);
  delete (b.entry[0].resource as any).identifier;
  writeJson(NEG_DIR, "neg-missing-patient-identifier.json", b);
}

console.log("Generated 4 positive and 10 negative fixtures for cied-implant.");
